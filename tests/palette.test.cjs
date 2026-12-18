const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { paletteScopes, matchRanges, nextPaletteScope } = require('../src/renderer/core/palette.js');

test('matches are found for every query word, case ignored, and merged', () => {
  assert.deepEqual(matchRanges('Add Widget: Docker', ['docker']), [[12, 18]]);
  assert.deepEqual(matchRanges('Git: Show History', ['git', 'his']), [[0, 3], [10, 13]]);
  assert.deepEqual(matchRanges('aaaa', ['aa']), [[0, 4]]);
  assert.deepEqual(matchRanges('PowerShell', ['power', 'shell']), [[0, 10]]);
  assert.deepEqual(matchRanges('Settings', ['']), []);
  assert.deepEqual(matchRanges('Settings', ['zzz']), []);
});

test('text whose lower case changes length gets no ranges instead of shifted ones', () => {
  assert.deepEqual(matchRanges('İstanbul', ['stan']), []);
});

test('Tab and Shift+Tab walk the scopes and wrap around', () => {
  const order = paletteScopes.map(([mode]) => mode);
  assert.deepEqual(order, ['all', 'blocks', 'tabs', 'snippets']);
  assert.equal(nextPaletteScope('all'), 'blocks');
  assert.equal(nextPaletteScope('snippets'), 'all');
  assert.equal(nextPaletteScope('all', true), 'snippets');
  assert.equal(nextPaletteScope('unknown'), 'blocks');
});

test('the palette has its scopes, count and footer, and palette.js loads before renderer.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  for (const id of ['command-center', 'command-center-key', 'palette-scopes', 'command-count']) assert.match(html, new RegExp('id="' + id + '"'));
  assert.ok(html.indexOf('core/palette.js') > 0 && html.indexOf('core/palette.js') < html.indexOf('core/renderer.js'));
});
