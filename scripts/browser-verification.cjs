// Verifies the Browser block against pages served on 127.0.0.1: off by default, turning it on, isolation
// (no window.jov, no Node), navigation and history, blocked schemes, window.open, denied permissions,
// placement over the block, hiding under menus and dialogs and in hidden tabs, keys sent back to the app,
// restore only when shown, setting off, and no leaked web contents after repeated open and close.
// Captures go to screenshots/browser in all three themes.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol, webContents } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const pages = {
  '/': `<!doctype html><title>Jov Test</title><style>body{font:16px system-ui;margin:24px;background:#f4f1ea;color:#222}
    h1{font-size:22px}a{display:block;margin:8px 0}</style><h1>Local test page</h1><p>Served on 127.0.0.1 for the Browser block check.</p>
    <a id="two" href="/two">Second page</a><a id="file" href="file:///C:/Windows/win.ini">A file link</a>
    <button id="popup" onclick="window.open('/two')">window.open</button>`,
  '/two': '<!doctype html><title>Second</title><body style="font:16px system-ui;margin:24px"><h1>Second page</h1></body>',
};
const server = http.createServer((request, response) => {
  const body = pages[new URL(request.url, 'http://x').pathname];
  response.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body || 'missing');
});

const views = [];
const modulePath = require.resolve('../src/main/browser');
const register = require(modulePath);
let browser;
require.cache[modulePath].exports = Object.assign(options => {
  browser = register({
    ...options,
    createView: settings => {
      const view = options.createView(settings);
      view.shown = false;
      const setVisible = view.setVisible.bind(view);
      view.setVisible = value => { view.shown = value; setVisible(value); };
      views.push(view);
      return view;
    },
  });
  return browser;
}, register);

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-browser-'));
  app.setPath('userData', userData);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const shots = path.join(__dirname, '..', 'screenshots', 'browser');
  await fs.mkdir(shots, { recursive: true });

  app.on('browser-window-created', (_, win) => {
    const js = source => win.webContents.executeJavaScript(source);
    async function until(condition, timeout = 10000) {
      const end = performance.now() + timeout;
      do {
        if (await condition()) return;
        await wait(40);
      } while (performance.now() < end);
      throw new Error('Timed out: ' + condition);
    }
    const page = () => views.at(-1);
    const pageJs = source => page().webContents.executeJavaScript(source, true);
    const stateText = pane => js(`${pane}.querySelector('.widget-state:not([hidden])')?.textContent || ''`);
    const titleOf = pane => js(`${pane}.querySelector('.pane-title > span').textContent`);
    const open = () => browser.stats().views;
    // The page is its own native view, which a window capture leaves out. The block's own covered state
    // shows a picture of the page in its place, so captures show the real page.
    const shot = async name => {
      await wait(300);
      await js('browserDragging = true; checkBrowserCovers()');
      await until(() => views.every(view => !view.shown || view.webContents.isDestroyed()));
      await wait(150);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
      await js('browserDragging = false; checkBrowserCovers()');
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const surfaceBounds = pane => js(`(() => { const box = ${pane}.querySelector('.browser-surface').getBoundingClientRect();
      return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }; })()`);

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        const baseline = webContents.getAllWebContents().length;

        // Off by default: not offered, and a restored block explains instead of opening anything.
        assert.equal(await js('settings.browserBlock'), false);
        assert.equal(await js(`widgetBarItems().has('browser')`), false);
        // GitHub and Jira offer "Open … in Browser" (the system browser); nothing of the Browser block itself shows.
        assert.equal(await js(`$('command-query').value = 'Browser'; paletteMode = 'all'; commandResults().filter(([title]) => /^(Browser:|Add Widget: Browser)/.test(title)).length`), 0);
        await js(`window.browserPane = addWidget(active, widgetRecord('browser', browserConfig({ url: '${origin}/' }), executionContext('local'))); 0`);
        await until(async () => (await stateText('browserPane')).includes('Browser blocks are off'));
        await wait(200);
        assert.equal(open(), 0);
        await shot('browser-off');

        // Turning it on opens the saved address in an isolated page.
        await js(`browserPane.querySelector('.widget-state button').click()`);
        await until(() => open() === 1);
        assert.equal(await js('settings.browserBlock'), true);
        assert.equal(await js(`widgetBarItems().has('browser')`), true);
        await until(async () => (await titleOf('browserPane')) === 'Jov Test');
        assert.deepEqual(await pageJs('[typeof window.jov, typeof require, typeof process, location.href]'),
          ['undefined', 'undefined', 'undefined', origin + '/']);
        assert.notEqual(page().webContents.session, win.webContents.session);
        await until(() => page().shown);
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(await surfaceBounds('browserPane')));

        // Address field and history.
        await js(`const field = browserPane.querySelector('.browser-address'); field.value = '127.0.0.1:${server.address().port}/two';
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
        await until(async () => (await titleOf('browserPane')) === 'Second');
        assert.equal(await js(`browserPane.querySelector('[data-icon="back"]').disabled`), false);
        await js(`browserPane.querySelector('[data-icon="back"]').click()`);
        await until(async () => (await titleOf('browserPane')) === 'Jov Test');
        assert.equal(await js(`browserPane.querySelector('.browser-address').value`), origin + '/');

        // A file link does nothing; window.open loads here instead of a new window; permissions are refused.
        await pageJs(`document.getElementById('file').click()`);
        await wait(400);
        assert.equal(page().webContents.getURL(), origin + '/');
        const before = webContents.getAllWebContents().length;
        await pageJs(`document.getElementById('popup').click()`);
        await until(async () => (await titleOf('browserPane')) === 'Second');
        assert.equal(webContents.getAllWebContents().length, before);
        assert.equal(await pageJs('Notification.requestPermission()'), 'denied');
        assert.equal(await pageJs(`new Promise(resolve => navigator.geolocation.getCurrentPosition(() => resolve('granted'), error => resolve(error.code)))`), 1);
        await js(`browserPane.querySelector('[data-icon="back"]').click()`);
        await until(async () => (await titleOf('browserPane')) === 'Jov Test');
        await shot('browser-page');

        // Menus and dialogs cover the page with its picture.
        await js('openPalette()');
        await until(() => !page().shown);
        assert.equal(await js(`browserPane.querySelector('.browser-snapshot').hidden`), false);
        await shot('browser-palette');
        await js(`$('palette').close()`);
        await until(() => page().shown);
        assert.equal(await js(`browserPane.querySelector('.browser-snapshot').hidden`), true);
        // The settings panel takes room above the page, which moves down with its surface.
        const full = await surfaceBounds('browserPane');
        await js(`browserPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(await surfaceBounds('browserPane')) && page().getBounds().y > full.y);
        assert.equal(page().shown, true);
        await js(`const zoom = browserPane.querySelector('.widget-panel select[name="zoom"]'); zoom.value = '1.25'; zoom.dispatchEvent(new Event('change'))`);
        await until(() => page().webContents.getZoomFactor() === 1.25);
        // An open select picker is drawn in the window over the page, so the page steps aside.
        const select = await js(`(() => { const box = browserPane.querySelector('.widget-panel select[name="zoom"]').getBoundingClientRect(); return { x: Math.round(box.left + 20), y: Math.round(box.top + box.height / 2) }; })()`);
        win.webContents.focus();
        win.webContents.sendInputEvent({ type: 'mouseDown', x: select.x, y: select.y, button: 'left', clickCount: 1 });
        win.webContents.sendInputEvent({ type: 'mouseUp', x: select.x, y: select.y, button: 'left', clickCount: 1 });
        await until(() => js(`Boolean(document.querySelector('select:open'))`));
        await until(() => !page().shown);
        await shot('browser-zoom-picker');
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await until(() => page().shown);
        await shot('browser-settings');
        await js(`if (browserPane.querySelector('.widget-panel:not([hidden])')) browserPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(full));

        // Splits move the page with the block; a magnified neighbour and another tab hide it.
        await js(`window.browserTab = active; focusPane(active, active.page.querySelector('[data-terminal]')); splitActive('vertical'); 0`);
        await wait(300);
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(await surfaceBounds('browserPane')));
        await js(`setMaximized(active, active.page.querySelector('[data-terminal]'))`);
        await until(() => !page().shown);
        await js('setMaximized(active)');
        await until(() => page().shown);
        await js('addTab(); 0');
        await until(() => !page().shown);
        await js('activate(browserTab)');
        await until(() => page().shown);
        assert.equal(open(), 1);

        // The app's chords work while the page has focus: Ctrl+Shift+P opens the palette.
        await js('focusPane(active, browserPane)');
        await until(() => page().webContents.isFocused());
        page().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'P', modifiers: [process.platform === 'darwin' ? 'meta' : 'control', 'shift'] });
        await until(() => js(`$('palette').open`));
        await js(`$('palette').close()`);
        await until(() => page().shown);

        // Saved config is the address and zoom only.
        const saved = await js('workspaceWidgets.get(browserPane).serialize().config');
        assert.deepEqual(saved, { url: origin + '/', zoom: 1.25 });

        // Themes, wide and compact.
        await js(`closePane(active, active.page.querySelectorAll('[data-terminal]')[1]); focusPane(active, browserPane)`);
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('browser-' + name + '-wide');
          win.setSize(560, 480);
          await shot('browser-' + name + '-compact');
          await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(await surfaceBounds('browserPane')));
        }
        await theme('dark');
        win.setSize(1280, 800);

        // A restored block in a hidden tab opens nothing until its tab is shown.
        await js(`window.hiddenTab = tabs.find(tab => tab !== browserTab); window.restoredPane = addWidget(hiddenTab, widgetRecord('browser', browserConfig(${JSON.stringify(saved)}), executionContext('local'))); 0`);
        await wait(400);
        assert.equal(open(), 1);
        await js('activate(hiddenTab)');
        await until(() => open() === 2);
        await until(async () => (await titleOf('restoredPane')) === 'Jov Test');
        await js('closePane(hiddenTab, restoredPane)');
        await until(() => open() === 1);
        await js('activate(browserTab)');

        // Turning the setting off closes every page; on again reopens a visible block.
        await js('setBrowserBlocks(false)');
        await until(() => open() === 0);
        await until(async () => (await stateText('browserPane')).includes('Browser blocks are off'));
        await js('setBrowserBlocks(true)');
        await until(() => open() === 1);
        await until(async () => (await titleOf('browserPane')) === 'Jov Test');
        await js('closePane(active, browserPane)');
        await until(() => open() === 0);

        // Repeated open and close, including close while opening, leaves no web contents behind.
        for (let round = 0; round < 20; round++) {
          await js(`window.cyclePane = addWidget(active, widgetRecord('browser', browserConfig({ url: '${origin}/' }), executionContext('local'))); 0`);
          if (round % 2) await until(() => open() === 1);
          await js('closePane(active, cyclePane)');
          await until(() => open() === 0);
        }
        await until(() => webContents.getAllWebContents().length === baseline, 15000);
        console.log('PASS browser off by default, turn on, isolation, address and history, blocked file links, window.open, denied permissions, placement, covering, hidden tabs, magnify, app keys, restore when shown, setting off, 20 open/close cycles, themes');
        win.close();
        server.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.browserPane ? [browserPane.querySelector(".widget-state")?.textContent, browserPane.querySelector(".widget-status")?.textContent] : "none"').catch(String));
        console.error('views:', views.map(view => [view.shown, view.webContents.isDestroyed() ? 'destroyed' : view.webContents.getURL()]));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
