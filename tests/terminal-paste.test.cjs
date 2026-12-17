'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pasteNeedsCheck, pastePreview, joinPastedLines, continuationFor, pastePreviewLines, pastePreviewColumns } = require('../src/renderer/core/terminal-paste');

test('paste check asks only for line breaks without bracketed paste', () => {
  assert.equal(pasteNeedsCheck('git status', false), false);
  assert.equal(pasteNeedsCheck('a\tb', false), false);
  assert.equal(pasteNeedsCheck('rm -rf build\n', false), true);
  assert.equal(pasteNeedsCheck('one\r\ntwo', false), true);
  assert.equal(pasteNeedsCheck('one\rtwo', false), true);
  assert.equal(pasteNeedsCheck('one\ntwo', true), false);
  assert.equal(pasteNeedsCheck('', false), false);
  assert.equal(pasteNeedsCheck(undefined, false), false);
});

test('preview lists the lines and notes a trailing line break', () => {
  const preview = pastePreview('one\r\ntwo\n');
  assert.deepEqual(preview.lines.map(line => line.text), ['one', 'two']);
  assert.equal(preview.count, 2);
  assert.equal(preview.more, 0);
  assert.equal(preview.trailing, true);
  const single = pastePreview('ls -la\n');
  assert.equal(single.count, 1);
  assert.equal(single.trailing, true);
  assert.equal(pastePreview('a\nb').trailing, false);
});

test('preview is bounded in lines and columns', () => {
  const text = Array.from({ length: pastePreviewLines + 25 }, (_, index) => 'line ' + index).join('\n');
  const preview = pastePreview(text);
  assert.equal(preview.lines.length, pastePreviewLines);
  assert.equal(preview.more, 25);
  assert.equal(preview.count, pastePreviewLines + 25);
  const wide = pastePreview('x'.repeat(pastePreviewColumns + 50) + '\n');
  assert.equal(wide.lines[0].text.length, pastePreviewColumns + 1);
  assert.ok(wide.lines[0].text.endsWith('…'));
});

test('preview shows control characters as symbols', () => {
  const preview = pastePreview('echo hi\x1b[201~\nrm\x07 -x\x7f\n\tindented');
  assert.equal(preview.lines[0].text, 'echo hi\u241b[201~');
  assert.equal(preview.lines[0].control, true);
  assert.equal(preview.lines[1].text, 'rm\u2407 -x\u2421');
  assert.equal(preview.lines[2].text, '\tindented');
  assert.equal(preview.lines[2].control, false);
});

test('joining removes continuations, blank lines and trailing breaks', () => {
  assert.equal(joinPastedLines('docker run \\\n  -p 80:80 \\\n  nginx\n'), 'docker run -p 80:80 nginx');
  assert.equal(joinPastedLines('Get-ChildItem `\r\n  -Recurse\r\n', '`'), 'Get-ChildItem -Recurse');
  assert.equal(joinPastedLines('dir ^\n  /s', '^'), 'dir /s');
  assert.equal(joinPastedLines('cd src\n\nnpm test\n\n'), 'cd src npm test');
  assert.equal(joinPastedLines('ls -la\n'), 'ls -la');
  // A continuation character of another shell stays.
  assert.equal(joinPastedLines('echo a`\nb'), 'echo a` b');
});

test('continuation follows the shell', () => {
  assert.equal(continuationFor({ profile: 'powershell' }), '`');
  assert.equal(continuationFor({ profile: 'pwsh' }), '`');
  assert.equal(continuationFor({ profile: 'cmd' }), '^');
  assert.equal(continuationFor({ profile: 'wsl' }), '\\');
  assert.equal(continuationFor({ profile: 'zsh' }), '\\');
  assert.equal(continuationFor({ profile: 'powershell', remote: { name: 'host' } }), '\\');
  assert.equal(continuationFor({ profile: 'powershell', container: { name: 'web' } }), '\\');
});
