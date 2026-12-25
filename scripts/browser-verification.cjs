// Verifies the Browser block against pages served on 127.0.0.1: off by default, turning it on, isolation
// (no window.jov, no Node), navigation and history, blocked schemes, window.open, denied permissions,
// placement over the block, hiding under menus and dialogs and in hidden tabs, keys sent back to the app,
// restore only when shown, setting off, and no leaked web contents after repeated open and close. Also
// find in page, a download saved to a temporary folder (the save dialog is answered by the harness), and a
// sign-in pop-up that reaches its opener and closes with the setting. Full screen: a page's own stays inside its
// block, F11 gives the page the monitor, and Escape, F11, another tab and closing the block take it back.
// Captures go to screenshots/browser in all three themes.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol, webContents, BrowserWindow } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const pages = {
  '/': `<!doctype html><title>Jov Test</title><style>body{font:16px system-ui;margin:24px;background:#f4f1ea;color:#222}
    h1{font-size:22px}a{display:block;margin:8px 0}</style><h1>Local test page</h1><p>Served on 127.0.0.1 for the Browser block check.</p>
    <a id="two" href="/two">Second page</a><a id="file" href="file:///C:/Windows/win.ini">A file link</a>
    <button id="popup" onclick="window.open('/two')">window.open</button>
    <button id="signin" onclick="window.open('/signin', 'signin', 'width=480,height=560')">Sign in</button>
    <a id="download" href="/file.txt">Download</a><p>needle, needle and needle</p>
    <div id="video" style="background:#123;color:#fff;padding:12px">Video <button id="full" onclick="this.parentNode.requestFullscreen()">Full screen</button></div>
    <script>addEventListener('message', event => { window.got = event.data; });</script>`,
  '/signin': `<!doctype html><title>Sign in</title><body style="font:16px system-ui;margin:24px"><h1>Sign in</h1>
    <script>window.opener.postMessage('signed-in', '*');</script></body>`,
  '/two': '<!doctype html><title>Second</title><body style="font:16px system-ui;margin:24px"><h1>Second page</h1></body>',
};
const server = http.createServer((request, response) => {
  if (new URL(request.url, 'http://x').pathname === '/file.txt') {
    response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="file.txt"' });
    return response.end('downloaded by the Browser block check\n');
  }
  const body = pages[new URL(request.url, 'http://x').pathname];
  response.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body || 'missing');
});

const views = [];
const modulePath = require.resolve('../src/main/browser');
const register = require(modulePath);
let browser;
// The save dialog is answered with a path in the temporary profile, before the service sees the download.
let saveFolder;
require.cache[modulePath].exports = Object.assign(options => {
  browser = register({
    ...options,
    getSession: name => {
      const session = options.getSession(name);
      if (!session.harnessed) {
        session.harnessed = true;
        session.on('will-download', (_event, item) => item.setSavePath(path.join(saveFolder, item.getFilename())));
      }
      return session;
    },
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
  saveFolder = path.join(userData, 'downloads');
  await fs.mkdir(saveFolder);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const shots = path.join(__dirname, '..', 'screenshots', 'browser');
  await fs.mkdir(shots, { recursive: true });

  app.on('browser-window-created', (_, win) => {
    // Sign-in pop-ups are windows too; only the app's window runs the check.
    if (win.getParentWindow()) return;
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
        const full0 = page().getBounds();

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
        // The address is a well, as tall as a header search.
        assert.deepEqual(await js(`(() => { const style = getComputedStyle(browserPane.querySelector('.browser-address')); return [Math.round(parseFloat(style.height)), style.borderRadius]; })()`), [24, '7px']);
        await shot('browser-page');

        // Find in page: Ctrl+F in the page opens the block's find row, which counts and steps through matches.
        page().webContents.focus();
        page().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
        await until(() => js(`!browserPane.querySelector('.browser-find').hidden && document.activeElement === browserPane.querySelector('.browser-find-input')`));
        await js(`{ const input = browserPane.querySelector('.browser-find-input'); input.value = 'needle'; input.dispatchEvent(new Event('input')) }`);
        const findResult = () => js(`browserPane.querySelector('.browser-find-result').textContent`);
        await until(async () => (await findResult()) === '1 of 3');
        await js(`browserPane.querySelector('.browser-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
        await until(async () => (await findResult()) === '2 of 3');
        await js(`browserPane.querySelector('.browser-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }))`);
        await until(async () => (await findResult()) === '1 of 3');
        await js(`{ const input = browserPane.querySelector('.browser-find-input'); input.value = 'nothing here'; input.dispatchEvent(new Event('input')) }`);
        await until(async () => (await findResult()) === 'No matches');
        // The page moves down under the row, and back when it closes.
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(await surfaceBounds('browserPane')) && page().getBounds().y > full0.y);
        await js(`browserPane.querySelector('.browser-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(() => js(`browserPane.querySelector('.browser-find').hidden`));
        await until(async () => JSON.stringify(page().getBounds()) === JSON.stringify(full0));
        // The app's find (Ctrl+Shift+F) goes to the Browser block's row, not the terminal find bar.
        await js('focusPane(active, browserPane); showFind()');
        assert.equal(await js(`!browserPane.querySelector('.browser-find').hidden && $('find-bar').hidden`), true);
        await js(`{ const input = browserPane.querySelector('.browser-find-input'); input.value = 'needle'; input.dispatchEvent(new Event('input')) }`);
        await until(async () => (await findResult()) === '1 of 3');

        // A download is saved where the dialog says and reported in the status line with Show in Folder.
        await pageJs(`document.getElementById('download').click()`);
        await until(() => js(`browserPane.querySelector('.widget-status').textContent.startsWith('Saved file.txt')`));
        assert.equal(await js(`browserPane.querySelector('.widget-status-action').textContent`), 'Show in Folder');
        assert.equal(await fs.readFile(path.join(saveFolder, 'file.txt'), 'utf8'), 'downloaded by the Browser block check\n');
        await shot('browser-find-download');

        // A sign-in pop-up opens its own small window in the same partition, keeps window.opener and shows its host.
        await pageJs(`document.getElementById('signin').click()`);
        await until(() => browser.stats().popups === 1);
        const popup = BrowserWindow.getAllWindows().find(item => item.getParentWindow() === win);
        assert.ok(popup);
        await until(() => popup.getTitle() === '127.0.0.1:' + server.address().port + ' \u2014 Sign in');
        await until(async () => (await pageJs('window.got')) === 'signed-in');
        assert.equal(popup.webContents.session, page().webContents.session);
        assert.deepEqual(await popup.webContents.executeJavaScript('[typeof window.jov, typeof require]'), ['undefined', 'undefined']);
        await wait(300);
        await fs.writeFile(path.join(shots, 'browser-popup.png'), (await popup.capturePage()).toPNG());
        win.focus();

        // The page's own full screen fills the block's page area. The window and the block's header stay.
        const press = (keyCode, target = page().webContents) => target.sendInputEvent({ type: 'keyDown', keyCode });
        const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);
        const videoOn = () => pageJs('Boolean(document.fullscreenElement)');
        const isFull = () => js(`document.documentElement.hasAttribute('data-page-full') && browserPane.matches('.page-full')`);
        const windowBounds = () => { const [width, height] = win.getContentSize(); return { x: 0, y: 0, width, height }; };
        await js(`browserPane.querySelector('.browser-find [data-icon="close"]').click(); focusPane(active, browserPane)`);
        await until(async () => same(page().getBounds(), await surfaceBounds('browserPane')));
        await pageJs(`document.getElementById('full').click()`);
        await until(videoOn);
        assert.equal(win.isFullScreen(), false);
        await until(() => js(`browserPane.querySelector('.widget-status').textContent === '127.0.0.1:${server.address().port} is full screen in this block. Press Esc to exit.'`));
        assert.equal(await isFull(), false);
        await until(async () => same(page().getBounds(), await surfaceBounds('browserPane')));
        assert.ok(await pageJs('(() => { const box = document.getElementById("video").getBoundingClientRect(); return Math.abs(box.width - innerWidth) < 1 && Math.abs(box.height - innerHeight) < 1; })()'));
        await shot('browser-video-full');
        await js(`focusPane(active, browserPane)`);
        press('Escape');
        await until(async () => !(await videoOn()));

        // F11 gives the page the monitor: first under the hint, then all of it.
        const inBlock = await (async () => { await wait(300); return page().getBounds(); })();
        const windowed = win.getBounds();
        press('F11');
        await until(() => win.isFullScreen());
        await until(isFull);
        assert.match(await js(`browserPane.querySelector('.browser-full-hint').textContent`), /^127\.0\.0\.1:\d+ is full screen\. Press Esc or .+ to exit\.$/);
        for (const name of ['light', 'midnight', 'dark']) {
          await theme(name);
          await js(`{ const hint = browserPane.querySelector('.browser-full-hint'); hint.hidden = false; }`);
          await shot('browser-full-hint-' + name);
        }
        await js(`browserPane.querySelector('.browser-full-hint').hidden = true`);
        await until(() => same(page().getBounds(), windowBounds()));
        const { screen } = require('electron');
        const display = screen.getDisplayMatching(win.getBounds()).bounds;
        assert.deepEqual([win.getContentSize()[0], win.getContentSize()[1]], [display.width, display.height]);
        // The palette still opens over it; the page's video and the monitor are left one Escape at a time.
        await js('openPalette()');
        await until(() => !page().shown);
        await shot('browser-full-palette');
        await js(`$('palette').close()`);
        await until(() => page().shown);
        await js('focusPane(active, browserPane)');
        await pageJs(`document.getElementById('full').click()`);
        await until(videoOn);
        press('Escape');
        await until(async () => !(await videoOn()));
        assert.equal(win.isFullScreen(), true);
        press('Escape');
        await until(() => !win.isFullScreen());
        await until(async () => !(await isFull()));
        await until(() => same(page().getBounds(), inBlock));
        assert.deepEqual(win.getBounds(), windowed);
        // F11 leaves too, and so does another tab. The hint goes by itself.
        press('F11');
        await until(() => win.isFullScreen());
        await until(isFull);
        assert.equal(await js(`browserPane.querySelector('.browser-full-hint').hidden`), false);
        await until(() => js(`browserPane.querySelector('.browser-full-hint').hidden`));
        await until(() => same(page().getBounds(), windowBounds()));
        press('F11');
        await until(() => !win.isFullScreen());
        press('F11');
        await until(() => win.isFullScreen());
        await until(isFull);
        await js('window.beforeFull = active; addTab(); 0');
        await until(() => !win.isFullScreen());
        assert.equal(await isFull(), false);
        // In a terminal F11 belongs to the program.
        await until(() => js('activeSession()?.state === "running"'));
        win.webContents.focus();
        press('F11', win.webContents);
        await wait(400);
        assert.equal(win.isFullScreen(), false);
        await js('closeTab(active); activate(beforeFull); 0');
        await until(() => page().shown);
        await until(() => same(page().getBounds(), inBlock));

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
        assert.equal(await js(`Array.from(browserPane.querySelectorAll('.widget-panel button')).find(node => node.textContent.startsWith('Clear Browsing')).className`), 'danger');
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
        // So does a chord chosen in Settings → Keyboard, and the default it replaced goes back to the page.
        await js(`setShortcut('palette.open', 'Mod+Shift+KeyY'); focusPane(active, browserPane)`);
        await until(() => page().webContents.isFocused());
        const appKey = keyCode => page().webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [process.platform === 'darwin' ? 'meta' : 'control', 'shift'] });
        appKey('P');
        await wait(300);
        assert.equal(await js(`$('palette').open`), false);
        appKey('Y');
        await until(() => js(`$('palette').open`));
        await js(`$('palette').close(); setShortcut('palette.open', 'Mod+Shift+KeyP')`);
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
        assert.equal(browser.stats().popups, 0);
        await until(() => popup.isDestroyed());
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
          // Closing a block that has the monitor gives the window back.
          if (round === 1) {
            await until(() => js(`!cyclePane.querySelector('[data-icon="fullscreen"]').disabled`));
            await js(`cyclePane.querySelector('[data-icon="fullscreen"]').click()`);
            await until(() => win.isFullScreen());
          }
          await js('closePane(active, cyclePane)');
          await until(() => open() === 0);
          if (round === 1) await until(() => !win.isFullScreen());
        }
        await until(() => webContents.getAllWebContents().length === baseline, 15000);
        console.log('PASS browser off by default, turn on, isolation, address and history, blocked file links, window.open, denied permissions, placement, covering, hidden tabs, magnify, app keys, restore when shown, setting off, 20 open/close cycles, themes, find in page, download, sign-in pop-up, full screen in the block and on the monitor');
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
