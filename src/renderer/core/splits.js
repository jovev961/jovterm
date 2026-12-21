'use strict';
// The split tree's dividers. A block layout is a binary tree, so in a grid one divider can run under several
// blocks. Where the blocks on both sides of a line meet at the same place, the line can be divided there:
// the same rectangles are described by another tree in which that piece is a divider of its own. A drag moves
// only the piece under the pointer; with Shift, level pieces are joined and the whole line moves.
// The first half works on plain trees (`{ orientation, ratio, first, second }`, with `width` and `height` in
// pixels) and is unit tested; the second half reads and rearranges the DOM.

const splitLimits = [10, 90];
// normalizeWorkspace refuses deeper layouts, so no rearrangement may go past it.
const splitDepth = 16;
const snapDistance = 6;

const across = orientation => orientation === 'vertical' ? 'horizontal' : 'vertical';
const lengthKey = orientation => orientation === 'vertical' ? 'height' : 'width';

function sizeTree(node, width, height, gap) {
  node.width = width;
  node.height = height;
  if (!node.first) return node;
  const key = lengthKey(node.orientation);
  const start = node[key] * node.ratio / 100;
  const rest = node[key] - start - gap;
  if (key === 'height') {
    sizeTree(node.first, width, start, gap);
    sizeTree(node.second, width, rest, gap);
  } else {
    sizeTree(node.first, start, height, gap);
    sizeTree(node.second, rest, height, gap);
  }
  return node;
}

function treeHeight(node) {
  return node.first ? 1 + Math.max(treeHeight(node.first), treeHeight(node.second)) : 0;
}

// The nodes from `root` down to `node`, or undefined when it is not in the tree.
function treePath(root, node) {
  if (root === node) return [root];
  if (!root.first) return undefined;
  const rest = treePath(root.first, node) || treePath(root.second, node);
  return rest && [root, ...rest];
}

// Where a node starts inside the tree, in pixels.
function treeOffset(root, node, gap) {
  const offset = { x: 0, y: 0 };
  const path = treePath(root, node);
  path.forEach((parent, index) => {
    if (!path[index + 1] || path[index + 1] === parent.first) return;
    const key = lengthKey(parent.orientation);
    offset[key === 'height' ? 'y' : 'x'] += parent.first[key] + gap;
  });
  return offset;
}

// Two sized trees side by side, or null when the ratio would pass the limits (or a part is already null).
function joinTrees(orientation, first, second, gap) {
  if (!first || !second) return null;
  const key = lengthKey(orientation);
  const total = first[key] + gap + second[key];
  const ratio = 100 * first[key] / total;
  if (!(ratio >= splitLimits[0] - 1e-6 && ratio <= splitLimits[1] + 1e-6)) return null;
  return { orientation, ratio, first, second, width: first.width, height: first.height, [key]: total };
}

// The block or group at one end of a run of splits in the same direction.
function edgeBlock(node, orientation, last) {
  while (node.orientation === orientation) node = last ? node.second : node.first;
  return node;
}

// Takes that block out of its run: `{ block, rest }`, or null when the rest breaks a limit.
function peelBlock(node, orientation, last, gap) {
  if (node.orientation !== orientation) return { block: node };
  const inner = peelBlock(last ? node.second : node.first, orientation, last, gap);
  if (!inner) return null;
  let rest = last ? node.first : node.second;
  if (inner.rest) rest = last ? joinTrees(orientation, rest, inner.rest, gap) : joinTrees(orientation, inner.rest, rest, gap);
  return rest && { block: inner.block, rest };
}

// The dividers in `orientation` that run through the whole node, with their start in pixels.
function crossCuts(node, orientation, gap, offset = 0) {
  if (node.orientation !== orientation) return [];
  const at = offset + node.first[lengthKey(orientation)];
  return [...crossCuts(node.first, orientation, gap, offset), { node, at }, ...crossCuts(node.second, orientation, gap, at + gap)];
}

// The places where the blocks on both sides of a split's divider meet, level within one gap.
function sharedCuts(split, gap) {
  const cross = across(split.orientation);
  const before = crossCuts(edgeBlock(split.first, split.orientation, true), cross, gap);
  const after = crossCuts(edgeBlock(split.second, split.orientation, false), cross, gap);
  const pairs = [];
  let next = 0;
  for (const cut of before) {
    while (next < after.length && after[next].at < cut.at - gap) next++;
    if (next < after.length && Math.abs(after[next].at - cut.at) <= gap) pairs.push({ first: cut.node, second: after[next++].node, at: cut.at });
  }
  return pairs;
}

// Cuts a node in two along one of its cross cuts.
function partition(node, cut, gap) {
  if (node === cut) return [node.first, node.second];
  if (treePath(node.first, cut)) {
    const [before, after] = partition(node.first, cut, gap);
    return [before, joinTrees(node.orientation, after, node.second, gap)];
  }
  const [before, after] = partition(node.second, cut, gap);
  return [joinTrees(node.orientation, node.first, before, gap), after];
}

// Rows of columns become columns of rows at one shared cut: V(H(a,b), H(c,d)) is H(V(a,c), V(b,d)).
// No block moves. `core` is the new divider along the cut. Null when a limit forbids it.
function transpose(split, cut, gap, room = splitDepth) {
  const way = split.orientation;
  const before = peelBlock(split.first, way, true, gap);
  const after = peelBlock(split.second, way, false, gap);
  if (!before || !after) return null;
  const [a, b] = partition(before.block, cut.first, gap);
  const [c, d] = partition(after.block, cut.second, gap);
  const core = joinTrees(across(way), joinTrees(way, a, c, gap), joinTrees(way, b, d, gap), gap);
  let tree = core;
  if (before.rest) tree = joinTrees(way, before.rest, tree, gap);
  if (after.rest) tree = joinTrees(way, tree, after.rest, gap);
  if (!tree || treeHeight(tree) > room) return null;
  sizeTree(tree, split.width, split.height, gap);
  return { tree, core, depth: Number(Boolean(before.rest)) + Number(Boolean(after.rest)) };
}

// Divides the split's line at the nearest shared cuts around `at` (pixels along the line). Returns the
// split's new tree and the split whose divider is that piece; both are `split` when nothing can be divided.
function narrow(split, at, gap, room = splitDepth) {
  const cuts = sharedCuts(split, gap);
  const before = cuts.filter(cut => cut.at + gap / 2 <= at).reverse();
  const after = cuts.filter(cut => cut.at + gap / 2 > at);
  for (const [list, side] of [[before, 'second'], [after, 'first']]) {
    for (const cut of list) {
      const result = transpose(split, cut, gap, room);
      if (!result) continue;
      const inner = narrow(result.core[side], side === 'second' ? at - cut.at - gap : at, gap, room - result.depth - 1);
      result.core[side] = inner.tree;
      return { tree: result.tree, piece: inner.piece };
    }
  }
  return { tree: split, piece: split };
}

// The reverse: joins the split's divider with every level one it meets, so they move as one line.
function widen(root, split, gap) {
  for (;;) {
    const path = treePath(root, split);
    let joined;
    for (let depth = path.length - 2; depth >= 0 && !joined; depth--) {
      const parent = path[depth];
      if (parent.orientation === split.orientation) continue;
      const cut = sharedCuts(parent, gap).find(item => item.first === split || item.second === split);
      joined = cut && transpose(parent, cut, gap, splitDepth - depth);
      if (!joined) continue;
      root = joined.tree;
      for (let index = depth - 1; index >= 0; index--) {
        const { orientation, ratio, width, height, first, second } = path[index];
        root = first === path[index + 1] ? { orientation, ratio, width, height, first: root, second }
          : { orientation, ratio, width, height, first, second: root };
      }
      split = joined.core;
    }
    if (!joined) return { tree: root, piece: split };
  }
}

function readTree(element) {
  if (!element.matches('.split')) return { element };
  return {
    element, orientation: element.matches('.vertical') ? 'vertical' : 'horizontal', ratio: Number(element.dataset.ratio),
    first: readTree(element.firstElementChild), second: readTree(element.lastElementChild),
  };
}

// The layout around a split, read once when the pointer enters its divider or a drag starts.
function readLayout(split) {
  let root = split;
  while (root.parentElement?.matches('.split')) root = root.parentElement;
  const tree = readTree(root);
  const find = node => node.element === split ? node : node.first && (find(node.first) || find(node.second));
  const node = find(tree);
  const divider = split.children[1];
  return { root, tree, node, gap: node.orientation === 'vertical' ? divider.offsetHeight : divider.offsetWidth,
    width: root.offsetWidth, height: root.offsetHeight };
}

// The part of the line that a drag at `at` would move: the tree it needs and where it runs beside the divider.
function linePiece(layout, at, whole) {
  const { root, tree, node, gap } = layout;
  sizeTree(tree, layout.width, layout.height, gap);
  const vertical = node.orientation === 'vertical';
  const axis = vertical ? 'x' : 'y';
  const start = treeOffset(tree, node, gap)[axis];
  const result = whole ? widen(tree, node, gap) : narrow(node, at, gap, splitDepth - treePath(tree, node).length + 1);
  const from = treeOffset(result.tree, result.piece, gap)[axis] - (whole ? start : 0);
  return { ...result, replaces: whole ? root : node.element, from, length: result.piece[vertical ? 'width' : 'height'] };
}

// Puts a planned tree in the page. moveBefore keeps scroll positions, focus and running blocks, and since every
// block keeps its size, no shell is resized.
function mountPiece({ tree, piece, replaces }) {
  if (tree.element === replaces) return piece.element;
  const mount = (node, parent, before) => {
    if (node.element) return parent.moveBefore(node.element, before);
    node.element = makeSplit(node.orientation, node.ratio);
    parent.insertBefore(node.element, before);
    mount(node.first, node.element, node.element.firstElementChild);
    mount(node.second, node.element, null);
  };
  mount(tree, replaces.parentElement, replaces);
  replaces.remove();
  return piece.element;
}

// Remembers the splits beside a divider, so moving it changes only the blocks that touch it. The returned
// function takes the new size of that side. Blocks further away keep their size until a ratio limit is hit.
function holdFarBlocks(node, vertical, before) {
  if (!node.matches('.split')) return () => {};
  const first = node.firstElementChild;
  const last = node.lastElementChild;
  if (node.matches('.vertical') !== vertical) {
    const sides = [first, last].map(child => holdFarBlocks(child, vertical, before));
    return size => sides.forEach(apply => apply(size));
  }
  const length = vertical ? node.offsetHeight : node.offsetWidth;
  const divider = node.children[1];
  const gap = vertical ? divider.offsetHeight : divider.offsetWidth;
  const ratio = Number(node.dataset.ratio);
  const near = holdFarBlocks(before ? last : first, vertical, before);
  return size => {
    if (length <= 0 || size <= 0) return;
    node.setRatio(before ? ratio * length / size : 100 - (100 - ratio) * length / size);
    const start = size * Number(node.dataset.ratio) / 100;
    near(before ? size - start - gap : start);
  };
}

// Where neighbouring edges in the same direction sit, in pixels from the split's start. A dragged edge snaps
// to them, so separate pieces can be made level again.
function neighbourEdges(split, vertical) {
  const own = split.children[1].getBoundingClientRect();
  const box = split.getBoundingClientRect();
  const reach = (vertical ? own.height : own.width) + 2;
  let root = split;
  while (root.parentElement?.matches('.split')) root = root.parentElement;
  const edges = [];
  for (const other of root.querySelectorAll(vertical ? '.vertical > .divider' : '.horizontal > .divider')) {
    if (split.contains(other)) continue;
    const line = other.getBoundingClientRect();
    const apart = vertical ? Math.max(line.left - own.right, own.left - line.right) : Math.max(line.top - own.bottom, own.top - line.bottom);
    if (Math.abs(apart) <= reach) edges.push(vertical ? line.top - box.top : line.left - box.left);
  }
  return edges;
}

function makeSplit(orientation, initialRatio = 50) {
  const split = document.createElement('div');
  split.className = 'split ' + orientation;
  const divider = document.createElement('div');
  divider.className = 'divider';
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  const vertical = orientation === 'vertical';
  divider.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  divider.setAttribute('aria-label', 'Resize split panes');
  divider.setAttribute('aria-valuemin', String(splitLimits[0]));
  divider.setAttribute('aria-valuemax', String(splitLimits[1]));
  // The handle: a fading line with a grip, over the piece of the line that would move.
  const mark = document.createElement('span');
  mark.className = 'divider-mark';
  divider.append(mark);
  let ratio;
  split.setRatio = value => {
    ratio = Math.max(splitLimits[0], Math.min(splitLimits[1], value));
    split.style.setProperty('--ratio', ratio + '%');
    split.dataset.ratio = ratio;
    divider.setAttribute('aria-valuenow', String(Math.round(ratio)));
  };
  // A drag measures once at its start, so dragging back restores the original sizes.
  function beginResize() {
    const length = vertical ? split.offsetHeight : split.offsetWidth;
    const gap = vertical ? divider.offsetHeight : divider.offsetWidth;
    const before = holdFarBlocks(split.firstElementChild, vertical, true);
    const after = holdFarBlocks(split.lastElementChild, vertical, false);
    return value => {
      split.setRatio(value);
      const start = length * ratio / 100;
      before(start);
      after(length - start - gap);
    };
  }

  const along = event => {
    const box = split.getBoundingClientRect();
    return vertical ? event.clientX - box.left : event.clientY - box.top;
  };
  // The keyboard has no pointer: it moves the piece beside the active block, or in the middle of the line.
  const besideActive = () => {
    const box = (split.querySelector('.pane.active') || split).getBoundingClientRect();
    return along({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
  };
  function showMark(layout, at, whole) {
    const { from, length } = linePiece(layout, at, whole);
    mark.style.setProperty('--from', from + 'px');
    mark.style.setProperty('--length', length + 'px');
  }
  function clearMark() {
    mark.style.removeProperty('--from');
    mark.style.removeProperty('--length');
  }

  let hover;
  const hoverShift = event => {
    if (!split.isConnected) return endHover();
    if (event.key !== 'Shift' || !hover || press) return;
    hover.whole = event.type === 'keydown';
    showMark(hover.layout, hover.at, hover.whole);
  };
  function endHover() {
    hover = undefined;
    window.removeEventListener('keydown', hoverShift);
    window.removeEventListener('keyup', hoverShift);
  }
  function hoverAt(event) {
    if (!hover) {
      hover = { layout: readLayout(split) };
      window.addEventListener('keydown', hoverShift);
      window.addEventListener('keyup', hoverShift);
    }
    Object.assign(hover, { at: along(event), whole: event.shiftKey });
    showMark(hover.layout, hover.at, hover.whole);
  }
  divider.onpointerenter = event => { if (!press) hoverAt(event); };
  divider.onpointerleave = () => {
    endHover();
    if (press) return;
    clearMark();
    divider.onfocus();
  };

  // `press` lasts from the button going down to its release. The tree is rearranged on the first real
  // movement, so a click changes nothing; the drag then goes on at the divider of that piece.
  let press;
  split.grab = (pointerId, offset) => {
    divider.setPointerCapture(pointerId);
    divider.dataset.drag = '';
    clearMark();
    press = { offset, edges: neighbourEdges(split, vertical), resize: beginResize() };
  };
  divider.onpointerdown = event => {
    if (event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);
    const box = divider.getBoundingClientRect();
    press = { x: event.clientX, y: event.clientY, whole: event.shiftKey, at: along(event),
      offset: vertical ? event.clientY - box.top : event.clientX - box.left };
  };
  divider.onpointermove = event => {
    if (!press) return hoverAt(event);
    if (!press.resize) {
      if (Math.abs(vertical ? event.clientY - press.y : event.clientX - press.x) < 2) return;
      const { offset, at, whole } = press;
      const focused = document.activeElement === divider;
      const target = mountPiece(linePiece(readLayout(split), at, whole));
      endHover();
      press = undefined;
      target.grab(event.pointerId, offset);
      if (focused) target.children[1].focus();
      target.drag(event);
      return;
    }
    split.drag(event);
  };
  split.drag = event => {
    const box = split.getBoundingClientRect();
    const position = (vertical ? event.clientY - box.top : event.clientX - box.left) - press.offset;
    const edge = press.edges.find(item => Math.abs(item - position) <= snapDistance);
    press.resize(100 * (edge ?? position) / (vertical ? box.height : box.width));
  };
  divider.onlostpointercapture = () => {
    const moved = press?.resize;
    press = undefined;
    delete divider.dataset.drag;
    if (moved) layoutChanged();
  };

  divider.onfocus = () => {
    if (divider.matches(':focus-visible')) showMark(readLayout(split), besideActive(), false);
  };
  divider.onblur = clearMark;
  divider.onkeyup = () => layoutChanged();
  divider.onkeydown = event => {
    const step = { [vertical ? 'ArrowUp' : 'ArrowLeft']: -5, [vertical ? 'ArrowDown' : 'ArrowRight']: 5 }[event.key];
    if (!step || press) return;
    event.preventDefault();
    const target = mountPiece(linePiece(readLayout(split), besideActive(), event.shiftKey));
    if (target !== split) target.children[1].focus();
    target.nudge(step);
  };
  split.nudge = step => beginResize()(ratio + step);
  split.setRatio(initialRatio);
  split.append(divider);
  return split;
}

if (typeof module !== 'undefined') module.exports = { sizeTree, treeHeight, treeOffset, sharedCuts, transpose, narrow, widen };
