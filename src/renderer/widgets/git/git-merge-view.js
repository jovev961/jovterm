'use strict';

// Merge viewer for a conflicted file in the Git block: Yours | Result | Theirs. Changes from one side
// start applied in the Result; conflicts start with the base lines and are resolved with the arrows,
// by editing the Result, or by taking a whole side. Rows are virtualized like the diff viewer, and
// one shared scroll position drives all three panes (gitMergeSegments, gitSideRow, gitSharedRow).

const gitMergeNarrow = 720;

// `onApply(text)` writes the result (with the file's line endings) and resolves the file, `onCancel()`
// closes the view, `onAccept(side)` resolves with a whole side, and `onDirty(dirty)` reports whether
// closing would lose work.
function gitMergeView({ onApply, onCancel, onAccept, onDirty = () => {} }) {
  const element = uiElement('div', 'git-merge');
  element.tabIndex = -1;
  const bar = uiElement('div', 'git-diff-bar git-merge-bar');
  const previous = keyed(iconButton('up', 'Previous change', () => step(-1)), 'git.previous-change');
  const next = keyed(iconButton('down', 'Next change', () => step(1)), 'git.next-change');
  const reference = uiSegmented('Compare the result with', [['yours', 'Yours'], ['theirs', 'Theirs']], 'yours', value => { shownReference = value; layoutPanes(); });
  reference.classList.add('git-merge-reference');
  const summary = uiElement('span', 'git-diff-summary');
  summary.setAttribute('role', 'status');
  const acceptYours = button('Accept Yours…', () => onAccept('yours'), 'Resolve the whole file with your version');
  const acceptTheirs = button('Accept Theirs…', () => onAccept('theirs'), 'Resolve the whole file with their version');
  const cancel = Object.assign(button('Cancel', () => onCancel(), 'Close without changing the file (Escape)'), { className: 'quiet' });
  const applyButton = button('Apply', () => apply(), 'Write the result and mark the file resolved (Ctrl+Enter)');
  applyButton.className = 'primary';
  const separator = () => uiElement('span', 'git-diff-separator');
  bar.append(previous, next, separator(), reference, summary, acceptYours, acceptTheirs, separator(), cancel, applyButton);

  const heads = uiElement('div', 'git-merge-heads');
  const yoursHead = uiElement('span', 'git-diff-head yours');
  const resultHead = uiElement('span', 'git-diff-head result', 'Result');
  const theirsHead = uiElement('span', 'git-diff-head theirs');
  heads.append(yoursHead, uiElement('span', 'git-merge-gap left'), resultHead, uiElement('span', 'git-merge-gap right'), theirsHead);

  const body = uiElement('div', 'git-merge-body');
  const panes = { yours: gitDiffPane('yours'), result: gitDiffPane('result'), theirs: gitDiffPane('theirs') };
  panes.yours.scroller.setAttribute('aria-label', 'Your version');
  panes.theirs.scroller.setAttribute('aria-label', 'Their version');
  panes.result.scroller.setAttribute('aria-label', 'Merge result');
  const gutter = which => {
    const node = uiElement('div', 'git-merge-gutter ' + which);
    const bands = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    bands.classList.add('git-diff-bands');
    const outer = uiElement('div', 'git-diff-numbers');
    const inner = which === 'left' ? uiElement('div', 'git-diff-numbers') : null;
    const actions = uiElement('div', 'git-merge-actions');
    for (const part of [bands, outer, inner].filter(Boolean)) part.setAttribute('aria-hidden', 'true');
    // Left: your numbers, band, result numbers. Right: band, their numbers.
    if (which === 'left') node.append(outer, bands, inner, actions);
    else node.append(bands, outer, actions);
    return { node, bands, numbers: outer, resultNumbers: inner, actions };
  };
  const leftGutter = gutter('left');
  const rightGutter = gutter('right');
  const editor = uiElement('textarea', 'git-diff-editor');
  editor.spellcheck = false;
  editor.autocomplete = 'off';
  editor.wrap = 'off';
  editor.setAttribute('aria-label', 'Merge result (editable)');
  panes.result.canvas.append(editor);
  body.append(panes.yours.scroller, leftGutter.node, panes.result.scroller, rightGutter.node, panes.theirs.scroller);
  element.append(bar, heads, body);

  let file;
  let model;
  let ranges = [];
  let states = [];
  let layout;
  let draft = '';
  // The result text the ranges describe; edits are mapped from it after a pause.
  let synced = '';
  let changed = false;
  let applying = false;
  // How the blocks stood at each result text reached by taking or ignoring a side, newest last, so
  // Ctrl+Z and Ctrl+Y bring back the resolution state with the text.
  let history = [];
  let current = -1;
  let editTimer = 0;
  let frame = 0;
  let active = false;
  let narrow = false;
  let shownReference = 'yours';
  let highlight = false;
  const resultLines = () => gitSplitLines(draft);
  const isOpen = () => Boolean(file);

  const observer = new ResizeObserver(() => {
    const value = element.clientWidth > 0 && element.clientWidth < gitMergeNarrow;
    if (value !== narrow) { narrow = value; layoutPanes(); }
    else schedule();
  });

  // A conflict is resolved once a side is taken or ignored, or its result lines were edited.
  const resolved = index => {
    const block = model.blocks[index];
    const state = states[index];
    return block.kind !== 'conflict' || state.edited || state.yours !== 'pending' || state.theirs !== 'pending';
  };
  const unresolved = () => model ? model.blocks.filter((_, index) => !resolved(index)).length : 0;
  const changes = () => model ? model.blocks.map((block, index) => block.kind === 'equal' ? -1 : index).filter(index => index >= 0) : [];

  function setDirty(value) {
    if (changed === value) return;
    changed = value;
    onDirty(value);
  }

  // How a block's rows show in one pane: a change from that side, a conflict, or nothing.
  function rowKind(index, pane) {
    const block = model.blocks[index];
    if (block.kind === 'equal') return '';
    if (pane === 'result') return block.kind === 'conflict' ? (resolved(index) ? 'resolved' : 'conflict') : 'change';
    if (block.kind === 'conflict') {
      const state = states[index][pane];
      return state === 'pending' ? 'conflict' : state === 'taken' ? 'change' : 'resolved';
    }
    if (block.kind === 'same' || block.kind === pane) return 'change';
    return '';
  }

  function layoutPanes() {
    if (!model) return;
    layout = gitMergeSegments(model, ranges);
    for (const name of ['yours', 'result', 'theirs']) {
      const rows = [];
      for (const segment of layout.segments) {
        if (segment.index < 0) continue;
        const kind = rowKind(segment.index, name);
        for (let offset = 0; offset < segment[name + 'Rows']; offset++) rows.push({ line: segment[name + 'Row'] + offset, kind, block: segment.index });
      }
      panes[name].rows = rows;
      panes[name].canvas.style.height = rows.length * gitDiffRow + 'px';
    }
    element.classList.toggle('narrow', narrow);
    element.dataset.reference = shownReference;
    reference.hidden = !narrow;
    const digits = Math.max(3, String(Math.max(model.yours.length, model.theirs.length, layout.resultRows)).length);
    element.style.setProperty('--git-digits', digits + 'ch');
    syncEditor();
    summarize();
    apply_(shared);
  }

  function summarize() {
    const left = unresolved();
    const count = changes().length;
    const parts = [left ? left + (left === 1 ? ' conflict' : ' conflicts') + ' left' : 'All conflicts resolved'];
    if (count) parts.push(count + (count === 1 ? ' change' : ' changes'));
    if (current >= 0 && count) parts.unshift('Change ' + (changes().indexOf(current) + 1) + ' of ' + count);
    if (model.approximate) parts.push('approximate');
    summary.textContent = parts.join(' · ');
    previous.disabled = next.disabled = !count;
    resultHead.textContent = 'Result' + (left ? '' : ' · resolved') + (changed ? ' · Unsaved' : '');
  }

  function syncEditor() {
    if (editor.value !== draft) editor.value = draft;
    let longest = 0;
    for (const line of resultLines()) if (line.length > longest) longest = line.length;
    editor.style.height = Math.max(1, panes.result.rows.length) * gitDiffRow + 'px';
    editor.style.width = 'max(100%, calc(' + (longest + 2) + 'ch + var(--s2) * 2))';
  }

  // Maps a pause in typing onto the blocks: ranges move with the text, and a conflict whose lines
  // changed counts as resolved by hand.
  const historyLimit = 200;
  const snapshot = () => ({ text: draft, ranges: ranges.map(range => [...range]), states: states.map(state => ({ ...state })) });
  function remember() {
    const entry = snapshot();
    history = history.filter(item => item.text !== entry.text);
    history.push(entry);
    if (history.length > historyLimit) history.shift();
  }

  function flushEdit() {
    if (!editTimer) return;
    clearTimeout(editTimer);
    editTimer = 0;
    // Undo or redo back to a text the view produced itself restores the blocks as they were then.
    const known = history.findLast(item => item.text === draft);
    if (known) {
      ranges = known.ranges.map(range => [...range]);
      states = known.states.map(state => ({ ...state }));
      synced = draft;
      layoutPanes();
      return;
    }
    const mapped = gitMergeRemap(ranges, synced, draft);
    ranges = mapped.map(entry => entry.range);
    mapped.forEach((entry, index) => { if (entry.touched && model.blocks[index].kind !== 'equal') states[index].edited = true; });
    synced = draft;
    layoutPanes();
  }

  editor.addEventListener('input', () => {
    draft = editor.value;
    setDirty(true);
    if (applying) return;
    summarize();
    clearTimeout(editTimer);
    editTimer = setTimeout(() => flushEdit(), 150);
  });

  // Replaces a block's result lines through the textarea, so Ctrl+Z undoes it.
  function replace(index, range, lines) {
    flushEdit();
    const edit = gitMergeApply(draft, range, lines);
    applying = true;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(edit.start, edit.end);
    if (!document.execCommand('insertText', false, edit.text)) {
      editor.setRangeText(edit.text, edit.start, edit.end, 'end');
      editor.dispatchEvent(new Event('input'));
    }
    applying = false;
    draft = editor.value;
    const delta = lines.length - (range[1] - range[0]);
    ranges = ranges.map(([start, end], at) => at === index ? [Math.min(start, range[0]), end + delta] : at > index ? [start + delta, end + delta] : [start, end]);
    synced = draft;
  }

  // Takes one side of a block into the result: in place of the base lines, or after the side already
  // taken (append).
  function take(index, side) {
    flushEdit();
    remember();
    const block = model.blocks[index];
    const other = side === 'yours' ? 'theirs' : 'yours';
    const lines = model[side].slice(...block[side]);
    const [start, end] = ranges[index];
    if (states[index][other] === 'taken') replace(index, [end, end], lines);
    else replace(index, [start, end], lines);
    states[index][side] = 'taken';
    if (states[index][other] === 'none') states[index][other] = 'ignored';
    current = index;
    remember();
    layoutPanes();
  }

  // Ignoring changes no text, so it cannot be undone with Ctrl+Z; taking that side later still works.
  function ignore(index, side) {
    states[index][side] = 'ignored';
    setDirty(true);
    current = index;
    layoutPanes();
  }

  function actionButton(symbol, label, action) {
    const node = uiElement('button', 'git-merge-action', symbol);
    node.type = 'button';
    node.tabIndex = -1;
    node.title = label;
    node.setAttribute('aria-label', label);
    node.onpointerdown = event => event.preventDefault();
    node.onclick = action;
    return node;
  }

  // Arrows beside each change that still waits on a side: » / « take it (or append it after the side
  // already taken), × ignores it.
  function drawActions(target, side) {
    const nodes = [];
    const height = target.actions.clientHeight;
    const top = panes[side].scroller.scrollTop;
    const arrow = side === 'yours' ? '»' : '«';
    for (const segment of layout.segments) {
      if (segment.index < 0) continue;
      const block = model.blocks[segment.index];
      const state = states[segment.index];
      if (block.kind !== 'conflict' || state[side] !== 'pending') continue;
      const y = segment[side + 'Row'] * gitDiffRow - top;
      if (y + gitDiffRow < 0 || y > height) continue;
      const other = side === 'yours' ? 'theirs' : 'yours';
      const append = state[other] === 'taken';
      const name = side === 'yours' ? 'your' : 'their';
      const group = uiElement('div', 'git-merge-buttons ' + side);
      group.style.top = Math.max(0, Math.min(height - 18, y + (segment[side + 'Rows'] ? 2 : -9))) + 'px';
      const takeButton = actionButton(append ? '+' : arrow, (append ? 'Append ' : 'Accept ') + name + ' change', () => take(segment.index, side));
      const ignoreButton = actionButton('×', 'Ignore ' + name + ' change', () => ignore(segment.index, side));
      group.append(...(side === 'yours' ? [ignoreButton, takeButton] : [takeButton, ignoreButton]));
      nodes.push(group);
    }
    target.actions.replaceChildren(...nodes);
  }

  function drawPane(name, lines) {
    const view = panes[name];
    const [start, end] = gitVisibleRange(view);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = view.rows[index];
      const node = uiElement('div', 'git-diff-line');
      node.style.top = index * gitDiffRow + 'px';
      if (row.kind) node.dataset.kind = row.kind;
      if (row.block === current) node.dataset.current = '';
      node.append(gitCodeLine(lines[row.line] ?? '', null, highlight));
      fragment.append(node);
    }
    // A change with no lines in this pane shows as a rule between rows.
    for (const segment of layout.segments) {
      if (segment.index < 0 || segment.kind !== 'chunk' || segment[name + 'Rows']) continue;
      const kind = rowKind(segment.index, name);
      if (!kind && model.blocks[segment.index].kind === 'equal') continue;
      const row = segment[name + 'Row'];
      if (row < start - 1 || row > end + 1) continue;
      const rule = uiElement('div', 'git-diff-rule git-merge-rule');
      rule.dataset.kind = kind || 'change';
      rule.style.top = row * gitDiffRow - 1 + 'px';
      fragment.append(rule);
    }
    view.layer.replaceChildren(fragment);
  }

  function drawNumbers(target, name) {
    const view = panes[name];
    const [start, end] = gitVisibleRange(view);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const row = view.rows[index];
      const node = uiElement('span', 'git-diff-number', String(row.line + 1));
      node.style.top = index * gitDiffRow - view.scroller.scrollTop + 'px';
      if (row.kind) node.dataset.kind = row.kind;
      fragment.append(node);
    }
    target.replaceChildren(fragment);
  }

  function drawBands(svg, from, to) {
    const width = svg.clientWidth;
    const height = svg.clientHeight;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    const fromTop = panes[from].scroller.scrollTop;
    const toTop = panes[to].scroller.scrollTop;
    const side = from === 'result' ? to : from;
    const paths = [];
    for (const segment of layout.segments) {
      if (segment.index < 0 || segment.kind !== 'chunk') continue;
      const kind = rowKind(segment.index, side);
      if (!kind) continue;
      const y1 = segment[from + 'Row'] * gitDiffRow - fromTop;
      const y2 = (segment[from + 'Row'] + segment[from + 'Rows']) * gitDiffRow - fromTop;
      const y3 = segment[to + 'Row'] * gitDiffRow - toTop;
      const y4 = (segment[to + 'Row'] + segment[to + 'Rows']) * gitDiffRow - toTop;
      if (Math.max(y2, y4) < 0 || Math.min(y1, y3) > height) continue;
      const path = gitBandPath(width, y1, y2, y3, y4);
      path.dataset.kind = kind;
      if (segment.index === current) path.dataset.current = '';
      paths.push(path);
    }
    svg.replaceChildren(...paths);
  }

  function render() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!active || !model) return;
    const lines = resultLines();
    drawPane('yours', model.yours);
    drawPane('result', lines);
    drawPane('theirs', model.theirs);
    drawNumbers(leftGutter.numbers, 'yours');
    drawNumbers(leftGutter.resultNumbers, 'result');
    drawNumbers(rightGutter.numbers, 'theirs');
    drawBands(leftGutter.bands, 'yours', 'result');
    drawBands(rightGutter.bands, 'result', 'theirs');
    drawActions(leftGutter, 'yours');
    drawActions(rightGutter, 'theirs');
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  // One shared position drives the three panes, as in the diff viewer.
  let shared = 0;
  const names = ['yours', 'result', 'theirs'];

  function sharedMax() {
    return layout ? Math.max(0, layout.sharedRows * gitDiffRow - panes.result.scroller.clientHeight) : 0;
  }

  function sideTop(name, position) {
    const view = panes[name];
    const limit = Math.max(0, view.scroller.scrollHeight - view.scroller.clientHeight);
    const natural = value => gitSideRow(layout, value / gitDiffRow, name) * gitDiffRow;
    const max = sharedMax();
    let top = natural(position);
    const deficit = limit - natural(max);
    if (deficit > 0) {
      const ramp = Math.max(gitDiffRow, view.scroller.clientHeight);
      top += deficit * Math.max(0, Math.min(1, (position - (max - ramp)) / ramp));
    }
    return Math.max(0, Math.min(limit, top));
  }

  function apply_(position, except) {
    if (!layout) return;
    shared = Math.max(0, Math.min(sharedMax(), position));
    for (const name of names) {
      if (name === except) continue;
      const view = panes[name];
      const top = sideTop(name, shared);
      if (Math.abs(view.scroller.scrollTop - top) < 0.5) continue;
      view.expected = top;
      view.scroller.scrollTop = top;
    }
    schedule();
  }

  function follow(name) {
    const view = panes[name];
    if (!layout) return;
    if (view.expected !== null && Math.abs(view.scroller.scrollTop - view.expected) < 2) {
      view.expected = null;
      schedule();
      return;
    }
    view.expected = null;
    const limit = Math.max(0, view.scroller.scrollHeight - view.scroller.clientHeight);
    const position = limit > 0 && view.scroller.scrollTop >= limit - 1 ? sharedMax()
      : gitSharedRow(layout, view.scroller.scrollTop / gitDiffRow, name) * gitDiffRow;
    for (const other of names) if (other !== name && panes[other].scroller.scrollLeft !== view.scroller.scrollLeft) panes[other].scroller.scrollLeft = view.scroller.scrollLeft;
    apply_(position, name);
  }

  for (const name of names) panes[name].scroller.addEventListener('scroll', () => follow(name));
  body.addEventListener('wheel', event => {
    if (!layout || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? gitDiffRow : event.deltaMode === 2 ? panes.result.scroller.clientHeight : 1;
    apply_(shared + event.deltaY * unit);
  }, { passive: false });

  function reveal(index) {
    const segment = layout.segments.find(item => item.index === index);
    if (!segment) return;
    current = index;
    apply_((segment.sharedRow - Math.floor(panes.result.scroller.clientHeight / gitDiffRow / 3)) * gitDiffRow);
    summarize();
  }

  // F7 moves between changes, unresolved conflicts first when any are left.
  function step(direction) {
    flushEdit();
    const list = changes();
    if (!list.length) return false;
    const open = list.filter(index => !resolved(index));
    const pool = open.length ? open : list;
    const after = pool.filter(index => direction > 0 ? index > current : index < current);
    const target = after.length ? (direction > 0 ? after[0] : after.at(-1)) : (direction > 0 ? pool[0] : pool.at(-1));
    reveal(target);
    return true;
  }

  async function apply() {
    if (!file) return;
    flushEdit();
    const text = file.eol === 'crlf' ? draft.replaceAll('\n', '\r\n') : draft;
    await onApply(text, unresolved());
  }

  element.addEventListener('keydown', event => {
    const action = blockShortcut(event, 'git');
    if (action === 'git.previous-change') step(-1);
    else if (action === 'git.next-change') step(1);
    else if (event.key === 'Enter' && primaryKey(event) && !event.altKey && !event.shiftKey) apply();
    else if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey) onCancel();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  // `next`: { path, name, base, yours, theirs, labels: { yours, theirs }, eol }.
  function show(next) {
    clearTimeout(editTimer);
    editTimer = 0;
    file = next;
    highlight = gitHighlighted.test(next.name);
    model = gitMerge3(next.base ?? '', next.yours ?? '', next.theirs ?? '');
    const initial = gitMergeInitial(model, (next.yours ?? '').replace(/\r\n/g, '\n'));
    ranges = initial.ranges;
    states = initial.states;
    draft = synced = initial.text;
    editor.value = draft;
    history = [];
    remember();
    changed = true;
    setDirty(false);
    current = -1;
    yoursHead.textContent = 'Yours · ' + next.labels.yours;
    theirsHead.textContent = 'Theirs · ' + next.labels.theirs;
    yoursHead.title = yoursHead.textContent;
    theirsHead.title = theirsHead.textContent;
    shared = 0;
    for (const name of names) { panes[name].expected = null; panes[name].scroller.scrollTop = 0; panes[name].scroller.scrollLeft = 0; }
    layoutPanes();
    const first = changes().find(index => !resolved(index)) ?? changes()[0];
    if (first !== undefined) requestAnimationFrame(() => { if (file === next) reveal(first); });
    render();
  }

  function close() {
    clearTimeout(editTimer);
    editTimer = 0;
    file = model = layout = undefined;
    ranges = [];
    states = [];
    history = [];
    draft = synced = editor.value = '';
    for (const name of names) panes[name].layer.replaceChildren();
    setDirty(false);
  }

  return {
    element, show, close, step,
    get file() { return file; },
    get open() { return isOpen(); },
    get dirty() { return changed; },
    get unresolved() { return unresolved(); },
    resume() {
      active = true;
      observer.observe(element);
      render();
    },
    suspend() {
      active = false;
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = 0;
    },
    focus() {
      editor.focus({ preventScroll: true });
    },
  };
}
