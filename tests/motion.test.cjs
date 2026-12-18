const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { effectLevels, effectLevel, morphFrame, dockScale } = require('../src/renderer/core/motion.js');

test('the Effects level falls back to Full for anything unknown', () => {
  for (const level of effectLevels) assert.equal(effectLevel(level), level);
  for (const value of [undefined, null, '', 'FULL', 'none', 1, {}]) assert.equal(effectLevel(value), 'full');
});

test('a layout morph keeps the old edge where a block grows and slides centre to centre where it shrinks', () => {
  const box = (left, top, width, height) => ({ left, top, width, height });
  assert.equal(morphFrame(box(0, 0, 800, 600), box(0, 0, 800, 600)), null);
  assert.equal(morphFrame(box(0, 0, 800, 600), box(0.4, 0.3, 800.5, 600)), null);
  // Split right: the block keeps its left edge and halves; it slides so its centre starts at the old centre.
  assert.deepEqual(morphFrame(box(0, 0, 800, 600), box(0, 0, 396, 600)), { transform: 'translate(202px, 0px)', cut: [0, 0] });
  // Its neighbour closes: the block grows to the right from its old left edge, revealed by the clip.
  assert.deepEqual(morphFrame(box(404, 0, 396, 600), box(0, 0, 800, 600)), { transform: 'translate(404px, 0px)', cut: [404, 0] });
  // Magnify: it grows on both axes from its old corner.
  assert.deepEqual(morphFrame(box(404, 300, 396, 300), box(20, 15, 760, 570)), { transform: 'translate(384px, 285px)', cut: [364, 270] });
});

test('dock magnification is largest under the pointer and fades to nothing at its reach', () => {
  assert.equal(dockScale(0), 1.32);
  assert.equal(dockScale(43), dockScale(-43));
  assert.ok(dockScale(20) > dockScale(43) && dockScale(43) > dockScale(80) && dockScale(80) > 1);
  assert.ok(dockScale(110) > 1);
  for (const distance of [120, 160, -400]) assert.equal(dockScale(distance), 1);
});

test('the widget bar sits in a dock wrapper and Settings has its Labels switch', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.match(html, /<nav id="widget-bar" class="widget-bar" aria-label="Widgets">\s*<div class="widget-dock">\s*<ul id="widget-items"><\/ul>/);
  assert.match(html, /<input id="widget-labels" name="widget-labels" type="checkbox" role="switch">/);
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
