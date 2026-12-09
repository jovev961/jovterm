'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStatus, parseLog, parseBranches, validRelative } = require('../src/main/git');
const { parseLines, container } = require('../src/main/docker');
const registerTerminals = require('../src/main/terminal');
const { sshArgs } = registerTerminals;

test('git status reads branch, changes, renames, conflicts and untracked files', () => {
  const hash = '0'.repeat(40);
  const result = parseStatus([
    '# branch.oid ' + hash, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    `1 .M N... 100644 100644 100644 ${hash} ${hash} a file.txt`,
    `2 R. N... 100644 100644 100644 ${hash} ${hash} R100 new.txt`, 'old.txt',
    `u UU N... 100644 100644 100644 100644 ${hash} ${hash} ${hash} both.txt`,
    '? extra/', '',
  ].join('\0'));
  assert.equal(result.branch, 'main');
  assert.deepEqual([result.ahead, result.behind], [2, 1]);
  assert.deepEqual(result.files.map(file => [file.path, file.kind]), [
    ['a file.txt', 'changed'], ['new.txt', 'renamed'], ['both.txt', 'conflict'], ['extra/', 'untracked']]);
  assert.equal(result.files[1].orig, 'old.txt');
});

test('git log and branches parse delimited records', () => {
  const hash = 'a'.repeat(40);
  const parent = 'b'.repeat(40);
  assert.deepEqual(parseLog(`\x1e${hash}\x1faaaaaaa\x1f${parent}\x1fAda\x1fada@example.invalid\x1f1700000000\x1fHEAD -> refs/heads/main, tag: refs/tags/v1\x1fFix it\n`),
    [{ hash, short: 'aaaaaaa', parents: [parent], author: 'Ada', email: 'ada@example.invalid', date: 1700000000000,
      refs: [{ kind: 'local', name: 'main', current: true }, { kind: 'tag', name: 'v1' }], subject: 'Fix it' }]);
  assert.deepEqual(parseBranches('main\x1f*\x1forigin/main\ndev\x1f \x1f'),
    [{ name: 'main', current: true, upstream: 'origin/main' }, { name: 'dev', current: false, upstream: null }]);
});

test('git paths must stay inside the repository', () => {
  assert.ok(validRelative('src/a.js'));
  for (const value of ['../a', 'a/../../b', 'C:\\a', '/a', '', null]) assert.equal(validRelative(value), false);
});

test('docker rows normalize and ignore malformed lines', () => {
  const [row] = parseLines('{"ID":"abc","Names":"web,alias","State":"Running","Labels":"com.docker.compose.project=shop,x=y"}\nnot json\n');
  const value = container(row);
  assert.deepEqual([value.id, value.name, value.state, value.compose], ['abc', 'web', 'running', 'shop']);
});

test('ssh arguments reject option injection', () => {
  assert.deepEqual(sshArgs({ host: 'example.com', user: 'me', port: 22 }), ['-p', '22', '-l', 'me', '--', 'example.com']);
  for (const value of [{ host: '-oProxyCommand=x', user: '' }, { host: 'a b', user: '' }, { host: 'ok', user: '-x;y' }, { host: 'ok', user: '', port: 0.5 }, undefined]) {
    assert.throws(() => sshArgs(value));
  }
});

test('terminal registration rejects unknown ids and profiles', async () => {
  const handlers = {};
  registerTerminals({ handle: (name, action) => { handlers[name] = action; }, send() {} });
  assert.equal(await handlers['term:start']('bad', { profile: 'powershell' }), undefined);
  await assert.rejects(handlers['term:start']('00000000-0000-4000-8000-000000000000', { profile: '__proto__' }));
});
