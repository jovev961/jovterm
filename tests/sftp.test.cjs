'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { randomUUID } = require('node:crypto');
const registerSftp = require('../src/main/sftp');
const { isRemotePath, childPath, promptKind, contextKey, SftpClient } = registerSftp;
const { splitCommandLine } = require('../src/main/askpass-helper');
const { serve } = require('../scripts/fake-sftp-server.cjs');
const { confirmation } = require('../src/main/confirm');

test('remote paths and names are validated', () => {
  for (const value of ['/', '/home/user', '/a b/c.txt', '/home/user/']) assert.ok(isRemotePath(value), value);
  for (const value of ['', 'home', '/a/../b', '/a/./b', '//a', '/a\x00b', 'C:\\x', 42, '/' + 'a'.repeat(4100)]) assert.ok(!isRemotePath(value), String(value));
  assert.equal(childPath('/home/user', 'a.txt'), '/home/user/a.txt');
  assert.equal(childPath('/', 'etc'), '/etc');
  for (const name of ['', '.', '..', 'a/b', 'a\x00', 'x'.repeat(256)]) assert.throws(() => childPath('/home', name), /valid file/);
  assert.throws(() => childPath('relative', 'a'), /absolute path/);
});

test('askpass prompts are classified and command lines split like Windows', () => {
  assert.equal(promptKind('Are you sure you want to continue connecting (yes/no/[fingerprint])? '), 'confirm');
  assert.equal(promptKind("tester@host's password: "), 'secret');
  assert.equal(promptKind("Enter passphrase for key 'C:\\Users\\a/.ssh/id_ed25519': "), 'secret');
  assert.equal(contextKey({ host: 'h', user: '', port: null }), '@h:22');
  assert.deepEqual(splitCommandLine('C:\\app\\JovTerm.exe "Are you sure (yes/no)? \\"q\\" & x\\\\"'), ['C:\\app\\JovTerm.exe', 'Are you sure (yes/no)? "q" & x\\']);
  assert.deepEqual(splitCommandLine('"C:\\Program Files\\JovTerm\\JovTerm.exe" "user@h\'s password: "'), ['C:\\Program Files\\JovTerm\\JovTerm.exe', "user@h's password: "]);
  assert.deepEqual(splitCommandLine('a.exe b\\c "d e" f'), ['a.exe', 'b\\c', 'd e', 'f']);
  assert.match(confirmation('remote-delete', 'notes.txt').message, /Permanently delete notes\.txt/);
});

function fakeChild(root, options) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const server = serve(child.stdin, child.stdout, root, options);
  child.kill = () => { server.close(); child.stdout.end(); setImmediate(() => child.emit('close', null)); };
  return child;
}

async function service(options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-test-')));
  await fs.mkdir(path.join(root, 'home', 'user', 'docs'), { recursive: true });
  await fs.writeFile(path.join(root, 'home', 'user', 'notes.txt'), 'one\ntwo\n');
  await fs.writeFile(path.join(root, 'home', 'user', 'docs', 'inner.md'), '# inner\n');
  const handlers = {};
  const sent = [];
  const launched = [];
  const asked = [];
  const trashed = [];
  const local = path.join(root, 'pc');
  await fs.mkdir(local);
  // Only the pc folder is granted, as if chosen with Browse.
  const grants = {
    roots: [local],
    rootFor: target => { const relative = path.relative(local, path.resolve(target)); return !relative.startsWith('..') && !path.isAbsolute(relative) ? local : undefined; },
    async check(target) { const real = await fs.realpath(target); if (!grants.rootFor(real)) throw new Error('JovTerm does not have access to this location.'); return real; },
  };
  const sftp = registerSftp({
    grants, trash: async filename => { trashed.push(filename); await fs.rm(filename, { recursive: true }); },
    handle: (name, action) => { handlers[name] = action; },
    send: (...args) => sent.push(args),
    confirm: async (...args) => { asked.push(args); return options.answer ?? true; },
    askpass: { environment: async () => ({ env: {}, release: () => {} }) },
    launch: (args, env) => { launched.push(args); return options.launch ? options.launch(args, env) : fakeChild(root, options); },
  });
  const lease = randomUUID();
  const call = (name, ...args) => handlers[name](lease, ...args);
  return { root, local, trashed, handlers, sent, launched, asked, sftp, lease, call };
}

test('connects through ssh with a fixed argument array and lists the home folder', async () => {
  const { root, launched, sent, sftp, call } = await service();
  try {
    const result = await call('sftp:connect', { name: 'Box', host: 'box.example', user: 'tester', port: 2222 });
    assert.deepEqual(result, { key: 'tester@box.example:2222', home: '/home/user' });
    const args = launched[0];
    assert.deepEqual(args.slice(-7), ['-p', '2222', '-l', 'tester', '--', 'box.example', 'sftp']);
    assert.ok(args.includes('-s') && args.includes('ForwardAgent=no') && args.includes('ClearAllForwardings=yes'));
    assert.ok(sent.some(([channel, , value]) => channel === 'ssh:state' && value === 'ready'));
    const listing = await call('sftp:list', '/home/user');
    assert.equal(listing.directory, '/home/user');
    assert.equal(listing.parent, '/home');
    assert.deepEqual(listing.entries.map(entry => [entry.name, entry.directory]), [['docs', true], ['notes.txt', false]]);
    await assert.rejects(call('sftp:list', '/home/../etc'), /absolute path/);
    await assert.rejects(call('sftp:connect', { host: '-oProxyCommand=calc' }), /./);
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reads, saves with a revision check and refuses a stale save', async () => {
  const { root, sftp, call } = await service();
  try {
    await call('sftp:connect', { host: 'box', user: '', port: null });
    const file = await call('sftp:read', '/home/user/notes.txt');
    assert.equal(file.text, 'one\ntwo\n');
    assert.equal(file.editable, true);
    const saved = await call('sftp:write', '/home/user/notes.txt', 'one\ntwo\nthree\n', file.revision, 'utf8');
    assert.equal(await fs.readFile(path.join(root, 'home', 'user', 'notes.txt'), 'utf8'), 'one\ntwo\nthree\n');
    assert.notEqual(saved.revision, file.revision);
    await assert.rejects(call('sftp:write', '/home/user/notes.txt', 'stale', file.revision, 'utf8'), /changed on the server/);
    assert.deepEqual((await fs.readdir(path.join(root, 'home', 'user'))).sort(), ['docs', 'notes.txt']);
    const big = Buffer.alloc(300 * 1024, 97);
    await fs.writeFile(path.join(root, 'home', 'user', 'big.log'), big);
    const tail = await call('sftp:read', '/home/user/big.log', true);
    assert.equal(tail.truncated, true);
    assert.equal(tail.editable, false);
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('creates, renames, copies, moves and deletes with confirmation', async () => {
  const { root, sftp, call, asked } = await service();
  const at = (...parts) => path.join(root, 'home', 'user', ...parts);
  try {
    await call('sftp:connect', { host: 'box', user: '', port: null });
    assert.equal(await call('sftp:create', '/home/user', 'new', true), '/home/user/new');
    assert.equal(await call('sftp:create', '/home/user', 'a.txt', false), '/home/user/a.txt');
    await assert.rejects(call('sftp:create', '/home/user', 'a.txt', false), /already exists/);
    assert.equal(await call('sftp:rename', '/home/user/a.txt', 'b.txt'), '/home/user/b.txt');
    assert.equal(await call('sftp:transfer', '/home/user/docs', '/home/user/new', false), '/home/user/new/docs');
    assert.equal(await fs.readFile(at('new', 'docs', 'inner.md'), 'utf8'), '# inner\n');
    await assert.rejects(call('sftp:transfer', '/home/user/docs', '/home/user/docs', false), /outside the source/);
    assert.equal(await call('sftp:transfer', '/home/user/b.txt', '/home/user/new', true), '/home/user/new/b.txt');
    assert.equal(await call('sftp:delete', '/home/user/new'), true);
    assert.deepEqual(asked.map(([kind]) => kind), ['remote-move', 'remote-delete']);
    assert.deepEqual((await fs.readdir(at())).sort(), ['docs', 'notes.txt']);
    await assert.rejects(call('sftp:delete', '/'), /inside a folder/);
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a refused connection reports ssh stderr and frees the lease', async () => {
  const { root, sftp, call, sent } = await service({
    launch: () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      setImmediate(() => {
        child.stderr.write('ssh: connect to host box port 22: Connection refused\r\n');
        child.stderr.end();
        child.stdout.end();
        setImmediate(() => child.emit('close', 255));
      });
      return child;
    },
  });
  try {
    await assert.rejects(call('sftp:connect', { host: 'box', user: '', port: null }), /Connection refused/);
    assert.ok(sent.some(([channel, , value, message]) => channel === 'ssh:state' && value === 'failed' && /Connection refused/.test(message)));
    await assert.rejects(call('sftp:list', '/'), /Not connected/);
    assert.deepEqual(sftp.stats(), { connections: 0, leases: 0, prompts: 0 });
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the client rejects pending requests when the stream closes and reports text before SFTP', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const client = new SftpClient(input, output);
  const ready = client.init();
  output.write('Welcome to my server\n');
  await assert.rejects(ready, /printed text before SFTP/);
  await assert.rejects(client.realpath('.'), /printed text/);
});

for (const posixRename of [true, false]) {
  test('an existing file is replaced or skipped after a question' + (posixRename ? '' : ', also without posix-rename'), async () => {
    const options = { posixRename };
    const { root, local, sftp, call, asked, handlers, lease } = await service(options);
    const remote = (...parts) => path.join(root, 'home', 'user', ...parts);
    const here = path.join(local, 'notes.txt');
    try {
      await call('sftp:connect', { host: 'box', user: '', port: null });
      await fs.writeFile(here, 'from the pc\n');
      options.answer = false;
      assert.equal(await call('sftp:upload', here, '/home/user', false), null);
      assert.equal(await call('sftp:download', '/home/user/notes.txt', local, false), null);
      assert.equal(await fs.readFile(remote('notes.txt'), 'utf8'), 'one\ntwo\n');
      assert.equal(await fs.readFile(here, 'utf8'), 'from the pc\n');
      options.answer = true;
      assert.equal(await call('sftp:upload', here, '/home/user', false), '/home/user/notes.txt');
      assert.equal(await fs.readFile(remote('notes.txt'), 'utf8'), 'from the pc\n');
      await fs.writeFile(remote('notes.txt'), 'newer\n');
      assert.equal(await call('sftp:download', '/home/user/notes.txt', local, false), here);
      assert.equal(await fs.readFile(here, 'utf8'), 'newer\n');
      assert.deepEqual([...new Set(asked.map(([kind]) => kind))], ['replace-file']);
      // A replacement stopped partway keeps the old file and leaves no temporary one.
      await fs.writeFile(here, Buffer.alloc(8 * 1024 * 1024, 1));
      const copy = call('sftp:upload', here, '/home/user', false);
      while (!(await fs.readdir(remote())).some(name => name.startsWith('.jovterm-'))) await new Promise(setImmediate);
      assert.equal(await handlers['sftp:cancel'](lease), true);
      await assert.rejects(copy, /cancelled/);
      assert.equal(await fs.readFile(remote('notes.txt'), 'utf8'), 'newer\n');
      assert.deepEqual((await fs.readdir(remote())).sort(), ['docs', 'notes.txt']);
      assert.deepEqual(await fs.readdir(local), ['notes.txt']);
      // A folder is never replaced by a file, or merged.
      await fs.writeFile(path.join(local, 'docs'), 'a file\n');
      const questions = asked.length;
      await assert.rejects(call('sftp:upload', path.join(local, 'docs'), '/home/user', false), /already exists/);
      await assert.rejects(call('sftp:download', '/home/user/docs', local, false), /already exists/);
      assert.equal(asked.length, questions);
    } finally {
      sftp.stopAll();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
}

test('an item dropped from the file manager uploads without a grant, and links are refused', async () => {
  const { root, sftp, call } = await service();
  const outside = path.join(root, 'elsewhere');
  try {
    await call('sftp:connect', { host: 'box', user: '', port: null });
    await fs.mkdir(path.join(outside, 'photos'), { recursive: true });
    await fs.writeFile(path.join(outside, 'photos', 'a.txt'), 'a');
    assert.equal(await call('sftp:upload-dropped', path.join(outside, 'photos'), '/home/user'), '/home/user/photos');
    assert.equal(await fs.readFile(path.join(root, 'home', 'user', 'photos', 'a.txt'), 'utf8'), 'a');
    await assert.rejects(call('sftp:upload', path.join(outside, 'photos'), '/home/user/docs', false), /access/);
    for (const value of ['', 'photos', undefined]) await assert.rejects(call('sftp:upload-dropped', value, '/home/user'), /no path/);
    // A junction needs no privilege on Windows; elsewhere the type is ignored.
    await fs.symlink(path.join(outside, 'photos'), path.join(outside, 'link'), 'junction');
    await assert.rejects(call('sftp:upload-dropped', path.join(outside, 'link'), '/home/user'), /not links/);
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('without posix-rename, a save rewrites the file in place', async () => {
  const { root, sftp, call } = await service({ posixRename: false });
  try {
    await call('sftp:connect', { host: 'box', user: '', port: null });
    const file = await call('sftp:read', '/home/user/notes.txt');
    await call('sftp:write', '/home/user/notes.txt', 'changed\n', file.revision, 'utf8');
    assert.equal(await fs.readFile(path.join(root, 'home', 'user', 'notes.txt'), 'utf8'), 'changed\n');
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('copies and moves between two servers through this PC, refuses misuse and rolls back a cancel', async () => {
  const other = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-other-')));
  await fs.mkdir(path.join(other, 'srv'), { recursive: true });
  const roots = {};
  const { root, sftp, handlers, lease, asked, launched } = await service({
    launch: args => fakeChild(roots[args.at(-2)], {}),
  });
  roots.alpha = root;
  roots.beta = other;
  const second = randomUUID();
  const relay = (...args) => handlers['sftp:relay'](second, lease, ...args);
  const atBeta = (...parts) => path.join(other, 'srv', ...parts);
  try {
    await handlers['sftp:connect'](lease, { host: 'alpha', user: '', port: null });
    await handlers['sftp:connect'](second, { host: 'beta', user: '', port: null });
    assert.equal(launched.length, 2);
    // A file already there is replaced after a question.
    await fs.writeFile(atBeta('notes.txt'), 'old');
    assert.equal(await relay('/home/user/notes.txt', '/srv', false), '/srv/notes.txt');
    assert.equal(await fs.readFile(atBeta('notes.txt'), 'utf8'), 'one\ntwo\n');
    assert.equal(asked.pop()[0], 'replace-file');
    await fs.rm(atBeta('notes.txt'));
    const big = Buffer.alloc(2.5 * 1024 * 1024);
    for (let index = 0; index < big.length; index++) big[index] = index % 241;
    await fs.writeFile(path.join(root, 'home', 'user', 'docs', 'big.bin'), big);
    assert.equal(await relay('/home/user/docs', '/srv', false), '/srv/docs');
    assert.equal(await fs.readFile(atBeta('docs', 'inner.md'), 'utf8'), '# inner\n');
    assert.ok((await fs.readFile(atBeta('docs', 'big.bin'))).equals(big));
    await assert.rejects(relay('/home/user/docs', '/srv', false), /already exists/);
    // A move asks, copies, then deletes the source; a declined move changes nothing.
    assert.equal(await relay('/home/user/notes.txt', '/srv', true), '/srv/notes.txt');
    assert.equal(await fs.readFile(atBeta('notes.txt'), 'utf8'), 'one\ntwo\n');
    await assert.rejects(fs.access(path.join(root, 'home', 'user', 'notes.txt')));
    assert.deepEqual(asked.map(([kind]) => kind), ['relay-move']);
    // Misuse: the same lease twice, an unconnected lease, a bad path, the root.
    await assert.rejects(handlers['sftp:relay'](lease, lease, '/home/user/docs', '/srv', false), /Invalid copy/);
    await assert.rejects(handlers['sftp:relay'](second, randomUUID(), '/home/user/docs', '/srv', false), /Not connected/);
    await assert.rejects(relay('/home/../etc', '/srv', false), /absolute path/);
    await assert.rejects(relay('/', '/srv', false), /inside a folder/);
    // Cancel on the destination block stops the copy and removes what it wrote.
    await fs.rm(atBeta('docs'), { recursive: true });
    const copy = relay('/home/user/docs', '/srv', false);
    assert.equal(await handlers['sftp:cancel'](second), true);
    await assert.rejects(copy, /cancelled/);
    await assert.rejects(fs.access(atBeta('docs')));
    // Releasing the source lease mid-copy cancels too.
    const again = relay('/home/user/docs', '/srv', false);
    await handlers['sftp:release'](lease);
    await assert.rejects(again, /cancelled|Not connected/);
    await assert.rejects(fs.access(atBeta('docs')));
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(other, { recursive: true, force: true });
  }
});

test('copies between this PC and the server both ways, in place, and rolls back a failure', async () => {
  const { root, local, trashed, sftp, call, asked, handlers, lease } = await service();
  const remote = (...parts) => path.join(root, 'home', 'user', ...parts);
  try {
    await call('sftp:connect', { host: 'box', user: '', port: null });
    // Bigger than one 1 MiB chunk, so every chunk must land at its own offset.
    const big = Buffer.alloc(2.5 * 1024 * 1024);
    for (let index = 0; index < big.length; index++) big[index] = index % 251;
    await fs.mkdir(path.join(local, 'site', 'css'), { recursive: true });
    await fs.writeFile(path.join(local, 'site', 'index.html'), '<p>hi</p>');
    await fs.writeFile(path.join(local, 'site', 'css', 'big.bin'), big);
    assert.equal(await call('sftp:upload', path.join(local, 'site'), '/home/user', false), '/home/user/site');
    assert.equal(await fs.readFile(remote('site', 'index.html'), 'utf8'), '<p>hi</p>');
    assert.ok((await fs.readFile(remote('site', 'css', 'big.bin'))).equals(big));
    await assert.rejects(call('sftp:upload', path.join(local, 'site'), '/home/user', false), /already exists/);
    assert.equal(await call('sftp:download', '/home/user/docs', local, false), path.join(local, 'docs'));
    assert.equal(await fs.readFile(path.join(local, 'docs', 'inner.md'), 'utf8'), '# inner\n');
    await fs.rm(path.join(local, 'site'), { recursive: true });
    assert.equal(await call('sftp:download', '/home/user/site', local, false), path.join(local, 'site'));
    assert.ok((await fs.readFile(path.join(local, 'site', 'css', 'big.bin'))).equals(big));
    // The same-host copy writes each chunk at its own offset too.
    await call('sftp:transfer', '/home/user/site/css/big.bin', '/home/user/docs', false);
    assert.ok((await fs.readFile(remote('docs', 'big.bin'))).equals(big));
    // Moves ask first, then recycle the local item or delete the remote one.
    assert.equal(await call('sftp:download', '/home/user/notes.txt', local, true), path.join(local, 'notes.txt'));
    await assert.rejects(fs.access(remote('notes.txt')));
    assert.equal(await call('sftp:upload', path.join(local, 'notes.txt'), '/home/user', true), '/home/user/notes.txt');
    assert.deepEqual(trashed, [path.join(local, 'notes.txt')]);
    assert.deepEqual(asked.map(([kind]) => kind), ['download-move', 'upload-move']);
    // Only granted folders on this PC, and never the granted folder itself as a moved item.
    await assert.rejects(call('sftp:upload', root, '/home/user', false), /access/);
    await assert.rejects(call('sftp:download', '/home/user/docs', root, false), /access/);
    await assert.rejects(call('sftp:upload', local, '/home/user', true), /inside the granted folder/);
    await assert.rejects(call('sftp:download', '/home/user/docs', 'relative', false), /local path/);
    // A cancelled copy leaves nothing behind on the server.
    const copy = call('sftp:upload', path.join(local, 'site'), '/home/user/docs', false);
    assert.equal(await handlers['sftp:cancel'](lease), true);
    await assert.rejects(copy, /cancelled/);
    await assert.rejects(fs.access(remote('docs', 'site')));
    assert.equal(await handlers['sftp:cancel'](lease), false);
  } finally {
    sftp.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});
