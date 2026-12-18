const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { effectLevels, effectLevel } = require('../src/renderer/core/motion.js');

test('the Effects level falls back to Full for anything unknown', () => {
  for (const level of effectLevels) assert.equal(effectLevel(level), level);
  for (const value of [undefined, null, '', 'FULL', 'none', 1, {}]) assert.equal(effectLevel(value), 'full');
});

test('Settings offers every Effects level, and motion.js loads before the scripts that call it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const select = html.match(/<select id="effects"[^>]*>(.*?)<\/select>/s)[1];
  assert.deepEqual([...select.matchAll(/value="([^"]*)"/g)].map(match => match[1]), effectLevels);
  assert.ok(html.indexOf('core/motion.js') > 0 && html.indexOf('core/motion.js') < html.indexOf('core/renderer.js'));
});

test('the title bar has the activity island and the page a polite region for toasts', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<button id="island" class="island" type="button" hidden><\/button>/);
  assert.match(html, /<div id="toasts" class="app-toasts" aria-live="polite"><\/div>/);
});

test('every Signal style is behind the Effects setting', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
  const signal = css.slice(css.indexOf('/* Signal ('), css.indexOf('/* Command center and palette'));
  assert.ok(signal.length > 0 && signal.length < css.length);
  // Outside the gated blocks there are only tokens, registered properties, keyframes and the rows' positioning.
  const outside = signal.replace(/@media \(forced-colors: none\) \{[\s\S]*?\n\}\r?\n/, '');
  assert.doesNotMatch(outside, /\.pane|\.tab-label|body|\.titlebar/);
  assert.match(signal, /:root:not\(\[data-fx="off"\]\)/);
});
