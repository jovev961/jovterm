'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// backgrounds.js only needs Electron at call time, so it loads without it.
const original = Module._load;
Module._load = function load(request, ...rest) { return request === 'electron' ? {} : original.call(this, request, ...rest); };
const backgrounds = require('../src/main/backgrounds');
Module._load = original;

test('byte ranges cover whole files, open ends, suffixes, and reject impossible ranges', () => {
  const { byteRange } = backgrounds;
  assert.deepEqual(byteRange(null, 100), { start: 0, end: 99, partial: false });
  assert.deepEqual(byteRange('bytes=10-', 100), { start: 10, end: 99, partial: true });
  assert.deepEqual(byteRange('bytes=10-500', 100), { start: 10, end: 99, partial: true });
  assert.deepEqual(byteRange('bytes=-20', 100), { start: 80, end: 99, partial: true });
  assert.equal(byteRange('bytes=100-', 100), null);
  assert.equal(byteRange('bytes=50-10', 100), null);
  assert.deepEqual(byteRange('bytes=0-1,5-6', 100), { start: 0, end: 99, partial: false });
});

test('only generated media names are served', () => {
  const { idPattern } = backgrounds;
  assert.ok(idPattern.test('0f8fad5b-d9cb-469f-a165-70867728950e.mp4'));
  for (const name of ['x.png', '0f8fad5b-d9cb-469f-a165-70867728950e.exe', '../0f8fad5b-d9cb-469f-a165-70867728950e.png', '0f8fad5b-d9cb-469f-a165-70867728950e.png.tmp']) {
    assert.ok(!idPattern.test(name), name);
  }
});

test('the library lists only saved copies and removes only a valid id inside its folder', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-backgrounds-'));
  const directory = path.join(root, 'backgrounds');
  await fs.mkdir(directory);
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e.png';
  await fs.writeFile(path.join(directory, id), Buffer.alloc(10));
  await fs.writeFile(path.join(directory, 'notes.txt'), 'x');
  await fs.writeFile(path.join(root, 'outside.png'), 'x');
  const handlers = {};
  backgrounds({ handle: (channel, action) => { handlers[channel] = action; }, protocol: { handle() {} }, dialog: {}, getWindow: () => null, directory });
  try {
    assert.deepEqual(await handlers['background:list'](), [{ id, size: 10 }]);
    for (const bad of ['../outside.png', 'notes.txt', 42, null]) await assert.rejects(handlers['background:remove'](bad));
    await handlers['background:remove'](id);
    assert.deepEqual(await handlers['background:list'](), []);
    await fs.access(path.join(root, 'outside.png'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
