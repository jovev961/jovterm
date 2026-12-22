'use strict';

// Diff viewer for the Git block: side-by-side panes with a shared gutter, or one unified pane.
// Rows are virtualized at a fixed height, so large files cost only the visible lines.

const gitDiffRow = 20;
const gitHighlighted = /\.(?:js|cjs|mjs|ts|jsx|tsx|json|xml|html|css|py|ps1|sh|go|rs|java|cpp|c|h|rb|ya?ml|properties|cs|kt|sql)$/i;

// Pieces shared by the diff viewer and the merge viewer (git-merge-view.js).

// One scrolling pane of virtualized rows: scroller > canvas (full height) > layer (visible rows).
function gitDiffPane(name) {
  const scroller = uiElement('div', 'git-diff-side ' + name);
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'document');
  const canvas = uiElement('div', 'git-diff-canvas');
  const layer = uiElement('div', 'git-diff-layer');
  canvas.append(layer);
  scroller.append(canvas);
  return { scroller, canvas, layer, rows: [], expected: null };
}

// The rows of a pane worth drawing: the visible ones plus a few either side.
function gitVisibleRange(view) {
  const start = Math.max(0, Math.floor(view.scroller.scrollTop / gitDiffRow) - 4);
  const end = Math.min(view.rows.length, start + Math.ceil(view.scroller.clientHeight / gitDiffRow) + 9);
  return [start, end];
}

// One line of code: syntax tokens when `highlight` is on, with the changed column ranges wrapped.
function gitCodeLine(text, ranges, highlight) {
  const node = uiElement('span', 'git-diff-code');
  const paint = (target, part) => highlight ? highlightFileSource(target, part) : target.append(part);
  if (!ranges?.length) { paint(node, text); return node; }
  let offset = 0;
  for (const [start, end] of ranges) {
    if (start > offset) paint(node, text.slice(offset, start));
    const word = uiElement('span', 'git-diff-word');
    paint(word, text.slice(start, end));
    node.append(word);
    offset = end;
  }
  if (offset < text.length) paint(node, text.slice(offset));
  return node;
}

// A band joining rows y1..y2 on the left edge to rows y3..y4 on the right edge of a gutter.
function gitBandPath(width, y1, y2, y3, y4) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const mid = width / 2;
  path.setAttribute('d', `M0 ${y1}C${mid} ${y1} ${mid} ${y3} ${width} ${y3}L${width} ${y4}C${mid} ${y4} ${mid} ${y2} 0 ${y2}Z`);
  return path;
}

// `inclusion`, when given, adds a checkbox to each change: state(index) answers 'on', 'off', 'mixed'
// or null (no checkbox), toggle(index) flips it, and onDiff(diff) sees each computed diff first.
// `onEdit(dirty)` reports unsaved edits of "Your version"; `onSave()` asks the owner to save them.
// A file is editable when show() receives `edit` and the side-by-side view has no folded lines.
function gitDiffView({ config, onOpenFile, onStep, onChange, inclusion, onEdit = () => {}, onSave = () => {} }) {
  const element = uiElement('div', 'git-diff');
  const bar = uiElement('div', 'git-diff-bar');
  const previous = keyed(iconButton('up', 'Previous change', () => step(-1)), 'git.previous-change');
  const next = keyed(iconButton('down', 'Next change', () => step(1)), 'git.next-change');
  const openButton = keyed(iconButton('edit', 'Open in File Viewer', () => onOpenFile()), 'git.open-file');
  const previousFile = keyed(iconButton('left', 'Previous file', () => onStep(-1)), 'git.previous-file');
  const nextFile = keyed(iconButton('right', 'Next file', () => onStep(1)), 'git.next-file');
  const viewer = uiSelect('Viewer', [['split', 'Side-by-side'], ['unified', 'Unified']], config.viewer, value => { config.viewer = value; layout(true); onChange(); });
  const whitespace = uiSelect('Whitespace', [['none', 'Do not ignore'], ['trim', 'Trim whitespace'], ['all', 'Ignore whitespace']], config.whitespace, value => { config.whitespace = value; compute(true); onChange(); });
  const highlight = uiSelect('Highlight', [['words', 'Highlight words'], ['lines', 'Highlight lines'], ['none', 'Do not highlight']], config.highlight, value => { config.highlight = value; render(); onChange(); });
  const fold = iconButton('fold', 'Collapse unchanged lines', () => {
    config.collapse = !config.collapse;
    fold.setAttribute('aria-pressed', String(config.collapse));
    expanded.clear();
    layout(true);
    onChange();
  });
  fold.setAttribute('aria-pressed', String(config.collapse));
  const summary = uiElement('span', 'git-diff-summary');
  summary.setAttribute('role', 'status');
  const separator = () => uiElement('span', 'git-diff-separator');
  bar.append(previous, next, openButton, separator(), previousFile, nextFile, separator(), viewer, whitespace, highlight, fold, summary);

  const heads = uiElement('div', 'git-diff-heads');
  const leftHead = uiElement('span', 'git-diff-head');
  const rightHead = uiElement('span', 'git-diff-head');
  heads.append(leftHead, uiElement('span', 'git-diff-head-gap'), rightHead);

  const body = uiElement('div', 'git-diff-body');
  const side = gitDiffPane;
  const left = side('left');
  const right = side('right');
  left.scroller.setAttribute('aria-label', 'Base version');
  right.scroller.setAttribute('aria-label', 'Your version');
  const gutter = uiElement('div', 'git-diff-gutter');
  const leftNumbers = uiElement('div', 'git-diff-numbers');
  const rightNumbers = uiElement('div', 'git-diff-numbers');
  const bands = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  bands.classList.add('git-diff-bands');
  const checks = uiElement('div', 'git-diff-checks');
  for (const part of [leftNumbers, bands, rightNumbers]) part.setAttribute('aria-hidden', 'true');
  gutter.append(leftNumbers, bands, rightNumbers, checks);
  // "Your version" is edited in a transparent textarea over the highlighted rows, sized to the whole
  // text so the pane scrolls it with everything else.
  const editor = uiElement('textarea', 'git-diff-editor');
  editor.spellcheck = false;
  editor.autocomplete = 'off';
  editor.wrap = 'off';
  editor.hidden = true;
  editor.setAttribute('aria-label', 'Your version (editable)');
  right.canvas.append(editor);
  const unified = side('unified');
  unified.scroller.setAttribute('aria-label', 'Unified diff');
  body.append(left.scroller, gutter, right.scroller, unified.scroller);
  const state = widgetState();
  element.append(bar, heads, body, state.element);

  const expanded = new Set();
  // Narrow viewers show the unified layout without changing the saved choice.
  const observer = new ResizeObserver(() => {
    const next = element.clientWidth > 0 && element.clientWidth < 480;
    if (next === narrow) { schedule(); return; }
    narrow = next;
    layout();
    if (diff && current >= 0) reveal(current);
  });
  let narrow = false;
  const isUnified = () => config.viewer === 'unified' || narrow;
  let file;
  let diff;
  let model;
  let words = new Map();
  let current = -1;
  let frame = 0;
  let active = false;
  // Editing: the LF text being edited, the LF text last loaded or saved, and the pending diff.
  let draft = null;
  let saved = null;
  let editTimer = 0;

  const isDirty = () => draft !== null && draft !== saved;
  const withEol = text => (file?.edit?.eol === 'crlf' ? text.replaceAll('\n', '\r\n') : text);
  const editable = () => Boolean(file?.edit) && draft !== null && !isUnified() && Boolean(model) && !model.segments.some(segment => segment.kind === 'fold');

  const highlightable = () => file && gitHighlighted.test(file.name);

  // Builds the display rows of each side from the segments.
  function layout(keep = false) {
    if (!diff) return;
    const anchor = keep ? topRow() : null;
    model = gitDiffSegments(diff, { collapse: config.collapse, context: 3, expanded });
    left.rows = [];
    right.rows = [];
    unified.rows = [];
    for (const segment of model.segments) {
      if (segment.kind === 'fold') {
        const row = { fold: segment };
        left.rows.push(row);
        right.rows.push(row);
        unified.rows.push(row);
        continue;
      }
      if (segment.kind === 'equal') {
        for (let offset = 0; offset < segment.count; offset++) {
          left.rows.push({ line: segment.left + offset });
          right.rows.push({ line: segment.right + offset });
          unified.rows.push({ left: segment.left + offset, right: segment.right + offset });
        }
        continue;
      }
      const kind = gitChunkKind(segment.chunk);
      for (let offset = 0; offset < segment.leftCount; offset++) {
        left.rows.push({ line: segment.left + offset, kind, chunk: segment.index, offset });
        unified.rows.push({ left: segment.left + offset, kind: kind === 'modified' ? 'removed' : 'deleted', chunk: segment.index, offset });
      }
      for (let offset = 0; offset < segment.rightCount; offset++) {
        right.rows.push({ line: segment.right + offset, kind, chunk: segment.index, offset });
        unified.rows.push({ right: segment.right + offset, kind: kind === 'modified' ? 'modified' : 'added', chunk: segment.index, offset });
      }
    }
    const split = !isUnified();
    element.classList.toggle('unified', !split);
    for (const view of [left, right, unified]) view.canvas.style.height = view.rows.length * gitDiffRow + 'px';
    const digits = Math.max(3, String(Math.max(diff.left.length, diff.right.length)).length);
    element.style.setProperty('--git-digits', digits + 'ch');
    if (anchor) scrollToRow(anchor.side, anchor.row, false);
    render();
  }

  function compute(keep = false) {
    if (!file) return;
    diff = gitDiffLines(file.base, file.work, config.whitespace);
    inclusion?.onDiff(diff, file);
    words = new Map();
    current = -1;
    summarize();
    layout(keep);
  }

  const chunkState = index => (inclusion && diff ? inclusion.state(index) : null);

  function summarize() {
    if (!diff) return;
    const count = diff.chunks.length;
    let differences = count ? count + (count === 1 ? ' difference' : ' differences') : 'No differences' + (config.whitespace !== 'none' ? ' (whitespace ignored)' : '');
    if (count && chunkState(0) !== null) {
      const on = diff.chunks.filter((_, index) => chunkState(index) !== 'off').length;
      differences += ', ' + on + ' included';
    }
    const parts = [differences];
    if (current >= 0 && count) parts.unshift('Change ' + (current + 1) + ' of ' + count);
    if (diff.approximate) parts.push('approximate');
    if (diff.eolChanged) parts.push('line endings differ');
    summary.textContent = parts.join(' · ');
    previous.disabled = next.disabled = !count;
  }

  function includeBox(index) {
    const value = chunkState(index);
    const box = uiElement('input', 'git-diff-check');
    box.type = 'checkbox';
    box.checked = value === 'on';
    box.indeterminate = value === 'mixed';
    box.title = (value === 'off' ? 'Include' : 'Exclude') + ' this change (Space)';
    box.setAttribute('aria-label', 'Include change ' + (index + 1) + ' of ' + diff.chunks.length);
    box.onpointerdown = event => event.preventDefault();
    box.onclick = event => {
      event.preventDefault();
      current = index;
      toggleChunk(index);
    };
    return box;
  }

  function toggleChunk(index) {
    if (chunkState(index) === null) return false;
    inclusion.toggle(index);
    summarize();
    schedule();
    return true;
  }

  // Checkboxes sit in the gutter beside the first line of each change on your side; the revert arrow
  // sits beside its first line on the base side while the file is editable.
  function drawChecks() {
    const checkable = Boolean(inclusion) && chunkState(0) !== null;
    const revertible = editable();
    if (!checkable && !revertible) { checks.replaceChildren(); return; }
    const height = checks.clientHeight;
    const leftTop = left.scroller.scrollTop;
    const rightTop = right.scroller.scrollTop;
    const place = (node, top, rows, size) => {
      const y = rows ? top + (gitDiffRow - size) / 2 : top - size / 2;
      node.style.top = Math.max(0, Math.min(height - size, y)) + 'px';
    };
    const nodes = [];
    for (const segment of model.segments) {
      if (segment.kind !== 'chunk') continue;
      const top = segment.rightRow * gitDiffRow - rightTop;
      const bottom = top + Math.max(segment.rightRows, 1) * gitDiffRow;
      if (checkable && bottom >= 0 && top <= height) {
        const box = includeBox(segment.index);
        place(box, top, segment.rightRows, 14);
        nodes.push(box);
      }
      const baseTop = segment.leftRow * gitDiffRow - leftTop;
      const baseBottom = baseTop + Math.max(segment.leftRows, 1) * gitDiffRow;
      if (revertible && baseBottom >= 0 && baseTop <= height) {
        const arrow = uiElement('button', 'git-diff-revert', '»');
        arrow.type = 'button';
        arrow.tabIndex = -1;
        arrow.title = 'Revert this change';
        arrow.setAttribute('aria-label', 'Revert change ' + (segment.index + 1) + ' of ' + diff.chunks.length);
        arrow.onpointerdown = event => event.preventDefault();
        arrow.onclick = () => revert(segment.index);
        place(arrow, baseTop, segment.leftRows, 16);
        nodes.push(arrow);
      }
    }
    checks.replaceChildren(...nodes);
  }

  // Edits re-run the diff after 150 ms; the textarea keeps its own undo history.
  function syncEditor() {
    const on = editable();
    editor.hidden = !on;
    rightHead.textContent = !file ? '' : file.workLabel + (isDirty() ? ' · Unsaved' : '')
      + (file.edit && !on && draft !== null ? (isUnified() ? '' : ' · Read-only while lines are collapsed') : '');
    if (!on) return;
    if (editor.value !== draft) editor.value = draft;
    let longest = 0;
    for (const line of diff.right) if (line.length > longest) longest = line.length;
    editor.style.height = right.rows.length * gitDiffRow + 'px';
    editor.style.width = 'max(100%, calc(' + (longest + 2) + 'ch + var(--s2) * 2))';
  }

  function flushEdit() {
    if (!editTimer) return;
    clearTimeout(editTimer);
    editTimer = 0;
    file.work = withEol(draft);
    compute(true);
  }

  editor.addEventListener('input', () => {
    const was = isDirty();
    draft = editor.value;
    if (isDirty() !== was) onEdit(isDirty());
    rightHead.textContent = file.workLabel + (isDirty() ? ' · Unsaved' : '');
    clearTimeout(editTimer);
    // flushEdit clears the timer itself; it does nothing once the timer is already cleared.
    editTimer = setTimeout(() => flushEdit(), 150);
  });
  editor.addEventListener('keydown', event => {
    if (event.key.toLowerCase() === 's' && primaryKey(event) && !event.altKey && !event.shiftKey) { event.preventDefault(); onSave(); }
  });

  // Puts one change back to the base lines through the textarea, so Ctrl+Z undoes it.
  function revert(index) {
    if (!editable()) return;
    flushEdit();
    const chunk = diff.chunks[index];
    if (!chunk) return;
    const edit = gitRevertEdit(draft, chunk, diff.left);
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(edit.start, edit.end);
    if (!document.execCommand('insertText', false, edit.text)) {
      editor.setRangeText(edit.text, edit.start, edit.end, 'end');
      editor.dispatchEvent(new Event('input'));
    }
    flushEdit();
  }

  function wordsFor(index) {
    if (!words.has(index)) {
      const chunk = diff.chunks[index];
      words.set(index, gitChunkKind(chunk) === 'modified'
        ? gitWordDiff(diff.left.slice(chunk.leftStart, chunk.leftEnd), diff.right.slice(chunk.rightStart, chunk.rightEnd), config.whitespace)
        : null);
    }
    return words.get(index);
  }

  // One line of code: syntax tokens, with changed words wrapped when word highlighting is on.
  const code = (text, ranges) => gitCodeLine(text, ranges, highlightable());

  function foldRow(row, top) {
    const node = button('⋯ ' + row.fold.count + ' unchanged ' + (row.fold.count === 1 ? 'line' : 'lines'), () => {
      expanded.add(row.fold.id);
      layout(true);
    }, 'Show unchanged lines');
    node.className = 'git-diff-fold';
    node.style.top = top + 'px';
    return node;
  }

  const visibleRange = gitVisibleRange;

  function drawSide(view, lines, which) {
    const [start, end] = visibleRange(view);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = view.rows[index];
      if (row.fold) { fragment.append(foldRow(row, index * gitDiffRow)); continue; }
      const node = uiElement('div', 'git-diff-line');
      node.style.top = index * gitDiffRow + 'px';
      if (row.kind && config.highlight !== 'none') node.dataset.kind = row.kind;
      const ranges = row.kind === 'modified' && config.highlight === 'words' ? wordsFor(row.chunk)?.[which][row.offset] : null;
      node.append(code(lines[row.line], ranges));
      fragment.append(node);
    }
    // An insertion or deletion with no lines on this side shows as a rule between rows.
    for (const segment of model.segments) {
      if (segment.kind !== 'chunk' || segment[which + 'Rows']) continue;
      const row = segment[which + 'Row'];
      if (row < start - 1 || row > end + 1) continue;
      const rule = uiElement('div', 'git-diff-rule');
      rule.dataset.kind = gitChunkKind(segment.chunk);
      rule.style.top = row * gitDiffRow - 1 + 'px';
      fragment.append(rule);
    }
    view.layer.replaceChildren(fragment);
  }

  function drawNumbers(target, view, which) {
    const [start, end] = visibleRange(view);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = view.rows[index];
      if (row.fold) continue;
      const node = uiElement('span', 'git-diff-number', String(row.line + 1));
      node.style.top = index * gitDiffRow - view.scroller.scrollTop + 'px';
      if (row.kind && config.highlight !== 'none') node.dataset.kind = row.kind;
      fragment.append(node);
    }
    target.replaceChildren(fragment);
  }

  function drawBands() {
    const width = bands.clientWidth;
    const height = bands.clientHeight;
    bands.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    const paths = [];
    const leftTop = left.scroller.scrollTop;
    const rightTop = right.scroller.scrollTop;
    for (const segment of model.segments) {
      if (segment.kind !== 'chunk') continue;
      const y1 = segment.leftRow * gitDiffRow - leftTop;
      const y2 = (segment.leftRow + segment.leftRows) * gitDiffRow - leftTop;
      const y3 = segment.rightRow * gitDiffRow - rightTop;
      const y4 = (segment.rightRow + segment.rightRows) * gitDiffRow - rightTop;
      if (Math.max(y2, y4) < 0 || Math.min(y1, y3) > height) continue;
      const path = gitBandPath(width, y1, y2, y3, y4);
      path.dataset.kind = gitChunkKind(segment.chunk);
      if (segment.index === current) path.dataset.current = '';
      paths.push(path);
    }
    bands.replaceChildren(...paths);
  }

  function drawUnified() {
    const [start, end] = visibleRange(unified);
    const checkable = Boolean(inclusion) && chunkState(0) !== null;
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = unified.rows[index];
      if (row.fold) { fragment.append(foldRow(row, index * gitDiffRow)); continue; }
      const node = uiElement('div', 'git-diff-line');
      node.style.top = index * gitDiffRow + 'px';
      if (row.kind && config.highlight !== 'none') node.dataset.kind = row.kind;
      const numbers = uiElement('span', 'git-diff-pair');
      numbers.append(uiElement('span', '', row.left === undefined ? '' : String(row.left + 1)), uiElement('span', '', row.right === undefined ? '' : String(row.right + 1)));
      if (checkable) {
        const slot = uiElement('span', 'git-diff-slot');
        if (row.chunk !== undefined && row.offset === 0 && unified.rows[index - 1]?.chunk !== row.chunk) slot.append(includeBox(row.chunk));
        numbers.append(slot);
      }
      const old = row.right === undefined;
      const which = old ? 'left' : 'right';
      const ranges = (row.kind === 'removed' || row.kind === 'modified') && config.highlight === 'words' ? wordsFor(row.chunk)?.[which][row.offset] : null;
      node.append(numbers, uiElement('span', 'git-diff-sign', row.kind ? (old ? '−' : '+') : ' '), code(old ? diff.left[row.left] : diff.right[row.right], ranges));
      fragment.append(node);
    }
    unified.layer.replaceChildren(fragment);
  }

  function render() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!active || !diff || !model) return;
    if (isUnified()) drawUnified();
    else {
      drawSide(left, diff.left, 'left');
      drawSide(right, diff.right, 'right');
      drawNumbers(leftNumbers, left, 'left');
      drawNumbers(rightNumbers, right, 'right');
      drawBands();
      drawChecks();
    }
    syncEditor();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  // Side by side, one shared position drives both panes, measured as if the shorter side of each change
  // were padded. A wheel step or key therefore moves both panes the same distance through unchanged
  // code, whichever pane is under the pointer; inside a change the longer side scrolls at full speed and
  // the shorter one proportionally, so neither jumps. Both panes reach their start and end together.
  let shared = 0;
  let sharedTarget = 0;
  let glide = 0;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function sharedMax() {
    return Math.max(0, model.sharedRows * gitDiffRow - right.scroller.clientHeight);
  }

  // A side that would stop short of its end at the last shared position makes up the distance over the
  // final screen, so the ends line up without a jump.
  function sideTop(view, name, position) {
    const limit = Math.max(0, view.scroller.scrollHeight - view.scroller.clientHeight);
    const natural = value => gitSideRow(model, value / gitDiffRow, name) * gitDiffRow;
    const max = sharedMax();
    let top = natural(position);
    const deficit = limit - natural(max);
    if (deficit > 0) {
      const ramp = Math.max(gitDiffRow, view.scroller.clientHeight);
      top += deficit * Math.max(0, Math.min(1, (position - (max - ramp)) / ramp));
    }
    return Math.max(0, Math.min(limit, top));
  }

  function apply(position) {
    shared = position;
    for (const [view, name] of [[left, 'left'], [right, 'right']]) {
      const top = sideTop(view, name, position);
      if (Math.abs(view.scroller.scrollTop - top) < 0.5) continue;
      view.expected = top;
      view.scroller.scrollTop = top;
    }
    schedule();
  }

  function stopGlide() {
    cancelAnimationFrame(glide);
    glide = 0;
  }

  function glideTo(position, instant = false) {
    if (!model) return;
    sharedTarget = Math.max(0, Math.min(sharedMax(), position));
    if (instant || reducedMotion.matches) {
      stopGlide();
      apply(sharedTarget);
      return;
    }
    if (!glide) glide = requestAnimationFrame(stepGlide);
  }

  function stepGlide() {
    const distance = sharedTarget - shared;
    if (Math.abs(distance) < 0.5) {
      glide = 0;
      apply(sharedTarget);
      return;
    }
    apply(shared + distance * 0.3);
    glide = requestAnimationFrame(stepGlide);
  }

  // Scrollbar drags and other native scrolling on one pane move the shared position to match it.
  function follow(from, to, fromName, toName) {
    if (from.expected !== null && Math.abs(from.scroller.scrollTop - from.expected) < 2) {
      from.expected = null;
      schedule();
      return;
    }
    from.expected = null;
    stopGlide();
    const limit = Math.max(0, from.scroller.scrollHeight - from.scroller.clientHeight);
    const position = limit > 0 && from.scroller.scrollTop >= limit - 1 ? sharedMax()
      : Math.min(sharedMax(), gitSharedRow(model, from.scroller.scrollTop / gitDiffRow, fromName) * gitDiffRow);
    shared = sharedTarget = position;
    const top = sideTop(to, toName, position);
    if (Math.abs(to.scroller.scrollTop - top) >= 0.5) {
      to.expected = top;
      to.scroller.scrollTop = top;
    }
    if (to.scroller.scrollLeft !== from.scroller.scrollLeft) to.scroller.scrollLeft = from.scroller.scrollLeft;
    schedule();
  }

  left.scroller.addEventListener('scroll', () => model && !isUnified() && follow(left, right, 'left', 'right'));
  right.scroller.addEventListener('scroll', () => model && !isUnified() && follow(right, left, 'right', 'left'));
  unified.scroller.addEventListener('scroll', schedule);
  body.addEventListener('wheel', event => {
    if (!model || isUnified() || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? gitDiffRow : event.deltaMode === 2 ? right.scroller.clientHeight : 1;
    glideTo((glide ? sharedTarget : shared) + event.deltaY * unit);
  }, { passive: false });
  const keyScroll = event => {
    if (!model || isUnified() || event.altKey || event.ctrlKey || event.metaKey || event.target === editor || blockShortcut(event, 'git')) return;
    const base = glide ? sharedTarget : shared;
    const page = Math.max(gitDiffRow, right.scroller.clientHeight - gitDiffRow);
    const targets = { ArrowDown: base + gitDiffRow * 2, ArrowUp: base - gitDiffRow * 2, PageDown: base + page, PageUp: base - page, Home: 0, End: sharedMax() };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    glideTo(targets[event.key]);
  };
  left.scroller.addEventListener('keydown', keyScroll);
  right.scroller.addEventListener('keydown', keyScroll);
  // Space includes or excludes the current change (the one F7 last moved to).
  body.addEventListener('keydown', event => {
    if (event.key !== ' ' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.target.matches('input, button, textarea')) return;
    if (!diff?.chunks.length) return;
    if (toggleChunk(Math.max(0, current))) event.preventDefault();
  });

  function topRow() {
    if (isUnified()) return { side: 'unified', row: unified.scroller.scrollTop / gitDiffRow };
    return { side: 'shared', row: shared / gitDiffRow };
  }

  function scrollToRow(sideName, row, smooth) {
    if (sideName === 'shared') { glideTo(row * gitDiffRow, !smooth); return; }
    const view = { left, right, unified }[sideName];
    view.scroller.scrollTo({ top: Math.max(0, row * gitDiffRow), behavior: smooth ? 'smooth' : 'instant' });
  }

  function chunkRow(index) {
    const segment = model.segments.find(item => item.kind === 'chunk' && item.index === index);
    if (!isUnified()) return { side: 'shared', row: segment.sharedRow };
    const row = unified.rows.findIndex(item => item.chunk === index);
    return { side: 'unified', row };
  }

  // Moves to a change and places it a third of the way down the view.
  function reveal(index) {
    if (!diff?.chunks.length) return;
    current = Math.max(0, Math.min(diff.chunks.length - 1, index));
    const { side: name, row } = chunkRow(current);
    const view = name === 'unified' ? unified : right;
    const offset = Math.floor(view.scroller.clientHeight / gitDiffRow / 3);
    scrollToRow(name, row - offset, false);
    summarize();
    schedule();
  }

  function step(direction) {
    if (!diff?.chunks.length) return false;
    const target = current + direction;
    if (target < 0 || target >= diff.chunks.length) return false;
    reveal(target);
    return true;
  }

  function show(next, { keepScroll = false } = {}) {
    const same = keepScroll && file && file.path === next.path;
    const anchor = same && model ? topRow() : null;
    const previousCurrent = current;
    // Reloading the file being edited keeps unsaved edits; otherwise the editor takes the new text.
    const keepDraft = same && isDirty() && next.edit;
    clearTimeout(editTimer);
    editTimer = 0;
    if (keepDraft) next.work = next.edit.eol === 'crlf' ? draft.replaceAll('\n', '\r\n') : draft;
    else {
      saved = draft = next.edit ? next.work.replace(/\r\n/g, '\n') : null;
      onEdit(false);
    }
    file = next;
    state.hide();
    bar.hidden = heads.hidden = body.hidden = false;
    leftHead.textContent = next.baseLabel;
    leftHead.title = next.baseLabel;
    openButton.disabled = !next.openable;
    if (!same) expanded.clear();
    compute();
    if (anchor) {
      scrollToRow(anchor.side, anchor.row, false);
      current = Math.min(previousCurrent, diff.chunks.length - 1);
    } else {
      stopGlide();
      shared = sharedTarget = 0;
      for (const view of [left, right, unified]) { view.expected = null; view.scroller.scrollTop = 0; view.scroller.scrollLeft = 0; }
      if (diff.chunks.length) reveal(0);
    }
    render();
  }

  function clear(options) {
    file = undefined;
    diff = undefined;
    model = undefined;
    for (const view of [left, right, unified]) view.layer.replaceChildren();
    clearTimeout(editTimer);
    draft = saved = null;
    editor.hidden = true;
    onEdit(false);
    leftNumbers.replaceChildren();
    rightNumbers.replaceChildren();
    bands.replaceChildren();
    checks.replaceChildren();
    bar.hidden = !options.bar;
    heads.hidden = body.hidden = true;
    if (options.bar) {
      summary.textContent = '';
      previous.disabled = next.disabled = true;
      openButton.disabled = !options.openable;
    }
    state.show(options);
  }

  return {
    element, show, clear, step,
    get file() { return file; },
    get dirty() { return isDirty(); },
    // The text to save, with the file's line endings, and acknowledgement once it is on disk.
    pendingText() { flushEdit(); return isDirty() ? { draft, text: withEol(draft) } : null; },
    markSaved(text) {
      saved = text;
      onEdit(isDirty());
      if (file) rightHead.textContent = file.workLabel + (isDirty() ? ' · Unsaved' : '');
    },
    // Repaints checkboxes and the summary after inclusion changes elsewhere.
    refreshInclusion() { summarize(); schedule(); },
    resume() {
      active = true;
      observer.observe(body);
      render();
    },
    suspend() {
      active = false;
      stopGlide();
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = 0;
    },
    focus() {
      if (body.hidden) state.focus();
      else (isUnified() ? unified : right).scroller.focus();
    },
  };
}
