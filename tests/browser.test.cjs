'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const registerBrowser = require('../src/main/browser');
const { webUrl, forwardedKey, pageKey, bounds, partition } = registerBrowser;

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function fakeContents() {
  const contents = new EventEmitter();
  let url = '';
  let destroyed = false;
  Object.assign(contents, {
    loaded: [], zoom: 1, closed: false, focused: false, devtools: false,
    loadURL: async next => { contents.loaded.push(next); url = next; },
    getURL: () => url, getTitle: () => 'Title', isLoading: () => false,
    isDestroyed: () => destroyed,
    close: () => { destroyed = true; contents.closed = true; },
    setZoomFactor: factor => { contents.zoom = factor; },
    reload() {}, stop() {}, focus() { contents.focused = true; },
    openDevTools: options => { contents.devtools = options; },
    setWindowOpenHandler: handler => { contents.openHandler = handler; },
    navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
  });
  return contents;
}

function fakeSession() {
  const session = new EventEmitter();
  Object.assign(session, {
    setPermissionRequestHandler: handler => { session.request = handler; },
    setPermissionCheckHandler: handler => { session.check = handler; },
    setDevicePermissionHandler: handler => { session.device = handler; },
    cleared: 0,
    clearStorageData: async () => { session.cleared++; },
    clearCache: async () => {},
  });
  return session;
}

function service({ confirmed = true } = {}) {
  const handlers = new Map();
  const sent = [];
  const views = [];
  const children = new Set();
  const external = [];
  let sessionName;
  const session = fakeSession();
  const win = {
    getContentSize: () => [1000, 700],
    webContents: { focus() { win.focused = true; } },
    contentView: { addChildView: view => children.add(view), removeChildView: view => children.delete(view) },
  };
  const browser = registerBrowser({
    handle: (channel, action) => handlers.set(channel, action),
    send: (...args) => sent.push(args),
    getWindow: () => win,
    createView: options => {
      const view = { options, webContents: fakeContents(), visible: true, setVisible(value) { this.visible = value; }, setBounds(value) { this.bounds = value; }, setBackgroundColor(value) { this.background = value; } };
      views.push(view);
      return view;
    },
    getSession: name => { sessionName = name; return session; },
    openExternal: async url => { external.push(url); },
    confirm: async () => confirmed,
  });
  return {
    browser, sent, views, children, session, external, win, sessionName: () => sessionName,
    call: async (channel, ...args) => handlers.get(channel)(...args),
  };
}

test('only http and https addresses are web addresses', () => {
  assert.equal(webUrl('https://example.com'), 'https://example.com/');
  assert.equal(webUrl('http://localhost:3000/a?b'), 'http://localhost:3000/a?b');
  for (const value of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'jov-media://x/y.png', 'data:text/html,hi',
    'about:blank', 'chrome://settings', 'not a url', '', null, 5, 'https://' + 'a'.repeat(8200)]) {
    assert.equal(webUrl(value), null, String(value).slice(0, 40));
  }
});

test('the app keeps its chords while a page has focus', () => {
  const key = (code, extra) => forwardedKey({ type: 'keyDown', code, control: true, shift: true, ...extra }, 'win32');
  assert.deepEqual(key('KeyP'), { code: 'KeyP', shift: true });
  assert.deepEqual(key('Digit3'), { code: 'Digit3', shift: true });
  assert.deepEqual(key('Tab', { shift: false }), { code: 'Tab', shift: false });
  assert.deepEqual(key('KeyL', { shift: false }), { code: 'KeyL', shift: false });
  assert.equal(key('KeyC'), null);
  assert.equal(key('KeyV'), null);
  assert.equal(key('KeyP', { shift: false }), null);
  assert.equal(key('KeyP', { type: 'keyUp' }), null);
  assert.equal(key('KeyP', { alt: true }), null);
  assert.equal(key('KeyP', { meta: true }), null);
  const win = (code, extra) => pageKey({ type: 'keyDown', code, ...extra }, 'win32');
  assert.equal(win('ArrowLeft', { alt: true }), 'back');
  assert.equal(win('ArrowRight', { alt: true }), 'forward');
  assert.equal(win('F5'), 'reload');
  assert.equal(win('KeyR', { control: true }), 'reload');
  assert.equal(win('KeyR', { control: true, shift: true }), null);
  assert.equal(win('KeyR', { meta: true }), null);
});

test('on macOS the app chords use Cmd, and Ctrl+Tab stays Ctrl', () => {
  const key = (code, extra) => forwardedKey({ type: 'keyDown', code, meta: true, shift: true, ...extra }, 'darwin');
  assert.deepEqual(key('KeyP'), { code: 'KeyP', shift: true });
  assert.deepEqual(key('KeyL', { shift: false }), { code: 'KeyL', shift: false });
  assert.equal(key('KeyC'), null);
  assert.equal(key('KeyP', { meta: false, control: true }), null, 'Ctrl+Shift+P belongs to the page on macOS');
  assert.deepEqual(key('Tab', { meta: false, control: true, shift: false }), { code: 'Tab', shift: false });
  assert.equal(key('Tab', { shift: false }), null, 'Cmd+Tab is the system app switcher');
  const mac = (code, extra) => pageKey({ type: 'keyDown', code, ...extra }, 'darwin');
  assert.equal(mac('KeyR', { meta: true }), 'reload');
  assert.equal(mac('KeyR', { control: true }), null);
  assert.equal(mac('ArrowLeft', { alt: true }), 'back');
  assert.equal(mac('F5'), 'reload');
});

test('view bounds are whole pixels inside the window', () => {
  const limit = { width: 1000, height: 700 };
  assert.deepEqual(bounds({ x: 10.4, y: 40.6, width: 300.2, height: 200 }, limit), { x: 10, y: 41, width: 300, height: 200 });
  assert.deepEqual(bounds({ x: -20, y: 600, width: 100, height: 400 }, limit), { x: 0, y: 600, width: 80, height: 100 });
  assert.deepEqual(bounds({ x: 2000, y: 0, width: 50, height: 50 }, limit), { x: 1000, y: 0, width: 0, height: 50 });
  assert.equal(bounds({ x: 'a', y: 0, width: 1, height: 1 }, limit), null);
  assert.equal(bounds(null, limit), null);
});

test('nothing opens until Browser blocks are turned on', async () => {
  const { call, views, browser } = service();
  await assert.rejects(call('browser:open', id(1), 'https://example.com/'), /turned off/);
  assert.equal(views.length, 0);
  await call('browser:enable', true);
  assert.equal(await call('browser:open', id(1), 'https://example.com/'), true);
  assert.deepEqual(browser.stats(), { views: 1, enabled: true });
});

test('a page opens isolated, without a preload, in the browser partition', async () => {
  const { call, views, children, session, sessionName } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/', { zoom: 1.25, background: '#101010' });
  const [view] = views;
  const preferences = view.options.webPreferences;
  assert.equal(preferences.partition, partition);
  assert.equal(sessionName(), partition);
  assert.ok(partition.startsWith('persist:') && partition !== 'persist:default');
  assert.equal(preferences.preload, undefined);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.webviewTag, false);
  assert.equal(view.background, '#101010');
  assert.equal(view.webContents.zoom, 1.25);
  assert.equal(view.visible, false, 'hidden until the block places it');
  assert.ok(children.has(view));
  assert.deepEqual(view.webContents.loaded, ['https://example.com/']);
  // Permissions: only clipboard writes.
  for (const permission of ['media', 'geolocation', 'notifications', 'fullscreen', 'hid', 'serial', 'usb', 'openExternal']) {
    let answer;
    session.request(view.webContents, permission, value => { answer = value; });
    assert.equal(answer, false, permission);
    assert.equal(session.check(view.webContents, permission), false, permission);
  }
  assert.equal(session.check(view.webContents, 'clipboard-sanitized-write'), true);
  assert.equal(session.device(), false);
});

test('bad requests are refused', async () => {
  const { call, views } = service();
  await call('browser:enable', true);
  await assert.rejects(call('browser:open', 'nope', 'https://example.com/'), /Invalid/);
  await assert.rejects(call('browser:open', id(1), 'file:///C:/'), /http and https/);
  await call('browser:open', id(1), '');
  await assert.rejects(call('browser:open', id(1), ''), /Invalid/);
  await assert.rejects(call('browser:navigate', id(1), 'javascript:alert(1)'), /http and https/);
  await assert.rejects(call('browser:navigate', id(9), 'https://example.com/'), /http and https/);
  assert.equal(views.length, 1);
  assert.deepEqual(views[0].webContents.loaded, []);
  for (let n = 2; n <= 8; n++) await call('browser:open', id(n), '');
  await assert.rejects(call('browser:open', id(9), ''), /At most 8/);
});

test('navigation, redirects and new windows stay on the web', async () => {
  const { call, views, external } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  const contents = views[0].webContents;
  for (const [event, target, blocked] of [
    ['will-navigate', 'file:///C:/Windows/win.ini', true], ['will-navigate', 'https://example.org/', false],
    ['will-redirect', 'jov-media://x', true], ['will-redirect', 'http://example.org/', false],
  ]) {
    let prevented = false;
    contents.emit(event, { url: target, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, blocked, event + ' ' + target);
  }
  assert.deepEqual(contents.openHandler({ url: 'https://example.org/new', disposition: 'foreground-tab' }), { action: 'deny' });
  assert.deepEqual(contents.openHandler({ url: 'https://example.org/bg', disposition: 'background-tab' }), { action: 'deny' });
  assert.deepEqual(contents.openHandler({ url: 'file:///C:/', disposition: 'new-window' }), { action: 'deny' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(contents.loaded, ['https://example.com/', 'https://example.org/new']);
  assert.deepEqual(external, ['https://example.org/bg']);
});

test('page state, keys and downloads reach the block', async () => {
  const { call, views, sent, session, win } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  const contents = views[0].webContents;
  contents.emit('did-stop-loading');
  assert.deepEqual(sent.at(-1), ['browser:state', id(1), { url: 'https://example.com/', title: 'Title', loading: false, canGoBack: false, canGoForward: false, error: '' }]);
  contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://nowhere.invalid/', true);
  assert.match(sent.at(-1)[2].error, /ERR_NAME_NOT_RESOLVED/);
  const count = sent.length;
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/', true);
  contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://ads.invalid/', false);
  assert.equal(sent.length, count, 'aborted and subframe failures are ignored');
  let prevented = false;
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', code: 'KeyP', shift: true, ...(process.platform === 'darwin' ? { meta: true } : { control: true }) });
  assert.ok(prevented);
  assert.ok(win.focused);
  assert.deepEqual(sent.at(-1), ['browser:key', id(1), 'KeyP', true]);
  contents.emit('focus');
  assert.deepEqual(sent.at(-1), ['browser:focus', id(1)]);
  let cancelled = false;
  session.emit('will-download', { preventDefault() {} }, { cancel: () => { cancelled = true; } }, contents);
  assert.ok(cancelled);
  assert.match(sent.at(-1)[2].notice, /Downloads are not supported/);
});

test('bounds, visibility, commands and close', async () => {
  const { call, views, children, browser } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  const [view] = views;
  await call('browser:bounds', id(1), { x: 5, y: 80, width: 2000, height: 300 });
  assert.deepEqual(view.bounds, { x: 5, y: 80, width: 995, height: 300 });
  await call('browser:show', id(1), true);
  assert.equal(view.visible, true);
  await call('browser:show', id(1), 'yes');
  assert.equal(view.visible, false);
  await call('browser:zoom', id(1), 99);
  assert.equal(view.webContents.zoom, 1);
  await call('browser:command', id(1), 'devtools');
  assert.deepEqual(view.webContents.devtools, { mode: 'detach' });
  await call('browser:command', id(1), 'executeJavaScript');
  await call('browser:close', id(1));
  await call('browser:close', id(1));
  assert.ok(view.webContents.closed);
  assert.equal(children.size, 0);
  assert.equal(browser.stats().views, 0);
});

test('turning the setting off and stopAll close every page', async () => {
  const { call, views, browser } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), '');
  await call('browser:open', id(2), '');
  await call('browser:enable', false);
  assert.ok(views.every(view => view.webContents.closed));
  await call('browser:enable', true);
  await call('browser:open', id(3), '');
  browser.stopAll();
  assert.equal(browser.stats().views, 0);
});

test('clearing browsing data needs confirmation', async () => {
  const refused = service({ confirmed: false });
  assert.equal(await refused.call('browser:clear-data'), false);
  assert.equal(refused.session.cleared, 0);
  const accepted = service();
  assert.equal(await accepted.call('browser:clear-data'), true);
  assert.equal(accepted.session.cleared, 1);
});

// browser-widget.js is a classic renderer script; its pure helpers are evaluated on their own.
const context = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/widgets/browser-widget.js'), 'utf8'), context);

test('saved browser config is validated', () => {
  const config = value => JSON.parse(JSON.stringify(context.browserConfig(value)));
  assert.deepEqual(config(), { url: '', zoom: 1 });
  assert.deepEqual(config({ url: 'https://example.com/', zoom: 1.25 }), { url: 'https://example.com/', zoom: 1.25 });
  assert.deepEqual(config({ url: 'file:///C:/', zoom: 7 }), { url: '', zoom: 1 });
  assert.deepEqual(config({ url: 'javascript:alert(1)', zoom: '2' }), { url: '', zoom: 2 });
  assert.equal(config({ url: 'https://' + 'a'.repeat(8200) }).url, '');
});

test('the address field accepts web addresses only', () => {
  const address = context.browserAddress;
  assert.equal(address('example.com'), 'https://example.com/');
  assert.equal(address('  https://example.com/a  '), 'https://example.com/a');
  assert.equal(address('localhost:3000'), 'http://localhost:3000/');
  assert.equal(address('127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
  assert.equal(address('192.168.1.10'), 'http://192.168.1.10/');
  assert.equal(address('printer.local'), 'http://printer.local/');
  assert.equal(address('http://intranet'), 'http://intranet/');
  for (const value of ['', 'hello world', 'search', 'file:///C:/', 'javascript:alert(1)', 'jov-media://x', 'about:blank']) {
    assert.equal(address(value), null, value);
  }
});
