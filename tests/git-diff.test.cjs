'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gitSplitLines, gitMyers, gitDiffLines, gitChunkKind, gitWordDiff, gitDiffSegments, gitSideRow, gitSharedRow } = require('../src/renderer/widgets/git/git-diff');

const shape = diff => diff.chunks.map(chunk => [chunk.leftStart, chunk.leftEnd, chunk.rightStart, chunk.rightEnd]);

test('lines split on either line ending without a phantom last line', () => {
  assert.deepEqual(gitSplitLines('a\r\nb\n'), ['a', 'b']);
  assert.deepEqual(gitSplitLines('a\nb'), ['a', 'b']);
  assert.deepEqual(gitSplitLines(''), []);
  assert.deepEqual(gitSplitLines(null), []);
});

test('myers finds a longest common subsequence', () => {
  const pairs = gitMyers([1, 2, 3, 4, 5], [1, 3, 9, 4, 5, 6]);
  assert.deepEqual(pairs, [[0, 0], [2, 1], [3, 3], [4, 4]]);
  assert.deepEqual(gitMyers([], [1]), []);
});

test('line chunks describe modified, added and deleted regions', () => {
  const diff = gitDiffLines('a\nb\nc\nd\ne\n', 'a\nB\nc\nd\nnew\ne\n');
  assert.deepEqual(shape(diff), [[1, 2, 1, 2], [4, 4, 4, 5]]);
  assert.deepEqual(diff.chunks.map(gitChunkKind), ['modified', 'added']);
  assert.deepEqual(shape(gitDiffLines('a\nb\n', 'a\n')), [[1, 2, 1, 1]]);
  assert.equal(gitChunkKind(gitDiffLines('a\nb\n', 'a\n').chunks[0]), 'deleted');
  assert.deepEqual(shape(gitDiffLines(null, 'x\ny\n')), [[0, 0, 0, 2]]);
  assert.deepEqual(shape(gitDiffLines('same\n', 'same\n')), []);
});

test('whitespace modes decide which lines differ', () => {
  const left = 'if (x) {\n  run();\n}\n';
  const right = 'if (x) {\n    run();  \n}\n';
  assert.equal(gitDiffLines(left, right, 'none').chunks.length, 1);
  assert.equal(gitDiffLines(left, right, 'trim').chunks.length, 0);
  assert.equal(gitDiffLines('a b\n', 'ab\n', 'trim').chunks.length, 1);
  assert.equal(gitDiffLines('a b\n', 'ab\n', 'all').chunks.length, 0);
});

test('line ending changes are reported separately', () => {
  const diff = gitDiffLines('a\r\nb\r\n', 'a\nb\n');
  assert.equal(diff.chunks.length, 0);
  assert.equal(diff.eolChanged, true);
});

test('an exhausted budget falls back to one replaced block', () => {
  const left = Array.from({ length: 60 }, (_, i) => 'l' + i).join('\n');
  const right = Array.from({ length: 60 }, (_, i) => 'r' + i).join('\n');
  const diff = gitDiffLines('head\n' + left + '\ntail\n', 'head\n' + right + '\ntail\n', 'none', { maxEdits: 10, timeMs: 1000 });
  assert.equal(diff.approximate, true);
  assert.deepEqual(shape(diff), [[1, 61, 1, 61]]);
});

test('word diff marks only the changed tokens', () => {
  const words = gitWordDiff(['"source-map": "0.5.7",'], ['"source-map": "^0.5.6",']);
  assert.deepEqual(words.left, [[[19, 20]]]);
  assert.deepEqual(words.right, [[[15, 16], [20, 21]]]);
  const ws = gitWordDiff(['a  b'], ['a b'], 'trim');
  assert.deepEqual(ws, { left: [[]], right: [[]] });
  assert.equal(gitWordDiff(Array(150).fill('x'), Array(150).fill('y')), null);
});

test('segments fold long equal runs symmetrically and share one scroll position', () => {
  const left = Array.from({ length: 20 }, (_, i) => 'line ' + i);
  const right = [...left];
  right.splice(10, 1, 'changed a', 'changed b');
  const diff = gitDiffLines(left.join('\n'), right.join('\n'));
  const open = gitDiffSegments(diff);
  assert.equal(open.leftRows, 20);
  assert.equal(open.rightRows, 21);
  const folded = gitDiffSegments(diff, { collapse: true, context: 3 });
  assert.deepEqual(folded.segments.map(segment => segment.kind), ['fold', 'equal', 'chunk', 'equal', 'fold']);
  assert.equal(folded.leftRows, 1 + 3 + 1 + 3 + 1);
  assert.equal(folded.rightRows, 1 + 3 + 2 + 3 + 1);
  const expanded = gitDiffSegments(diff, { collapse: true, expanded: new Set([0]) });
  assert.equal(expanded.segments[0].kind, 'equal');
  // Rows before the change line up; after it the right side is one row further on.
  // The shared position counts the change at its longer side: 10 + 2 + 9 rows.
  assert.equal(open.sharedRows, 21);
  assert.equal(gitSideRow(open, 5, 'left'), 5);
  assert.equal(gitSideRow(open, 5, 'right'), 5);
  assert.equal(gitSideRow(open, 15, 'left'), 14);
  assert.equal(gitSideRow(open, 15, 'right'), 15);
  // Inside the change the longer side moves at full speed and the shorter one at half speed.
  assert.equal(gitSideRow(open, 11, 'right'), 11);
  assert.equal(gitSideRow(open, 11, 'left'), 10.5);
  assert.equal(gitSharedRow(open, 14, 'left'), 15);
  assert.equal(gitSharedRow(open, 15, 'right'), 15);
  assert.equal(gitSharedRow(open, 10.5, 'left'), 11);
  // Neither side ever moves backwards or faster than the shared position.
  for (const side of ['left', 'right']) {
    let previous = gitSideRow(open, 0, side);
    for (let row = 0.25; row <= open.sharedRows; row += 0.25) {
      const next = gitSideRow(open, row, side);
      assert.ok(next >= previous && next - previous <= 0.25 + 1e-9, side + ' at ' + row);
      previous = next;
    }
  }
});

const { gitSplitKeep, gitChunkSignatures, gitChunkGroups, gitComposeText } = require('../src/renderer/widgets/git/git-diff');

test('composed text keeps included chunks and restores excluded ones', () => {
  const base = 'a\nb\nc\nd\ne\n';
  const work = 'a\nB\nc\nd\nnew\ne\n';
  const diff = gitDiffLines(base, work);
  assert.equal(gitComposeText(base, work, diff, () => true), work);
  assert.equal(gitComposeText(base, work, diff, () => false), base);
  assert.equal(gitComposeText(base, work, diff, index => index === 0), 'a\nB\nc\nd\ne\n');
  assert.equal(gitComposeText(base, work, diff, index => index === 1), 'a\nb\nc\nd\nnew\ne\n');
  // A deletion left out keeps the deleted lines.
  const removed = gitDiffLines('x\ny\nz\n', 'x\nz\n');
  assert.equal(gitComposeText('x\ny\nz\n', 'x\nz\n', removed, () => false), 'x\ny\nz\n');
  // Restored lines take the working file's line endings when those changed.
  const crlf = 'a\r\nB\r\nc\r\nX\r\n';
  const eol = gitDiffLines('a\nb\nc\n', crlf);
  assert.equal(gitComposeText('a\nb\nc\n', crlf, eol, index => index === 1), 'a\r\nb\r\nc\r\nX\r\n');
  // No newline at the end on either side.
  assert.equal(gitComposeText('a\nb', 'a\nc', gitDiffLines('a\nb', 'a\nc'), () => false), 'a\nb');
  assert.deepEqual(gitSplitKeep('a\r\nb'), ['a\r\n', 'b']);
});

test('chunk signatures are stable and distinguish repeated changes', () => {
  const diff = gitDiffLines('x\na\ny\na\nz\n', 'x\nA\ny\nA\nz\n');
  const signatures = gitChunkSignatures(diff);
  assert.equal(signatures.length, 2);
  assert.notEqual(signatures[0], signatures[1]);
  assert.deepEqual(gitChunkSignatures(gitDiffLines('q\nx\na\ny\na\nz\n', 'q\nx\nA\ny\nA\nz\n')), signatures);
});

test('chunks shown with whitespace ignored group the exact chunks they cover', () => {
  const base = 'one\n  two\nthree\nfour\n';
  const work = 'one\n    two\nTHREE\nfour\n';
  const exact = gitDiffLines(base, work);
  const shown = gitDiffLines(base, work, 'trim');
  assert.equal(shown.chunks.length, 1);
  const groups = gitChunkGroups(exact, shown);
  assert.equal(groups.length, 1);
  assert.ok(groups[0].length >= 1);
  assert.deepEqual(gitChunkGroups(exact, exact), exact.chunks.map((_, index) => [index]));
});

const { gitRevertEdit } = require('../src/renderer/widgets/git/git-diff');

test('reverting a chunk restores the base lines in the working text', () => {
  const revert = (base, work, index) => {
    const diff = gitDiffLines(base, work);
    const edit = gitRevertEdit(work, diff.chunks[index], diff.left);
    return work.slice(0, edit.start) + edit.text + work.slice(edit.end);
  };
  const base = 'a\nb\nc\nd\ne\n';
  const work = 'a\nB\nc\nd\nnew\ne\n';
  assert.equal(revert(base, work, 0), 'a\nb\nc\nd\nnew\ne\n');
  assert.equal(revert(base, work, 1), 'a\nB\nc\nd\ne\n');
  assert.equal(revert('x\ny\nz\n', 'x\nz\n', 0), 'x\ny\nz\n');
  // At the end of files without a final newline.
  assert.equal(revert('a\nb', 'a\nc', 0), 'a\nb');
  assert.equal(revert('a\nb\n', 'a\nb\nc', 0), 'a\nb');
  assert.equal(revert('a\nb\nc\n', 'a', 0), 'a\nb\nc');
  assert.equal(revert('', 'new\n', 0), '');
  assert.equal(revert('old\n', '', 0), 'old\n');
});

const merge = require('../src/renderer/widgets/git/git-diff');

test('three-way merge applies one-sided changes and finds conflicts', () => {
  const base = 'a\nb\nc\nd\ne\nf\ng\n';
  const yours = 'A\nb\nc\nD mine\ne\nf\ng\n';
  const theirs = 'a\nb\nc\nD theirs\ne\nf\nG\n';
  const model = merge.gitMerge3(base, yours, theirs);
  assert.deepEqual(model.blocks.map(block => block.kind), ['yours', 'equal', 'conflict', 'equal', 'theirs']);
  assert.deepEqual(model.blocks[2], { kind: 'conflict', base: [3, 4], yours: [3, 4], theirs: [3, 4] });
  const initial = merge.gitMergeInitial(model, yours);
  assert.equal(initial.text, 'A\nb\nc\nd\ne\nf\nG\n');
  assert.deepEqual(initial.ranges, [[0, 1], [1, 3], [3, 4], [4, 6], [6, 7]]);
  assert.deepEqual(initial.states.map(state => state.yours), ['taken', 'none', 'pending', 'none', 'none']);
});

test('three-way merge treats identical and adjacent changes', () => {
  const same = merge.gitMerge3('a\nb\nc\n', 'a\nX\nc\n', 'a\nX\nc\n');
  assert.deepEqual(same.blocks.map(block => block.kind), ['equal', 'same', 'equal']);
  assert.equal(merge.gitMergeInitial(same).text, 'a\nX\nc\n');
  // Changes on neighbouring lines touch, so they conflict, as in Git.
  const adjacent = merge.gitMerge3('a\nb\nc\nd\n', 'a\nB\nc\nd\n', 'a\nb\nC\nd\n');
  assert.deepEqual(adjacent.blocks.map(block => block.kind), ['equal', 'conflict', 'equal']);
  assert.deepEqual(adjacent.blocks[1].base, [1, 3]);
  assert.deepEqual(adjacent.blocks[1].yours, [1, 3]);
  // Lines added and removed shift the other side's ranges.
  const shifted = merge.gitMerge3('a\nb\nc\nd\ne\n', 'new\na\nb\nc\nd\ne\n', 'a\nb\nc\nd\n');
  assert.deepEqual(shifted.blocks.map(block => [block.kind, block.yours, block.theirs]),
    [['yours', [0, 1], [0, 0]], ['equal', [1, 5], [0, 4]], ['theirs', [5, 6], [4, 4]]]);
  assert.equal(merge.gitMergeInitial(shifted).text, 'new\na\nb\nc\nd\n');
});

test('three-way merge handles both-added files, line endings and a missing final newline', () => {
  const added = merge.gitMerge3('', 'one\n', 'two\n');
  assert.deepEqual(added.blocks.map(block => [block.kind, block.base]), [['conflict', [0, 0]]]);
  assert.equal(merge.gitMergeInitial(added).text, '');
  const crlf = merge.gitMerge3('a\r\nb\r\n', 'a\r\nB\r\n', 'a\r\nb\r\n');
  assert.deepEqual(crlf.blocks.map(block => block.kind), ['equal', 'yours']);
  assert.equal(merge.gitMergeInitial(merge.gitMerge3('a\nb', 'a\nB', 'a\nb'), 'a\nB').text, 'a\nB');
  const budget = { ...merge.gitDiffLimits, maxEdits: 0 };
  const rough = merge.gitMerge3('a\nb\nc\n', 'a\nX\nc\n', 'a\nY\nc\n', 'none', budget);
  assert.equal(rough.approximate, true);
  assert.deepEqual(rough.blocks.map(block => block.kind), ['equal', 'conflict', 'equal']);
});

test('result ranges follow edits and mark touched blocks', () => {
  const ranges = [[0, 1], [1, 3], [3, 4], [4, 4], [4, 6]];
  const before = 'a\nb\nc\nd\ne\nf\n';
  // A line inserted above shifts every later block.
  assert.deepEqual(merge.gitMergeRemap(ranges, before, 'top\n' + before).map(entry => entry.range), [[1, 2], [2, 4], [4, 5], [5, 5], [5, 7]]);
  // Editing a line inside a block touches only that block.
  const edited = merge.gitMergeRemap(ranges, before, 'a\nb\nc\nD!\ne\nf\n');
  assert.deepEqual(edited.map(entry => entry.touched), [false, false, true, false, false]);
  // Text typed at an empty block's position belongs to it.
  const grown = merge.gitMergeRemap(ranges, before, 'a\nb\nc\nd\nnew\ne\nf\n');
  assert.deepEqual(grown[3], { range: [4, 5], touched: true });
  assert.deepEqual(grown[4].range, [5, 7]);
  assert.equal(grown[2].touched, false);
});

test('merge edits replace a block and segments align the three panes', () => {
  const text = 'a\nbase\nc\n';
  const edit = merge.gitMergeApply(text, [1, 2], ['mine', 'more']);
  assert.equal(text.slice(0, edit.start) + edit.text + text.slice(edit.end), 'a\nmine\nmore\nc\n');
  const append = merge.gitMergeApply('a\nc', [1, 1], ['b']);
  assert.equal('a\nc'.slice(0, append.start) + append.text + 'a\nc'.slice(append.end), 'a\nb\nc');
  const model = merge.gitMerge3('a\nb\nc\n', 'a\nB\nB2\nc\n', 'a\nc\n');
  const layout = merge.gitMergeSegments(model, merge.gitMergeInitial(model).ranges);
  assert.deepEqual(layout.segments.map(segment => [segment.kind, segment.yoursRows, segment.resultRows, segment.theirsRows, segment.sharedRows]),
    [['equal', 1, 1, 1, 1], ['chunk', 2, 1, 0, 2], ['equal', 1, 1, 1, 1]]);
  assert.equal(layout.sharedRows, 4);
  assert.equal(gitSideRow(layout, 3, 'theirs'), 1);
  assert.equal(gitSharedRow(layout, 2, 'yours'), 2);
});
