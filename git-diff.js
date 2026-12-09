'use strict';

// Line and word diff for the Git block. Pure functions with no DOM, loaded in the renderer as globals
// and in tests through `vm`.

const gitDiffLimits = { maxEdits: 4000, timeMs: 200, wordLines: 200, wordTokens: 4000 };

function gitSplitLines(text) {
  if (text == null || text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function gitLineKey(line, whitespace) {
  if (whitespace === 'trim') return line.trim();
  if (whitespace === 'all') return line.replace(/\s+/g, '');
  return line;
}

// Myers' O(ND) diff over two integer arrays. Returns matched index pairs in order, or null when the
// edit or time budget runs out.
function gitMyers(a, b, budget = gitDiffLimits) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, budget.maxEdits);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace = [];
  const started = Date.now();
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found >= 0) break;
    if ((d & 63) === 63 && Date.now() - started > budget.timeMs) return null;
  }
  if (found < 0) return null;
  const pairs = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const previous = trace[d];
    const at = k => previous[k + d + 1];
    const k = x - y;
    const fromK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const fromX = at(fromK);
    const fromY = fromX - fromK;
    while (x > fromX && y > fromY) pairs.push([--x, --y]);
    x = fromX;
    y = fromY;
  }
  while (x > 0 && y > 0) pairs.push([--x, --y]);
  return pairs.reverse();
}

// Compares two texts line by line. Chunks are { leftStart, leftEnd, rightStart, rightEnd } with
// exclusive ends; equal runs lie between them.
function gitDiffLines(leftText, rightText, whitespace = 'none', budget = gitDiffLimits) {
  const left = gitSplitLines(leftText);
  const right = gitSplitLines(rightText);
  const ids = new Map();
  const id = line => {
    const key = gitLineKey(line, whitespace);
    let value = ids.get(key);
    if (value === undefined) ids.set(key, value = ids.size);
    return value;
  };
  const a = left.map(id);
  const b = right.map(id);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const pairs = gitMyers(a.slice(start, endA), b.slice(start, endB), budget);
  const chunks = [];
  let approximate = false;
  if (!pairs) {
    approximate = true;
    if (endA > start || endB > start) chunks.push({ leftStart: start, leftEnd: endA, rightStart: start, rightEnd: endB });
  } else {
    let x = 0;
    let y = 0;
    for (const [i, j] of [...pairs, [endA - start, endB - start]]) {
      if (i > x || j > y) chunks.push({ leftStart: start + x, leftEnd: start + i, rightStart: start + y, rightEnd: start + j });
      x = i + 1;
      y = j + 1;
    }
  }
  const eol = text => (text && /\r\n/.test(text) ? 'crlf' : 'lf');
  return {
    left, right, chunks, approximate,
    eolChanged: Boolean(leftText && rightText) && eol(leftText) !== eol(rightText),
  };
}

function gitChunkKind(chunk) {
  if (chunk.leftStart === chunk.leftEnd) return 'added';
  if (chunk.rightStart === chunk.rightEnd) return 'deleted';
  return 'modified';
}

const gitTokenPattern = /\w+|\s+|[^\w\s]/g;

// Changed character ranges inside a modified chunk, as per-line [start, end) column lists for each side.
function gitWordDiff(leftLines, rightLines, whitespace = 'none', budget = gitDiffLimits) {
  if (leftLines.length + rightLines.length > budget.wordLines) return null;
  const tokenize = lines => {
    const tokens = [];
    lines.forEach((line, row) => {
      for (const match of line.matchAll(gitTokenPattern)) tokens.push({ text: match[0], row, start: match.index, end: match.index + match[0].length });
      tokens.push({ text: '\n', row, start: line.length, end: line.length, newline: true });
    });
    return tokens;
  };
  const leftTokens = tokenize(leftLines);
  const rightTokens = tokenize(rightLines);
  if (leftTokens.length + rightTokens.length > budget.wordTokens) return null;
  const ignore = token => whitespace !== 'none' && /^\s+$/.test(token.text) && !token.newline;
  const ids = new Map();
  const id = token => {
    const key = ignore(token) ? ' ' : token.text;
    let value = ids.get(key);
    if (value === undefined) ids.set(key, value = ids.size);
    return value;
  };
  const pairs = gitMyers(leftTokens.map(id), rightTokens.map(id), budget);
  if (!pairs) return null;
  const matchedLeft = new Set(pairs.map(pair => pair[0]));
  const matchedRight = new Set(pairs.map(pair => pair[1]));
  const ranges = (tokens, matched, count) => {
    const lines = Array.from({ length: count }, () => []);
    tokens.forEach((token, index) => {
      if (matched.has(index) || token.newline || ignore(token)) return;
      const list = lines[token.row];
      const last = list.at(-1);
      if (last && last[1] === token.start) last[1] = token.end;
      else list.push([token.start, token.end]);
    });
    return lines;
  };
  return { left: ranges(leftTokens, matchedLeft, leftLines.length), right: ranges(rightTokens, matchedRight, rightLines.length) };
}

// Display rows for both sides. Equal runs longer than twice the context fold into one row when
// collapsing; folds are symmetric, so segment boundaries line up on both sides.
function gitDiffSegments(diff, { collapse = false, context = 3, expanded = new Set() } = {}) {
  const segments = [];
  let left = 0;
  let right = 0;
  const equal = (leftEnd, rightEnd, first, last) => {
    const count = leftEnd - left;
    if (count <= 0) return;
    const keepStart = first ? 0 : context;
    const keepEnd = last ? 0 : context;
    if (collapse && count > keepStart + keepEnd + 1 && !expanded.has(left)) {
      if (keepStart) segments.push({ kind: 'equal', left, right, count: keepStart });
      segments.push({ kind: 'fold', left: left + keepStart, right: right + keepStart, count: count - keepStart - keepEnd, id: left });
      if (keepEnd) segments.push({ kind: 'equal', left: leftEnd - keepEnd, right: rightEnd - keepEnd, count: keepEnd });
    } else segments.push({ kind: 'equal', left, right, count });
  };
  diff.chunks.forEach((chunk, index) => {
    equal(chunk.leftStart, chunk.rightStart, index === 0, false);
    segments.push({ kind: 'chunk', chunk, index, left: chunk.leftStart, right: chunk.rightStart, leftCount: chunk.leftEnd - chunk.leftStart, rightCount: chunk.rightEnd - chunk.rightStart });
    left = chunk.leftEnd;
    right = chunk.rightEnd;
  });
  equal(diff.left.length, diff.right.length, !diff.chunks.length, true);
  // Display positions: a fold takes one row on each side. The shared scroll position counts each
  // segment at the height of its longer side, as if the shorter side were padded.
  let leftRow = 0;
  let rightRow = 0;
  let sharedRow = 0;
  for (const segment of segments) {
    segment.leftRow = leftRow;
    segment.rightRow = rightRow;
    segment.sharedRow = sharedRow;
    const leftRows = segment.kind === 'fold' ? 1 : segment.kind === 'chunk' ? segment.leftCount : segment.count;
    const rightRows = segment.kind === 'fold' ? 1 : segment.kind === 'chunk' ? segment.rightCount : segment.count;
    segment.leftRows = leftRows;
    segment.rightRows = rightRows;
    segment.sharedRows = Math.max(leftRows, rightRows);
    leftRow += leftRows;
    rightRow += rightRows;
    sharedRow += segment.sharedRows;
  }
  return { segments, leftRows: leftRow, rightRows: rightRow, sharedRows: sharedRow };
}

// The row one side shows at the top for a shared scroll row. Unchanged runs move both sides at the
// same speed; inside a change the longer side moves at full speed and the shorter one proportionally.
function gitSideRow(layout, shared, side) {
  const last = layout.segments.at(-1);
  for (const segment of layout.segments) {
    if (shared >= segment.sharedRow + segment.sharedRows && segment !== last) continue;
    const into = Math.max(0, shared - segment.sharedRow);
    const rows = segment[side + 'Rows'];
    if (segment.kind !== 'chunk' || !segment.sharedRows) return segment[side + 'Row'] + into;
    return segment[side + 'Row'] + Math.min(rows, into * rows / segment.sharedRows);
  }
  return shared;
}

// The shared scroll row for a row one side shows at the top, for scrollbar drags on that side.
function gitSharedRow(layout, row, side) {
  const last = layout.segments.at(-1);
  for (const segment of layout.segments) {
    const rows = segment[side + 'Rows'];
    if (row >= segment[side + 'Row'] + rows && segment !== last) continue;
    const into = Math.max(0, row - segment[side + 'Row']);
    if (segment.kind !== 'chunk' || !rows) return segment.sharedRow + into;
    return segment.sharedRow + Math.min(segment.sharedRows, into * segment.sharedRows / rows);
  }
  return row;
}

// Lines with their terminators, index for index with gitSplitLines.
function gitSplitKeep(text) {
  if (text == null || text === '') return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

// A stable identity for each exact chunk: its text on both sides plus its occurrence, so a choice
// survives refreshes while that change is unchanged and lapses when the change itself is edited.
function gitChunkSignatures(diff) {
  const seen = new Map();
  return diff.chunks.map(chunk => {
    const text = diff.left.slice(chunk.leftStart, chunk.leftEnd).join('\n') + '\u0000' + diff.right.slice(chunk.rightStart, chunk.rightEnd).join('\n');
    const count = seen.get(text) || 0;
    seen.set(text, count + 1);
    return count + '\u0001' + text;
  });
}

// For each chunk the viewer shows (which may ignore whitespace), the exact chunks it covers. Exact
// chunks that touch no shown chunk are whitespace-only and follow the file.
function gitChunkGroups(exact, shown) {
  const touches = (a0, a1, b0, b1) => (a0 < b1 && b0 < a1) || (a0 === a1 && b0 <= a0 && a0 <= b1) || (b0 === b1 && a0 <= b0 && b0 <= a1);
  const groups = shown.chunks.map(() => []);
  exact.chunks.forEach((chunk, index) => {
    const owner = shown.chunks.findIndex(view => touches(chunk.leftStart, chunk.leftEnd, view.leftStart, view.leftEnd)
      || touches(chunk.rightStart, chunk.rightEnd, view.rightStart, view.rightEnd));
    if (owner >= 0) groups[owner].push(index);
  });
  return groups;
}

// The working text with the chunks `keep` rejects put back to the base version. `diff` must compare
// these two texts with whitespace not ignored. Line endings of restored lines follow the working file.
function gitComposeText(base, work, diff, keep) {
  const left = gitSplitKeep(base);
  const right = gitSplitKeep(work);
  const eol = /\r\n/.test(work || '') ? '\r\n' : '\n';
  const restore = line => (diff.eolChanged ? line.replace(/\r?\n$/, eol) : line);
  const out = [];
  let position = 0;
  diff.chunks.forEach((chunk, index) => {
    out.push(...right.slice(position, chunk.rightStart));
    if (keep(index)) out.push(...right.slice(chunk.rightStart, chunk.rightEnd));
    else out.push(...left.slice(chunk.leftStart, chunk.leftEnd).map(restore));
    position = chunk.rightEnd;
  });
  out.push(...right.slice(position));
  return out.join('');
}

// The edit that puts one chunk back to the base lines in an LF working text: { start, end, text } to
// replace. A file without a final newline keeps that state.
function gitRevertEdit(text, chunk, leftLines) {
  const lines = gitSplitLines(text);
  const starts = [];
  let position = 0;
  for (const line of lines) { starts.push(position); position += line.length + 1; }
  const at = index => (index < lines.length ? starts[index] : text.length);
  let start = at(chunk.rightStart);
  const end = at(chunk.rightEnd);
  const restored = leftLines.slice(chunk.leftStart, chunk.leftEnd);
  let insert = restored.map(line => line + '\n').join('');
  const open = text !== '' && !text.endsWith('\n');
  if (open && chunk.rightEnd >= lines.length) {
    if (chunk.rightStart < chunk.rightEnd) {
      insert = insert.replace(/\n$/, '');
      if (!insert && start > 0) start -= 1;
    } else if (insert) insert = '\n' + insert.replace(/\n$/, '');
  }
  return { start, end, text: insert };
}

// Three-way merge for the conflict resolver. Both sides are compared with the base; changes from one
// side apply on their own, and changes from both sides whose base ranges overlap or touch form one
// block: 'same' when both made the same change, otherwise a 'conflict'. Blocks cover the base in
// order, with 'equal' runs between them; ranges are [start, end) line indexes into each version.
function gitMerge3(baseText, yoursText, theirsText, whitespace = 'none', budget = gitDiffLimits) {
  const toYours = gitDiffLines(baseText, yoursText, whitespace, budget);
  const toTheirs = gitDiffLines(baseText, theirsText, whitespace, budget);
  const base = toYours.left;
  const yours = toYours.right;
  const theirs = toTheirs.right;
  const changes = [
    ...toYours.chunks.map(chunk => ({ side: 'yours', chunk })),
    ...toTheirs.chunks.map(chunk => ({ side: 'theirs', chunk })),
  ].sort((a, b) => a.chunk.leftStart - b.chunk.leftStart || a.chunk.leftEnd - b.chunk.leftEnd);
  const blocks = [];
  // Line offset of each side against the base, after the changes handled so far.
  const delta = { yours: 0, theirs: 0 };
  let position = 0;
  const equal = end => {
    if (end <= position) return;
    blocks.push({ kind: 'equal', base: [position, end], yours: [position + delta.yours, end + delta.yours], theirs: [position + delta.theirs, end + delta.theirs] });
  };
  for (let index = 0; index < changes.length;) {
    let start = changes[index].chunk.leftStart;
    let end = changes[index].chunk.leftEnd;
    const group = [changes[index++]];
    while (index < changes.length && changes[index].chunk.leftStart <= end) {
      end = Math.max(end, changes[index].chunk.leftEnd);
      group.push(changes[index++]);
    }
    equal(start);
    const range = side => {
      const own = group.filter(change => change.side === side);
      const growth = own.reduce((sum, { chunk }) => sum + (chunk.rightEnd - chunk.rightStart) - (chunk.leftEnd - chunk.leftStart), 0);
      const from = start + delta[side];
      delta[side] += growth;
      return [from, end + delta[side]];
    };
    const sides = new Set(group.map(change => change.side));
    const block = { base: [start, end], yours: range('yours'), theirs: range('theirs') };
    if (sides.size === 1) block.kind = sides.has('yours') ? 'yours' : 'theirs';
    else {
      const key = (lines, [from, to]) => lines.slice(from, to).map(line => gitLineKey(line, whitespace)).join('\n');
      block.kind = key(yours, block.yours) === key(theirs, block.theirs) ? 'same' : 'conflict';
    }
    blocks.push(block);
    position = end;
  }
  equal(base.length);
  return { base, yours, theirs, blocks, approximate: toYours.approximate || toTheirs.approximate };
}

// The starting result: unchanged lines, every non-conflicting change applied, and the base lines where
// both sides conflict. Returns the LF text, each block's result range and the per-side choices.
function gitMergeInitial(model, yoursText = '') {
  const lines = [];
  const ranges = model.blocks.map(block => {
    const start = lines.length;
    const [side, from, to] = block.kind === 'theirs' ? ['theirs', ...block.theirs]
      : block.kind === 'conflict' ? ['base', ...block.base] : ['yours', ...block.yours];
    lines.push(...model[side].slice(from, to));
    return [start, lines.length];
  });
  const open = yoursText !== '' && !/\n$/.test(yoursText);
  const text = lines.join('\n') + (lines.length && !open ? '\n' : '');
  const states = model.blocks.map(block => ({
    yours: block.kind === 'yours' || block.kind === 'same' ? 'taken' : block.kind === 'conflict' ? 'pending' : 'none',
    theirs: block.kind === 'theirs' || block.kind === 'same' ? 'taken' : block.kind === 'conflict' ? 'pending' : 'none',
    edited: false,
  }));
  return { text, ranges, states };
}

// Result ranges after the result text changed from `before` to `after`. A block whose lines the edit
// touched is marked `touched`; an empty block (a conflict between two insertions) is touched by text
// inserted at its position and grows to hold it.
function gitMergeRemap(ranges, before, after, budget = gitDiffLimits) {
  const { chunks } = gitDiffLines(before, after, 'none', budget);
  const shift = (position, empty, isEnd) => {
    let offset = 0;
    for (const chunk of chunks) {
      if (chunk.leftStart > position) break;
      const insertion = chunk.leftStart === chunk.leftEnd;
      if (insertion && chunk.leftStart === position) {
        // Text inserted at a boundary belongs to an empty block, and otherwise to its neighbour.
        if (empty ? !isEnd : isEnd) break;
        offset += chunk.rightEnd - chunk.rightStart;
        continue;
      }
      if (chunk.leftEnd <= position) { offset += (chunk.rightEnd - chunk.rightStart) - (chunk.leftEnd - chunk.leftStart); continue; }
      return isEnd ? chunk.rightEnd : chunk.rightStart;
    }
    return position + offset;
  };
  return ranges.map(([start, end]) => {
    const empty = start === end;
    const touched = chunks.some(chunk => (chunk.leftStart < end && chunk.leftEnd > start)
      || (chunk.leftStart === chunk.leftEnd && (empty ? chunk.leftStart === start : chunk.leftStart > start && chunk.leftStart < end))
      || (empty && chunk.leftStart <= start && chunk.leftEnd > start));
    const from = shift(start, empty, false);
    return { range: [from, Math.max(from, shift(end, empty, true))], touched };
  });
}

// The edit that replaces one block's result lines in an LF result text: { start, end, text }.
function gitMergeApply(text, [start, end], lines) {
  return gitRevertEdit(text, { leftStart: 0, leftEnd: lines.length, rightStart: start, rightEnd: end }, lines);
}

// Aligned display rows for the three merge panes, shaped for gitSideRow and gitSharedRow with the sides
// 'yours', 'result' and 'theirs'.
function gitMergeSegments(model, ranges) {
  const segments = [];
  const rows = { yours: 0, result: 0, theirs: 0 };
  let sharedRow = 0;
  model.blocks.forEach((block, index) => {
    const counts = { yours: block.yours[1] - block.yours[0], result: ranges[index][1] - ranges[index][0], theirs: block.theirs[1] - block.theirs[0] };
    const segment = { index, kind: block.kind === 'equal' && counts.yours === counts.result && counts.result === counts.theirs ? 'equal' : 'chunk', sharedRow };
    for (const side of ['yours', 'result', 'theirs']) {
      segment[side + 'Row'] = rows[side];
      segment[side + 'Rows'] = counts[side];
      rows[side] += counts[side];
    }
    segment.sharedRows = Math.max(counts.yours, counts.result, counts.theirs);
    sharedRow += segment.sharedRows;
    segments.push(segment);
  });
  if (!segments.length) segments.push({ index: -1, kind: 'equal', sharedRow: 0, sharedRows: 0, yoursRow: 0, yoursRows: 0, resultRow: 0, resultRows: 0, theirsRow: 0, theirsRows: 0 });
  return { segments, yoursRows: rows.yours, resultRows: rows.result, theirsRows: rows.theirs, sharedRows: sharedRow };
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    gitSplitLines, gitMyers, gitDiffLines, gitChunkKind, gitWordDiff, gitDiffSegments, gitSideRow, gitSharedRow, gitDiffLimits,
    gitSplitKeep, gitChunkSignatures, gitChunkGroups, gitComposeText, gitRevertEdit,
    gitMerge3, gitMergeInitial, gitMergeRemap, gitMergeApply, gitMergeSegments,
  };
}
