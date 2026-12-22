'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const registerBrowser = require('../src/main/browser');
const { webUrl, forwardedKey, chordSet, pageKey, pageKeyMap, bounds, partition, popupTitle, downloadName } = registerBrowser;

// The downloads folder and the close shortcut follow the platform the tests run on, as the service does.
const downloadsFolder = process.platform === 'win32' ? 'C:\\Users\\me\\Downloads' : '/Users/me/Downloads';
const primary = process.platform === 'darwin' ? { meta: true } : { control: true };

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function fakeContents() {
  const contents = new EventEmitter();
  let url = '';
  let destroyed = false;
  Object.assign(contents, {
    loaded: [], zoom: 1, closed: false, focused: false, devtools: false,
    loadURL: async next => { contents.loaded.push(next); url = next; },
    setURL: next => { url = next; },
    finds: [], findStops: 0,
    findInPage: (text, options) => { contents.finds.push([text, options]); },
    stopFindInPage: () => { contents.findStops++; },
    getURL: () => url, getTitle: () => 'Title', isLoading: () => false,
    isDestroyed: () => destroyed,
    close: () => { destroyed = true; contents.closed = true; },
    setZoomFactor: factor => { contents.zoom = factor; },
    reload() {}, stop() {}, focus() { contents.focused = true; },
    isolated: [],
    executeJavaScriptInIsolatedWorld: async (world, scripts) => { contents.isolated.push([world, scripts[0].code]); },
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

function fakeItem(name = 'report.pdf', file = path.join(downloadsFolder, 'report.pdf')) {
  const item = new EventEmitter();
  Object.assign(item, {
    cancelled: 0, received: 0,
    getFilename: () => name, getSavePath: () => (item.chosen ? file : ''),
    getReceivedBytes: () => item.received, getTotalBytes: () => 1000,
    setSaveDialogOptions: options => { item.dialog = options; },
    cancel: () => { item.cancelled++; },
  });
  return item;
}

function fakePopup() {
  const child = new EventEmitter();
  let destroyed = false;
  Object.assign(child, {
    webContents: fakeContents(), title: '',
    setTitle: value => { child.title = value; },
    isDestroyed: () => destroyed,
    close: () => { destroyed = true; child.emit('closed'); },
    destroy: () => { destroyed = true; child.emit('closed'); },
  });
  return child;
}

function service({ confirmed = true } = {}) {
  const handlers = new Map();
  const sent = [];
  const views = [];
  const children = new Set();
  const external = [];
  const shown = [];
  let sessionName;
  const session = fakeSession();
  const win = {
    full: false, isFullScreen: () => win.full, setFullScreen: value => { win.full = value; },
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
    downloadsFolder: () => downloadsFolder,
    showItem: file => shown.push(file),
    windowIcon: 'icon.png',
  });
  return {
    browser, sent, views, children, session, external, win, shown, sessionName: () => sessionName,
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

const appChords = chordSet(['Mod+Shift+KeyP', 'Mod+Shift+Digit3', 'Mod+Shift+KeyF', 'Mod+Tab', 'Ctrl+Tab', 'F2', 'Alt+ArrowLeft', 'Mod+KeyL', 'Mod+KeyF']);
const pageKeys = pageKeyMap({ 'Alt+ArrowLeft': 'back', 'Alt+ArrowRight': 'forward', F5: 'reload', 'Mod+KeyR': 'reload' });

test('the app keeps its chords while a page has focus', () => {
  const key = (code, extra) => forwardedKey({ type: 'keyDown', code, control: true, shift: true, ...extra }, appChords, 'win32');
  assert.equal(key('KeyP'), 'Mod+Shift+KeyP');
  assert.equal(key('Digit3'), 'Mod+Shift+Digit3');
  assert.equal(key('Tab', { shift: false }), 'Mod+Tab');
  assert.equal(key('F2', { control: false, shift: false }), 'F2');
  assert.equal(key('ArrowLeft', { control: false, shift: false, alt: true }), 'Alt+ArrowLeft', 'a chosen shortcut wins over the page history key');
  assert.equal(key('KeyL', { shift: false }), 'Mod+KeyL');
  assert.equal(key('KeyF', { shift: false }), 'Mod+KeyF');
  assert.equal(key('KeyF'), 'Mod+Shift+KeyF');
  assert.equal(key('KeyC'), null);
  assert.equal(key('KeyV'), null);
  assert.equal(key('KeyP', { shift: false }), null);
  assert.equal(key('KeyP', { type: 'keyUp' }), null);
  assert.equal(key('KeyP', { alt: true }), null);
  assert.equal(key('KeyP', { meta: true }), null);
  assert.equal(forwardedKey({ type: 'keyDown', code: 'KeyP', control: true, shift: true }, new Set(), 'win32'), null, 'an unbound chord stays with the page');
  const win = (code, extra) => pageKey({ type: 'keyDown', code, ...extra }, pageKeys, 'win32');
  assert.equal(win('ArrowLeft', { alt: true }), 'back');
  assert.equal(win('ArrowRight', { alt: true }), 'forward');
  assert.equal(win('F5'), 'reload');
  assert.equal(win('KeyR', { control: true }), 'reload');
  assert.equal(win('KeyR', { control: true, shift: true }), null);
  assert.equal(win('KeyR', { meta: true }), null);
  assert.equal(win('F5', { type: 'keyUp' }), null);
  assert.equal(pageKey({ type: 'keyDown', code: 'F5' }, new Map(), 'win32'), null, 'a key that was taken away stays with the page');
  assert.deepEqual([...pageKeyMap({ F5: 'devtools', KeyA: 'back', F6: 'back', 'Mod+KeyR': 7 })], [['F6', 'back']], 'only history and reload');
  for (const value of [null, undefined, 'F5', ['F5'], 5]) assert.equal(pageKeyMap(value).size, 0);
});

test('on macOS the app chords use Cmd, and Ctrl+Tab stays Ctrl', () => {
  const key = (code, extra) => forwardedKey({ type: 'keyDown', code, meta: true, shift: true, ...extra }, chordSet(['Mod+Shift+KeyP', 'Mod+Shift+KeyF', 'Ctrl+Tab', 'Mod+KeyL', 'Mod+KeyF']), 'darwin');
  assert.equal(key('KeyP'), 'Mod+Shift+KeyP');
  assert.equal(key('KeyL', { shift: false }), 'Mod+KeyL');
  assert.equal(key('KeyF', { shift: false }), 'Mod+KeyF');
  assert.equal(key('KeyF', { meta: false, control: true, shift: false }), null, 'Ctrl+F belongs to the page on macOS');
  assert.equal(key('KeyC'), null);
  assert.equal(key('KeyP', { meta: false, control: true }), null, 'Ctrl+Shift+P belongs to the page on macOS');
  assert.equal(key('Tab', { meta: false, control: true, shift: false }), 'Ctrl+Tab');
  assert.equal(key('Tab', { shift: false }), null, 'Cmd+Tab is the system app switcher');
  const mac = (code, extra) => pageKey({ type: 'keyDown', code, ...extra }, pageKeys, 'darwin');
  assert.equal(mac('KeyR', { meta: true }), 'reload');
  assert.equal(mac('KeyR', { control: true }), null);
  assert.equal(mac('ArrowLeft', { alt: true }), 'back');
  assert.equal(mac('F5'), 'reload');
});

test('only well-formed chords with a modifier or a function key are accepted from the window', () => {
  assert.deepEqual([...chordSet(['Mod+KeyT', 'Shift+F3', 'F11', 'KeyA', 'Shift+KeyA', 'Tab', 'Shift+Mod+KeyA', '', null, 5, 'Mod+' + 'K'.repeat(80)])], ['Mod+KeyT', 'Shift+F3', 'F11']);
  assert.equal(chordSet('Mod+KeyT').size, 0);
  assert.equal(chordSet(Array.from({ length: 900 }, (_, index) => 'Mod+K' + index)).size, 200);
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
  assert.deepEqual(browser.stats(), { views: 1, enabled: true, popups: 0, downloads: 0 });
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
  assert.equal(preferences.disableHtmlFullscreenWindowResize, true, 'a page\'s full screen stays in its block');
  // Permissions: only clipboard writes, and full screen for the block's own page.
  for (const permission of ['media', 'geolocation', 'notifications', 'automatic-fullscreen', 'hid', 'serial', 'usb', 'openExternal']) {
    let answer;
    session.request(view.webContents, permission, value => { answer = value; });
    assert.equal(answer, false, permission);
    assert.equal(session.check(view.webContents, permission), false, permission);
  }
  assert.equal(session.check(view.webContents, 'clipboard-sanitized-write'), true);
  assert.equal(session.device(), false);
  let answer;
  session.request(view.webContents, 'fullscreen', value => { answer = value; });
  assert.equal(answer, true);
  assert.equal(session.check(view.webContents, 'fullscreen'), true);
  for (const other of [fakeContents(), null]) {
    session.request(other, 'fullscreen', value => { answer = value; });
    assert.equal(answer, false);
    assert.equal(session.check(other, 'fullscreen'), false);
  }
});

// Presses a key in a page and says whether the page lost it.
function press(contents, code, extra) {
  let prevented = false;
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', code, ...extra });
  return prevented;
}

test('a page\'s own full screen stays in its block, and Escape leaves it before the monitor', async () => {
  const { call, views, sent, win } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  const contents = views[0].webContents;
  assert.equal(press(contents, 'Escape'), false, 'the page keeps Escape');
  contents.emit('enter-html-full-screen');
  assert.equal(sent.at(-1)[2].video, true);
  assert.equal(win.full, false);
  await call('browser:fullscreen', id(1), true);
  assert.equal(win.full, true);
  assert.equal(sent.at(-1)[2].full, true);
  assert.equal(press(contents, 'Escape', { shift: true }), false);
  assert.equal(press(contents, 'Escape'), true);
  assert.deepEqual(contents.isolated, [[1000, 'document.exitFullscreen()']]);
  assert.equal(win.full, true, 'the first Escape only leaves the video');
  contents.emit('leave-html-full-screen');
  assert.equal(sent.at(-1)[2].video, false);
  assert.equal(press(contents, 'Escape'), true);
  assert.equal(win.full, false);
  assert.equal(sent.at(-1)[2].full, false);
  assert.equal(press(contents, 'Escape'), false);
});

test('one block has the monitor, and the window goes back to how it was', async () => {
  const { call, views, sent, win, browser } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  await call('browser:open', id(2), 'https://example.org/');
  const fulls = () => sent.filter(([, , value]) => typeof value.full === 'boolean').map(([, block, value]) => [block, value.full]);
  await call('browser:fullscreen', id(9), true);
  await call('browser:fullscreen', id(1), 'yes');
  assert.equal(win.full, false);
  await call('browser:fullscreen', id(1), true);
  await call('browser:fullscreen', id(2), true);
  await call('browser:fullscreen', id(1), false);
  assert.deepEqual(fulls(), [[id(1), true], [id(1), false], [id(2), true]]);
  assert.equal(win.full, true);
  await call('browser:close', id(2));
  assert.equal(win.full, false, 'closing the block gives the window back');
  browser.windowFullscreen(false);

  // A window that was already full screen stays so.
  win.full = true;
  await call('browser:fullscreen', id(1), true);
  await call('browser:fullscreen', id(1), false);
  assert.equal(win.full, true);
  win.full = false;

  // The system ends it.
  await call('browser:fullscreen', id(1), true);
  win.full = false;
  browser.windowFullscreen(false);
  assert.deepEqual(fulls().at(-1), [id(1), false]);

  // An exit that macOS ignored while the window was still entering is done once it has entered.
  await call('browser:fullscreen', id(1), true);
  await call('browser:fullscreen', id(1), false);
  win.full = true;
  browser.windowFullscreen(true);
  assert.equal(win.full, false);
  browser.windowFullscreen(false);

  // Turning Browser blocks off ends it too.
  await call('browser:fullscreen', id(1), true);
  await call('browser:enable', false);
  assert.equal(win.full, false);
  assert.ok(views.every(view => view.webContents.closed));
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
  assert.deepEqual(contents.openHandler({ url: 'javascript:alert(1)', disposition: 'new-window' }), { action: 'deny' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(contents.loaded, ['https://example.com/', 'https://example.org/new']);
  assert.deepEqual(external, ['https://example.org/bg']);
});

test('page state and keys reach the block', async () => {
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
  await call('browser:shortcuts', ['Mod+Shift+KeyP']);
  let prevented = false;
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', code: 'KeyP', shift: true, ...(process.platform === 'darwin' ? { meta: true } : { control: true }) });
  assert.ok(prevented);
  assert.ok(win.focused);
  assert.deepEqual(sent.at(-1), ['browser:key', id(1), 'Mod+Shift+KeyP']);
  contents.emit('focus');
  assert.deepEqual(sent.at(-1), ['browser:focus', id(1)]);
});

test('find in page takes short text and reports matches', async () => {
  const { call, views, sent } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  const contents = views[0].webContents;
  await call('browser:find', id(1), 'needle', { forward: true, start: true });
  await call('browser:find', id(1), 'needle', { forward: false });
  await call('browser:find', id(1), '', { start: true });
  await call('browser:find', id(1), 'x'.repeat(257), { start: true });
  await call('browser:find', id(1), 42, { start: true });
  await call('browser:find', id(9), 'needle', { start: true });
  assert.deepEqual(contents.finds, [['needle', { forward: true, findNext: true }], ['needle', { forward: false, findNext: false }]]);
  contents.emit('found-in-page', {}, { activeMatchOrdinal: 2, matches: 5, finalUpdate: true });
  assert.deepEqual(sent.at(-1), ['browser:found', id(1), { active: 2, matches: 5 }]);
  await call('browser:find-stop', id(1));
  assert.equal(contents.findStops, 1);
});

test('downloads ask where to save, report by id and show only their own file', async () => {
  const { call, views, sent, session, shown, browser } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://example.com/');
  await call('browser:open', id(2), 'https://example.org/');
  const contents = views[0].webContents;
  const downloads = () => sent.filter(([channel]) => channel === 'browser:download');

  // A cancelled save dialog is not reported.
  const skipped = fakeItem('a:b?.txt');
  session.emit('will-download', { preventDefault() { throw new Error('not refused'); } }, skipped, contents);
  assert.equal(skipped.dialog.defaultPath, path.join(downloadsFolder, 'a_b_.txt'));
  skipped.emit('done', {}, 'cancelled');
  assert.equal(downloads().length, 0);

  // While one save dialog is open, another download is refused.
  const item = fakeItem();
  session.emit('will-download', { preventDefault() {} }, item, contents);
  let refused = false;
  const extra = fakeItem();
  session.emit('will-download', { preventDefault() { refused = true; } }, extra, contents);
  assert.ok(refused && extra.cancelled === 1);
  assert.match(sent.at(-1)[2].notice, /waits for a place to save/);

  item.chosen = true;
  item.received = 100;
  item.emit('updated', {}, 'progressing');
  item.received = 200;
  item.emit('updated', {}, 'progressing');
  assert.equal(downloads().length, 1, 'progress is throttled');
  const [, block, first] = downloads()[0];
  assert.equal(block, id(1));
  assert.deepEqual({ ...first, id: undefined }, { id: undefined, name: 'report.pdf', state: 'progressing', received: 100, total: 1000 });
  assert.equal(JSON.stringify(downloads()).includes('Users'), false, 'paths stay in main');
  assert.equal(browser.stats().downloads, 1);

  // Cancel and show need the block that owns the download; show needs a finished file.
  await call('browser:download-cancel', id(2), first.id);
  assert.equal(item.cancelled, 0);
  assert.equal(await call('browser:download-show', id(1), first.id), false);
  // Closing the block lets the download finish.
  await call('browser:close', id(1));
  assert.equal(item.cancelled, 0);
  item.emit('done', {}, 'completed');
  assert.equal(downloads().at(-1)[2].state, 'completed');
  assert.equal(await call('browser:download-show', id(2), first.id), false);
  assert.equal(await call('browser:download-show', id(1), first.id), true);
  assert.deepEqual(shown, [path.join(downloadsFolder, 'report.pdf')]);
  await call('browser:download-show', id(1), 'nope');
  assert.equal(shown.length, 1);

  // At most four run at once; stopAll cancels them.
  const other = views[1].webContents;
  const running = [];
  for (let n = 0; n < 4; n++) {
    const next = fakeItem('f' + n);
    session.emit('will-download', { preventDefault() {} }, next, other);
    next.chosen = true;
    next.emit('updated', {}, 'progressing');
    running.push(next);
  }
  refused = false;
  session.emit('will-download', { preventDefault() { refused = true; } }, fakeItem(), other);
  assert.ok(refused);
  assert.match(sent.at(-1)[2].notice, /At most 4 downloads/);
  // Downloads from contents that belong to no block are refused.
  refused = false;
  session.emit('will-download', { preventDefault() { refused = true; } }, fakeItem(), fakeContents());
  assert.ok(refused);
  browser.stopAll();
  assert.ok(running.every(next => next.cancelled === 1));
  assert.equal(browser.stats().downloads, 0);
});

test('sign-in pop-ups open isolated, show their host and close with the block', async () => {
  const { call, views, sent, browser, win, session } = service();
  await call('browser:enable', true);
  await call('browser:open', id(1), 'https://app.example.com/', { background: '#101010' });
  const contents = views[0].webContents;
  const allowed = contents.openHandler({ url: 'https://accounts.example.com/sign-in', disposition: 'new-window' });
  assert.equal(allowed.action, 'allow');
  const options = allowed.overrideBrowserWindowOptions;
  assert.equal(options.parent, win);
  assert.equal(options.backgroundColor, '#ffffff', 'pop-ups use the web\'s white canvas');
  assert.equal(options.webPreferences.partition, partition);
  assert.equal(options.webPreferences.preload, undefined);
  assert.equal(options.webPreferences.sandbox, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(contents.openHandler({ url: 'about:blank', disposition: 'new-window' }).action, 'allow');

  const popup = fakePopup();
  popup.webContents.setURL('https://accounts.example.com/sign-in');
  contents.emit('did-create-window', popup);
  assert.equal(popup.title, 'accounts.example.com \u2014 Title');
  let prevented = false;
  popup.webContents.emit('page-title-updated', { preventDefault: () => { prevented = true; } });
  assert.ok(prevented, 'the page cannot set the title alone');
  prevented = false;
  popup.webContents.emit('will-navigate', { url: 'file:///C:/', preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.equal(session.check(popup.webContents, 'fullscreen'), false, 'a pop-up cannot go full screen');
  // A pop-up opens no windows of its own.
  assert.deepEqual(popup.webContents.openHandler({ url: 'https://x.example/', disposition: 'new-window' }), { action: 'deny' });
  const second = fakePopup();
  contents.emit('did-create-window', second);
  assert.equal(browser.stats().popups, 2);
  assert.deepEqual(contents.openHandler({ url: 'https://accounts.example.com/', disposition: 'new-window' }), { action: 'deny' });
  assert.match(sent.at(-1)[2].notice, /Close the open pop-up/);

  // Ctrl+W closes a pop-up; closing the block destroys the rest.
  popup.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', code: 'KeyW', ...primary });
  assert.ok(popup.isDestroyed());
  assert.equal(browser.stats().popups, 1);
  await call('browser:close', id(1));
  assert.ok(second.isDestroyed());
});

test('pop-up titles and download names are safe to show', () => {
  assert.equal(popupTitle('https://login.example.com/a', 'Sign in'), 'login.example.com \u2014 Sign in');
  assert.equal(popupTitle('https://login.example.com/a', '  '), 'login.example.com');
  assert.equal(popupTitle('https://login.example.com/a', 'login.example.com'), 'login.example.com');
  assert.equal(popupTitle('about:blank', 'Anything'), 'Sign-in window');
  assert.equal(popupTitle('https://a.example/', 'x'.repeat(500)).length, 'a.example \u2014 '.length + 120);
  assert.equal(downloadName('..\\..\\evil.exe'), '_.._evil.exe');
  assert.equal(downloadName('a/b:c'), 'a_b_c');
  assert.equal(downloadName(' . '), 'download');
  assert.equal(downloadName(undefined), 'download');
  assert.equal(downloadName('x'.repeat(300)).length, 200);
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
