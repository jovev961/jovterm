'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { sshProgram, isId, isLocalPath, localChildPath } = require('./util');
const { sshArgs } = require('./terminal');
const { readContent, encodeText, editLimit } = require('./file-content');
const { createSshPrompts, promptKind } = require('./ssh-prompt');

// SFTP version 3 over Windows OpenSSH (`ssh -s <host> sftp`). OpenSSH keeps doing host-key checks, config
// aliases, agents and authentication; prompts reach JovTerm through SSH_ASKPASS. Nothing is stored.
const type = {
  INIT: 1, VERSION: 2, OPEN: 3, CLOSE: 4, READ: 5, WRITE: 6, LSTAT: 7, FSTAT: 8, OPENDIR: 11, READDIR: 12,
  REMOVE: 13, MKDIR: 14, RMDIR: 15, REALPATH: 16, STAT: 17, RENAME: 18, READLINK: 19,
  STATUS: 101, HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105, EXTENDED: 200, EXTENDED_REPLY: 201,
};
const status = { OK: 0, EOF: 1, NO_SUCH_FILE: 2, PERMISSION_DENIED: 3, FAILURE: 4 };
const pflags = { READ: 1, WRITE: 2, CREAT: 8, TRUNC: 0x10, EXCL: 0x20 };
const attr = { SIZE: 1, UIDGID: 2, PERMISSIONS: 4, ACMODTIME: 8, EXTENDED: 0x80000000 };
const maxPacket = 512 * 1024;
const chunkSize = 32 * 1024;
const maxInFlight = 64;
const requestTimeout = 30000;
const connectTimeout = 300000;
const idleClose = 60000;
const maxConnections = 8;
const listLimit = 10000;
const copyEntryLimit = 10000;
const copyByteLimit = 1024 * 1024 * 1024;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

class Writer {
  constructor() { this.parts = []; }
  byte(value) { this.parts.push(Buffer.from([value])); return this; }
  uint32(value) { const buffer = Buffer.alloc(4); buffer.writeUInt32BE(value >>> 0); this.parts.push(buffer); return this; }
  uint64(value) { const buffer = Buffer.alloc(8); buffer.writeBigUInt64BE(BigInt(value)); this.parts.push(buffer); return this; }
  string(value) {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    return this.uint32(buffer.length).raw(buffer);
  }
  raw(buffer) { this.parts.push(buffer); return this; }
  attrs(value = {}) {
    let flags = 0;
    if (value.permissions !== undefined) flags |= attr.PERMISSIONS;
    this.uint32(flags);
    if (flags & attr.PERMISSIONS) this.uint32(value.permissions);
    return this;
  }
  packet(kind) {
    const body = Buffer.concat(this.parts);
    const header = Buffer.alloc(5);
    header.writeUInt32BE(body.length + 1);
    header[4] = kind;
    return Buffer.concat([header, body]);
  }
}

class Reader {
  constructor(buffer) { this.buffer = buffer; this.offset = 0; }
  need(count) { if (this.offset + count > this.buffer.length) throw new Error('The SFTP server sent a malformed reply.'); }
  byte() { this.need(1); return this.buffer[this.offset++]; }
  uint32() { this.need(4); const value = this.buffer.readUInt32BE(this.offset); this.offset += 4; return value; }
  uint64() { this.need(8); const value = this.buffer.readBigUInt64BE(this.offset); this.offset += 8; return Number(value); }
  bytes() { const length = this.uint32(); this.need(length); const value = this.buffer.subarray(this.offset, this.offset + length); this.offset += length; return value; }
  string() { return this.bytes().toString('utf8'); }
  attrs() {
    const flags = this.uint32();
    const value = {};
    if (flags & attr.SIZE) value.size = this.uint64();
    if (flags & attr.UIDGID) { value.uid = this.uint32(); value.gid = this.uint32(); }
    if (flags & attr.PERMISSIONS) value.permissions = this.uint32();
    if (flags & attr.ACMODTIME) { value.atime = this.uint32(); value.mtime = this.uint32(); }
    if (flags & attr.EXTENDED) {
      const count = this.uint32();
      for (let index = 0; index < count; index++) { this.bytes(); this.bytes(); }
    }
    return value;
  }
}

class SftpError extends Error {
  constructor(code, message) {
    super(message || 'The SFTP server reported an error.');
    this.sftpCode = code;
  }
}

function statusMessage(code, message) {
  if (code === status.NO_SUCH_FILE) return 'The item no longer exists on the server.';
  if (code === status.PERMISSION_DENIED) return 'The server denied permission.';
  return message ? 'The server reported: ' + message.slice(0, 200) : 'The server could not complete the operation.';
}

// A protocol client over an input and output stream. It knows nothing about ssh.
class SftpClient {
  constructor(input, output) {
    this.input = input;
    this.output = output;
    this.pending = new Map();
    this.waiting = [];
    this.nextId = 1;
    this.buffer = Buffer.alloc(0);
    this.extensions = new Map();
    this.closed = null;
    output.on('data', chunk => this.receive(chunk));
    output.on('error', () => {});
    input.on('error', () => {});
  }

  init() {
    return new Promise((resolve, reject) => {
      this.versionWaiter = { resolve, reject };
      this.input.write(new Writer().uint32(3).packet(type.INIT));
    });
  }

  receive(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length < 1 || length > maxPacket) {
        const text = this.versionWaiter && /^[\x09\x0a\x0d\x20-\x7e]{4}/.test(this.buffer.subarray(0, 4).toString('latin1'));
        return this.close(new Error(text
          ? 'The server printed text before SFTP started. Check that its shell startup files print nothing for non-interactive sessions.'
          : 'The SFTP server sent an oversized reply.'));
      }
      if (this.buffer.length < length + 4) return;
      const packet = this.buffer.subarray(4, length + 4);
      this.buffer = this.buffer.subarray(length + 4);
      try { this.dispatch(packet); } catch (error) { return this.close(error); }
    }
  }

  dispatch(packet) {
    const reader = new Reader(packet);
    const kind = reader.byte();
    if (kind === type.VERSION) {
      reader.uint32();
      while (reader.offset < packet.length) this.extensions.set(reader.string(), reader.string());
      const waiter = this.versionWaiter;
      this.versionWaiter = undefined;
      waiter?.resolve();
      return;
    }
    const id = reader.uint32();
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    clearTimeout(request.timer);
    this.drain();
    if (kind === type.STATUS) {
      const code = reader.uint32();
      let message = '';
      try { message = reader.string(); } catch {}
      if (code === status.OK) request.resolve({ kind, reader });
      else request.reject(new SftpError(code, statusMessage(code, message)));
      return;
    }
    request.resolve({ kind, reader });
  }

  // Sends a request; at most `maxInFlight` are outstanding, the rest wait in order.
  request(kind, writer) {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const send = () => {
        if (this.closed) return reject(this.closed);
        const id = this.nextId;
        this.nextId = (this.nextId + 1) >>> 0 || 1;
        const timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new Error('The SFTP server did not answer in time.'));
          this.drain();
        }, requestTimeout);
        this.pending.set(id, { resolve, reject, timer });
        const body = Buffer.concat(writer.parts);
        this.input.write(new Writer().uint32(id).raw(body).packet(kind));
      };
      if (this.pending.size < maxInFlight) send();
      else this.waiting.push(send);
    });
  }

  drain() {
    while (this.waiting.length && this.pending.size < maxInFlight) this.waiting.shift()();
  }

  close(error = new Error('The SFTP connection closed.')) {
    if (this.closed) return;
    this.closed = error;
    this.versionWaiter?.reject(error);
    this.versionWaiter = undefined;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
    for (const send of this.waiting.splice(0)) send();
    try { this.input.end(); } catch {}
  }

  async expect(kind, writer, reply) {
    const response = await this.request(kind, writer);
    if (response.kind !== reply) {
      if (reply === type.STATUS) return response;
      throw new Error('The SFTP server sent an unexpected reply.');
    }
    return response.reader;
  }

  async realpath(target) {
    const reader = await this.expect(type.REALPATH, new Writer().string(target), type.NAME);
    if (reader.uint32() < 1) throw new Error('The server returned no path.');
    return reader.string();
  }

  async stat(target, follow = true) {
    return (await this.expect(follow ? type.STAT : type.LSTAT, new Writer().string(target), type.ATTRS)).attrs();
  }

  async exists(target) {
    try {
      await this.stat(target, false);
      return true;
    } catch (error) {
      if (error.sftpCode === status.NO_SUCH_FILE) return false;
      throw error;
    }
  }

  async handle(kind, writer) {
    return (await this.expect(kind, writer, type.HANDLE)).bytes();
  }

  async closeHandle(handle) {
    try { await this.request(type.CLOSE, new Writer().string(handle)); } catch {}
  }

  // Lists a folder; returns entries without "." and "..", up to `limit`.
  async readdir(directory, limit = listLimit) {
    const handle = await this.handle(type.OPENDIR, new Writer().string(directory));
    const entries = [];
    let truncated = false;
    try {
      while (true) {
        let reader;
        try {
          reader = await this.expect(type.READDIR, new Writer().string(handle), type.NAME);
        } catch (error) {
          if (error.sftpCode === status.EOF) break;
          throw error;
        }
        const count = reader.uint32();
        for (let index = 0; index < count; index++) {
          const name = reader.string();
          reader.string();
          const attrs = reader.attrs();
          if (name === '.' || name === '..') continue;
          if (entries.length >= limit) { truncated = true; continue; }
          entries.push({ name, attrs });
        }
        if (truncated) break;
      }
    } finally {
      await this.closeHandle(handle);
    }
    return { entries, truncated };
  }

  async read(handle, buffer, position) {
    let filled = 0;
    const reads = [];
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      const length = Math.min(chunkSize, buffer.length - offset);
      reads.push(this.request(type.READ, new Writer().string(handle).uint64(position + offset).uint32(length)).then(response => {
        if (response.kind !== type.DATA) return 0;
        const data = response.reader.bytes();
        data.copy(buffer, offset, 0, Math.min(data.length, length));
        return Math.min(data.length, length);
      }, error => {
        if (error.sftpCode === status.EOF) return 0;
        throw error;
      }));
    }
    // Bytes count only up to the first short read, so a file that shrank does not leave a hole.
    const counts = await Promise.all(reads);
    for (const [index, count] of counts.entries()) {
      filled += count;
      if (count < Math.min(chunkSize, buffer.length - index * chunkSize)) break;
    }
    return filled;
  }

  // Writes `data` at `position` in the file; copies call it once per chunk with the chunk's place.
  async writeAll(handle, data, position = 0) {
    const writes = [];
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      writes.push(this.request(type.WRITE, new Writer().string(handle).uint64(position + offset).string(data.subarray(offset, offset + chunkSize))));
    }
    await Promise.all(writes);
  }

  async openFile(target, flags, attrs) {
    return this.handle(type.OPEN, new Writer().string(target).uint32(flags).attrs(attrs));
  }

  async mkdir(target) { await this.request(type.MKDIR, new Writer().string(target).attrs()); }
  async rmdir(target) { await this.request(type.RMDIR, new Writer().string(target)); }
  async remove(target) { await this.request(type.REMOVE, new Writer().string(target)); }

  // Plain SFTP rename refuses an existing destination; the OpenSSH extension replaces it atomically.
  async rename(from, to, replace = false) {
    if (replace) {
      if (!this.extensions.has('posix-rename@openssh.com')) throw new SftpError(status.FAILURE, 'The server cannot replace files atomically.');
      await this.request(type.EXTENDED, new Writer().string('posix-rename@openssh.com').string(from).string(to));
    } else await this.request(type.RENAME, new Writer().string(from).string(to));
  }
}

function isRemotePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || /[\x00]/.test(value)) return false;
  const trimmed = value.replace(/\/+$/, '') || '/';
  return path.posix.normalize(trimmed) === trimmed;
}

function checkPath(value) {
  if (!isRemotePath(value)) throw new Error('Choose an absolute path on the server.');
  return value === '/' ? value : value.replace(/\/+$/, '');
}

function childPath(directory, name) {
  if (typeof name !== 'string' || !name || name.length > 255 || name === '.' || name === '..' || /[/\x00]/.test(name)) {
    throw new Error('Enter a valid file or folder name.');
  }
  return path.posix.join(checkPath(directory), name);
}

function kindOf(attrs) {
  const format = (attrs.permissions ?? 0) & S_IFMT;
  return { directory: format === S_IFDIR, file: format === S_IFREG, link: format === S_IFLNK };
}

function revision(attrs) {
  return [attrs.size ?? '', attrs.mtime ?? '', attrs.permissions ?? ''].join(':');
}

function contextKey(profile) {
  return (profile.user || '') + '@' + profile.host + ':' + (profile.port || 22);
}

function compareEntries(a, b) {
  return Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

// `launch(args, env)` starts ssh; tests and verification pass a double that speaks SFTP itself.
// `prompts` is the window's shared prompt broker (ssh-prompt.js); without one the service makes its own.
// `grants` limits the local side of uploads and downloads to folders the user chose; `trash` recycles a moved
// local item.
function registerSftp({ handle, send, confirm, askpass, launch, prompts = createSshPrompts({ handle, send }), grants, trash }) {
  const connections = new Map();
  const leases = new Map();
  const copies = new Map();
  const start = launch || ((args, env) => spawn(sshProgram(), args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }));

  function state(connection, value, message = '') {
    connection.state = value;
    send('ssh:state', connection.key, value, message);
  }

  async function prompt(connection, text) {
    if (connection.closed) return null;
    state(connection, 'prompt');
    try {
      return await prompts.ask(connection, text);
    } finally {
      if (!connection.closed && connection.state === 'prompt') state(connection, 'connecting');
    }
  }

  async function open(profile) {
    const args = [
      '-T', '-o', 'RequestTTY=no', '-o', 'ForwardX11=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-o', 'PermitLocalCommand=no', '-o', 'ServerAliveInterval=30', '-o', 'ConnectTimeout=20', '-s',
      ...sshArgs(profile), 'sftp',
    ];
    const key = contextKey(profile);
    const connection = { ask: text => prompt(connection, text), key, name: String(profile.name || profile.host).slice(0, 120), leases: new Set(), state: 'connecting', stderr: '', closed: false, queue: Promise.resolve(), queued: 0 };
    connections.set(key, connection);
    connection.ready = (async () => {
      state(connection, 'connecting');
      const { env, release } = await askpass.environment(connection);
      connection.releaseAskpass = release;
      const child = start(args, env);
      connection.child = child;
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', text => { connection.stderr = (connection.stderr + text).slice(-8192); });
      const client = new SftpClient(child.stdin, child.stdout);
      connection.client = client;
      const exited = new Promise(resolve => {
        child.once('error', error => resolve(error));
        child.once('close', () => resolve(null));
      });
      exited.then(error => {
        const reason = failure(connection, error);
        client.close(new Error(reason));
        drop(connection, reason);
      });
      let timer;
      try {
        await Promise.race([
          client.init(),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The connection timed out.')), connectTimeout); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      connection.home = await client.realpath('.');
      state(connection, 'ready');
      return connection;
    })();
    connection.ready.catch(error => drop(connection, error.message));
    return connection;
  }

  // Turns ssh's last error lines into a message; OpenSSH's own words are clearer than a code.
  function failure(connection, error) {
    if (error) return 'OpenSSH could not start: ' + error.message;
    const lines = connection.stderr.split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^Warning: Permanently added/.test(line));
    return lines.slice(-3).join(' ') || 'The SSH connection closed.';
  }

  function drop(connection, message) {
    if (connection.closed) return;
    connection.closed = true;
    clearTimeout(connection.idle);
    prompts.cancel(connection);
    connection.releaseAskpass?.();
    connection.client?.close(new Error(message || 'The SSH connection closed.'));
    try { connection.child?.kill(); } catch {}
    if (connections.get(connection.key) === connection) connections.delete(connection.key);
    for (const lease of connection.leases) leases.delete(lease);
    state(connection, connection.state === 'ready' || connection.state === 'closing' ? 'closed' : 'failed', String(message || '').slice(0, 600));
  }

  function release(lease) {
    if (copies.get(lease)) copies.get(lease).cancelled = true;
    const connection = leases.get(lease);
    if (!connection) return;
    leases.delete(lease);
    connection.leases.delete(lease);
    if (!connection.leases.size) {
      clearTimeout(connection.idle);
      connection.idle = setTimeout(() => {
        if (!connection.leases.size) {
          connection.state = 'closing';
          drop(connection, 'Closed after the last block released it.');
        }
      }, idleClose);
    }
  }

  async function connect(lease, profile) {
    if (!isId(lease) || !profile || typeof profile !== 'object') throw new Error('Invalid connection request.');
    const clean = { name: profile.name, host: profile.host, user: profile.user || '', port: profile.port || null };
    sshArgs(clean);
    const key = contextKey(clean);
    if (leases.get(lease)?.key !== key) release(lease);
    let connection = connections.get(key);
    if (!connection) {
      if (connections.size >= maxConnections) throw new Error('Close blocks on other hosts first; at most ' + maxConnections + ' SSH file connections stay open.');
      connection = await open(clean);
    }
    connection.leases.add(lease);
    leases.set(lease, connection);
    clearTimeout(connection.idle);
    await connection.ready;
    return { key, home: connection.home };
  }

  async function client(lease) {
    if (!isId(lease)) throw new Error('Invalid connection request.');
    const connection = leases.get(lease);
    if (!connection || connection.closed) throw new Error('Not connected. Choose Connect to open the SSH connection again.');
    await connection.ready;
    return connection;
  }

  // Mutations run one at a time per connection, at most 32 waiting, like local file operations.
  function mutate(action) {
    return async (lease, ...args) => {
      const connection = await client(lease);
      if (connection.queued >= 32) throw new Error('File operations are busy. Try again shortly.');
      connection.queued++;
      const result = connection.queue.then(() => action(connection.client, ...args)).finally(() => { connection.queued--; });
      connection.queue = result.catch(() => {});
      return result;
    };
  }

  async function list(sftp, directory) {
    const target = checkPath(directory);
    const { entries, truncated } = await sftp.readdir(target);
    const items = entries.map(({ name, attrs }) => {
      const kind = kindOf(attrs);
      if (!kind.directory && !kind.file && !kind.link) return null;
      return {
        name, directory: kind.directory, link: kind.link,
        size: kind.directory ? null : attrs.size ?? null,
        mtime: attrs.mtime !== undefined ? attrs.mtime * 1000 : null,
        mode: attrs.permissions ?? null,
        hidden: name.startsWith('.'),
      };
    }).filter(Boolean).sort(compareEntries);
    const parent = target === '/' ? null : path.posix.dirname(target);
    const parentInfo = parent ? await sftp.stat(parent).catch(() => null) : null;
    return {
      directory: target, root: '/', parent,
      parentMtime: parentInfo?.mtime !== undefined ? parentInfo.mtime * 1000 : null,
      parentMode: parentInfo?.permissions ?? null,
      entries: items, truncated,
    };
  }

  async function readRemote(sftp, filename, tail) {
    const target = checkPath(filename);
    const attrs = await sftp.stat(target);
    if (!kindOf(attrs).file) throw new Error('Choose a regular file.');
    const handleId = await sftp.openFile(target, pflags.READ);
    try {
      const base = { name: path.posix.basename(target), path: target, size: attrs.size ?? 0, mtime: (attrs.mtime ?? 0) * 1000, revision: revision(attrs) };
      return await readContent(base, (buffer, position) => sftp.read(handleId, buffer, position), tail === true, path.posix.extname);
    } finally {
      await sftp.closeHandle(handleId);
    }
  }

  async function writeRemote(sftp, filename, text, expected, encoding) {
    const content = encodeText(text, expected, encoding);
    const target = checkPath(filename);
    const before = await sftp.stat(target, false);
    if (!kindOf(before).file || (before.size ?? 0) > editLimit) throw new Error('Choose a regular file up to 1 MiB.');
    if (revision(before) !== expected) throw new Error('The file changed on the server. Copy your edits before reloading.');
    const permissions = (before.permissions ?? 0o644) & 0o7777;
    if (sftp.extensions.has('posix-rename@openssh.com')) {
      const temporary = path.posix.join(path.posix.dirname(target), '.jovterm-' + randomUUID() + '.tmp');
      let written = false;
      try {
        const handleId = await sftp.openFile(temporary, pflags.WRITE | pflags.CREAT | pflags.EXCL, { permissions });
        written = true;
        try { await sftp.writeAll(handleId, content); } finally { await sftp.closeHandle(handleId); }
        if (revision(await sftp.stat(target, false)) !== expected) throw new Error('The file changed on the server. Copy your edits before reloading.');
        await sftp.rename(temporary, target, true);
        written = false;
      } finally {
        if (written) await sftp.remove(temporary).catch(() => {});
      }
    } else {
      // Without an atomic replace, the file is rewritten in place after the revision check.
      const handleId = await sftp.openFile(target, pflags.WRITE | pflags.TRUNC);
      try { await sftp.writeAll(handleId, content); } finally { await sftp.closeHandle(handleId); }
    }
    const after = await sftp.stat(target);
    return { size: after.size ?? content.length, mtime: (after.mtime ?? 0) * 1000, revision: revision(after) };
  }

  async function ensureVacant(sftp, target) {
    if (await sftp.exists(target)) throw new Error('An item with that name already exists.');
  }

  async function copyTree(sftp, source, target, budget) {
    const attrs = await sftp.stat(source, false);
    const kind = kindOf(attrs);
    if (kind.link) return;
    if (++budget.entries > copyEntryLimit) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
    if (kind.directory) {
      await sftp.mkdir(target);
      budget.created.push(target);
      const { entries, truncated } = await sftp.readdir(source, copyEntryLimit);
      if (truncated) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
      for (const entry of entries) await copyTree(sftp, path.posix.join(source, entry.name), path.posix.join(target, entry.name), budget);
      return;
    }
    if (!kind.file) return;
    budget.bytes += attrs.size ?? 0;
    if (budget.bytes > copyByteLimit) throw new Error('Copies are limited to 1 GiB.');
    const input = await sftp.openFile(source, pflags.READ);
    try {
      const output = await sftp.openFile(target, pflags.WRITE | pflags.CREAT | pflags.EXCL, { permissions: (attrs.permissions ?? 0o644) & 0o7777 });
      budget.created.push(target);
      try {
        const buffer = Buffer.alloc(1024 * 1024);
        for (let position = 0; ;) {
          const count = await sftp.read(input, buffer, position);
          if (!count) break;
          await sftp.writeAll(output, buffer.subarray(0, count), position);
          position += count;
          if (count < buffer.length) break;
        }
      } finally {
        await sftp.closeHandle(output);
      }
    } finally {
      await sftp.closeHandle(input);
    }
  }

  async function removeTree(sftp, target, budget = { entries: 0 }) {
    const attrs = await sftp.stat(target, false);
    if (++budget.entries > copyEntryLimit) throw new Error('Deleting is limited to ' + copyEntryLimit + ' items at once.');
    if (kindOf(attrs).directory) {
      const { entries, truncated } = await sftp.readdir(target, copyEntryLimit);
      if (truncated) throw new Error('Deleting is limited to ' + copyEntryLimit + ' items at once.');
      for (const entry of entries) await removeTree(sftp, path.posix.join(target, entry.name), budget);
      await sftp.rmdir(target);
    } else await sftp.remove(target);
  }

  function movable(filename) {
    const target = checkPath(filename);
    if (target === '/') throw new Error('Choose an item inside a folder.');
    return target;
  }

  // Copies between this PC and the server. Links are skipped on both sides, like the copies above; the same
  // item and byte limits apply, and a failed or cancelled copy removes what it created, newest first.
  function checkCancel(budget) {
    if (budget.cancelled) throw new Error('The copy was cancelled.');
  }

  function spend(budget, bytes = 0) {
    checkCancel(budget);
    if (++budget.entries > copyEntryLimit) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
    budget.bytes += bytes;
    if (budget.bytes > copyByteLimit) throw new Error('Copies are limited to 1 GiB.');
  }

  async function uploadTree(sftp, source, target, budget) {
    const info = await fs.lstat(source);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) {
      spend(budget);
      await sftp.mkdir(target);
      budget.created.push(target);
      const names = await fs.readdir(source);
      if (names.length > copyEntryLimit) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
      for (const name of names) await uploadTree(sftp, path.join(source, name), childPath(target, name), budget);
      return;
    }
    if (!info.isFile()) return;
    spend(budget, info.size);
    const input = await fs.open(source, 'r');
    try {
      const output = await sftp.openFile(target, pflags.WRITE | pflags.CREAT | pflags.EXCL, { permissions: budget.permissions ?? 0o644 });
      budget.created.push(target);
      try {
        const buffer = Buffer.alloc(1024 * 1024);
        for (let position = 0; ;) {
          checkCancel(budget);
          const { bytesRead } = await input.read(buffer, 0, buffer.length, position);
          if (!bytesRead) break;
          await sftp.writeAll(output, buffer.subarray(0, bytesRead), position);
          position += bytesRead;
        }
      } finally {
        await sftp.closeHandle(output);
      }
    } finally {
      await input.close();
    }
  }

  async function downloadTree(sftp, source, target, budget) {
    const attrs = await sftp.stat(source, false);
    const kind = kindOf(attrs);
    if (kind.link) return;
    if (kind.directory) {
      spend(budget);
      await fs.mkdir(target);
      budget.created.push(target);
      const { entries, truncated } = await sftp.readdir(source, copyEntryLimit);
      if (truncated) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
      for (const entry of entries) await downloadTree(sftp, path.posix.join(source, entry.name), localChildPath(target, entry.name), budget);
      return;
    }
    if (!kind.file) return;
    spend(budget, attrs.size ?? 0);
    const input = await sftp.openFile(source, pflags.READ);
    try {
      const output = await fs.open(target, 'wx');
      budget.created.push(target);
      try {
        const buffer = Buffer.alloc(1024 * 1024);
        for (let position = 0; ;) {
          checkCancel(budget);
          const count = await sftp.read(input, buffer, position);
          if (!count) break;
          await output.write(buffer, 0, count, position);
          position += count;
          if (count < buffer.length) break;
        }
      } finally {
        await output.close();
      }
    } finally {
      await sftp.closeHandle(input);
    }
  }

  // Streams an item from one server to another through this PC, one 1 MiB chunk at a time.
  async function relayTree(from, to, source, target, budget) {
    const attrs = await from.stat(source, false);
    const kind = kindOf(attrs);
    if (kind.link) return;
    if (kind.directory) {
      spend(budget);
      await to.mkdir(target);
      budget.created.push(target);
      const { entries, truncated } = await from.readdir(source, copyEntryLimit);
      if (truncated) throw new Error('Copies are limited to ' + copyEntryLimit + ' items.');
      for (const entry of entries) await relayTree(from, to, path.posix.join(source, entry.name), childPath(target, entry.name), budget);
      return;
    }
    if (!kind.file) return;
    spend(budget, attrs.size ?? 0);
    const input = await from.openFile(source, pflags.READ);
    try {
      const output = await to.openFile(target, pflags.WRITE | pflags.CREAT | pflags.EXCL, { permissions: budget.permissions ?? ((attrs.permissions ?? 0o644) & 0o7777) });
      budget.created.push(target);
      try {
        const buffer = Buffer.alloc(1024 * 1024);
        for (let position = 0; ;) {
          checkCancel(budget);
          const count = await from.read(input, buffer, position);
          if (!count) break;
          await to.writeAll(output, buffer.subarray(0, count), position);
          position += count;
          if (count < buffer.length) break;
        }
      } finally {
        await to.closeHandle(output);
      }
    } finally {
      await from.closeHandle(input);
    }
  }

  async function localStat(target) {
    try {
      return await fs.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  // An item of the same name at the destination: a file may be replaced by a file after a native question,
  // and null means Skip. Folders and links are refused, never merged or followed.
  async function mayReplace(existing, source, name) {
    if (!existing) return false;
    if (!existing.file || !source.file) throw new Error('An item with that name already exists.');
    return await confirm('replace-file', name) ? true : null;
  }

  const temporaryName = () => '.jovterm-' + randomUUID() + '.tmp';

  // Runs `copy(target)` for a server destination. A replacement is written beside the old file with its
  // permissions and takes its place only when complete. Returns null when the user skips it.
  async function placeRemote(sftp, target, source, budget, copy) {
    const existing = await sftp.exists(target) ? await sftp.stat(target, false) : null;
    const replace = await mayReplace(existing && kindOf(existing), source, path.posix.basename(target));
    if (replace === null) return null;
    const written = replace ? path.posix.join(path.posix.dirname(target), temporaryName()) : target;
    if (replace) budget.permissions = (existing.permissions ?? 0o644) & 0o7777;
    try {
      await copy(written);
      checkCancel(budget);
      if (replace) await replaceRemote(sftp, written, target);
    } catch (error) {
      await rollback(budget.created, item => sftp.remove(item).catch(() => sftp.rmdir(item)));
      throw error;
    }
    return target;
  }

  // Without the OpenSSH extension the old file steps aside first and comes back if the new one cannot take its place.
  async function replaceRemote(sftp, written, target) {
    if (sftp.extensions.has('posix-rename@openssh.com')) return sftp.rename(written, target, true);
    const aside = path.posix.join(path.posix.dirname(target), temporaryName());
    await sftp.rename(target, aside);
    try {
      await sftp.rename(written, target);
    } catch (error) {
      await sftp.rename(aside, target).catch(() => { throw new Error('The file could not be replaced. Its old version is ' + aside + '.'); });
      throw error;
    }
    await sftp.remove(aside).catch(() => {});
  }

  async function placeLocal(target, source, budget, copy) {
    const existing = await localStat(target);
    const replace = await mayReplace(existing && { file: existing.isFile() }, source, path.basename(target));
    if (replace === null) return null;
    const written = replace ? path.join(path.dirname(target), temporaryName()) : target;
    try {
      await copy(written);
      checkCancel(budget);
      if (replace) await fs.rename(written, target);
    } catch (error) {
      await rollback(budget.created, item => fs.unlink(item).catch(() => fs.rmdir(item)));
      throw error;
    }
    return target;
  }

  // A local item or folder the user granted, reached without links, as File Explorer requires.
  async function localTarget(filename) {
    if (!grants || !isLocalPath(filename)) throw new Error('Choose a local path.');
    const original = path.resolve(filename);
    const real = await grants.check(original);
    if (original.toLowerCase() !== real.toLowerCase()) throw new Error('Operations through links are unavailable.');
    return real;
  }

  async function localMovable(filename) {
    const real = await localTarget(filename);
    if (!grants.rootFor(path.dirname(real)) || grants.roots.some(root => root.toLowerCase() === real.toLowerCase())) {
      throw new Error('Choose an item inside the granted folder.');
    }
    return real;
  }

  // Runs one copy between this PC and the server. sftp:cancel, or releasing the lease, stops it.
  function crossCopy(action) {
    return async (lease, ...args) => {
      if (copies.has(lease)) throw new Error('A copy is already running in this block.');
      // Registered before connecting, so Cancel works from the moment the copy is asked for.
      const budget = { entries: 0, bytes: 0, created: [], cancelled: false };
      if (isId(lease)) copies.set(lease, budget);
      try {
        const connection = await client(lease);
        if (connection.queued >= 32) throw new Error('File operations are busy. Try again shortly.');
        connection.queued++;
        const result = connection.queue.then(() => {
          checkCancel(budget);
          return action(connection.client, budget, ...args);
        }).finally(() => { connection.queued--; });
        connection.queue = result.catch(() => {});
        return await result;
      } finally {
        if (copies.get(lease) === budget) copies.delete(lease);
      }
    };
  }

  async function rollback(created, remove) {
    for (const item of created.reverse()) await remove(item).catch(() => {});
  }

  handle('sftp:connect', connect);
  handle('sftp:release', lease => { if (isId(lease)) release(lease); });
  handle('sftp:list', async (lease, directory) => list((await client(lease)).client, directory));
  handle('sftp:read', async (lease, filename, tail) => readRemote((await client(lease)).client, filename, tail));
  handle('sftp:write', mutate(writeRemote));
  handle('sftp:create', mutate(async (sftp, directory, name, folder) => {
    const target = childPath(directory, name);
    await ensureVacant(sftp, target);
    if (folder === true) await sftp.mkdir(target);
    else await sftp.closeHandle(await sftp.openFile(target, pflags.WRITE | pflags.CREAT | pflags.EXCL, { permissions: 0o644 }));
    return target;
  }));
  handle('sftp:rename', mutate(async (sftp, filename, name) => {
    const source = movable(filename);
    const target = childPath(path.posix.dirname(source), name);
    await ensureVacant(sftp, target);
    await sftp.rename(source, target);
    return target;
  }));
  handle('sftp:transfer', mutate(async (sftp, filename, directory, move) => {
    const source = movable(filename);
    const target = childPath(directory, path.posix.basename(source));
    if (target === source || target.startsWith(source + '/')) throw new Error('Choose a destination outside the source.');
    if (move === true) {
      if (!await confirm('remote-move', path.posix.basename(source))) return null;
      await ensureVacant(sftp, target);
      await sftp.rename(source, target);
      return target;
    }
    await ensureVacant(sftp, target);
    const budget = { entries: 0, bytes: 0, created: [] };
    try {
      await copyTree(sftp, source, target, budget);
    } catch (error) {
      // Removes what this copy created, newest first, so a failed copy leaves nothing half done.
      for (const item of budget.created.reverse()) {
        await sftp.remove(item).catch(() => sftp.rmdir(item).catch(() => {}));
      }
      throw error;
    }
    return target;
  }));
  handle('sftp:upload', crossCopy(async (sftp, budget, filename, directory, move) => {
    const source = move === true ? await localMovable(filename) : await localTarget(filename);
    const target = childPath(directory, path.basename(source));
    if (move === true && !await confirm('upload-move', path.basename(source))) return null;
    const kind = { file: (await fs.lstat(source)).isFile() };
    if (!await placeRemote(sftp, target, kind, budget, written => uploadTree(sftp, source, written, budget))) return null;
    if (move === true) {
      try { await trash(source); } catch (error) { throw new Error('Copied to the server, but ' + path.basename(source) + ' could not be recycled: ' + error.message); }
    }
    return target;
  }));
  // A file or folder dropped from the system's file manager. The preload reads its path from the dropped File
  // itself, so the drop is the user's choice of that one item: it is copied, never moved, and grants nothing.
  handle('sftp:upload-dropped', crossCopy(async (sftp, budget, filename, directory) => {
    if (!isLocalPath(filename)) throw new Error('This item has no path on this computer.');
    const source = path.resolve(filename);
    const info = await fs.lstat(source);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error('Only files and folders can be uploaded, not links.');
    const target = childPath(directory, path.basename(source));
    return placeRemote(sftp, target, { file: info.isFile() }, budget, written => uploadTree(sftp, source, written, budget));
  }));
  handle('sftp:download', crossCopy(async (sftp, budget, filename, directory, move) => {
    const source = movable(filename);
    const target = localChildPath(await localTarget(directory), path.posix.basename(source));
    if (move === true && !await confirm('download-move', path.posix.basename(source))) return null;
    const kind = kindOf(await sftp.stat(source, false));
    if (!await placeLocal(target, kind, budget, written => downloadTree(sftp, source, written, budget))) return null;
    if (move === true) {
      try { await removeTree(sftp, source); } catch (error) { throw new Error('Copied to this PC, but ' + path.posix.basename(source) + ' could not be removed from the server: ' + error.message); }
    }
    return target;
  }));
  // Copies from the server of `sourceLease` to the server of `lease`. The copy is registered under both
  // leases, so sftp:cancel on the destination block, or releasing either lease, stops it. It waits for the
  // file operations already queued on both connections and holds both queues while it runs.
  handle('sftp:relay', async (lease, sourceLease, filename, directory, move) => {
    if (!isId(lease) || !isId(sourceLease) || lease === sourceLease) throw new Error('Invalid copy request.');
    if (copies.has(lease) || copies.has(sourceLease)) throw new Error('A copy is already running in this block.');
    const budget = { entries: 0, bytes: 0, created: [], cancelled: false };
    copies.set(lease, budget);
    copies.set(sourceLease, budget);
    try {
      const [from, to] = await Promise.all([client(sourceLease), client(lease)]);
      if (from === to) throw new Error('Both blocks are on the same server; paste there instead.');
      if (from.queued >= 32 || to.queued >= 32) throw new Error('File operations are busy. Try again shortly.');
      const source = movable(filename);
      const name = path.posix.basename(source);
      const target = childPath(directory, name);
      from.queued++;
      to.queued++;
      const result = Promise.all([from.queue, to.queue]).then(async () => {
        checkCancel(budget);
        if (move === true && !await confirm('relay-move', name)) return null;
        const kind = kindOf(await from.client.stat(source, false));
        if (!await placeRemote(to.client, target, kind, budget, written => relayTree(from.client, to.client, source, written, budget))) return null;
        if (move === true) {
          try { await removeTree(from.client, source); } catch (error) { throw new Error('Copied to ' + to.name + ', but ' + name + ' could not be removed from ' + from.name + ': ' + error.message); }
        }
        return target;
      }).finally(() => { from.queued--; to.queued--; });
      from.queue = to.queue = result.catch(() => {});
      return await result;
    } finally {
      for (const key of [lease, sourceLease]) if (copies.get(key) === budget) copies.delete(key);
    }
  });
  handle('sftp:cancel', lease => {
    const budget = isId(lease) ? copies.get(lease) : undefined;
    if (budget) budget.cancelled = true;
    return Boolean(budget);
  });
  handle('sftp:delete', mutate(async (sftp, filename) => {
    const target = movable(filename);
    if (!await confirm('remote-delete', path.posix.basename(target))) return false;
    await removeTree(sftp, target);
    return true;
  }));
  return {
    prompt,
    stopAll() {
      for (const connection of [...connections.values()]) drop(connection, 'The window closed.');
      leases.clear();
    },
    stats: () => ({ connections: connections.size, leases: leases.size, prompts: prompts.size() }),
  };
}

module.exports = registerSftp;
Object.assign(module.exports, { SftpClient, Writer, Reader, type, status, isRemotePath, childPath, promptKind, contextKey, revision });
