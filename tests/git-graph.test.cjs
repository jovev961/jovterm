'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gitGraphStart, gitGraphAppend } = require('../src/renderer/widgets/git/git-graph');

const c = (hash, ...parents) => ({ hash, parents });
const segments = (row, half) => row.lines.filter(line => line.half === half).map(line => line.from + '>' + line.to).sort();

test('a linear history stays in one lane', () => {
  const rows = gitGraphAppend(gitGraphStart(), [c('c', 'b'), c('b', 'a'), c('a')]);
  assert.deepEqual(rows.map(row => row.lane), [0, 0, 0]);
  assert.deepEqual(segments(rows[0], 'top'), []);
  assert.deepEqual(segments(rows[0], 'bottom'), ['0>0']);
  assert.deepEqual(segments(rows[1], 'top'), ['0>0']);
  // A root commit ends its lane.
  assert.deepEqual(segments(rows[2], 'bottom'), []);
  assert.ok(rows.every(row => row.width === 1 && row.color === rows[0].color));
});

test('a merge opens a lane for its second parent and the fork closes it', () => {
  // m merges s into b; s and b both come from a.
  const rows = gitGraphAppend(gitGraphStart(), [c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')]);
  assert.equal(rows[0].merge, true);
  assert.deepEqual(segments(rows[0], 'bottom'), ['0>0', '0>1']);
  assert.equal(rows[1].lane, 1);
  assert.deepEqual(segments(rows[1], 'top'), ['0>0', '1>1']);
  assert.deepEqual(segments(rows[1], 'bottom'), ['0>0', '1>1']);
  assert.equal(rows[2].lane, 0);
  // b continues to a in lane 0; s's lane also waits for a, so both join at a.
  assert.deepEqual(segments(rows[3], 'top'), ['0>0', '1>0']);
  assert.equal(rows[3].lane, 0);
  assert.notEqual(rows[0].lines.find(line => line.to === 1).color, rows[0].color);
});

test('lanes close up when a branch ends', () => {
  // Two tips: x (on a) and y (on b, which also comes from a).
  const rows = gitGraphAppend(gitGraphStart(), [c('x', 'a'), c('y', 'b'), c('b', 'a'), c('a')]);
  assert.deepEqual(rows.map(row => row.lane), [0, 1, 1, 0]);
  assert.deepEqual(segments(rows[1], 'top'), ['0>0']);
  assert.deepEqual(segments(rows[3], 'top'), ['0>0', '1>0']);
  // A lane that ends lets the lanes to its right move left in the lower half.
  const shifted = gitGraphAppend(gitGraphStart(), [c('p', 'z'), c('q', 'r'), c('z'), c('r')]);
  assert.deepEqual(segments(shifted[2], 'bottom'), ['1>0']);
  assert.equal(shifted[3].lane, 0);
});

test('octopus merges open a lane per extra parent', () => {
  const rows = gitGraphAppend(gitGraphStart(), [c('o', 'a', 'b', 'd'), c('d', 'a'), c('b', 'a'), c('a')]);
  assert.deepEqual(segments(rows[0], 'bottom'), ['0>0', '0>1', '0>2']);
  assert.equal(rows[0].width, 3);
  assert.equal(rows[3].lane, 0);
  assert.deepEqual(segments(rows[3], 'top'), ['0>0', '1>0', '2>0']);
});

test('paging continues the same lanes', () => {
  const commits = [c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')];
  const whole = gitGraphAppend(gitGraphStart(), commits);
  const state = gitGraphStart();
  const paged = [...gitGraphAppend(state, commits.slice(0, 2)), ...gitGraphAppend(state, commits.slice(2))];
  assert.deepEqual(paged, whole);
});

test('a parent that is never listed keeps its lane open', () => {
  // Filtered or paged history: the parent arrives later or not at all.
  const state = gitGraphStart();
  const rows = gitGraphAppend(state, [c('b', 'a')]);
  assert.deepEqual(segments(rows[0], 'bottom'), ['0>0']);
  assert.deepEqual(state.lanes, ['a']);
});
