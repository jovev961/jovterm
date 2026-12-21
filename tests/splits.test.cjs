const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { sizeTree, treeHeight, treeOffset, sharedCuts, narrow, widen } = require('../src/renderer/core/splits.js');

const gap = 6;
const size = [1206, 806];
const leaf = id => ({ id });
const split = (orientation, ratio, first, second) => ({ orientation, ratio, first, second });
const V = (first, second, ratio = 50) => split('vertical', ratio, first, second);
const H = (first, second, ratio = 50) => split('horizontal', ratio, first, second);
const sized = tree => sizeTree(tree, ...size, gap);
const leaves = node => node.first ? [...leaves(node.first), ...leaves(node.second)] : [node];
const boxes = tree => Object.fromEntries(leaves(tree).map(node => {
  const { x, y } = treeOffset(tree, node, gap);
  return [node.id, [x, y, node.width, node.height].map(value => Math.round(value * 100) / 100)];
}).sort(([a], [b]) => a.localeCompare(b)));
const shape = node => node.first ? (node.orientation === 'vertical' ? 'V' : 'H') + '(' + shape(node.first) + ',' + shape(node.second) + ')' : node.id;
// The same layout turned on its side, so every case also runs in the other direction.
const turn = node => node.first ? split(node.orientation === 'vertical' ? 'horizontal' : 'vertical', node.ratio, turn(node.first), turn(node.second)) : leaf(node.id);

test('a piece of a line in a grid becomes its own divider and no block moves', () => {
  for (const [name, make, at, piece] of [
    ['2 x 2, left', () => V(H(leaf('a'), leaf('b')), H(leaf('c'), leaf('d'))), 100, 'V(a,c)'],
    ['2 x 2, right', () => V(H(leaf('a'), leaf('b')), H(leaf('c'), leaf('d'))), 700, 'V(b,d)'],
    ['three columns, middle', () => V(H(leaf('a'), H(leaf('b'), leaf('c')), 30), H(leaf('d'), H(leaf('e'), leaf('f')), 30)), 500, 'V(b,e)'],
    ['columns nested differently', () => V(H(leaf('a'), H(leaf('b'), leaf('c')), 40), H(leaf('d'), leaf('e'), 40)), 700, 'V(H(b,c),e)'],
  ]) {
    for (const turned of [false, true]) {
      const tree = sizeTree(turned ? turn(make()) : make(), ...(turned ? [...size].reverse() : size), gap);
      const before = boxes(tree);
      const result = narrow(tree, at, gap);
      assert.equal(shape(result.piece), turned ? piece.replace(/[VH]/g, way => way === 'V' ? 'H' : 'V') : piece, name);
      assert.deepEqual(boxes(result.tree), before, name);
    }
  }
});

test('in a stack of rows only the two rows beside the line change place in the tree', () => {
  const row = (a, b) => H(leaf(a), leaf(b));
  // Both ways to nest three rows, at each of their two lines.
  const down = sized(V(row('a', 'b'), V(row('c', 'd'), row('e', 'f')), 34));
  const before = boxes(down);
  const first = narrow(down, 100, gap);
  assert.equal(shape(first.piece), 'V(a,c)');
  assert.equal(shape(first.tree), 'V(H(V(a,c),V(b,d)),H(e,f))');
  assert.deepEqual(boxes(first.tree), before);
  const up = sized(V(V(row('a', 'b'), row('c', 'd')), row('e', 'f'), 66));
  const held = boxes(up);
  const last = narrow(up, 1000, gap);
  assert.equal(shape(last.piece), 'V(d,f)');
  assert.deepEqual(boxes(last.tree), held);
});

test('Shift joins level pieces back into one line, also across three columns', () => {
  const pair = (a, b, ratio) => V(leaf(a), leaf(b), ratio);
  const two = sized(H(pair('a', 'c'), pair('b', 'd')));
  const line = widen(two, two.second, gap);
  assert.equal(shape(line.piece), 'V(H(a,b),H(c,d))');
  assert.equal(line.tree, line.piece);
  for (const pick of [tree => tree.first, tree => tree.second.first, tree => tree.second.second]) {
    const three = sized(H(pair('a', 'd'), H(pair('b', 'e'), pair('c', 'f')), 33));
    const before = boxes(three);
    const joined = widen(three, pick(three), gap);
    assert.equal(leaves(joined.piece.first).map(node => node.id).join(''), 'abc');
    assert.deepEqual(boxes(joined.tree), before);
  }
  // Narrowing and joining again gives the line back inside a larger layout.
  const outer = sized(H(leaf('x'), V(H(leaf('a'), leaf('b')), H(leaf('c'), leaf('d'))), 30));
  const narrowed = narrow(outer.second, 50, gap);
  outer.second = narrowed.tree;
  const back = widen(outer, narrowed.piece, gap);
  assert.equal(shape(back.tree), 'H(x,V(H(a,b),H(c,d)))');
  assert.equal(shape(back.piece), 'V(H(a,b),H(c,d))');
});

test('edges that are not level depend on each other and stay one line', () => {
  const uneven = sized(V(H(leaf('a'), leaf('b'), 40), H(leaf('c'), leaf('d'), 60)));
  assert.equal(sharedCuts(uneven, gap).length, 0);
  assert.equal(narrow(uneven, 100, gap).tree, uneven);
  const apart = sized(H(V(leaf('a'), leaf('c'), 40), V(leaf('b'), leaf('d'), 60)));
  assert.equal(widen(apart, apart.first, gap).tree, apart);
  const whole = sized(V(leaf('a'), H(leaf('b'), leaf('c'))));
  assert.equal(narrow(whole, 100, gap).tree, whole);
  // A few pixels apart still counts as level: the second side takes the first side's place.
  const near = sized(V(H(leaf('a'), leaf('b'), 50), H(leaf('c'), leaf('d'), 50.3)));
  const result = narrow(near, 100, gap);
  assert.equal(shape(result.piece), 'V(a,c)');
  assert.deepEqual([result.piece.first.width, result.piece.second.width], [603, 603]);
});

test('no rearrangement passes the ratio limits or the depth a saved layout may have', () => {
  // The cut at 10% of 30% would need a 3% split at the top, so the 30% cut is made first.
  const thin = sized(V(H(H(leaf('a'), leaf('b'), 10), leaf('c'), 30), H(H(leaf('d'), leaf('e'), 10), leaf('f'), 30)));
  const result = narrow(thin, 5, gap);
  assert.equal(shape(result.piece), 'V(a,d)');
  const check = node => { if (node.first) { assert.ok(node.ratio >= 9.999 && node.ratio <= 90.001); check(node.first); check(node.second); } };
  check(result.tree);
  const grid = sized(V(H(leaf('a'), H(leaf('b'), leaf('c')), 30), H(leaf('d'), H(leaf('e'), leaf('f')), 30)));
  assert.equal(treeHeight(narrow(grid, 500, gap, 3).tree), 3);
  assert.equal(narrow(sized(V(H(leaf('a'), leaf('b')), H(leaf('c'), leaf('d')))), 100, gap, 1).tree.orientation, 'vertical');
});

test('splits.js loads before renderer.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('core/splits.js') > 0 && html.indexOf('core/splits.js') < html.indexOf('core/renderer.js'));
});
