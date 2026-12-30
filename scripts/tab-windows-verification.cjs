// Checks tabs in windows of their own in the running app: a tab dropped outside the window moves with its running
// shell, and typing, resizing, splitting, find, menus, the palette and tooltips work there; the main window keeps
// working and may be minimized; the tab comes back by its button, by closing its window and after a workspace
// switch. The drop is a synthetic event, because a real drag needs a hand on the mouse.
// Captures go to screenshots/ui/ (screenshots/macos/ on macOS). Run with `npm run verify:tab-windows`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol, BrowserWindow } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
// Another window over these must not stop their drawing.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const windows = process.platform === 'win32';
const primary = process.platform === 'darwin' ? 'meta' : 'control';

(async () => {
  app.setPath('userData', path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-tab-windows-')), 'profile'));
  dialog.showMessageBox = async () => ({ response: 1 });
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  let main;
  setTimeout(() => { console.error('Timed out as a whole.'); app.exit(1); }, 100000).unref();
  app.on('browser-window-created', (_, win) => {
    if (main) return;
    main = win;
    const js = source => win.webContents.executeJavaScript(source, true).catch(error => { throw new Error(error.message + '\nin: ' + source.slice(0, 200)); });
    // Electron hides what a page script threw; its console has it.
    win.webContents.on('console-message', details => { if (details.level === 'error') console.log('page: ' + details.message + ' (' + details.sourceId.split('/').pop() + ':' + details.lineNumber + ')'); });
    const until = async (expression, tries = 200) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const childWindow = () => BrowserWindow.getAllWindows().find(item => item !== win && !item.isDestroyed());
    const press = (target, keyCode, modifiers = []) => {
      target.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (keyCode.length === 1 && !modifiers.length) target.webContents.sendInputEvent({ type: 'char', keyCode });
      if (keyCode === 'Return') target.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      target.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    };
    const type = async (target, text) => { for (const char of text) { press(target, char); await wait(8); } press(target, 'Return'); };
    const screenOf = tab => `(() => { const b = terminals.get(${tab}.current.dataset.id).term.buffer.active; let text = ''; for (let y = 0; y < b.length; y++) text += b.getLine(y).translateToString(true) + '\\n'; return text; })()`;
    const shot = async (target, name, area) => { await wait(500); await fs.writeFile(path.join(shots, name + '.png'), (await target.capturePage(area)).toPNG()); };
    win.webContents.once('did-finish-load', async () => {
      try {
        const ready = 'activeSession()?.state === "running" && activeSession().marks.atPrompt';
        await until(ready, 600);
        await js('window.first = active; void 0');
        await js(`addTab({ directory: ${JSON.stringify(repo)} }, undefined, 'Watched'); window.watched = active; void 0`);
        await until(ready, 600);
        await js(`activeSession().term.input(${JSON.stringify((windows ? '$kept = 6 * 7' : 'kept=42') + '\r')}); void 0`);
        await until('!activeSession().marks.running && activeSession().marks.atPrompt');

        // 1. A drop inside the window, or one that something took, moves nothing; one outside does.
        const drop = (x, y) => js(`watched.label.parentElement.ondragend({ screenX: ${x}, screenY: ${y}, dataTransfer: { dropEffect: 'none' } })`);
        const { x, y } = win.getBounds();
        await drop(x + 50, y + 50);
        await drop(0, 0);
        assert.equal(await js('watched.window'), undefined);
        await drop(x + 1400, y + 90);
        await until('Boolean(watched.window) && frontWindow === watched.window');
        const child = childWindow();
        assert.ok(child, 'a second window opened');
        assert.equal(await js('mainTab === first && active === watched && !first.page.hidden && watched.page.ownerDocument !== document'), true);
        assert.equal(await child.webContents.executeJavaScript('typeof window.jov'), 'undefined', 'no bridge in the second window');
        assert.equal(await js('typeof watched.window.jov'), 'undefined');

        // 2. The same shell, with real keys, copy of the size, and no restart.
        child.focus();
        await wait(300);
        await type(child, windows ? 'echo ("kept-" + $kept)' : 'echo "kept-$kept"');
        await until(screenOf('watched') + '.includes("kept-42")', 400);
        assert.equal(await js(screenOf('first') + '.includes("kept")'), false, 'the main window did not get the keys');
        const columns = await js('activeSession().term.cols');
        const bounds = child.getBounds();
        child.setBounds({ ...bounds, width: Math.max(500, bounds.width - 240) });
        await until(`activeSession().term.cols < ${columns}`);

        // 3. Shortcuts, menus, the palette, find and tooltips belong to the window in use.
        await until('activeSession().marks.atPrompt');
        press(child, 'D', [primary, 'shift']);
        await until('watched.page.querySelectorAll(".pane").length === 2');
        assert.equal(await js('first.page.querySelectorAll(".pane").length'), 1);
        await until(ready, 600);
        assert.equal(await js('watched.current.ownerDocument === watched.window.document'), true);
        press(child, 'P', [primary, 'shift']);
        await until('$("palette").open && $("palette").ownerDocument === watched.window.document');
        await shot(child, 'tab-window-palette');
        press(child, 'Escape');
        await until('!$("palette").open');
        press(child, 'F', [primary, 'shift']);
        await until('!$("find-bar").hidden && $("find-bar").ownerDocument === watched.window.document');
        press(child, 'Escape');
        await until('$("find-bar").hidden');
        await js('openWidgetMenu(watched, watched.current, 60, 80); void 0');
        assert.equal(await js('$("widget-menu").matches(":popover-open") && $("widget-menu").ownerDocument === watched.window.document'), true);
        await js('$("widget-menu").hidePopover(); report("Only a check."); void 0');
        assert.equal(await js('$("status").ownerDocument === watched.window.document'), true, 'messages show where the user is');
        const [splitBox] = await js(`(() => { const b = watched.current.querySelector('[data-icon="split"]').getBoundingClientRect(); return [{ x: Math.round(b.left + 8), y: Math.round(b.top + 8) }]; })()`);
        child.webContents.sendInputEvent({ type: 'mouseMove', ...splitBox });
        await until('$("chrome-tooltip").matches(":popover-open") && $("chrome-tooltip").ownerDocument === watched.window.document');
        await js('closePane(watched, watched.current).then(() => undefined)');
        await until('watched.page.querySelectorAll(".pane").length === 1');
        await js('$("status").hidden = true; setTabTitle(watched, "Server log"); void 0');
        assert.equal(child.getTitle(), 'Server log');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change')); void 0`);
          assert.equal(await js('watched.window.document.documentElement.dataset.theme'), theme);
          await shot(child, 'tab-window-' + theme);
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change')); void 0`);
        await shot(win, 'tab-window-main', { x: 0, y: 0, width: 600, height: 75 });

        // 4. The main window works beside it, and may be minimized while the other is watched.
        win.focus();
        await js('document.dispatchEvent(new Event("x")); window.dispatchEvent(new Event("focus")); void 0');
        await until('active === first && frontWindow === window');
        assert.equal(await js('$("palette").ownerDocument === document && $("find-bar").ownerDocument === document && $("widget-menu").ownerDocument === document'), true, 'menus are home again');
        await type(win, 'echo main-side');
        await until(screenOf('first') + '.split("main-side").length > 2', 400);
        win.minimize();
        await until('mainMinimized');
        assert.equal(await js('tabShown(first)'), false);
        assert.equal(await js('tabShown(watched)'), true);
        const ticks = await js('new Promise(done => { let n = 0; const timer = setInterval(() => n++, 20); const start = Date.now(); const check = () => (Date.now() - start > 900 ? (clearInterval(timer), done(n)) : setTimeout(check, 20)); check(); })');
        assert.ok(ticks > 20, 'timers keep their pace while minimized: ' + ticks);
        child.focus();
        await type(child, 'echo while-minimized');
        await until(screenOf('watched') + '.split("while-minimized").length > 2', 400);
        win.restore();
        await until('!mainMinimized');

        // 5. A block that cannot move says so; opened from there, it lands in the main window.
        await js('activate(first); void 0');
        await js(`addWidget(first, widgetRecord('preview', {}, { kind: 'local' }), 'horizontal'); void 0`);
        assert.equal(await js('first.page.querySelectorAll(".pane").length'), 2);
        await js('detachTab(first); void 0');
        assert.match(await js('$("status").textContent'), /File Viewer blocks stay in the main window/);
        await js('closePane(first, first.current).then(() => undefined)');
        await js('activate(watched); void 0');
        await js(`addWidget(watched, widgetRecord('preview', {}, { kind: 'local' }), 'horizontal'); void 0`);
        assert.equal(await js('watched.page.querySelectorAll(".pane").length === 1 && first.page.querySelectorAll(".pane").length === 2 && active === first'), true);
        await js('closePane(first, first.current).then(() => undefined)');

        // 6. Switching workspaces leaves the window alone; closing it brings the tab back to its own workspace.
        await js('window.home = space; newSpace(); void 0');
        await until('space !== home && Boolean(active)');
        assert.equal(await js('Boolean(watched.window) && home.tabs.includes(watched) && !watched.page.hidden'), true);
        child.close();
        await until('!watched.window');
        assert.equal(await js('watched.page.ownerDocument === document && watched.page.hidden && active !== watched'), true);
        await js('enterSpace(home); activate(watched); void 0');
        await until('activeSession().tab === watched && activeSession().term.cols > 20');
        await type(win, windows ? 'echo ("back-" + $kept)' : 'echo "back-$kept"');
        await until(screenOf('watched') + '.includes("back-42")', 400);
        assert.equal(BrowserWindow.getAllWindows().length, 1);

        // 7. The menu's way out and back, the only tab, closing the tab there, and the saved session.
        await js('detachTab(watched).then(() => undefined)');
        await until('Boolean(watched.window)');
        await js('saveSession()');
        assert.equal(await js('JSON.parse(localStorage.getItem("session")).spaces[spaces.indexOf(home)].layout.length'), 2, 'the tab is still saved with its workspace');
        await js('watched.window.document.querySelector(".tab-window-bar button").click(); void 0');
        await until('!watched.window && mainTab === watched && !watched.page.hidden');
        await js('closeTab(first).then(() => detachTab(watched)).then(() => undefined)');
        await until('Boolean(watched.window) && mainTab && mainTab !== watched');
        assert.equal(await js('tabs.length'), 2, 'the main window got a new tab');
        await js('closeTab(watched).then(() => undefined)');
        await until('tabs.length === 1 && active === mainTab && frontWindow === window');
        for (let i = 0; i < 40 && BrowserWindow.getAllWindows().length > 1; i++) await wait(50);
        assert.equal(BrowserWindow.getAllWindows().length, 1, 'closing the tab closed its window');

        // 8. Closing the main window closes the others with it.
        await js('window.last = active; detachTab(last).then(() => undefined)');
        await until('Boolean(last.window)');
        const other = childWindow();
        console.log('PASS tab windows');
        app.once('will-quit', () => { console.log(other.isDestroyed() ? 'PASS quit' : 'FAIL quit: a window stayed'); });
        win.close();
      } catch (error) {
        console.error(error);
        await shot(win, 'tab-window-failure').catch(() => {});
        app.exit(1);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
