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
