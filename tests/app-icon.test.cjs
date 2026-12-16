'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { registerAppIcon, iconFile, icoImage, themes, accents } = require('../src/main/app-icon');

const root = path.join(__dirname, '..');

test('app icon files are chosen by theme and accent only', () => {
  assert.equal(path.basename(iconFile('dark', '', 'win32')), 'dark-default.ico');
  assert.equal(path.basename(iconFile('light', 'teal', 'darwin')), 'light-teal.png');
  assert.equal(path.basename(iconFile('midnight', 'violet', 'linux')), 'midnight-violet.png');
  for (const [theme, accent] of [['neon', ''], ['dark', 'red'], ['../dark', ''], ['dark', undefined], [null, '']]) {
    assert.equal(iconFile(theme, accent, 'win32'), null);
  }
});

test('every icon variant is packaged, with every Windows size', () => {
  for (const theme of themes) {
    for (const accent of accents) {
      for (const platform of ['win32', 'darwin']) assert.ok(fs.existsSync(iconFile(theme, accent, platform)), theme + accent + platform);
      const data = fs.readFileSync(iconFile(theme, accent, 'win32'));
      assert.equal(data.readUInt16LE(2), 1);
      const sizes = Array.from({ length: data.readUInt16LE(4) }, (_, index) => data[6 + 16 * index] || 256);
      assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 256]);
    }
  }
  assert.ok(fs.existsSync(path.join(root, 'build', 'icon.ico')));
});

test('Settings previews use the 64 px image from each .ico', () => {
  const handlers = new Map();
  registerAppIcon({ handle: (channel, action) => handlers.set(channel, action), nativeImage: {}, platform: 'darwin' });
  const previews = handlers.get('app:icon-previews')();
  assert.equal(Object.keys(previews).length, 9);
  for (const source of Object.values(previews)) {
    const png = Buffer.from(source.replace('data:image/png;base64,', ''), 'base64');
    assert.equal(png.readUInt32BE(16), 64);
  }
  assert.equal(icoImage(Buffer.from('not an icon'), 64), null);
  const data = fs.readFileSync(iconFile('dark', '', 'win32'));
  assert.equal(icoImage(data, 100), null);
  assert.equal(icoImage(data.subarray(0, 200), 256), null);
});

test('the app icon changes the window on Windows and the Dock on macOS, once per variant', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const handlers = new Map();
    const calls = [];
    const nativeImage = { createFromPath: file => ({ file, isEmpty: () => false }) };
    registerAppIcon({
      handle: (channel, action) => handlers.set(channel, action), nativeImage, platform,
      getWindow: () => ({ setIcon: icon => calls.push(['window', typeof icon === 'string' ? path.basename(icon) : path.basename(icon.file)]) }),
      dock: { setIcon: image => calls.push(['dock', path.basename(image.file)]) },
    });
    const change = handlers.get('app:icon');
    assert.equal(change('dark', ''), false, 'the window starts with the Graphite icon');
    assert.equal(change('light', 'teal'), true);
    assert.equal(change('light', 'teal'), false);
    assert.throws(() => change('light', 'pink'), /valid app icon/);
    const extension = platform === 'win32' ? '.ico' : '.png';
    assert.deepEqual(calls, [[platform === 'darwin' ? 'dock' : 'window', 'light-teal' + extension]]);
  }
});

// The schemes live in chrome.js, a classic renderer script; their block is read on its own.
test('terminal color schemes give every color the terminal needs', () => {
  const source = fs.readFileSync(path.join(root, 'src/renderer/core/chrome.js'), 'utf8');
  const start = source.indexOf('const terminalSchemes');
  const end = source.indexOf('\n', source.indexOf('const ansiNames'));
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, end) + '\nthis.api = { terminalSchemes, ansiNames };', context);
  const { terminalSchemes, ansiNames } = context.api;
  assert.equal(ansiNames.length, 8);
  assert.ok(Object.keys(terminalSchemes).length >= 8);
  const hex = /^#[0-9a-f]{6}$/;
  for (const [id, scheme] of Object.entries(terminalSchemes)) {
    assert.match(id, /^[a-z-]+$/);
    assert.ok(scheme.name);
    for (const key of ['background', 'foreground', 'cursor', 'selection']) assert.match(scheme[key], hex, id + ' ' + key);
    assert.equal(scheme.ansi.length, 16, id);
    for (const color of scheme.ansi) assert.match(color, hex, id);
    assert.notEqual(scheme.foreground, scheme.background, id);
  }
});

test('the icon artwork uses the theme accents from the stylesheet', () => {
  const css = fs.readFileSync(path.join(root, 'src/renderer/style.css'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'scripts/make-icon.cjs'), 'utf8');
  for (const selector of [':root {', ':root[data-theme="light"] {', ':root[data-theme="midnight"] {']) {
    const block = css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)));
    const accent = /--accent: (#[0-9a-f]{6})/.exec(block)[1];
    assert.ok(script.includes(`default: '${accent}'`), selector + ' ' + accent);
  }
});
