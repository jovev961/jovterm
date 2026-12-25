'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { extractTar } = require('../src/main/tar-stream');

const windows = process.platform === 'win32';

// A small tar writer, so every fixture is readable here.
function header(name, options = {}) {
  const block = Buffer.alloc(512);
  Buffer.from(name).copy(block, 0, 0, 100);
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  if (options.sizeField) options.sizeField.copy(block, 124);
  else block.write((options.size ?? 0).toString(8).padStart(11, '0') + '\0', 124);
  block.write('00000000000\0', 136);
  block.write(options.type ?? '0', 156, 'latin1');
  block.write(options.link ?? '', 157, 100);
  block.write(options.magic ?? 'ustar\x0000', 257, 'latin1');
  if (options.prefix) block.write(options.prefix, 345, 155);
  block.write('        ', 148);
  const sum = block.reduce((total, byte) => total + byte, 0) + (options.wrongSum ? 1 : 0);
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

function padded(data) {
  return Buffer.concat([data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function entry(name, data = '', options = {}) {
  const content = Buffer.from(data);
  return Buffer.concat([header(name, { size: content.length, ...options }), padded(content)]);
}

const folder = (name, options) => entry(name, '', { type: '5', ...options });
const finish = Buffer.alloc(1024);
const archive = (...parts) => Buffer.concat([...parts, finish]);

function record(key, value) {
  const body = Buffer.concat([Buffer.from(' ' + key + '='), Buffer.from(value), Buffer.from('\n')]);
  let length = body.length + 1;
  while (String(length).length + body.length !== length) length = String(length).length + body.length;
  return Buffer.concat([Buffer.from(String(length)), body]);
}

const pax = (values, type = 'x') => entry('PaxHeaders.0/x', Buffer.concat(Object.entries(values).map(([key, value]) => record(key, value))), { type });
const gnuLong = (name, type = 'L') => entry('././@LongLink', name + '\0', { type, magic: 'ustar  \0' });

function base256(value) {
  const field = Buffer.alloc(12);
  field.writeBigUInt64BE(BigInt(value), 4);
  field[0] |= 0x80;
  return field;
}

function chunked(buffer, size = 65536) {
  const state = { pulls: 0, returned: false, finished: false };
  state.source = (async function* () {
    try {
      for (let offset = 0; offset < buffer.length; offset += size) {
        state.pulls++;
        yield buffer.subarray(offset, offset + size);
      }
      state.finished = true;
    } finally {
      state.returned = !state.finished;
    }
  })();
  return state;
}

const newBudget = () => ({ entries: 0, bytes: 0, created: [], cancelled: false });

async function workspace(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-tar-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function setup(t) {
  const directory = await workspace(t);
  const target = path.join(directory, 'copy');
  const budget = newBudget();
  const extract = (buffer, options = {}, size) => extractTar(chunked(buffer, size).source, { target, budget, ...options });
  return { directory, target, budget, extract };
}

const missing = target => assert.rejects(fs.lstat(target), { code: 'ENOENT' });

test('a single file takes the target name', async t => {
  const { target, budget, extract } = await setup(t);
  assert.deepEqual(await extract(archive(entry('hosts', 'hello'))), { kind: 'file', entries: 1, bytes: 5, skipped: 0 });
  assert.equal(await fs.readFile(target, 'utf8'), 'hello');
  assert.deepEqual(budget, { entries: 1, bytes: 5, created: [target], cancelled: false });
});

test('a tree unpacks the same for every chunk size and records what it created in order', async t => {
  const directory = await workspace(t);
  const large = Buffer.alloc(3000, 'abcdefg');
  const buffer = archive(folder('etc/'), entry('etc/empty'), folder('etc/sub/'), entry('etc/sub/large.bin', large), entry('etc/sub/block', Buffer.alloc(512, 'z')), folder('etc/none/'), entry('etc/žluť.txt', 'last'));
  for (const size of [1, 511, 512, 513, 1 << 20]) {
    const target = path.join(directory, 'copy' + size);
    const budget = newBudget();
    const state = chunked(buffer, size);
    assert.deepEqual(await extractTar(state.source, { target, budget }), { kind: 'folder', entries: 7, bytes: 3516, skipped: 0 });
    assert.equal(state.finished, true, 'the producer ends by itself');
    assert.deepEqual(await fs.readFile(path.join(target, 'sub', 'large.bin')), large);
    assert.equal((await fs.stat(path.join(target, 'sub', 'block'))).size, 512);
    assert.equal((await fs.stat(path.join(target, 'empty'))).size, 0);
    assert.deepEqual(await fs.readdir(path.join(target, 'none')), []);
    assert.equal(await fs.readFile(path.join(target, 'žluť.txt'), 'utf8'), 'last');
    assert.deepEqual(budget.created, [
      target, path.join(target, 'empty'), path.join(target, 'sub'), path.join(target, 'sub', 'large.bin'),
      path.join(target, 'sub', 'block'), path.join(target, 'none'), path.join(target, 'žluť.txt'),
    ]);
  }
});

test('long names come from the ustar prefix, PAX and GNU headers', async t => {
  const { target, extract } = await setup(t);
  const long = 'n'.repeat(150);
  await extract(archive(
    folder('top/'), folder('top/a/'),
    entry('prefixed', '1', { prefix: 'top/a' }),
    pax({ path: 'top/a/' + long + '-pax', 'SCHILY.xattr.user.x': Buffer.from([0xff, 0, 0x3d, 10]), mtime: '1.5' }), entry('short', '2'),
    gnuLong('top/a/' + long + '-gnu'), gnuLong('unused', 'K'), entry('short', '3', { magic: 'ustar  \0' }),
    // GNU keeps other values where ustar has the prefix.
    entry('top/a/gnu', '4', { magic: 'ustar  \0', prefix: 'junk' }),
    entry('top/a/after', '5'),
  ));
  const read = name => fs.readFile(path.join(target, 'a', name), 'utf8');
  assert.deepEqual(await Promise.all(['prefixed', long + '-pax', long + '-gnu', 'gnu', 'after'].map(read)), ['1', '2', '3', '4', '5']);
});

test('sizes come from PAX and base-256 fields', async t => {
  const { target, extract } = await setup(t);
  const result = await extract(archive(
    folder('top/'),
    pax({ size: '3' }), header('top/pax', { size: 0 }), padded(Buffer.from('abc')),
    header('top/gnu', { sizeField: base256(4) }), padded(Buffer.from('defg')),
    pax({ size: '2' }, 'g'), header('top/global', { size: 0 }), padded(Buffer.from('hi')),
    pax({ size: '' }), entry('top/own', 'four'),
  ));
  assert.equal(result.bytes, 13);
  const texts = await Promise.all(['pax', 'gnu', 'global', 'own'].map(name => fs.readFile(path.join(target, name), 'utf8')));
  assert.deepEqual(texts, ['abc', 'defg', 'hi', 'four']);
});

test('invalid numbers and extended headers are refused', async t => {
  const { target, budget, extract } = await setup(t);
  const negative = Buffer.alloc(12, 0xff);
  const cases = {
    'a negative size': header('x', { sizeField: negative }),
    'a size over the safe range': header('x', { sizeField: base256(2n ** 60n) }),
    'a size that is not octal': header('x', { sizeField: Buffer.from('00000000009\0') }),
    'a negative PAX size': Buffer.concat([pax({ size: '-1' }), entry('x')]),
    'a PAX size over the safe range': Buffer.concat([pax({ size: '99999999999999999999' }), entry('x')]),
    'a record longer than its header': Buffer.concat([entry('p', '99 path=x\n', { type: 'x' }), entry('x')]),
    'a record without a line end': Buffer.concat([entry('p', '8 path=x\n', { type: 'x' }), entry('x')]),
    'a record without a key': Buffer.concat([entry('p', '5 =x\n', { type: 'x' }), entry('x')]),
    'a record without a length': Buffer.concat([entry('p', 'path=x\n', { type: 'x' }), entry('x')]),
    'an extended header over 1 MiB': header('p', { type: 'x', size: 1024 * 1024 + 1 }),
    'a path over 4096 characters': Buffer.concat([pax({ path: 'x'.repeat(4097) }), entry('x')]),
    'one zero block': Buffer.concat([Buffer.alloc(512), entry('x')]),
  };
  for (const [name, buffer] of Object.entries(cases)) await assert.rejects(extract(archive(buffer)), /^Error: The copy could not be read: /, name);
  assert.deepEqual(budget.created, []);
  await missing(target);
});

test('links and special files are skipped and counted', async t => {
  const { target, budget, extract } = await setup(t);
  const result = await extract(archive(
    folder('top/'),
    entry('top/soft', '', { type: '2', link: '/etc/passwd' }),
    // Links carry no data, even with a size.
    header('top/hard', { type: '1', link: 'top/x', size: 700 }),
    entry('top/char', '', { type: '3' }), entry('top/block', '', { type: '4' }), entry('top/pipe', '', { type: '6' }),
    entry('top/unknown', 'data of an unknown type', { type: 'Z' }),
    entry('top/file', 'kept'),
  ));
  assert.deepEqual(result, { kind: 'folder', entries: 2, bytes: 4, skipped: 6 });
  assert.deepEqual(await fs.readdir(target), ['file']);
  assert.equal(budget.entries, 2);
});

test('a further name of a copied file becomes a copy of it, any other hard link is left out', async t => {
  const { target, budget, extract } = await setup(t);
  const long = 'top/' + 'n'.repeat(120);
  const result = await extract(archive(
    folder('top/'), entry('top/git', 'binary'), header('top/git-add', { type: '1', link: 'top/git' }),
    pax({ path: long }), entry('top/short', 'long'), pax({ linkpath: long }), header('top/by-pax', { type: '1', link: 'top/git' }),
    gnuLong(long, 'K'), header('top/by-gnu', { type: '1', link: 'top/git' }),
    header('top/outside', { type: '1', link: '/etc/passwd' }), header('top/up', { type: '1', link: '../secret' }), header('top/later', { type: '1', link: 'top/after' }),
    entry('top/after', 'x'),
  ));
  assert.deepEqual(result, { kind: 'folder', entries: 7, bytes: 6 + 6 + 4 + 4 + 4 + 1, skipped: 3 });
  assert.equal(budget.created.length, 7);
  for (const [name, text] of [['git', 'binary'], ['git-add', 'binary'], ['by-pax', 'long'], ['by-gnu', 'long'], ['after', 'x']]) {
    assert.equal(await fs.readFile(path.join(target, name), 'utf8'), text, name);
  }
  assert.equal((await fs.stat(path.join(target, 'git'))).nlink, 1);
});

test('nothing is written below a skipped link or a folder the copy did not create', async t => {
  const { target, extract } = await setup(t);
  await assert.rejects(extract(archive(folder('top/'), entry('top/link', '', { type: '2', link: '/tmp' }), entry('top/link/evil', 'x'))), /folder was not copied: "top\/link\/evil"/);
  assert.deepEqual(await fs.readdir(target), []);
  await fs.rm(target, { recursive: true });
  await assert.rejects(extract(archive(folder('top/'), entry('top/file'), entry('top/file/evil', 'x'))), /folder was not copied/);
  await fs.rm(target, { recursive: true });
  await assert.rejects(extract(archive(entry('top'), entry('top/evil', 'x'))), /folder was not copied/);
});

test('paths that leave the copied item are refused', async t => {
  const { directory, target, extract } = await setup(t);
  for (const name of ['../x', '/x', 'a/../../x', '..', '.', './x', 'top/../x', 'top/./x', 'top//x', 'top/..', '/top/x', 'top/file/', 'top/a\0b']) {
    // A PAX path carries every name as it is; NUL would end one in the plain header.
    await assert.rejects(extract(archive(folder('top/'), pax({ path: name }), entry('x', 'evil'))), /unsafe path/, name);
    await fs.rm(target, { recursive: true });
    await assert.rejects(extract(archive(pax({ path: name }), entry('x', 'evil'))), /unsafe path|outside the copied folder/, name);
    await missing(target);
  }
  await assert.rejects(extract(archive(folder('top/'), entry('other', 'evil'))), /outside the copied folder: "other"/);
  await fs.rm(target, { recursive: true });
  await assert.rejects(extract(archive(entry('top/x', 'evil'))), /outside the copied folder/);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('backslashes and drive letters follow the rules of this system', async t => {
  const { directory, target, extract } = await setup(t);
  for (const name of ['C:\\x', 'a\\..\\b', '..\\x', '\\x']) {
    const nested = extract(archive(folder('top/'), entry('top/' + name, 'data')));
    if (windows) await assert.rejects(nested, /unsafe path/, name);
    else {
      // Elsewhere a backslash is an ordinary character of a name.
      await nested;
      assert.deepEqual(await fs.readdir(target), [name]);
    }
    await fs.rm(target, { recursive: true });
    const single = extract(archive(entry(name, 'data')));
    if (windows) await assert.rejects(single, /unsafe path/, name);
    else await single;
    await fs.rm(target, { force: true });
    assert.deepEqual(await fs.readdir(directory), []);
  }
});

test('names this system cannot store are refused by name', async t => {
  const { target, extract } = await setup(t);
  await assert.rejects(extract(archive(folder('top/'), entry('top/line\nbreak', 'x'))), /The name of "top\/line\?break" cannot be used on this computer/);
  await fs.rm(target, { recursive: true });
  const names = ['a:b', 'con', 'aux.txt', 'dot.', 'what?'];
  if (!windows) {
    await extract(archive(folder('top/'), ...names.map(name => entry('top/' + name))));
    assert.deepEqual((await fs.readdir(target)).sort(), [...names].sort());
    return;
  }
  for (const name of names) {
    await assert.rejects(extract(archive(folder('top/'), entry('top/' + name))), /cannot be used on this computer/, name);
    await fs.rm(target, { recursive: true });
  }
});

test('names that are not UTF-8 are refused', async t => {
  const { target, extract } = await setup(t);
  const bad = Buffer.from([0x62, 0xff, 0x64]);
  await assert.rejects(extract(archive(entry(bad, 'x'))), /unreadable/);
  await assert.rejects(extract(archive(pax({ path: bad }), entry('x', 'x'))), /unreadable/);
  await missing(target);
});

test('a link or special file cannot be the copied item', async t => {
  const { target, budget, extract } = await setup(t);
  for (const type of ['1', '2', '3', '4', '6']) {
    await assert.rejects(extract(archive(entry('top', '', { type, link: '/etc' }))), { message: 'Only files and folders can be copied, not links.' });
  }
  assert.deepEqual(budget.created, []);
  await missing(target);
});

test('an item that appears twice is an error, a repeated folder is not', async t => {
  const { directory, target, extract } = await setup(t);
  await assert.rejects(extract(archive(folder('top/'), entry('top/a', 'first'), entry('top/a', 'second'))), /An item named "top\/a" appears twice/);
  assert.equal(await fs.readFile(path.join(target, 'a'), 'utf8'), 'first');
  await fs.rm(target, { recursive: true });
  await assert.rejects(extract(archive(entry('top', 'first'), entry('top', 'second'))), /appears twice/);
  await fs.rm(target);
  await extract(archive(folder('top/'), folder('top/'), folder('top/a/'), folder('top/a/'), entry('top/a/b')));
  await fs.rm(target, { recursive: true });

  // Whether names differing only in case collide is up to the file system.
  await fs.writeFile(path.join(directory, 'probe'), '');
  const insensitive = await fs.stat(path.join(directory, 'PROBE')).then(() => true, () => false);
  for (const make of [entry, folder]) {
    const both = extract(archive(folder('top/'), make('top/readme'), make('top/README')));
    if (insensitive) await assert.rejects(both, /An item named "top\/README" appears twice/);
    else await both;
    await fs.rm(target, { recursive: true });
  }
});

test('an existing item at the target is left alone', async t => {
  const { target, budget, extract } = await setup(t);
  await fs.writeFile(target, 'mine');
  await assert.rejects(extract(archive(entry('top', 'theirs'))), { message: 'An item with that name already exists.' });
  await assert.rejects(extract(archive(folder('top/'))), { message: 'An item with that name already exists.' });
  assert.equal(await fs.readFile(target, 'utf8'), 'mine');
  assert.deepEqual(budget.created, []);
});

test('an existing link at the target is not followed', { skip: windows && 'creating links needs a privilege on Windows' }, async t => {
  const { directory, target, extract } = await setup(t);
  const outside = path.join(directory, 'outside');
  await fs.symlink(outside, target);
  await assert.rejects(extract(archive(entry('top', 'theirs'))), /already exists/);
  await missing(outside);
});

test('a stream that ends early is an error wherever it is cut', async t => {
  const { target, extract } = await setup(t);
  const whole = Buffer.concat([folder('top/'), pax({ path: 'top/a' }), entry('x', Buffer.alloc(600, 'x')), finish]);
  for (const length of [0, 100, 512, 700, 1024, 1536, 1700, 2048, 2600, 2700, whole.length - 1024, whole.length - 512, whole.length - 1]) {
    await assert.rejects(extract(whole.subarray(0, length)), { message: 'The copy ended before it was complete.' }, String(length));
    await fs.rm(target, { recursive: true, force: true });
  }
  await extract(whole);
});

test('an archive without an entry, or with a header for a missing one, is an error', async t => {
  const { extract } = await setup(t);
  await assert.rejects(extract(finish), { message: 'The copy contains no file or folder.' });
  await assert.rejects(extract(archive(pax({ path: 'x' }))), { message: 'The copy ended before it was complete.' });
});

test('a wrong checksum is an error', async t => {
  const { target, extract } = await setup(t);
  await assert.rejects(extract(archive(entry('top', 'x', { wrongSum: true }))), /wrong checksum/);
  await missing(target);
});

test('what follows the end marker is ignored, and an endless producer is stopped', async t => {
  const { target, extract } = await setup(t);
  await extract(Buffer.concat([archive(entry('top', 'x')), entry('../evil', 'x'), Buffer.alloc(9000, 'junk')]));
  await fs.rm(target);
  const state = chunked(Buffer.concat([archive(entry('top', 'x')), Buffer.alloc(3 * 1024 * 1024)]));
  await extractTar(state.source, { target, budget: newBudget() });
  assert.equal(state.returned, true);
});

test('the item and byte limits stop the copy', async t => {
  const { target, budget, extract } = await setup(t);
  await assert.rejects(extract(archive(folder('top/'), entry('top/a'), entry('top/b')), { entryLimit: 2 }), { message: 'Copies are limited to 2 items.' });
  assert.deepEqual(budget.created, [target, path.join(target, 'a')]);
  await fs.rm(target, { recursive: true });

  Object.assign(budget, newBudget());
  await assert.rejects(extract(archive(folder('top/'), entry('top/a', '123456'), entry('top/b', '12345')), { byteLimit: 10 }), { message: 'Copies are limited to 10 bytes.' });
  assert.deepEqual(await fs.readdir(target), ['a']);
  await fs.rm(target, { recursive: true });

  // The header alone is enough: its data is never asked for.
  Object.assign(budget, newBudget());
  await assert.rejects(extract(header('top', { sizeField: base256(1024 ** 3 + 1) })), { message: 'Copies are limited to 1 GiB.' });
  Object.assign(budget, newBudget(), { entries: 10000 });
  await assert.rejects(extract(archive(entry('top'))), { message: 'Copies are limited to 10000 items.' });
  await missing(target);
});

test('cancelling stops between chunks and releases the producer', async t => {
  const { directory, target, budget } = await setup(t);
  const buffer = archive(entry('top', Buffer.alloc(100 * 512)));
  let returned = false;
  let pulls = 0;
  const source = (async function* () {
    try {
      for (let offset = 0; offset < buffer.length; offset += 512) {
        if (++pulls === 5) budget.cancelled = true;
        yield buffer.subarray(offset, offset + 512);
      }
    } finally {
      returned = true;
    }
  })();
  await assert.rejects(extractTar(source, { target, budget }), { message: 'The copy was cancelled.' });
  assert.equal(pulls, 5);
  assert.equal(returned, true);
  assert.deepEqual(budget.created, [target]);
  // The file is closed, so the caller can remove it on Windows too.
  await fs.unlink(target);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('an error releases the producer, and a failing producer is reported', async t => {
  const { target, budget } = await setup(t);
  const state = chunked(Buffer.concat([archive(folder('top/'), entry('../x')), Buffer.alloc(4096)]), 512);
  await assert.rejects(extractTar(state.source, { target, budget }), /unsafe path/);
  assert.equal(state.returned, true);
  await fs.rmdir(target);
  const failing = (async function* () {
    yield folder('top/');
    throw new Error('No such container');
  })();
  await assert.rejects(extractTar(failing, { target, budget }), { message: 'No such container' });
});

test('the producer waits while a write is pending', async t => {
  const { target, budget } = await setup(t);
  const open = fs.open;
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    const write = handle.write.bind(handle);
    handle.write = async (...values) => {
      started();
      await gate;
      return write(...values);
    };
    return handle;
  });
  const state = chunked(archive(entry('top', Buffer.alloc(2048, 'x'))), 512);
  const done = extractTar(state.source, { target, budget });
  await writing;
  for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate);
  assert.equal(state.pulls, 2, 'the header and the chunk being written');
  release();
  await done;
  assert.equal((await fs.stat(target)).size, 2048);
});

const noTar = spawnSync('tar', ['--version'], { windowsHide: true }).status !== 0 && 'tar is not installed';
test('the output of the system tar unpacks', { skip: noTar }, async t => {
  const { directory, target, budget } = await setup(t);
  const long = path.join('top', 'd'.repeat(90), 'e'.repeat(90));
  await fs.mkdir(path.join(directory, long), { recursive: true });
  await fs.writeFile(path.join(directory, long, 'f'.repeat(120)), 'deep');
  await fs.writeFile(path.join(directory, 'top', 'large.bin'), Buffer.alloc(200000, 'large'));
  // macOS would add ._ files for extended attributes.
  const child = spawn('tar', ['-cf', '-', 'top'], { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const result = await extractTar(child.stdout, { target, budget });
  assert.deepEqual(result, { kind: 'folder', entries: 5, bytes: 200004, skipped: 0 });
  assert.equal(await fs.readFile(path.join(target, 'd'.repeat(90), 'e'.repeat(90), 'f'.repeat(120)), 'utf8'), 'deep');
  assert.deepEqual(await fs.readFile(path.join(target, 'large.bin')), await fs.readFile(path.join(directory, 'top', 'large.bin')));
});
