'use strict';
// Windows for single tabs: what may open one, where it lands, and which drops take a tab out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTabWindows, boundsOn } = require('../src/main/tab-windows');

const name = 'jovterm-tab-11111111-1111-4111-8111-111111111111';

test('only the empty page under the expected name opens a window, without a bridge', () => {
  for (const mac of [false, true]) {
    const { open } = createTabWindows({ getWindow: () => null, send() {}, screen: {}, mac });
    for (const request of [{ url: 'https://example.com', frameName: name }, { url: 'about:blank', frameName: '' }, { url: 'about:blank', frameName: name + 'x' }, { url: 'file:///x', frameName: name }]) {
      assert.deepEqual(open(request), { action: 'deny' });
    }
    const { action, overrideBrowserWindowOptions: options } = open({ url: 'about:blank', frameName: name });
    assert.equal(action, 'allow');
    assert.deepEqual(options.webPreferences, { preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false });
    assert.equal(Boolean(options.titleBarOverlay), !mac);
  }
});

test('a window lands whole on the display', () => {
  const second = { x: 1920, y: -200, width: 1280, height: 984 };
  assert.deepEqual(boundsOn(second, { x: 2000, y: 0, width: 900, height: 600 }), { x: 2000, y: 0, width: 900, height: 600 });
  assert.deepEqual(boundsOn(second, { x: 3100, y: 900, width: 900, height: 600 }), { x: 2300, y: 184, width: 900, height: 600 });
  assert.deepEqual(boundsOn(second, { x: 0, y: -900, width: 4000, height: 3000 }), { x: 1920, y: -200, width: 1280, height: 984 });
});

test('a tab leaves only when dropped outside and nothing took it', () => {
  const context = vm.createContext({ screenX: 100, screenY: 50, outerWidth: 1000, outerHeight: 700 });
  context.window = context;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/detached.js'), 'utf8'), context);
  const drop = (x, y, dropEffect = 'none') => context.droppedOutside({ screenX: x, screenY: y, dataTransfer: { dropEffect } });
  assert.equal(drop(500, 300), false);
  assert.equal(drop(1500, 300), true);
  assert.equal(drop(-400, 300), true, 'a display to the left');
  assert.equal(drop(500, 900), true);
  assert.equal(drop(1500, 300, 'move'), false, 'something took it');
  assert.equal(drop(0, 0), false, 'no position');
});
