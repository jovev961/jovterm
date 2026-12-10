'use strict';
// A small SFTP v3 server over a temporary folder, for tests and verification only. As a script it stands in
// for `ssh -s <host> sftp`: it can first ask for a password and a host key through SSH_ASKPASS, like OpenSSH,
// then serves SFTP on standard input and output. The virtual "/" maps to JOVTERM_FAKE_SFTP_ROOT.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { Writer, Reader, type, status } = require('../src/main/sftp');

function serve(input, output, root, { posixRename = true } = {}) {
  const handles = new Map();
  let nextHandle = 1;
  let buffer = Buffer.alloc(0);
  let queue = Promise.resolve();

  const local = virtual => {
    const parts = path.posix.normalize(virtual.startsWith('/') ? virtual : '/home/user/' + virtual).split('/').filter(Boolean);
    if (parts.includes('..')) throw Object.assign(new Error('bad path'), { code: 'EACCES' });
    return path.join(root, ...parts);
  };
  const attrs = (writer, info) => writer.uint32(1 | 2 | 4 | 8).uint64(info.size).uint32(0).uint32(0)
    .uint32((info.isDirectory() ? 0o040000 : info.isSymbolicLink() ? 0o120000 : 0o100000) | 0o644)
    .uint32(Math.floor(info.atimeMs / 1000)).uint32(Math.floor(info.mtimeMs / 1000));
  const reply = (kind, id, writer = new Writer()) => output.write(new Writer().uint32(id).raw(Buffer.concat(writer.parts)).packet(kind));
  const fail = (id, error) => {
    if (process.env.FAKE_SFTP_DEBUG) console.error("fake sftp:", error.message);
    const code = error.code === 'ENOENT' ? status.NO_SUCH_FILE : error.code === 'EACCES' || error.code === 'EPERM' ? status.PERMISSION_DENIED : status.FAILURE;
    reply(type.STATUS, id, new Writer().uint32(code).string(error.message).string(''));
  };
  const ok = id => reply(type.STATUS, id, new Writer().uint32(status.OK).string('').string(''));
  const handleFor = reader => {
    const entry = handles.get(reader.string());
    if (!entry) throw Object.assign(new Error('bad handle'), { code: 'EBADF' });
    return entry;
  };
  const newHandle = entry => { const name = String(nextHandle++); handles.set(name, entry); return name; };

  async function dispatch(packet) {
    const reader = new Reader(packet);
    const kind = reader.byte();
    if (kind === type.INIT) {
      const writer = new Writer().uint32(3);
      if (posixRename) writer.string('posix-rename@openssh.com').string('1');
      output.write(writer.packet(type.VERSION));
      return;
    }
    const id = reader.uint32();
    try {
      switch (kind) {
        case type.REALPATH: {
          const virtual = reader.string();
          const resolved = path.posix.normalize(virtual === '.' ? '/home/user' : virtual.startsWith('/') ? virtual : '/home/user/' + virtual);
          reply(type.NAME, id, new Writer().uint32(1).string(resolved).string(resolved).uint32(0));
          break;
        }
        case type.STAT: case type.LSTAT: {
          const target = local(reader.string());
          const info = kind === type.STAT ? await fs.stat(target) : await fs.lstat(target);
          reply(type.ATTRS, id, attrs(new Writer(), info));
          break;
        }
        case type.OPENDIR: {
          const target = local(reader.string());
          const names = await fs.readdir(target);
          reply(type.HANDLE, id, new Writer().string(newHandle({ directory: target, names: ['.', '..', ...names] })));
          break;
        }
        case type.READDIR: {
          const entry = handleFor(reader);
          const batch = entry.names.splice(0, 50);
          if (!batch.length) { reply(type.STATUS, id, new Writer().uint32(status.EOF).string('').string('')); break; }
          const writer = new Writer().uint32(batch.length);
          for (const name of batch) attrs(writer.string(name).string(name), await fs.lstat(path.join(entry.directory, name)));
          reply(type.NAME, id, writer);
          break;
        }
        case type.OPEN: {
          const target = local(reader.string());
          const flags = reader.uint32();
          const mode = flags & 0x20 ? 'wx' : flags & 0x10 ? 'w' : flags & 2 ? (flags & 8 ? 'a+' : 'r+') : 'r';
          const file = await fs.open(target, mode === 'a+' ? 'w' : mode);
          reply(type.HANDLE, id, new Writer().string(newHandle({ file })));
          break;
        }
        case type.READ: {
          const { file } = handleFor(reader);
          const offset = reader.uint64();
          const length = Math.min(reader.uint32(), 64 * 1024);
          const data = Buffer.alloc(length);
          const { bytesRead } = await file.read(data, 0, length, offset);
          if (!bytesRead) reply(type.STATUS, id, new Writer().uint32(status.EOF).string('').string(''));
          else reply(type.DATA, id, new Writer().string(data.subarray(0, bytesRead)));
          break;
        }
        case type.WRITE: {
          const { file } = handleFor(reader);
          const offset = reader.uint64();
          const data = reader.bytes();
          await file.write(data, 0, data.length, offset);
          ok(id);
          break;
        }
        case type.CLOSE: {
          const name = reader.string();
          const entry = handles.get(name);
          handles.delete(name);
          await entry?.file?.close();
          ok(id);
          break;
        }
        case type.MKDIR: await fs.mkdir(local(reader.string())); ok(id); break;
        case type.RMDIR: await fs.rmdir(local(reader.string())); ok(id); break;
        case type.REMOVE: await fs.unlink(local(reader.string())); ok(id); break;
        case type.RENAME: {
          const from = local(reader.string());
          const to = local(reader.string());
          try { await fs.lstat(to); throw Object.assign(new Error('exists'), { code: 'EEXIST' }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          await fs.rename(from, to);
          ok(id);
          break;
        }
        case type.EXTENDED: {
          const name = reader.string();
          if (name !== 'posix-rename@openssh.com' || !posixRename) throw new Error('unsupported');
          await fs.rename(local(reader.string()), local(reader.string()));
          ok(id);
          break;
        }
        default: throw new Error('unsupported');
      }
    } catch (error) {
      fail(id, error);
    }
  }

  input.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= buffer.readUInt32BE(0) + 4) {
      const packet = buffer.subarray(4, buffer.readUInt32BE(0) + 4);
      buffer = buffer.subarray(packet.length + 4);
      queue = queue.then(() => dispatch(packet));
    }
  });
  return { close: async () => { for (const entry of handles.values()) await entry.file?.close(); } };
}

function askpass(prompt) {
  return new Promise(resolve => {
    execFile(process.env.SSH_ASKPASS, [prompt], { env: process.env, windowsHide: true, timeout: 180000 }, (error, stdout) => {
      resolve(error ? null : stdout.replace(/\r?\n$/, ''));
    });
  });
}

async function main() {
  const root = process.env.JOVTERM_FAKE_SFTP_ROOT;
  const host = process.argv[process.argv.length - 2];
  if (process.env.JOVTERM_FAKE_SSH_REFUSE) {
    process.stderr.write('ssh: connect to host ' + host + ' port 22: Connection refused\r\n');
    process.exit(255);
  }
  if (process.env.JOVTERM_FAKE_SSH_HOSTKEY) {
    const answer = await askpass("The authenticity of host '" + host + "' can't be established.\nED25519 key fingerprint is SHA256:fakefakefakefakefakefakefakefakefakefakefak.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ");
    if (answer !== 'yes') { process.stderr.write('Host key verification failed.\r\n'); process.exit(255); }
  }
  if (process.env.JOVTERM_FAKE_SSH_PASSWORD) {
    const answer = await askpass('tester@' + host + "'s password: ");
    if (answer !== process.env.JOVTERM_FAKE_SSH_PASSWORD) { process.stderr.write('tester@' + host + ': Permission denied (publickey,password).\r\n'); process.exit(255); }
  }
  await fs.mkdir(path.join(root, 'home', 'user'), { recursive: true });
  serve(process.stdin, process.stdout, root);
  process.stdin.on('end', () => process.exit(0));
}

if (require.main === module) main();
module.exports = { serve };
