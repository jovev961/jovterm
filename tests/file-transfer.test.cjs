'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { explorerPanes, otherExplorer, pickPaths, transferSummary } = require('../src/renderer/widgets/file-transfer');

const order = ['/a', '/b', '/c', '/d'];
const pick = (state, path, how) => pickPaths({ order, ...state, path, ...how });
const paths = state => [...state.picked];

test('a click selects one item, toggle adds and removes, and a range runs from the anchor both ways', () => {
  let state = pick({ picked: new Set(['/a', '/d']), anchor: '/a' }, '/c');
  assert.deepEqual([paths(state), state.anchor], [['/c'], '/c']);
  state = pick(state, '/a', { toggle: true });
  assert.deepEqual(paths(state), ['/c', '/a']);
  assert.deepEqual(paths(pick(state, '/c', { toggle: true })), ['/a']);
  state = pick({ picked: new Set(['/b']), anchor: '/b' }, '/d', { extend: true });
  assert.deepEqual([paths(state), state.anchor], [['/b', '/c', '/d'], '/b']);
  assert.deepEqual(paths(pick(state, '/a', { extend: true })), ['/a', '/b']);
});

test('a range without an anchor starts at the first item, and an unlisted item changes nothing', () => {
  assert.deepEqual(paths(pick({ picked: new Set(), anchor: undefined }, '/b', { extend: true })), ['/a', '/b']);
  assert.deepEqual(paths(pick({ picked: new Set(['/a']), anchor: '/a' }, '/gone', { extend: true })), ['/a']);
});

test('the summary counts what was copied, skipped, left out and failed', () => {
  assert.equal(transferSummary({ total: 1, done: 1 }), '');
  assert.equal(transferSummary({ total: 1, done: 0, skipped: 1 }), '');
  assert.equal(transferSummary({ total: 1, done: 0, failed: 1, error: 'No space.' }), 'No space.');
  assert.equal(transferSummary({ total: 1, done: 0, cancelled: true }), 'The copy was cancelled.');
  assert.equal(transferSummary({ total: 3, done: 3 }), 'Copied 3 items');
  assert.equal(transferSummary({ total: 1, done: 1, links: 1 }), 'Copied 1 item · 1 link left out');
  assert.equal(transferSummary({ total: 5, done: 2, skipped: 1, failed: 2, error: 'No space.', move: true }), 'Moved 2 of 5 · 1 skipped · 2 failed: No space.');
  assert.equal(transferSummary({ total: 5, done: 2, cancelled: true }), 'Stopped. Copied 2 of 5');
});

test('the other side of a tab never is a container, and a container only sends to this PC', t => {
  const explorers = {
    here: { context: 'local' }, server: { context: 'ssh:me@box:22', remote: { name: 'box' } },
    web: { context: 'container:local/web', container: { id: 'web' } }, db: { context: 'container:local/db', container: { id: 'db' } },
  };
  for (const [pane, explorer] of Object.entries(explorers)) explorerPanes.set(pane, explorer);
  t.after(() => explorerPanes.clear());
  const other = (pane, ...panes) => otherExplorer({ page: { querySelectorAll: () => panes } }, pane);
  assert.equal(other('web', 'web', 'db', 'server', 'here'), explorers.here);
  assert.equal(other('web', 'web', 'db', 'server'), undefined);
  assert.equal(other('here', 'web', 'here', 'server'), explorers.server);
  assert.equal(other('here', 'here', 'web'), undefined);
  assert.equal(other('server', 'web', 'server', 'here'), explorers.here);
});
