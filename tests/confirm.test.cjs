'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { confirmation } = require('../src/main/confirm');

test('confirmations accept only known kinds and keep Cancel as the default', () => {
  const options = confirmation('delete-command', 'Build', undefined);
  assert.equal(options.message, 'Delete Build?');
  assert.deepEqual(options.buttons, ['Cancel', 'Delete']);
  assert.equal(options.defaultId, 0);
  assert.equal(options.cancelId, 0);
  assert.deepEqual(confirmation('replace-file', 'a.txt').buttons, ['Skip', 'Replace']);
  assert.equal(confirmation('format-disk', 'C:'), null);
  assert.equal(confirmation('delete-ssh', 42), null);
  assert.equal(confirmation('__proto__', 'x'), null);
});

test('names are cleaned and bounded, and close counts are validated', () => {
  assert.equal(confirmation('delete-snippet', 'a\nb\x07').message, 'Delete a b?');
  assert.equal(confirmation('delete-project', 'x'.repeat(500)).message.length, 'Delete ?'.length + 120);
  assert.equal(confirmation('delete-workspace', '  ').message, 'Delete this item?');
  assert.match(confirmation('close-workspace', 'Work', 1).detail, /running terminal will stop/);
  assert.match(confirmation('close-workspace', 'Work', 3).detail, /3 running terminals/);
  assert.equal(confirmation('close-workspace', 'Work', 0), null);
  assert.equal(confirmation('close-workspace', 'Work', 1.5), null);
});
