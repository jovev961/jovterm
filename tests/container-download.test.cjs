'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Readable } = require('node:stream');
const registerContainerFiles = require('../src/main/container-files');
const registerDocker = require('../src/main/docker');
const { copiesSettled } = require('../src/main/local-copies');
const { containerArchive, containerReply } = require('../scripts/container-tree.cjs');

const tree = { srv: { app: { 'a.txt': 'new\n', 'big.bin': Buffer.alloc(300000, 7), docs: { 'one.md': '# One\n', sub: { 'two.md': 'two\n' }, latest: { link: 'one.md' } }, empty: {} } } };
const tick = () => new Promise(done => setTimeout(done, 10));

async function setup(t, options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-container-copy-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = { root, files: undefined, handlers: new Map(), opened: [], confirms: [], answer: true, streams: [] };
  state.files = registerContainerFiles({
    handle: (channel, action) => state.handlers.set(channel, action),
    exec: async (target, args) => { await options.looking?.(state); return { stdout: containerReply(tree, args) }; },
    open: async (target, args) => {
      state.opened.push({ target, args });
      const stream = options.stream?.(args) || Readable.from([containerArchive(tree, args)]);
      state.streams.push(stream);
      return stream;
    },
    grants: { check: async item => { if (item !== root && !item.startsWith(root + path.sep)) throw new Error('JovTerm does not have access to this location.'); return fs.realpath(item); } },
    confirm: async (kind, name) => { state.confirms.push([kind, name]); return state.answer; },
  });
  state.download = (filename, directory = root, copy = randomUUID(), container = 'web') => state.handlers.get('container:download')(null, copy, container, filename, directory);
  return state;
}

test('a file and a folder copy into a granted folder, without links', async t => {
  const state = await setup(t);
  assert.deepEqual(await state.download('/srv/app/a.txt'), { path: path.join(state.root, 'a.txt'), left: 0 });
  assert.deepEqual(state.opened[0], { target: null, args: ['cp', 'web:/srv/app/a.txt', '-'] });
  assert.equal(await fs.readFile(path.join(state.root, 'a.txt'), 'utf8'), 'new\n');
  assert.deepEqual(await state.download('/srv/app/docs'), { path: path.join(state.root, 'docs'), left: 1 });
  assert.deepEqual((await fs.readdir(path.join(state.root, 'docs'))).sort(), ['one.md', 'sub']);
  assert.equal(await fs.readFile(path.join(state.root, 'docs', 'sub', 'two.md'), 'utf8'), 'two\n');
  await state.download('/srv/app/empty');
  assert.deepEqual(await fs.readdir(path.join(state.root, 'empty')), []);
});

test('a file that is there is replaced only after the question, a folder never', async t => {
  const state = await setup(t);
  const file = path.join(state.root, 'a.txt');
  await fs.writeFile(file, 'old\n');
  state.answer = false;
  assert.equal(await state.download('/srv/app/a.txt'), null);
  assert.equal(await fs.readFile(file, 'utf8'), 'old\n');
  assert.equal(state.opened.length, 0, 'a skipped item is not read');
  state.answer = true;
  await state.download('/srv/app/a.txt');
  assert.equal(await fs.readFile(file, 'utf8'), 'new\n');
  assert.deepEqual(state.confirms, [['replace-file', 'a.txt'], ['replace-file', 'a.txt']]);
  await fs.mkdir(path.join(state.root, 'docs'));
  await fs.writeFile(path.join(state.root, 'docs', 'mine.txt'), 'mine');
  await assert.rejects(state.download('/srv/app/docs'), /already exists/);
  assert.deepEqual((await fs.readdir(state.root)).sort(), ['a.txt', 'docs']);
  assert.deepEqual(await fs.readdir(path.join(state.root, 'docs')), ['mine.txt']);
});

test('a copy that breaks off or is cancelled leaves nothing, and a file it would replace as it was', async t => {
  let stream;
  const state = await setup(t, { stream: args => {
    const bytes = containerArchive(tree, args);
    stream = new PassThrough();
    stream.write(bytes.subarray(0, 100000));
    return stream;
  } });
  const copy = randomUUID();
  const file = path.join(state.root, 'big.bin');
  await fs.writeFile(file, 'old');
  let pending = state.download('/srv/app/big.bin', state.root, copy);
  while (!stream) await tick();
  await tick();
  await assert.rejects(state.download('/srv/app/a.txt', state.root, copy), /already running/);
  assert.equal(await state.handlers.get('container:cancel')(copy), true);
  await assert.rejects(pending, /^Error: The copy was cancelled\.$/);
  assert.equal(stream.destroyed, true);
  assert.equal(await state.handlers.get('container:cancel')(copy), false);
  stream = undefined;
  pending = state.download('/srv/app/big.bin');
  while (!stream) await tick();
  stream.destroy(new Error('Error response from daemon: No such container: web'));
  await assert.rejects(pending, /^Error: NOCONTAINER: /);
  assert.deepEqual(await fs.readdir(state.root), ['big.bin']);
  assert.equal(await fs.readFile(file, 'utf8'), 'old');
});

test('a copy stopped before its command starts asks nothing and starts nothing', async t => {
  const copy = randomUUID();
  for (const stop of [state => state.handlers.get('container:cancel')(copy), state => state.files.stopAll()]) {
    const state = await setup(t, { looking: stop });
    await fs.writeFile(path.join(state.root, 'a.txt'), 'old');
    await assert.rejects(state.download('/srv/app/a.txt', state.root, copy), /was cancelled/);
    assert.deepEqual([state.confirms, state.opened, await fs.readdir(state.root)], [[], [], ['a.txt']]);
  }
});

test('the app can wait until a stopped copy has cleaned up', async t => {
  let stream;
  const state = await setup(t, { stream: args => { stream = new PassThrough(); stream.write(containerArchive(tree, args).subarray(0, 100000)); return stream; } });
  const pending = state.download('/srv/app/big.bin');
  pending.catch(() => {});
  while (!(await fs.readdir(state.root)).length) await tick();
  state.files.stopAll();
  await copiesSettled();
  assert.deepEqual(await fs.readdir(state.root), []);
  await assert.rejects(pending, /was cancelled/);
});

test('only valid requests reach Docker', async t => {
  const state = await setup(t);
  await assert.rejects(state.download('/srv/app/a.txt', path.dirname(state.root)), /does not have access/);
  await assert.rejects(state.download('/'), /inside a folder/);
  await assert.rejects(state.download('/srv/../etc/passwd'), /absolute path/);
  await assert.rejects(state.download('srv/app'), /absolute path/);
  await assert.rejects(state.download('/srv/app/a.txt', state.root, 'copy'), /Invalid copy request/);
  await assert.rejects(state.download('/srv/app/a.txt', state.root, randomUUID(), '-v'), /valid container/);
  await assert.rejects(state.download('/srv/app/a.txt', state.root, randomUUID(), 'web:/etc'), /valid container/);
  await assert.rejects(state.download('/srv/app/gone'), /gone/);
  assert.deepEqual(state.opened, []);
});

// The CLI's output as a stream, over a scripted process.
function cli() {
  const children = [];
  const docker = registerDocker({
    handle() {}, send() {}, confirm: async () => true,
    tools: {
      which: async () => '/usr/bin/docker',
      spawn: (file, args) => {
        const child = Object.assign(new EventEmitter(), { args, stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill() { child.killed = true; } });
        children.push(child);
        return child;
      },
    },
  });
  return { docker, children };
}

test('the CLI is held back while nobody reads, and its failure ends the stream', async () => {
  const { docker, children } = cli();
  const output = await docker.open({ context: 'lab' }, ['cp', 'web:/a', '-'], 'Docker could not copy a.');
  const [child] = children;
  assert.deepEqual(child.args, ['--context', 'lab', 'cp', 'web:/a', '-']);
  child.stdout.write(Buffer.alloc(64 * 1024, 1));
  child.stdout.write(Buffer.alloc(64 * 1024, 2));
  await tick();
  assert.equal(child.stdout.isPaused(), true);
  let size = 0;
  output.on('data', chunk => { size += chunk.length; });
  await tick();
  assert.equal(size, 128 * 1024);
  assert.equal(child.stdout.isPaused(), false);
  child.stderr.write('Error response from daemon: Could not find the file /a in container web');
  await tick();
  const failed = new Promise(done => output.once('error', done));
  child.emit('close', 1);
  assert.match((await failed).message, /Could not find the file/);
});

test('ending the stream early, or closing the window, stops the CLI', async () => {
  const { docker, children } = cli();
  const first = await docker.open(null, ['cp', 'web:/a', '-'], 'No.');
  first.destroy();
  await tick();
  assert.equal(children[0].killed, true);
  const second = await docker.open(null, ['cp', 'web:/a', '-'], 'No.');
  const failed = new Promise(done => second.once('error', done));
  docker.stopAll();
  assert.match((await failed).message, /window closed/);
  assert.equal(children[1].killed, true);
});
