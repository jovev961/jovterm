'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const registerContainerEdits = require('../src/main/container-edit');
const { confirmation } = require('../src/main/confirm');
const { checkContainer, isContainerPath } = require('../src/main/container-files');
const { posixQuote } = require('../src/main/util');

const { editHelper, statRevision, checkName } = registerContainerEdits;
const revision = '4:1700000000:33188';

function setup(reply = 'done') {
  const state = { calls: [], confirms: [], answer: true, reply };
  const handlers = new Map();
  registerContainerEdits({
    handle: (channel, action) => handlers.set(channel, action),
    run: async (target, container, script, args, options) => { state.calls.push({ target, container, script, args, options }); if (state.fail) throw state.fail; return state.reply; },
    confirm: async (...asked) => { state.confirms.push(asked); return state.answer; },
    checkContainer,
    checkPath: value => { if (!isContainerPath(value)) throw new Error('Choose an absolute path in the container.'); return value; },
  });
  state.invoke = async (channel, ...args) => handlers.get(channel)(...args);
  return state;
}

test('the edit helper is one line and quotes for an SSH host', () => {
  assert.doesNotMatch(editHelper, /[\0\r\n]/);
  assert.doesNotThrow(() => posixQuote(editHelper));
});

test('a save sends the bytes on standard input and the revision it was opened with', async () => {
  const state = setup('saved 5 1700000009 81a4 layer');
  assert.deepEqual(await state.invoke('container:write', { context: 'lab' }, 'web', '/srv/a $x.txt', 'héy\n', revision, 'utf8'),
    { size: 5, mtime: 1700000009000, revision: '5:1700000009:33188', kept: false });
  const [{ target, container, script, args, options }] = state.calls;
  assert.deepEqual([target, container, script === editHelper, args.slice(0, 4)], [{ context: 'lab' }, 'web', true, ['write', '/srv/a $x.txt', '4:1700000000:81a4', '5']]);
  assert.match(args[4], /^[0-9a-f-]{36}$/);
  assert.equal(options.input.toString(), 'héy\n');
  state.reply = 'saved 1 1700000009 81a4 volume';
  assert.equal((await state.invoke('container:write', null, 'web', '/a', 'x', revision, 'utf8')).kept, true);
});

test('a save that did not happen says why', async () => {
  const state = setup();
  for (const [reply, text] of [
    ['changed', /changed in the container\. Copy your edits/], ['short', /was not saved/], ['denied', /no permission to change \/srv\/a/], ['missing', /No file or folder named \/srv\/a/],
    ['partial /tmp/.jovterm-1.tmp', /Your whole text is in \/tmp\/\.jovterm-1\.tmp in the container/], ['notool cp', /“cp”/], ['locked', /cannot be written.*Nothing was changed/], ['nostage', /was not saved/], ['system', /belong to the system/],
    ['saved 99 1700000009 81a4 layer', /changed in the container/], ['', /unexpected reply/], ['saved 5', /unexpected reply/], ['done', /unexpected reply/],
  ]) {
    state.reply = reply;
    await assert.rejects(state.invoke('container:write', null, 'web', '/srv/a', 'x', revision, 'utf8'), text, reply);
  }
});

test('a save whose answer was lost says that it may have happened, and where the text can be', async () => {
  const state = setup();
  state.fail = new Error('The container did not answer in time.');
  await assert.rejects(state.invoke('container:write', null, 'web', '/srv/a', 'x', revision, 'utf8'), error => {
    assert.ok(error.message.startsWith('The container did not answer in time. The file may have been saved'));
    assert.ok(error.message.includes('.jovterm-' + state.calls[0].args[4] + '.tmp'));
    return true;
  });
  state.fail = new Error('STOPPED: The container web is not running.');
  await assert.rejects(state.invoke('container:write', null, 'web', '/srv/a', 'x', revision, 'utf8'), { message: 'STOPPED: The container web is not running.' });
});

test('the question before deleting always shows the item itself', () => {
  const question = file => confirmation('container-delete', file, 'web').message;
  assert.equal(question('/srv/a '), 'Permanently delete “/srv/a ” in web?');
  const long = question('/' + 'folder/'.repeat(500) + 'important.txt');
  assert.ok(long.includes('/important.txt”') && long.includes(' … ') && long.length < 800);
  assert.equal(question('/srv/\u202etxt.exe'), 'Permanently delete “/srv/�txt.exe” in web?');
});

test('only valid requests reach the container', async () => {
  const state = setup();
  await assert.rejects(state.invoke('container:write', null, '-v', '/a', 'x', revision, 'utf8'), /valid container/);
  await assert.rejects(state.invoke('container:write', null, 'web', 'a', 'x', revision, 'utf8'), /absolute path/);
  await assert.rejects(state.invoke('container:write', null, 'web', '/', 'x', revision, 'utf8'), /inside a folder/);
  await assert.rejects(state.invoke('container:write', null, 'web', '/a', 'x', '4:1;reboot:33188', 'utf8'), /Invalid editor save/);
  await assert.rejects(state.invoke('container:write', null, 'web', '/a', 'x', '9999999:1700000000:33188', 'utf8'), /up to 1 MiB/);
  await assert.rejects(state.invoke('container:write', null, 'web', '/a', 'x'.repeat(1024 * 1024 + 1), revision, 'utf8'), /Invalid editor save/);
  for (const name of ['', ' ', '.', '..', 'a/b', 'a\nb', 'a\0', 'x'.repeat(256), null]) {
    assert.throws(() => checkName(name), /name without a slash/, String(name));
    await assert.rejects(state.invoke('container:create', null, 'web', '/srv', name, false), /name without a slash/);
    await assert.rejects(state.invoke('container:rename', null, 'web', '/srv/a', name), /name without a slash/);
  }
  await assert.rejects(state.invoke('container:rename', null, 'web', '/', 'x'), /inside a folder/);
  await assert.rejects(state.invoke('container:delete', null, 'web', '/'), /inside a folder/);
  assert.deepEqual([state.calls, state.confirms], [[], []]);
  assert.equal(statRevision(revision), '4:1700000000:81a4');
});

test('create, rename and delete name their item, and delete asks first', async () => {
  const state = setup();
  assert.equal(await state.invoke('container:create', null, 'web', '/srv', '-new', false), '/srv/-new');
  assert.equal(await state.invoke('container:create', null, 'web', '/', 'dir', true), '/dir');
  assert.equal(await state.invoke('container:rename', null, 'web', '/srv/-new', 'b'), '/srv/b');
  state.answer = false;
  assert.equal(await state.invoke('container:delete', null, 'web', '/srv/b'), false);
  assert.equal(state.calls.length, 3);
  state.answer = true;
  assert.equal(await state.invoke('container:delete', null, 'web', '/srv/b'), true);
  assert.deepEqual(state.calls.map(call => call.args), [['create', '/srv/-new', 'file'], ['create', '/dir', 'folder'], ['rename', '/srv/-new', 'b'], ['delete', '/srv/b']]);
  assert.deepEqual(state.confirms, Array(2).fill(['container-delete', '/srv/b', 'web']));
  state.reply = 'mount';
  await assert.rejects(state.invoke('container:delete', null, 'web', '/data'), /\/data is a mounted volume or holds one/);
});

// The helper itself with this system's shells. It needs GNU or busybox stat and /proc, so Linux only.
const unsupported = process.platform === 'linux' ? false : 'needs a Linux shell with GNU or busybox tools';
for (const shell of [['sh'], ['dash'], ['bash'], ['busybox', 'sh']]) {
  let skip = unsupported;
  if (!skip) {
    try { execFileSync(shell[0], [...shell.slice(1), '-c', 'true'], { stdio: 'ignore' }); } catch { skip = shell.join(' ') + ' is not installed'; }
  }
  test('the edit helper changes files with ' + shell.join(' '), { skip }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-edit-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'a b', '-n $x.txt');
    const edit = (args, input = '') => execFileSync(shell[0], [...shell.slice(1), '-c', editHelper, 'jovterm', ...args], { input }).toString().trim();
    const now = async target => { const info = await fs.stat(target); return info.size + ':' + Math.floor(info.mtimeMs / 1000) + ':' + info.mode.toString(16); };
    const save = async (target, text, options = {}) => edit(['write', target, options.revision ?? await now(target), String(options.length ?? Buffer.byteLength(text)), 'test'], text);
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, 'one\n', { mode: 0o640 });
    assert.match(await save(file, 'two `id` $x\n'), /^saved 12 \d+ 81a0 (layer|volume)$/);
    assert.equal(await fs.readFile(file, 'utf8'), 'two `id` $x\n');
    assert.equal((await fs.stat(file)).mode & 0o777, 0o640);
    assert.equal(await save(file, 'x', { revision: '1:1:81a0' }), 'changed');
    assert.equal(await save(file, 'cut', { length: 10 }), 'short');
    assert.equal(await fs.readFile(file, 'utf8'), 'two `id` $x\n');
    // A link and a second name of the same file both survive a save.
    await fs.symlink(file, path.join(root, 'link'));
    await fs.link(file, path.join(root, 'second'));
    assert.match(await save(path.join(root, 'link'), 'three\n'), /^saved 6 /);
    assert.equal(await fs.readFile(path.join(root, 'second'), 'utf8'), 'three\n');
    assert.equal((await fs.lstat(path.join(root, 'link'))).isSymbolicLink(), true);
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['-n $x.txt']);
    assert.equal(edit(['write', root, '1:1:1', '1', 'test'], 'x'), 'special');
    assert.equal(edit(['write', path.join(root, 'none'), '1:1:1', '1', 'test'], 'x'), 'missing');
    // An owner's set-user-ID stays, though writing drops it.
    await fs.writeFile(path.join(root, 'mode'), 'abcd');
    await fs.chmod(path.join(root, 'mode'), 0o6755);
    assert.match(await save(path.join(root, 'mode'), 'efgh'), /^saved 4 \d+ 8ded /);
    assert.equal((await fs.stat(path.join(root, 'mode'))).mode & 0o7777, 0o6755);
    await fs.rm(path.join(root, 'mode'));
    const fresh = path.join(root, '-new');
    assert.deepEqual([edit(['create', fresh, 'file']), edit(['create', fresh, 'file']), edit(['create', path.join(root, 'dir'), 'folder'])], ['done', 'exists', 'done']);
    assert.deepEqual([edit(['rename', fresh, 'dir']), edit(['rename', fresh, '-r']), edit(['rename', fresh, 'x'])], ['exists', 'done', 'missing']);
    assert.deepEqual([edit(['delete', path.join(root, 'link')]), edit(['delete', path.join(root, 'a b')]), edit(['delete', '/proc'])], ['done', 'done', process.getuid() === 0 ? 'mount' : 'denied']);
    assert.deepEqual((await fs.readdir(root)).sort(), ['-r', 'dir', 'second']);
  });

  test('a write that fails is never reported as saved, also with a text of the same length, with ' + shell.join(' '), { skip }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-edit-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const folder = path.join(root, 'app');
    const file = path.join(folder, 'port');
    await fs.mkdir(folder);
    await fs.mkdir(path.join(root, 'bin'));
    // A `cat` that works as often as the test says, then fails without writing.
    const real = execFileSync('sh', ['-c', 'command -v cat']).toString().trim();
    await fs.writeFile(path.join(root, 'bin', 'cat'), '#!/bin/sh\nif [ -s "$LEFT" ]; then : > "$LEFT"; exec ' + real + ' "$@"; fi\nexit 1\n', { mode: 0o755 });
    const save = async (works, script = editHelper) => {
      await fs.writeFile(path.join(root, 'left'), works ? '1' : '');
      const info = await fs.stat(file);
      return execFileSync(shell[0], [...shell.slice(1), '-c', script, 'jovterm', 'write', file, info.size + ':' + Math.floor(info.mtimeMs / 1000) + ':' + info.mode.toString(16), '4', 'test'],
        { input: '9090', env: { ...process.env, PATH: path.join(root, 'bin') + ':' + process.env.PATH, LEFT: path.join(root, 'left') } }).toString().trim();
    };
    await fs.writeFile(file, '8080');
    // busybox runs its own cat whatever the PATH says.
    if (shell[0] !== 'busybox') {
      assert.equal(await save(false), 'short');
      assert.equal(await fs.readFile(file, 'utf8'), '8080');
      assert.deepEqual(await fs.readdir(folder), ['port']);
      // A second name makes it write in place, where the second `cat` fails: the whole text stays beside the file.
      await fs.link(file, path.join(root, 'second'));
      assert.equal(await save(true), 'partial ' + path.join(folder, '.jovterm-test.tmp'));
      assert.equal(await fs.readFile(path.join(folder, '.jovterm-test.tmp'), 'utf8'), '9090');
    }
  });

  test('mounts are found whatever their names, with ' + shell.join(' '), { skip }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-edit-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const table = path.join(root, 'mountinfo');
    // The kernel writes a space, tab, line break and backslash as octal; a digit can follow.
    const escaped = value => value.replace(/[ \t\n\\#]/g, char => '\\' + char.charCodeAt(0).toString(8).padStart(3, '0'));
    const run = (...args) => execFileSync(shell[0], [...shell.slice(1), '-c', editHelper.replaceAll('/proc/self/mountinfo', table), 'jovterm', ...args], { input: 'x' }).toString().trim();
    for (const name of ['data 2', 'a#1', 'b\\040', 'tab\t7', '[x]*', 'end\n', ' lead']) {
      const mount = path.join(root, name, 'volume 3');
      await fs.mkdir(mount, { recursive: true });
      await fs.writeFile(path.join(mount, 'f'), 'keep');
      await fs.writeFile(table, '1 0 0:1 / / rw - overlay overlay rw\n2 1 0:2 /v ' + escaped(mount) + ' rw - ext4 /dev/sda rw\n');
      for (const target of [mount, path.join(root, name)]) {
        assert.equal(run('delete', target), 'mount', JSON.stringify(target));
        assert.equal(run('rename', target, 'other'), 'mount', JSON.stringify(target));
      }
      const info = await fs.stat(path.join(mount, 'f'));
      assert.match(run('write', path.join(mount, 'f'), '4:' + Math.floor(info.mtimeMs / 1000) + ':' + info.mode.toString(16), '1', 'test'), / volume$/);
      assert.equal(run('delete', path.join(mount, 'f')), 'done');
    }
    // Without a readable table nothing is deleted.
    await fs.rm(table);
    assert.equal(run('delete', path.join(root, 'data 2')), 'mount');
    assert.ok((await fs.stat(path.join(root, 'data 2'))).isDirectory());
  });
}
