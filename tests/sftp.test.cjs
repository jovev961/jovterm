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
  const sftp = registerSftp({
    handle: (name, action) => { handlers[name] = action; },
    send: (...args) => sent.push(args),
    confirm: async (...args) => { asked.push(args); return options.answer ?? true; },
    askpass: { environment: async () => ({ env: {}, release: () => {} }) },
    launch: (args, env) => { launched.push(args); return options.launch ? options.launch(args, env) : fakeChild(root, options); },
  });
  const lease = randomUUID();
  const call = (name, ...args) => handlers[name](lease, ...args);
  return { root, handlers, sent, launched, asked, sftp, lease, call };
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
