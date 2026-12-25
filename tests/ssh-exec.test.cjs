'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const registerGit = require('../src/main/git');
const {
  createSshExec, posixQuote, gitCommand, helperCommand, parseProbe, parseRead, parseRemoteRoot, remoteRoot, probeMarker,
  dockerCommand, dockerProbe, parseToolProbe,
} = require('../src/main/ssh-exec');

let gitInstalled = true;
try { execFileSync('git', ['--version'], { windowsHide: true }); } catch { gitInstalled = false; }
let shInstalled = true;
try { execFileSync('sh', ['-c', 'true'], { windowsHide: true }); } catch { shInstalled = false; }
const fakeSsh = path.join(__dirname, '..', 'scripts', 'fake-ssh-git.cjs');
const corpus = ["it's", '$(calc)', '`calc`', 'a; rm -rf /', 'two  spaces', '"quoted"', 'back\\slash', 'ünïcødé', '*?[x]', '$HOME', "''", '-c'];

test('quoting survives a POSIX shell and refuses line breaks', { skip: !shInstalled }, () => {
  for (const value of corpus) {
    const echoed = execFileSync('sh', ['-c', 'printf %s ' + posixQuote(value)], { windowsHide: true, encoding: 'utf8' });
    assert.equal(echoed, value);
  }
  for (const value of ['a\nb', 'a\rb', 'a\0b']) assert.throws(() => posixQuote(value), /line breaks/);
});

test('commands are built from quoted words only', () => {
  assert.equal(gitCommand(['status', "it's"], { LC_ALL: 'C' }), "exec 'env' 'LC_ALL=C' 'git' 'status' 'it'\\''s'");
  assert.throws(() => gitCommand(['x'], { 'A;B': '1' }), /Invalid environment/);
  assert.match(helperCommand('exists', ['/srv/a b']), /^exec sh -c '.*' jovterm 'exists' '\/srv\/a b'$/s);
});

test('remote roots name a host key and an absolute path', () => {
  assert.deepEqual(parseRemoteRoot('ssh://deploy@build.example:2222/srv/repo'), { key: 'deploy@build.example:2222', path: '/srv/repo' });
  assert.deepEqual(parseRemoteRoot('ssh://@::1:22/home/me/'), { key: '@::1:22', path: '/home/me' });
  assert.equal(remoteRoot('@box:22', '/a'), 'ssh://@box:22/a');
  for (const value of ['ssh://box/srv', 'ssh://@box:22', 'ssh://@box:22/a/../b', 'ssh://@box:22/a\nb', 'ssh://a b@box:22/x', 'C:\\repo', 'ssh://@box:22relative']) {
    assert.equal(parseRemoteRoot(value), null, value);
  }
});

test('the probe checks the shell, the home folder and the Git version', () => {
  assert.deepEqual(parseProbe(probeMarker + '\n/home/me\ngit version 2.45.1\n', 'box'), { home: '/home/me', version: '2.45.1' });
  assert.throws(() => parseProbe('jovterm-probe\n/home/me\ngit version 2.45.1\n', 'box'), /login shell/);
  assert.throws(() => parseProbe(probeMarker + '\n/home/me\n', 'box'), /Git was not found on box/);
  assert.throws(() => parseProbe(probeMarker + '\n/home/me\ngit version 2.20.1\n', 'box'), /2\.26 or later/);
});

test('file reads report missing, special, too large and content', () => {
  assert.equal(parseRead(Buffer.from('missing\n'), 10), null);
  assert.deepEqual(parseRead(Buffer.from('special\n'), 10), { buffer: null, size: 0, special: true });
  assert.deepEqual(parseRead(Buffer.from('file 99\n'), 10), { buffer: null, size: 99 });
  assert.equal(parseRead(Buffer.from('file 3\nabc'), 10).buffer.toString(), 'abc');
  assert.throws(() => parseRead(Buffer.from('nonsense'), 10), /unexpected/);
});

function fakeChild(env) {
  return (args, askEnv) => spawn(process.execPath, [fakeSsh, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...askEnv, ...env } });
}

function sshService(base, env = {}) {
  const prompts = { ask: async () => null, cancel: () => {} };
  const launched = [];
  const launch = fakeChild({ JOVTERM_FAKE_GIT_ROOT: base, ...env });
  const sshExec = createSshExec({
    askpass: { environment: async () => ({ env: process.env, release: () => {} }) },
    prompts,
    launch: (args, askEnv) => { launched.push(args); return launch(args, askEnv); },
  });
  return { sshExec, launched };
}

test('connecting probes the host and refuses unusable ones', { skip: !gitInstalled }, async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-ssh-git-')));
  try {
    const { sshExec, launched } = sshService(base);
    const lease = randomUUID();
    assert.deepEqual(await sshExec.connect(lease, { name: 'Box', host: 'box.example', user: 'deploy', port: 2222 }),
      { key: 'deploy@box.example:2222', home: '/srv/home', version: '2.45.1', askedSecret: false });
    const args = launched[0];
    assert.deepEqual(args.slice(-7, -2), ['-p', '2222', '-l', 'deploy', '--']);
    assert.equal(args.at(-2), 'box.example');
    assert.ok(args.includes('ForwardAgent=no') && args.includes('ClearAllForwardings=yes') && args.includes('-T'));
    assert.ok(sshExec.hasHost('deploy@box.example:2222'));
    sshExec.release(lease);
    assert.equal(sshExec.hasHost('deploy@box.example:2222'), false);
    await assert.rejects(sshExec.connect(lease, { host: '-oProxyCommand=calc' }), /valid SSH host/);
    await assert.rejects(sshService(base, { JOVTERM_FAKE_GIT_SHELL: 'fish' }).sshExec.connect(randomUUID(), { host: 'box' }), /login shell/);
    await assert.rejects(sshService(base, { JOVTERM_FAKE_GIT_VERSION: '2.17.0' }).sshExec.connect(randomUUID(), { host: 'box' }), /2\.26 or later/);
    await assert.rejects(sshService(base, { JOVTERM_FAKE_GIT_FAIL: '255' }).sshExec.connect(randomUUID(), { host: 'box' }), /Connection refused/);
    assert.deepEqual(sshExec.stats(), { hosts: 0, leases: 0, running: 0 });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('the Git block works on a repository over SSH and refuses local-only actions', { skip: !gitInstalled }, async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-ssh-git-')));
  const repo = path.join(base, 'repo');
  const bare = path.join(base, 'remote.git');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true, encoding: 'utf8' });
  try {
    await fs.mkdir(repo);
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.autocrlf', 'false');
    await fs.writeFile(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    await fs.writeFile(path.join(repo, "it's here.txt"), 'quoted\n');
    git('add', '.');
    git('commit', '-q', '-m', 'Initial');
    execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
    git('remote', 'add', 'origin', bare);
    git('push', '-q', '-u', 'origin', 'main');

    const { sshExec } = sshService(base);
    const handlers = {};
    const asked = [];
    const api = registerGit({
      handle: (name, action) => { handlers[name] = action; },
      send: () => {},
      grants: { check: async () => { throw new Error('grants are local only'); } },
      confirm: async (...args) => { asked.push(args); return true; },
      trash: async () => { throw new Error('no trash over SSH'); },
      chooseFolder: async () => null,
      sshExec,
    });
    const root = 'ssh://@box:22/srv/repo';
    await assert.rejects(handlers['git:status'](root), /Not connected/);
    const lease = randomUUID();
    await handlers['git:ssh-connect'](lease, { host: 'box' });
    const call = (name, ...args) => handlers[name](root, ...args);

    await fs.writeFile(path.join(repo, 'a.txt'), 'one\nTWO\nthree\nfour\n');
    await fs.writeFile(path.join(repo, "it's here.txt"), 'changed $(calc)\n');
    await fs.writeFile(path.join(repo, 'new.txt'), 'new\n');
    const status = await handlers['git:status'](root + '/');
    assert.equal(status.root, root);
    assert.equal(status.branch, 'main');
    assert.deepEqual(status.files.map(file => file.path).sort(), ['a.txt', "it's here.txt", 'new.txt']);
    assert.equal(status.operation, null);

    const versions = await call('git:versions', 'a.txt');
    assert.equal(versions.head, 'one\ntwo\nthree\n');
    assert.equal(versions.work, 'one\nTWO\nthree\nfour\n');
    assert.equal(versions.utf8, true);

    // A partial commit: only the first change of a.txt, through a temporary index on the host.
    await call('git:commit', { message: "Partial 'quoted' commit", entries: [{ path: 'a.txt', mode: 'content', content: 'one\nTWO\nthree\n' }, { path: "it's here.txt", mode: 'whole' }] });
    assert.equal(git('show', 'HEAD:a.txt'), 'one\nTWO\nthree\n');
    assert.equal(git('log', '-1', '--format=%s').trim(), "Partial 'quoted' commit");
    assert.deepEqual((await fs.readdir(path.join(repo, '.git'))).filter(name => name.startsWith('jovterm-index')), []);
    assert.equal(await fs.readFile(path.join(repo, 'a.txt'), 'utf8'), 'one\nTWO\nthree\nfour\n');

    await call('git:push', null, true);
    assert.equal(execFileSync('git', ['-C', bare, 'log', '-1', '--format=%s', 'main'], { windowsHide: true, encoding: 'utf8' }).trim(), "Partial 'quoted' commit");

    const log = await call('git:log', { count: 10 });
    assert.equal(log.commits.length, 2);
    assert.ok((await call('git:console')).some(entry => entry.command.startsWith('git push')));

    await call('git:stash-push', { message: 'over ssh', untracked: true });
    assert.equal((await call('git:stash-list'))[0].message, 'over ssh');
    assert.equal((await handlers['git:status'](root)).files.length, 0);

    for (const [name, ...args] of [
      ['git:merge-result', 'a.txt', { text: '', encoding: 'utf8', revision: 'x' }], ['git:rebase-plan', {}], ['git:delete', ['a.txt']],
      ['git:ignore', { path: 'a.txt' }], ['git:blame', { path: 'a.txt' }], ['git:worktree-add', { branch: 'x' }],
      ['git:stash-push', { entries: [{ path: 'a.txt', mode: 'content', content: 'x', revision: 'r' }] }],
    ]) await assert.rejects(call(name, ...args), /not available over SSH|Choose/, name);

    const watchLease = randomUUID();
    assert.equal(await handlers['git:watch'](watchLease, root), root);
    assert.equal(api.stats().watchers, 0);
    assert.equal(api.stats().leases, 0);

    await assert.rejects(handlers['git:status']('ssh://@box:22/srv/../etc'), /absolute folder/);
    await assert.rejects(handlers['git:status']('ssh://@other:22/srv/repo'), /Not connected/);
    await handlers['git:ssh-release'](lease);
    await assert.rejects(handlers['git:status'](root), /Not connected/);
    assert.deepEqual(asked, []);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('the file helper runs in a POSIX shell', { skip: !shInstalled }, async () => {
  const { helper } = require('../src/main/ssh-exec');
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-ssh-helper-')));
  const posix = base.replaceAll('\\', '/');
  // MSYS reads single quotes in a Windows command line itself, so these local paths avoid them.
  const sh = (...args) => execFileSync('sh', ['-c', helper, 'jovterm', ...args], { windowsHide: true });
  try {
    await fs.writeFile(path.join(base, 'a b.txt'), 'abc');
    await fs.mkdir(path.join(base, 'folder'));
    assert.equal(sh('exists', posix + '/a b.txt', posix + '/missing', posix + '/folder').toString(), '101');
    assert.equal(parseRead(sh('read', posix + '/a b.txt', '10'), 10).buffer.toString(), 'abc');
    assert.deepEqual(parseRead(sh('read', posix + '/a b.txt', '2'), 2), { buffer: null, size: 3 });
    assert.equal(parseRead(sh('read', posix + '/missing', '10'), 10), null);
    assert.equal(parseRead(sh('read', posix + '/folder', '10'), 10).special, true);
    await fs.writeFile(path.join(base, 'index'), 'x');
    await fs.writeFile(path.join(base, 'index.lock'), 'x');
    sh('rm', posix + '/index');
    assert.deepEqual((await fs.readdir(base)).sort(), ['a b.txt', 'folder']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Docker commands and the tool probe', () => {
  assert.equal(dockerCommand(['logs', '--tail', '300', "a'b"]), "exec 'env' 'LC_ALL=C' 'docker' 'logs' '--tail' '300' 'a'\\''b'");
  assert.deepEqual(dockerProbe.parse(probeMarker + '\n/home/me\n1000\ndocker\n', 'box'), { home: '/home/me', uid: 1000 });
  assert.throws(() => dockerProbe.parse(probeMarker + '\n/home/me\n1000\nnone\n', 'box'), /^Error: NODOCKER: .*box/);
  assert.throws(() => dockerProbe.parse('jovterm-probe\n/\n0\ndocker\n', 'box'), /Docker over SSH needs sh/);
  assert.deepEqual(parseToolProbe(probeMarker + '\nrelative\nx\n', 'box', 'Docker'), { home: '/', uid: null, tool: '' });
});

test('a stream holds a host slot until it answers, and stops once', async () => {
  const { EventEmitter } = require('node:events');
  const children = [];
  const launch = args => {
    const child = new EventEmitter();
    child.args = args;
    child.flow = [];
    child.stdout = Object.assign(new EventEmitter(), { pause: () => child.flow.push('pause'), resume: () => child.flow.push('resume') });
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { written: [], write(text) { child.stdin.written.push(text); }, end() {} });
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
    children.push(child);
    // The probe answers at once.
    if (!args.at(-1).includes('events')) setImmediate(() => { child.stdout.emit('data', Buffer.from(probeMarker + '\n/home/me\n1000\ndocker\n')); child.emit('close', 0); });
    return child;
  };
  const askpass = { environment: async () => ({ env: {}, release: () => {} }) };
  const prompts = { ask: async () => '', cancel: () => {} };
  const sshExec = createSshExec({ askpass, prompts, launch });
  const lease = randomUUID();
  const { key } = await sshExec.connect(lease, { host: 'box' }, dockerProbe);
  const exits = [];
  const data = [];
  const reader = sshExec.stream(key, dockerCommand(['events']), { onData: chunk => data.push(String(chunk)), onExit: code => exits.push(code), input: 'hello\n' });
  await new Promise(resolve => setImmediate(resolve));
  const child = children.at(-1);
  assert.equal(child.args.at(-1), "exec 'env' 'LC_ALL=C' 'docker' 'events'");
  assert.deepEqual(child.stdin.written, ['hello\n']);
  assert.equal(sshExec.stats().running, 1);
  child.stdout.emit('data', Buffer.from('container\n'));
  reader.write('more\n');
  assert.deepEqual([data, child.stdin.written.at(-1)], [['container\n'], 'more\n']);
  // A slow consumer holds the command back; a paused one is drained when it stops, so it can close.
  reader.pause();
  reader.resume();
  reader.pause();
  reader.stop();
  reader.stop();
  assert.deepEqual(child.flow, ['pause', 'resume', 'pause', 'resume']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, [null]);
  assert.equal(sshExec.stats().running, 0);
  sshExec.release(lease);
  assert.throws(() => sshExec.stream(key, 'x'), /Not connected/);
});
