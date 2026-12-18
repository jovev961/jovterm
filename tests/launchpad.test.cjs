const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the launchpad loads as a block before renderer.js and stays out of the widget bar', () => {
  const html = read('src/renderer/index.html');
  assert.ok(html.indexOf('widgets/launchpad-widget.js') > 0 && html.indexOf('widgets/launchpad-widget.js') < html.indexOf('core/renderer.js'));
  const source = read('src/renderer/widgets/launchpad-widget.js');
  assert.match(source, /registerWidget\('launchpad', \{[^}]*bar: false/);
  assert.match(read('src/renderer/core/chrome.js'), /definition\.bar !== false/);
  assert.match(read('src/renderer/core/renderer.js'), /registerLaunchpadWidget\(\);/);
});

test('Settings chooses what a new tab opens, and a shell stays the default', () => {
  const html = read('src/renderer/index.html');
  assert.match(html, /<select id="new-tab" name="new-tab"><option value="shell">Default shell<\/option><option value="launchpad">Launchpad<\/option><\/select>/);
  const renderer = read('src/renderer/core/renderer.js');
  assert.match(renderer, /newTab: 'shell'/);
  assert.match(renderer, /if \(!\['shell', 'launchpad'\]\.includes\(settings\.newTab\)\) settings\.newTab = defaults\.newTab;/);
});
