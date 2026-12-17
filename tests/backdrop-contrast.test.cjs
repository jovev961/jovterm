'use strict';
// Text over a background image: the block fill is raised only as far as the theme's text needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/renderer/core/chrome.js'), 'utf8');
const start = source.indexOf('// contrast:start');
const end = source.indexOf('// contrast:end');
assert.ok(start > 0 && end > start, 'chrome.js keeps the contrast helpers between their markers');
const context = vm.createContext({});
vm.runInContext(source.slice(start, end) + '\nthis.api = { hexColor, contrastRatio, mixColor, backdropFloor };', context);
const { hexColor, contrastRatio, mixColor, backdropFloor } = context.api;

const css = fs.readFileSync(path.join(__dirname, '../src/renderer/style.css'), 'utf8');
function theme(selector) {
  const block = css.slice(css.indexOf(selector + ' {'));
  const body = block.slice(0, block.indexOf('\n}'));
  const read = name => hexColor(new RegExp('--' + name + ':\\s*(#[0-9a-f]{6})', 'i').exec(body)[1]);
  return { chrome: read('chrome'), bg: read('bg'), fg: read('fg'), muted: read('muted') };
}
const themes = { dark: theme(':root'), light: theme(':root[data-theme="light"]'), midnight: theme(':root[data-theme="midnight"]') };
const darkImage = Array.from({ length: 144 }, (_, index) => index % 16 ? [28, 30, 38] : [230, 160, 60]);
const lightImage = Array.from({ length: 144 }, () => [235, 232, 225]);
const floor = (colors, samples, dim = 10) => backdropFloor({
  samples, dim, chrome: colors.chrome, fill: colors.bg, texts: [[colors.fg, 4.5], [colors.muted, 4.5]],
});

test('contrast follows WCAG relative luminance', () => {
  assert.deepEqual([...hexColor('#ff8000')], [255, 128, 0]);
  assert.equal(hexColor('rgb(1, 2, 3)'), null);
  assert.equal(Math.round(contrastRatio([0, 0, 0], [255, 255, 255])), 21);
  assert.equal(contrastRatio([90, 90, 90], [90, 90, 90]), 1);
  assert.deepEqual([...mixColor([255, 255, 255], [0, 0, 0], 0.5)], [127.5, 127.5, 127.5]);
});

test('a dark image needs no extra fill in dark themes and a raised one in Porcelain', () => {
  assert.equal(floor(themes.dark, darkImage), 0);
  assert.equal(floor(themes.midnight, darkImage), 0);
  const light = floor(themes.light, darkImage);
  assert.ok(light > 60 && light < 100, String(light));
  const fill = mixColor(themes.light.bg, mixColor(themes.light.chrome, darkImage[1], 0.1), light / 100);
  assert.ok(contrastRatio(themes.light.muted, fill) >= 4.5);
});

test('a light image raises the fill in dark themes and not in Porcelain', () => {
  assert.equal(floor(themes.light, lightImage), 0);
  assert.ok(floor(themes.dark, lightImage) > 50);
  assert.ok(floor(themes.midnight, lightImage) > 50);
});

test('a small bright patch does not make every block opaque', () => {
  const mostlyDark = Array.from({ length: 144 }, (_, index) => index < 8 ? [250, 250, 250] : [20, 20, 24]);
  assert.equal(floor(themes.dark, mostlyDark), 0);
  const halfBright = Array.from({ length: 144 }, (_, index) => index < 72 ? [250, 250, 250] : [20, 20, 24]);
  assert.ok(floor(themes.dark, halfBright) > 50);
});

test('no image or unreadable colors leave the chosen fill alone', () => {
  assert.equal(floor(themes.light, null), 0);
  assert.equal(floor(themes.light, []), 0);
  assert.equal(backdropFloor({ samples: darkImage, chrome: null, fill: themes.light.bg, texts: [] }), 0);
});

test('a terminal scheme is measured against its own colors', () => {
  const tokyo = { fill: hexColor('#1a1b26'), text: hexColor('#c0caf5') };
  assert.equal(backdropFloor({ samples: darkImage, dim: 10, chrome: themes.light.chrome, fill: tokyo.fill, texts: [[tokyo.text, 4.5]] }), 0);
});
