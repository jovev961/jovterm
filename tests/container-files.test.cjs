'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn, execFileSync } = require('node:child_process');
const registerContainerFiles = require('../src/main/container-files');
const { previewLimit, imageLimit } = require('../src/main/file-content');
const { posixQuote } = require('../src/main/util');

const { helper, listLimit, isContainerPath, parseList, parseRead, containerFileError } = registerContainerFiles;
const context = { context: 'colima' };

function channels(exec) {
  const actions = new Map();
  registerContainerFiles({ handle: (channel, action) => actions.set(channel, action), exec });
  return (channel, ...args) => actions.get(channel)(...args);
}

// Answers every call with one reply and records the arguments.
function scripted(stdout) {
  const calls = [];
  const invoke = channels(async (target, args, options) => { calls.push({ target, args, options }); return { stdout, stderr: '' }; });
  return { calls, invoke };
}

const listing = (rows, directory = '/srv', parent = '41ed 1700000000') => ['dir ' + directory, 'parent ' + parent, '41ed 4096 1700000000 .', ...rows, ''].join('\n');
const names = result => result.entries.map(entry => entry.name);

// The reply of the helper's read for `data`, cut the way the arguments ask.
function readReply(data, { size = data.length, front = previewLimit, back = 0 } = {}) {
  const body = size <= imageLimit ? data : Buffer.concat([data.subarray(0, front), back ? data.subarray(-back) : Buffer.alloc(0)]);
  return Buffer.concat([Buffer.from('file ' + size + ' 1700000000 81a4\n'), body]);
}

test('paths and containers are validated before anything runs', async () => {
  for (const value of ['/', '/etc', '/etc/', '/a b/ünï', "/it's", '/-x', '/a..b']) assert.equal(isContainerPath(value), true, value);
  for (const value of ['', 'etc', './etc', '/a/../b', '/a/./b', '/a//b', '/a\nb', '/a\0b', '/a\x7fb', '/' + 'a'.repeat(4096), null, 5]) {
    assert.equal(isContainerPath(value), false, String(value));
  }
  const { calls, invoke } = scripted('');
  for (const container of ['', '-it', 'a b', 'a/b', '--privileged', 'a'.repeat(129), null, {}]) {
    for (const channel of ['container:list', 'container:read', 'container:inspect']) {
      await assert.rejects(invoke(channel, null, container, '/etc'), /valid container/);
    }
  }
  for (const file of ['etc', '/a/../b', '/a\nb', null, undefined, '']) {
    await assert.rejects(invoke('container:read', null, 'web', file), /absolute path/);
    await assert.rejects(invoke('container:inspect', null, 'web', file), /absolute path/);
  }
  await assert.rejects(invoke('container:list', null, 'web', 'etc'), /absolute path/);
  assert.equal(calls.length, 0);
});

test('the helper is one line and paths reach it as arguments only', async () => {
  assert.doesNotMatch(helper, /[\0\r\n]/);
  assert.doesNotThrow(() => posixQuote(helper));
  const odd = '/srv/$(id) "x" \'y\'';
  const list = scripted(listing([], odd));
  await list.invoke('container:list', context, 'web-1', odd + '//');
  assert.equal(list.calls[0].target, context);
  assert.deepEqual(list.calls[0].args, ['exec', 'web-1', 'sh', '-c', helper, 'jovterm', 'list', odd, String(listLimit + 2)]);

  const read = scripted(readReply(Buffer.from('hi')));
  await read.invoke('container:read', null, 'web', '/a.txt', false);
  await read.invoke('container:read', null, 'web', '/a.txt', true);
  assert.deepEqual(read.calls.map(call => call.args.slice(6)), [
    ['read', '/a.txt', String(imageLimit), String(previewLimit), '0'],
    ['read', '/a.txt', String(imageLimit), '8192', String(previewLimit + 1)],
  ]);
  assert.equal(read.calls[0].options.encoding, 'buffer');
  assert.ok(read.calls[0].options.maxBuffer > imageLimit);
  assert.ok(read.calls[0].options.timeout > 0);
});

test('a listing has the shape of an SFTP listing', async () => {
  const { invoke } = scripted(listing([
    '81a4 12 1700000001 ./b10.txt', '81a4 7 1700000002 ./b2.txt', '41ed 4096 1700000003 ./src', 'a1ff 9 1700000004 ./link',
    '21b6 0 1700000005 ./tty', 'c1ed 0 1700000005 ./docker.sock', '11a4 0 1700000005 ./pipe', '81a4 1 -5 ./.env',
  ]));
  const result = await invoke('container:list', null, 'web', '/srv');
  assert.deepEqual({ ...result, entries: names(result) }, {
    directory: '/srv', root: '/', parent: '/', parentMtime: 1700000000000, parentMode: 0o40755,
    entries: ['src', '.env', 'b2.txt', 'b10.txt', 'link'], truncated: false,
  });
  assert.deepEqual(result.entries[0], { name: 'src', directory: true, link: false, size: null, mtime: 1700000003000, mode: 0o40755, hidden: false });
  assert.deepEqual(result.entries[1], { name: '.env', directory: false, link: false, size: 1, mtime: -5000, mode: 0o100644, hidden: true });
  assert.equal(result.entries.at(-1).link, true);
});

test('odd names stay whole and broken records are left out', () => {
  const odd = ['-rf', ' lead', 'trail ', "it's", '"q"', 'a  b', 'ünïcødé 文件', '$(id)', '81a4 5 0 x', '. .'];
  assert.deepEqual(names(parseList(listing(odd.map(name => '81a4 1 1 ./' + name)))).sort(), [...odd].sort());
  assert.deepEqual(names(parseList(listing(['81a4 1 1 ./a\rb', '81a4 1 1 ./a\x1bb', '81a4 1 1 ./x/y', '81a4 1 1 name', 'evil', '81a4 1 1 ./ok']))), ['ok']);
});

test('the working folder and the root', async () => {
  const cwd = scripted(listing([], '/usr/src/app'));
  for (const directory of [null, undefined, '']) {
    const result = await cwd.invoke('container:list', null, 'web', directory);
    assert.equal(result.directory, '/usr/src/app');
    assert.equal(result.parent, '/usr/src');
  }
  assert.deepEqual(cwd.calls[0].args.slice(6, 8), ['list', '']);
  const root = parseList(listing([], '/', ''), '/');
  assert.deepEqual([root.parent, root.parentMtime, root.parentMode], [null, null, null]);
  // A working folder that is not a plain absolute path is refused, also one with a line break.
  for (const directory of ['(unreachable)/x', '/a/../b', '/a\n81a4 1 1 ./forged']) assert.throws(() => parseList(listing([], directory)), /unexpected reply/);
});

test('a long listing is cut at the limit', () => {
  const rows = count => Array.from({ length: count }, (_, index) => '81a4 1 1 ./f' + index);
  const full = parseList(listing(rows(listLimit)));
  assert.deepEqual([full.entries.length, full.truncated], [listLimit, false]);
  const cut = parseList(listing(rows(listLimit + 1)));
  assert.deepEqual([cut.entries.length, cut.truncated], [listLimit, true]);
});

test('states of the helper become plain errors', async () => {
  const cases = [
    ['missing\n', /^No folder named \/srv was found in the container\.$/, /^No file named/],
    ['denied\n', /no permission to read \/srv\./, /no permission/],
    ['notdir\n', /^\/srv is not a folder\.$/, null],
    ['notool find\n', /no usable “find” command/, /“find”/],
    ['special\n', null, /^Choose a regular file\.$/],
    ['', /unexpected reply/, /unexpected reply/],
    // The folder itself is always listed, so a listing without it means the tools did not work.
    ['dir /srv\nparent 41ed 1\n', /cannot list files/, /unexpected reply/],
  ];
  for (const [reply, list, read] of cases) {
    const { invoke } = scripted(Buffer.from(reply));
    if (list) await assert.rejects(invoke('container:list', null, 'web', '/srv'), error => list.test(error.message));
    if (read) await assert.rejects(invoke('container:read', null, 'web', '/srv'), error => read.test(error.message));
  }
  assert.throws(() => parseList('missing\n'), /working folder no longer exists/);
});

test('inspect names files and folders', async () => {
  assert.deepEqual(await scripted('file\n').invoke('container:inspect', null, 'web', '/a'), { kind: 'file', path: '/a' });
  assert.deepEqual(await scripted('folder\n').invoke('container:inspect', null, 'web', '/a/'), { kind: 'folder', path: '/a' });
  await assert.rejects(scripted('missing\n').invoke('container:inspect', null, 'web', '/a'), { message: 'No file or folder named /a was found in the container.' });
  await assert.rejects(scripted('special\n').invoke('container:inspect', null, 'web', '/a'), /regular file or a folder/);
  await assert.rejects(scripted('what\n').invoke('container:inspect', null, 'web', '/a'), /unexpected reply/);
});

test('small files open whole and can be edited, except the system’s', async () => {
  const text = await scripted(readReply(Buffer.from('one\r\ntwo'))).invoke('container:read', null, 'web', '/srv/a.txt');
  assert.deepEqual(text, {
    name: 'a.txt', path: '/srv/a.txt', size: 8, mtime: 1700000000000, revision: '8:1700000000:33188',
    text: 'one\r\ntwo', truncated: false, offset: 0, encoding: 'utf8', editable: true, eol: 'crlf',
  });
  const system = await scripted(readReply(Buffer.from('1'))).invoke('container:read', null, 'web', '/proc/sys/vm/swappiness');
  assert.deepEqual([system.editable, system.readOnly], [false, 'system']);
  const empty = await scripted(readReply(Buffer.alloc(0))).invoke('container:read', null, 'web', '/empty');
  assert.deepEqual([empty.text, empty.editable, empty.truncated], ['', true, false]);
  // Text, not binary, although every other byte is NUL.
  const wide = await scripted(readReply(Buffer.from('\ufeffhi', 'utf16le'))).invoke('container:read', null, 'web', '/w');
  assert.deepEqual([typeof wide.text, 'hex' in wide, wide.editable, wide.encoding], ['string', false, true, 'utf16le']);
  const binary = await scripted(readReply(Buffer.from([1, 0, 2]))).invoke('container:read', null, 'web', '/b');
  assert.deepEqual([binary.hex, binary.truncated], ['010002', false]);
  const image = await scripted(readReply(Buffer.from([137, 80]))).invoke('container:read', null, 'web', '/i.PNG');
  assert.equal(image.image, 'data:image/png;base64,iVA=');
});

test('large files send their start, or both ends for a tail', async () => {
  const line = index => 'line ' + String(index).padStart(10, '0') + '\n';
  const data = Buffer.from(Array.from({ length: 300000 }, (_, index) => line(index)).join(''));
  assert.ok(data.length > imageLimit);
  const start = await scripted(readReply(data)).invoke('container:read', null, 'web', '/big.log');
  assert.deepEqual([start.text.length, start.offset, start.truncated, start.editable], [previewLimit, 0, true, false]);
  assert.equal(start.text, data.subarray(0, previewLimit).toString());

  const ends = { front: 8192, back: previewLimit + 1 };
  const end = await scripted(readReply(data, ends)).invoke('container:read', null, 'web', '/big.log', true);
  assert.equal(end.offset, data.length - previewLimit);
  assert.ok(end.text.startsWith('line ') && end.text.endsWith(line(299999)));
  assert.ok(data.toString().endsWith(end.text));

  const binary = Buffer.alloc(imageLimit + 10, 7);
  binary[5] = 0;
  const hex = await scripted(readReply(binary, ends)).invoke('container:read', null, 'web', '/big.bin', true);
  assert.deepEqual([hex.hex.length, hex.truncated], [8192 * 2, true]);
  await assert.rejects(scripted(readReply(binary)).invoke('container:read', null, 'web', '/big.png'), /limited to 4 MiB/);

  // An odd size moves a UTF-16 tail one byte back to stay on a character: those bytes must be there too.
  const wide = Buffer.concat([Buffer.from('\ufeff' + 'añ\n'.repeat(800000), 'utf16le'), Buffer.from([0x20])]);
  const tail = await scripted(readReply(wide, ends)).invoke('container:read', null, 'web', '/wide.txt', true);
  assert.equal(tail.offset, wide.length - previewLimit - 1);
  const { read } = parseRead(readReply(wide, ends), '/wide.txt', ends);
  const buffer = Buffer.alloc(previewLimit);
  assert.equal(await read(buffer, tail.offset), previewLimit);
  assert.ok(buffer.equals(wide.subarray(tail.offset, tail.offset + previewLimit)));
});

test('a file that changes while it is read never yields more than arrived', async () => {
  const shrunk = await scripted(readReply(Buffer.from('ab'), { size: 100 })).invoke('container:read', null, 'web', '/a');
  assert.deepEqual([shrunk.text, shrunk.truncated], ['ab', true]);
  const grown = await scripted(readReply(Buffer.from('abcdef'), { size: 3 })).invoke('container:read', null, 'web', '/a');
  assert.deepEqual([grown.text, grown.size], ['abc', 3]);
  const gone = await scripted(readReply(Buffer.from('ab'), { size: imageLimit * 2, front: 8192, back: 10 })).invoke('container:read', null, 'web', '/a', true);
  assert.equal(gone.editable, false);
  const { read } = parseRead(readReply(Buffer.from('abc')), '/a');
  const buffer = Buffer.alloc(8);
  assert.deepEqual([await read(buffer, 1), await read(buffer, 3), await read(buffer, 99)], [2, 0, 0]);
});

test('Docker failures map to states', async () => {
  const map = text => containerFileError(new Error(text), 'web').message;
  const cases = [
    [/^NOCONTAINER: /, ['Error response from daemon: No such container: web', 'Error: No such container: web']],
    [/^STOPPED: .* is not running/, ['Error response from daemon: container 3f2a is not running', 'Error response from daemon: Container 3f2a is not running']],
    [/^STOPPED: .* is paused/, ['Error response from daemon: Container web is paused, unpause the container before exec']],
    [/^STOPPED: .* is restarting/, ['Error response from daemon: Container 3f2a is restarting, wait until the container is running']],
    [/^NOSHELL: /, [
      'OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH: unknown',
      'OCI runtime exec failed: exec failed: container_linux.go:380: starting container process caused: exec: "sh": executable file not found in $PATH: unknown',
      'OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": stat sh: no such file or directory: unknown',
      'OCI runtime exec failed: exec failed: unable to start container process: exec /bin/sh: no such file or directory: unknown',
      'OCI runtime exec failed: crun: executable file `sh` not found in $PATH: No such file or directory: unknown',
    ]],
  ];
  for (const [expected, texts] of cases) for (const text of texts) assert.match(map(text), expected);
  // A missing working folder is not a missing shell.
  const cwd = 'OCI runtime exec failed: exec failed: unable to start container process: chdir to cwd ("/app") set in config.json failed: no such file or directory: unknown';
  assert.equal(map(cwd), cwd);
  for (const text of ['NODAEMON: The Docker engine is not running.', 'NODOCKER: x', 'NOCONTEXT: x', 'STOPPED: x']) assert.equal(map(text), text);
  // Node's own message repeats the command, which here is the whole script.
  assert.equal(map('Command failed: docker exec web sh -c ' + helper), 'The container could not complete the request.');
  assert.match(containerFileError(Object.assign(new Error('Command failed: docker'), { stdout: 'OCI runtime exec failed: exec failed: exec: "sh": executable file not found in $PATH: unknown\r\n', stderr: '' }), 'web').message, /^NOSHELL: /);
  assert.match(containerFileError(Object.assign(new Error('Command failed: docker'), { killed: true }), 'web').message, /in time/);
  const id = 'ab'.repeat(32);
  assert.doesNotMatch(containerFileError(new Error('No such container: ' + id), id).message, new RegExp(id));
  const invoke = channels(async () => { throw new Error('Error response from daemon: No such container: web'); });
  for (const channel of ['container:list', 'container:read', 'container:inspect']) await assert.rejects(invoke(channel, null, 'web', '/a'), /^Error: NOCONTAINER: /);
});

// The real helper, run by this machine's shells with the words `docker exec` would pass on.
const unsupported = process.platform === 'win32' ? 'no POSIX sh on Windows'
  : process.platform === 'darwin' ? 'the BSD stat of macOS has no -c' : false;
const shells = [['sh'], ['dash'], ['bash'], ['busybox', 'sh']];

function shellExec(shell, cwd) {
  return (target, args, options) => new Promise((resolve, reject) => {
    assert.deepEqual(args.slice(0, 3), ['exec', 'box', 'sh']);
    const child = spawn(shell[0], [...shell.slice(1), ...args.slice(3)], { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: options.timeout });
    const out = [];
    let stderr = '';
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      const stdout = Buffer.concat(out);
      if (code) reject(Object.assign(new Error('exit ' + code), { stderr }));
      else resolve({ stdout: options.encoding === 'buffer' ? stdout : stdout.toString('utf8'), stderr });
    });
  });
}

for (const shell of shells) {
  let skip = unsupported;
  if (!skip) {
    try { execFileSync(shell[0], [...shell.slice(1), '-c', 'true'], { stdio: 'ignore' }); } catch { skip = shell.join(' ') + ' is not installed'; }
  }
  test('the helper lists, reads and inspects with ' + shell.join(' '), { skip }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const folder = path.join(root, 'a "folder" it\'s $HOME');
    await fs.mkdir(folder);
    const odd = ['-n', ' lead', 'trail ', "it's", '"q"', '$(id)', '*', 'ünïcødé 文件', '.hidden', 'back\\slash'];
    for (const name of odd) await fs.writeFile(path.join(folder, name), name);
    await fs.writeFile(path.join(folder, 'x\n81a4 5 0 .'), '');
    await fs.writeFile(path.join(folder, 'x\n81a4 5 0 forged'), '');
    await fs.mkdir(path.join(folder, 'empty'));
    await fs.symlink('empty', path.join(folder, 'to-folder'));
    await fs.symlink('-n', path.join(folder, 'to-file'));
    await fs.symlink('nowhere', path.join(folder, 'dangling'));
    execFileSync('mkfifo', [path.join(folder, 'fifo')]);
    await fs.symlink(folder, path.join(root, 'linked'));
    const invoke = channels(shellExec(shell, folder));

    const result = await invoke('container:list', null, 'box', folder);
    assert.deepEqual(names(result).sort(), [...odd, 'empty', 'to-folder', 'to-file', 'dangling'].sort());
    assert.deepEqual([result.directory, result.parent, result.truncated], [folder, root, false]);
    const parent = await fs.stat(root);
    assert.deepEqual([result.parentMtime, result.parentMode], [Math.floor(parent.mtimeMs / 1000) * 1000, parent.mode]);
    const stat = await fs.stat(path.join(folder, "it's"));
    const entry = result.entries.find(item => item.name === "it's");
    assert.deepEqual(entry, { name: "it's", directory: false, link: false, size: 4, mtime: Math.floor(stat.mtimeMs / 1000) * 1000, mode: stat.mode, hidden: false });
    assert.equal(result.entries.find(item => item.name === 'to-folder').link, true);

    const linked = await invoke('container:list', null, 'box', path.join(root, 'linked') + '/');
    assert.deepEqual([linked.directory, linked.entries.length], [path.join(root, 'linked'), result.entries.length]);
    assert.equal((await invoke('container:list', null, 'box', null)).directory, folder);
    assert.deepEqual((await invoke('container:list', null, 'box', path.join(folder, 'empty'))).entries, []);
    const top = await invoke('container:list', null, 'box', '/');
    assert.deepEqual([top.directory, top.parent, top.parentMode], ['/', null, null]);
    assert.ok(names(top).includes('etc'));
    await assert.rejects(invoke('container:list', null, 'box', path.join(folder, 'none')), /^Error: No folder named/);
    await assert.rejects(invoke('container:list', null, 'box', path.join(folder, '-n')), /is not a folder/);

    for (const name of odd) assert.equal((await invoke('container:read', null, 'box', path.join(folder, name))).text, name);
    assert.equal((await invoke('container:read', null, 'box', path.join(folder, 'to-file'))).text, '-n');
    await assert.rejects(invoke('container:read', null, 'box', path.join(folder, 'dangling')), /^Error: No file named/);
    for (const special of [path.join(folder, 'fifo'), '/dev/zero', folder]) await assert.rejects(invoke('container:read', null, 'box', special), /regular file/);
    const bytes = Buffer.from([0, 255, 10, 13, 10, 0]);
    await fs.writeFile(path.join(root, 'bin'), bytes);
    assert.equal((await invoke('container:read', null, 'box', path.join(root, 'bin'))).hex, bytes.toString('hex'));
    const big = Array.from({ length: 400000 }, (_, index) => 'row ' + String(index).padStart(7, '0')).join('\n');
    await fs.writeFile(path.join(root, 'big'), big);
    assert.equal((await invoke('container:read', null, 'box', path.join(root, 'big'))).text, big.slice(0, previewLimit));
    const tail = await invoke('container:read', null, 'box', path.join(root, 'big'), true);
    assert.ok(tail.text.length > previewLimit - 20 && tail.text.startsWith('row ') && big.endsWith(tail.text));

    assert.equal((await invoke('container:inspect', null, 'box', path.join(folder, 'to-folder'))).kind, 'folder');
    assert.equal((await invoke('container:inspect', null, 'box', path.join(folder, 'to-file'))).kind, 'file');
    await assert.rejects(invoke('container:inspect', null, 'box', path.join(folder, 'dangling')), /No file or folder named/);
    await assert.rejects(invoke('container:inspect', null, 'box', '/dev/null'), /regular file or a folder/);

    if (process.getuid() !== 0) {
      await fs.mkdir(path.join(root, 'locked'));
      await fs.writeFile(path.join(root, 'secret'), 'x');
      await fs.chmod(path.join(root, 'locked'), 0);
      await fs.chmod(path.join(root, 'secret'), 0);
      await assert.rejects(invoke('container:list', null, 'box', path.join(root, 'locked')), /no permission/);
      await assert.rejects(invoke('container:list', null, 'box', path.join(root, 'locked', 'x')), /no permission/);
      await assert.rejects(invoke('container:read', null, 'box', path.join(root, 'secret')), /no permission/);
      await fs.chmod(path.join(root, 'locked'), 0o700);
    }
  });
}

test('the helper stops at the limit', { skip: unsupported }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (let index = 0; index < listLimit + 50; index += 500) {
    await Promise.all(Array.from({ length: 500 }, (_, offset) => fs.writeFile(path.join(root, 'file-' + (index + offset)), '')));
  }
  const result = await channels(shellExec(['sh'], root))('container:list', null, 'box', root);
  assert.deepEqual([result.entries.length, result.truncated], [listLimit, true]);
});

test('saved Explorers and Viewers name their container, its engine and nothing else', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/core/renderer.js'), 'utf8');
  const widgets = fs.readFileSync(path.join(__dirname, '../src/renderer/widgets/file-widgets.js'), 'utf8');
  const pick = (text, name) => text.match(new RegExp('^function ' + name + '\\b[\\s\\S]*?^}', 'm'))[0];
  const chrome = fs.readFileSync(path.join(__dirname, '../src/renderer/core/chrome.js'), 'utf8').match(/^const dockerContextName = .*$/m)[0];
  const { fileContainer, fileContext, filePlaceKey } = Function('executionContext', [chrome, widgets.match(/^const sshFileKey = .*$/m)[0],
    ...['fileContainer', 'containerContext', 'fileContext'].map(name => pick(source, name)), pick(widgets, 'filePlaceKey'),
    'return { fileContainer, fileContext, filePlaceKey };'].join('\n'))((kind, reference) => (reference ? { kind, reference } : { kind }));
  assert.deepEqual(fileContainer({ id: 'web', context: 'lab', shell: 'sh', secret: 1 }), { id: 'web', name: 'web', context: 'lab' });
  const remote = { host: 'box', user: 'me', port: null };
  assert.deepEqual(fileContainer({ id: 'web', context: 'lab' }, remote), { id: 'web', name: 'web' });
  for (const id of ['', '-v', 'a b', 'a/b', undefined, 7]) assert.equal(fileContainer({ id }), undefined);
  assert.deepEqual(fileContext({}), { kind: 'local' });
  assert.deepEqual(fileContext({ remote }), { kind: 'ssh', reference: 'me@box:22' });
  const places = [{}, { remote }, { container: { id: 'web' } }, { container: { id: 'web', context: 'lab' } }, { remote, container: { id: 'web' } }];
  assert.deepEqual(places.slice(2).map(fileContext), ['web', 'lab/web', 'box/web'].map(reference => ({ kind: 'container', reference })));
  // Blocks share a Viewer only when they show the same filesystem.
  assert.deepEqual(places.map(filePlaceKey), ['local', 'ssh:me@box:22', 'container:local/web', 'container:context:lab/web', 'container:me@box:22/web']);
});
