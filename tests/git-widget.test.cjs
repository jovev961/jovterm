'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gitChangelists, gitChangelistName, gitChange } = require('../src/renderer/widgets/git/git-widget');

test('saved changelists keep valid unique names and paths, each path once', () => {
  const lists = gitChangelists([
    { name: 'Feature', paths: ['a.txt', 'lib/b.txt', 'a.txt', '../x', 'C:/abs', '/root', 'ok\u0007'] },
    { name: 'feature', paths: ['c.txt'] },
    { name: 'Changes', paths: ['d.txt'] },
    { name: ' padded', paths: [] },
    { name: 'Docs', paths: ['lib/b.txt', 'e.md'] },
    { name: 'x'.repeat(65), paths: [] },
    null,
    { name: 'Empty' },
  ]);
  assert.deepEqual(lists, [
    { name: 'Feature', paths: ['a.txt', 'lib/b.txt'] },
    { name: 'Docs', paths: ['e.md'] },
    { name: 'Empty', paths: [] },
  ]);
  assert.deepEqual(gitChangelists('nope'), []);
  assert.equal(gitChangelists(Array.from({ length: 40 }, (_, index) => ({ name: 'L' + index, paths: [] }))).length, 32);
  assert.equal(gitChangelistName('Line\nbreak'), false);
});

test('changes in nested repositories are keyed from the block repository', () => {
  const repo = { rel: 'libs/core', root: 'C:/work/libs/core' };
  const change = gitChange({ path: 'src/a.js', index: '.', worktree: 'M', kind: 'changed' }, repo);
  assert.equal(change.key, 'libs/core/src/a.js');
  assert.equal(change.path, 'src/a.js');
  assert.equal(change.root, repo.root);
  const top = gitChange({ path: 'lib', index: '.', worktree: 'M', kind: 'changed', submodule: { commit: true, modified: false, untracked: false } }, { rel: '', root: 'C:/work' });
  assert.equal(top.key, 'lib');
  assert.equal(top.submodule.commit, true);
});
