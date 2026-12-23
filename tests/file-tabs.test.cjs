'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openFileLimit, savedOpenFiles, fileAfterClose, fileTabFolders } = require('../src/renderer/widgets/file-tabs');

const systems = {
  win32: { root: 'C:\\work\\', separators: /[\\/]/, check: value => (/^[a-z]:[\\/]/i.test(value) ? value : undefined), same: (a, b) => a.toLowerCase() === b.toLowerCase() },
  darwin: { root: '/Users/me/work/', separators: /[\\/]/, check: value => (String(value).startsWith('/') ? value : undefined) },
  linux: { root: '/home/me/work/', separators: '/', check: value => (String(value).startsWith('/') ? value : undefined) },
};
const file = (root, name) => ({ name, path: root + name });

test('a layout without a list, or with one file, saves and restores no list', () => {
  for (const { root, check, same } of Object.values(systems)) {
    const only = file(root, 'a.txt');
    assert.equal(savedOpenFiles(undefined, only, check, same), undefined);
    assert.equal(savedOpenFiles([only], only, check, same), undefined);
    assert.equal(savedOpenFiles([only, file(root, 'b.txt')], { name: 'File Viewer', path: undefined }, check, same), undefined);
  }
});

test('the saved list keeps its order, drops invalid and repeated entries and any other field', () => {
  for (const { root, check, same } of Object.values(systems)) {
    const files = [file(root, 'b.txt'), { ...file(root, 'a.txt'), text: 'secret' }, file(root, 'b.txt'), null, 'x', { name: 'c.txt', path: 'relative/c.txt' }, { path: root + 'd.txt' }];
    assert.deepEqual(savedOpenFiles(files, file(root, 'a.txt'), check, same), [file(root, 'b.txt'), file(root, 'a.txt')]);
  }
});

test('paths that differ only in case are one file on Windows', () => {
  const { root, check, same } = systems.win32;
  const files = [file(root, 'B.txt'), file(root, 'A.TXT'), file(root, 'b.txt')];
  assert.deepEqual(savedOpenFiles(files, file(root, 'a.txt'), check, same), [file(root, 'B.txt'), file(root, 'a.txt')]);
});

test('the selected file is always in the list, also past the limit', () => {
  const { root, check } = systems.linux;
  const files = Array.from({ length: openFileLimit + 10 }, (_, index) => file(root, index + '.txt'));
  const missing = savedOpenFiles(files, file(root, 'x.txt'), check);
  assert.equal(missing.length, openFileLimit);
  assert.equal(missing[0].name, 'x.txt');
  const late = savedOpenFiles(files, files.at(-1), check);
  assert.equal(late.length, openFileLimit);
  assert.equal(late.at(-1).path, files.at(-1).path);
});

test('closing selects the next file, or the previous one at the end', () => {
  assert.equal(fileAfterClose(['a', 'b', 'c'], 1), 'c');
  assert.equal(fileAfterClose(['a', 'b', 'c'], 2), 'b');
  assert.equal(fileAfterClose(['a'], 0), undefined);
});

test('only files with the same name show their folder, as deep as needed', () => {
  for (const { root, separators } of Object.values(systems)) {
    const slash = root.at(-1);
    const at = (...parts) => ({ name: parts.at(-1), path: root + parts.join(slash) });
    assert.deepEqual(fileTabFolders([at('one', 'index.js'), at('two', 'index.js'), at('one', 'main.js')], separators), ['one', 'two', '']);
    assert.deepEqual(fileTabFolders([at('a', 'src', 'index.js'), at('b', 'src', 'index.js')], separators), ['a/src', 'b/src']);
  }
});
