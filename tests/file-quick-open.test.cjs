'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { quickOpenMatches, quickOpenRowLimit } = require('../src/renderer/widgets/file-quick-open.js');

test('without a query the nearest files come first, up to the row limit', () => {
  const files = Array.from({ length: 250 }, (_, index) => 'file-' + index);
  assert.deepEqual(quickOpenMatches(files, '  '), { rows: files.slice(0, quickOpenRowLimit), total: 250 });
  assert.equal(quickOpenMatches(files, 'file', 5).rows.length, 5);
  assert.equal(quickOpenMatches(files, 'file', 5).total, 250);
});

test('names rank over folders, and a name that starts with the query over one that holds it', () => {
  const files = ['app/readme.md', 'src/my-app.js', 'lib/other.js', 'src/App.js'];
  assert.deepEqual(quickOpenMatches(files, 'app').rows, ['src/App.js', 'src/my-app.js', 'app/readme.md']);
});

test('every word must match somewhere in the path, in any order', () => {
  const files = ['src/main/files.js', 'src/renderer/files.js', 'docs/main.md'];
  assert.deepEqual(quickOpenMatches(files, 'files main').rows, ['src/main/files.js']);
  assert.deepEqual(quickOpenMatches(files, 'nothing').rows, []);
});

test('either separator finds a path of any platform', () => {
  for (const file of ['src/main/files.js', 'src\\main\\files.js']) {
    for (const query of ['main/fi', 'main\\fi']) assert.deepEqual(quickOpenMatches([file, 'other'], query).rows, [file]);
  }
});

test('the script loads before the File Viewer that uses it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('file-quick-open.js') > 0 && html.indexOf('file-quick-open.js') < html.indexOf('file-widgets.js'));
});
