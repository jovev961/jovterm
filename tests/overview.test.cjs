const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { layoutSchematic, schematicLeaves } = require('../src/renderer/core/overview.js');

const describe = record => ({ id: record.id, title: record.type });

test('a layout tree becomes a schematic with its splits, ratios and blocks', () => {
  const tree = layoutSchematic({
    orientation: 'horizontal', ratio: 60,
    first: { id: 'a', type: 'terminal' },
    second: { orientation: 'vertical', ratio: 50, first: { id: 'b', type: 'git' }, second: { id: 'c', type: 'explorer' } },
  }, describe);
  assert.deepEqual(tree, {
    split: 'horizontal', ratio: 60, first: { leaf: { id: 'a', title: 'terminal' } },
    second: { split: 'vertical', ratio: 50, first: { leaf: { id: 'b', title: 'git' } }, second: { leaf: { id: 'c', title: 'explorer' } } },
  });
  assert.equal(schematicLeaves(tree), 3);
  assert.equal(schematicLeaves(null), 0);
});

test('a schematic of an untrusted layout drops bad nodes, clamps ratios and stops at a limit', () => {
  assert.equal(layoutSchematic(null, describe), null);
  assert.equal(layoutSchematic('terminal', describe), null);
  // A split with one bad side becomes its good side.
  assert.deepEqual(layoutSchematic({ orientation: 'vertical', ratio: 50, first: { id: 'a', type: 'terminal' }, second: 7 }, describe),
    { leaf: { id: 'a', title: 'terminal' } });
  const split = layoutSchematic({ orientation: 'sideways', ratio: 400, first: { id: 'a' }, second: { id: 'b' } }, describe);
  assert.equal(split.split, 'horizontal');
  assert.equal(split.ratio, 90);
  assert.equal(layoutSchematic({ ratio: 'x', first: { id: 'a' }, second: { id: 'b' } }, describe).ratio, 50);
  // Very deep and very wide trees stop early instead of drawing everything.
  let deep = { id: 'leaf' };
  for (let index = 0; index < 40; index++) deep = { orientation: 'horizontal', ratio: 50, first: deep, second: { id: 'x' + index } };
  assert.ok(schematicLeaves(layoutSchematic(deep, describe)) <= 17);
  const wide = node => node > 200 ? { id: 'w' + node } : { orientation: 'horizontal', ratio: 50, first: wide(node * 2), second: wide(node * 2 + 1) };
  assert.ok(schematicLeaves(layoutSchematic(wide(1), describe)) <= 64);
});

test('the overview is a modal sheet, and overview.js loads after spaces.js and attention.js and before renderer.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.match(html, /<dialog id="overview" class="sheet overview" aria-labelledby="overview-heading"/);
  assert.match(html, /<div id="overview-list" class="overview-list"><\/div>/);
  const at = name => html.indexOf('core/' + name + '.js');
  assert.ok(at('spaces') < at('overview') && at('attention') < at('overview') && at('overview') < at('renderer'));
});
