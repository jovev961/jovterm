'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findHints, hintLabels, screenHints, labelHints } = require('../src/renderer/core/terminal-hints');

const found = text => findHints(text).map(hint => [hint.kind, hint.text]);

test('each kind of item is found as printed', () => {
  assert.deepEqual(found('see https://example.com/a_(b)?q=1#x, or (http://localhost:3000/).'), [['url', 'https://example.com/a_(b)?q=1#x'], ['url', 'http://localhost:3000/']]);
  assert.deepEqual(found('src/main/app.js:120:5: error in C:\\work\\a.ts(12,5)'), [['path', 'src/main/app.js:120:5'], ['path', 'C:\\work\\a.ts(12,5)']]);
  assert.deepEqual(found('/etc/hosts "/srv/my app/b.js:4"'), [['path', '/etc/hosts'], ['path', '/srv/my app/b.js:4']]);
  assert.deepEqual(found('5315de6..9bb2564 Merge'), [['hash', '5315de6'], ['hash', '9bb2564']]);
  assert.deepEqual(found('sha256:' + 'a1'.repeat(32)), [['hash', 'a1'.repeat(32)]]);
  assert.deepEqual(found('id 2efc2be4-0563-4c76-86f3-470281bbcc80'), [['id', '2efc2be4-0563-4c76-86f3-470281bbcc80']]);
  assert.deepEqual(found('10.0.0.1 192.168.1.4:8080 10.0.0.0/24.'), [['address', '10.0.0.1'], ['address', '192.168.1.4:8080'], ['address', '10.0.0.0/24']]);
  assert.deepEqual(found('::1 fe80::1%eth0 [::]:445 2001:db8::/32 fe80::2:'), [['address', '::1'], ['address', 'fe80::1%eth0'], ['address', '[::]:445'], ['address', '2001:db8::/32'], ['address', 'fe80::2']]);
  assert.deepEqual(found('pid 12345, localhost:8080 --port=3000'), [['number', '12345'], ['number', '8080'], ['number', '3000']]);
});

test('dates, times, versions, words and short numbers get no label', () => {
  assert.deepEqual(found('2026-12-22 12:05:33 12/05/2026 1.2.3 v1.2.3.4 999 and/or std::vector'), []);
  assert.deepEqual(found('defaced feedback 300.1.1.1 1234.56 0x7ffde012 aa:bb:cc:dd:ee:ff http://'), []);
  assert.deepEqual(found(''), []);
  assert.deepEqual(found(undefined), []);
});

test('an item inside another one is not labelled on its own', () => {
  assert.deepEqual(found('http://10.0.0.1:8080/src/a.js'), [['url', 'http://10.0.0.1:8080/src/a.js']]);
  assert.deepEqual(found('dist/app-5315de6.js'), [['path', 'dist/app-5315de6.js']]);
});

test('labels are unique, bounded and never the start of another', () => {
  assert.deepEqual(hintLabels(0), []);
  for (const count of [1, 26, 27, 300, 5000]) {
    const labels = hintLabels(count);
    assert.equal(labels.length, Math.min(count, 676));
    assert.equal(new Set(labels).size, labels.length);
    assert.ok(labels.every(label => /^[a-z]{1,2}$/.test(label)));
    assert.equal(new Set(labels.map(label => label.length)).size, 1);
  }
});

// Rows of cells as xterm gives them; a wide character takes two cells, the second of width 0.
function fakeBuffer(rows) {
  return {
    getLine(index) {
      const row = rows[index];
      if (!row) return undefined;
      const cells = [...row.text].flatMap(char => (/[\u{1F300}-\u{1FAFF}\u4e00-\u9fff]/u.test(char)
        ? [{ getChars: () => char, getWidth: () => 2 }, { getChars: () => '', getWidth: () => 0 }] : [{ getChars: () => char, getWidth: () => 1 }]));
      return { isWrapped: Boolean(row.wrapped), length: cells.length, getCell: x => cells[x] };
    },
  };
}

test('items keep their cells over wrapped rows, wide characters and the edges of the view', () => {
  const buffer = fakeBuffer([{ text: '中🚀 src/very' }, { text: '/long.js:3 x', wrapped: true }, { text: 'pid 4321' }, { text: 'src/中.js' }]);
  const all = screenHints(buffer, 0, 4);
  assert.deepEqual(all.map(hint => [hint.text, hint.row, hint.spans]), [
    ['src/very/long.js:3', 0, [{ row: 0, column: 5, width: 8 }, { row: 1, column: 0, width: 10 }]],
    ['4321', 2, [{ row: 2, column: 4, width: 4 }]],
    ['src/中.js', 3, [{ row: 3, column: 0, width: 9 }]],
  ]);
  // Scrolled so the view starts in the middle of the wrapped line.
  assert.deepEqual(screenHints(buffer, 1, 2).map(hint => [hint.text, hint.row, hint.spans]), [
    ['src/very/long.js:3', 0, [{ row: 0, column: 0, width: 10 }]],
    ['4321', 2, [{ row: 1, column: 4, width: 4 }]],
  ]);
});

test('the lowest item gets the first label and equal texts share one', () => {
  const buffer = fakeBuffer([{ text: '5315de6 1234' }, { text: '5315de6 9bb2564' }]);
  assert.deepEqual([...labelHints(screenHints(buffer, 0, 2))], [['9bb2564', 'f'], ['5315de6', 'j'], ['1234', 'd']]);
});
