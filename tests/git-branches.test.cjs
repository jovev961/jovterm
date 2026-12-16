'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gitBranchRows, gitBranchNameValid } = require('../src/renderer/widgets/git/git-branches');

const refs = {
  current: 'main',
  local: [{ name: 'main' }, { name: 'fix/a' }, { name: 'fix/deep/b' }, { name: 'release' }].map(branch => ({ upstream: null, ahead: 0, behind: 0, ...branch })),
  remote: [{ name: 'origin/main', remote: 'origin' }, { name: 'origin/fix/a', remote: 'origin' }],
  recent: ['fix/a'],
  tags: [],
};
const shape = rows => rows.map(row => (row.type === 'branch' ? '  '.repeat(row.depth) + row.label + (row.current ? '*' : '') : row.type === 'folder' ? '  '.repeat(row.depth) + row.label + '/' + (row.open ? '' : '+') : '# ' + row.label));

test('branch rows: recent, then local and remote folders by prefix', () => {
  assert.deepEqual(shape(gitBranchRows(refs)), [
    '# Recent', 'fix/a',
    '# Local', 'fix/', '  deep/', '    b', '  a', 'main*', 'release',
    '# Remote', 'origin/', '  fix/+', '  main',
  ]);
});

test('favourites come first and folders follow the toggled set', () => {
  const rows = gitBranchRows(refs, { favorites: ['release', 'origin/main'], toggled: new Set(['folder:local:fix', 'folder:remote:origin/fix']) });
  assert.deepEqual(shape(rows), [
    '# Recent', 'fix/a',
    '# Local', 'release', 'fix/+', 'main*',
    '# Remote', 'origin/main', 'origin/', '  fix/', '    a',
  ]);
  assert.equal(rows.find(row => row.name === 'release').favorite, true);
});

test('a query lists every match by full name across sections', () => {
  assert.deepEqual(shape(gitBranchRows(refs, { query: 'fix a' })), ['# Local', 'fix/a', '# Remote', 'origin/fix/a']);
  assert.deepEqual(gitBranchRows(refs, { query: 'nothing' }), []);
});

test('tags sit in one folder that starts closed, and a query searches them too', () => {
  const tagged = { ...refs, recent: [], tags: ['v2', 'v1', 'fix-tag'] };
  assert.deepEqual(shape(gitBranchRows(tagged)).slice(-2), ['# Tags', 'All tags/+']);
  const open = gitBranchRows(tagged, { toggled: new Set(['folder:tag:']), favorites: ['v1'] });
  assert.deepEqual(shape(open).slice(-4), ['All tags/', '  v2', '  v1', '  fix-tag']);
  assert.equal(open.find(row => row.name === 'v1').favorite, false);
  assert.equal(open.find(row => row.name === 'v1').kind, 'tag');
  assert.deepEqual(shape(gitBranchRows(tagged, { query: 'fix' })), ['# Local', 'fix/a', 'fix/deep/b', '# Remote', 'origin/fix/a', '# Tags', 'fix-tag']);
});

test('branch names follow the rules the popup checks before Git does', () => {
  for (const good of ['main', 'fix/login-2', 'release/1.2']) assert.equal(gitBranchNameValid(good), true, good);
  for (const bad of ['', '-x', 'a b', 'a..b', 'a/', 'a.lock', 'a@{1', 'x~', '@', 'a//b', 'a.']) assert.equal(gitBranchNameValid(bad), false, bad);
});
