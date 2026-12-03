'use strict';
// Drives the real window through the block layout, live workspaces, and session restore.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app } = require('electron');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const shots = path.join(__dirname, '..', 'screenshots', 'wave');

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-shell-'));
  app.setPath('userData', profile);
  app.on('browser-window-created', (_, win) => {
    const errors = [];
    win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    const js = source => win.webContents.executeJavaScript(source);
    const until = async (source, timeout = 12000) => {
      const end = performance.now() + timeout;
      while (performance.now() < end) {
        if (await js(source)) return;
        await wait(40);
      }
      throw new Error('Timed out: ' + source);
    };
    const key = async (keyCode, modifiers = ['control', 'shift']) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await wait(120);
    };
    const shot = async name => {
      await wait(250);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const reload = async () => {
      const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await loaded;
      await until('typeof space === "object" && Boolean(active?.current)');
    };
    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running"');
        assert.equal(await js('document.querySelectorAll("#sidebar, .activity").length'), 0);
        assert.equal(await js('$("status-bar").hidden'), true);
        assert.deepEqual(await js('[...document.querySelectorAll("[data-widget-type]")].map(node => node.dataset.widgetType)'),
          ['terminal', 'explorer', 'preview', 'monitor', 'processes']);
        await until('active.page.querySelector(".pane-path")?.textContent');

        // Automatic placement splits the roomiest block along its longer side.
        await js('document.querySelector("[data-widget-type=terminal]").click()');
        await until('terminals.size === 2 && activeSession().state === "running"');
        assert.equal(await js('active.page.firstElementChild.matches(".horizontal")'), true);
        await js('document.querySelector("[data-widget-type=monitor]").click()');
        assert.equal(await js('active.page.querySelectorAll(".split.vertical").length'), 1);
        await js('focusPane(active, active.page.querySelector("[data-terminal]"))');
        await wait(2500);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`settings.theme = '${theme}'; applySettings()`);
          win.setSize(1280, 800);
          await shot('shell-' + theme + '-wide');
          win.setSize(760, 530);
          await shot('shell-' + theme + '-compact');
        }
        win.setSize(1280, 800);
        await js('settings.theme = "dark"; applySettings()');
        await wait(400);

        // Magnify must not resize the shells behind it, whichever side of a split it came from.
        for (const index of [0, 1, 2]) {
          const read = () => js(`[...active.page.querySelectorAll('.pane')].map(pane => {
            const box = pane.getBoundingClientRect(), term = terminals.get(pane.dataset.id)?.term;
            return [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height), term?.cols, term?.rows].join();
          })`);
          const before = await read();
          await js(`focusPane(active, active.page.querySelectorAll('.pane')[${index}])`);
          await key('M');
          await wait(250);
          assert.equal(await js('active.current.matches(".magnified")'), true);
          const during = await read();
          before.forEach((value, position) => { if (position !== index) assert.equal(during[position], value, 'Block ' + position + ' moved behind block ' + index); });
          if (index === 0) await shot('shell-magnified');
          await key('M');
          await wait(250);
          assert.deepEqual(await read(), before);
        }
        assert.equal(await js(`[...document.querySelectorAll('.pane-title > span:first-child, .pane-title > .icon + span')].every(node => node.scrollWidth <= node.clientWidth + 1)`), true, 'Block titles fit when there is room');
        await js('setMaximized(active, active.current)');
        await js('active.page.click()');
        assert.equal(await js('active.maximized'), undefined, 'Clicking the backdrop restores the block');

        // Dragging a header previews the landing zone and clears it after the drop.
        assert.deepEqual(await js(`(() => {
          const [first, second] = active.page.querySelectorAll('.pane');
          const box = second.getBoundingClientRect();
          const transfer = new DataTransfer();
          const event = (type, x) => new DragEvent(type, { dataTransfer: transfer, cancelable: true, bubbles: true, clientX: box.x + box.width * x, clientY: box.y + box.height / 2 });
          first.querySelector('.pane-title').dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer }));
          const zones = [0.1, 0.5, 0.9].map(x => { second.dispatchEvent(event('dragover', x)); return second.dataset.drop; });
          second.dispatchEvent(event('drop', 0.5));
          first.querySelector('.pane-title').dispatchEvent(new DragEvent('dragend', { dataTransfer: transfer }));
          return [...zones, second.dataset.drop || 'cleared', active.page.querySelector('.pane') === second];
        })()`), ['left', 'swap', 'right', 'cleared', true]);
        await js('relocateWidget(active, ...active.page.querySelectorAll(".pane"))');

        await key('1');
        assert.equal(await js('active.current === active.page.querySelector(".pane")'), true);
        await key('N');
        assert.equal(await js('$("palette").open && $("command-list").textContent.includes("File Explorer") && !$("command-list").textContent.includes("Add Widget")'), true);
        await shot('shell-launcher');
        await js('$("palette").close(); $("preferences").showModal()');
        await shot('shell-settings');
        await js('$("preferences").close(); tabMenu(active, 190, 40)');
        await shot('shell-tab-menu');
        await js('$("tab-menu").hidePopover()');

        // Widget bar order and visibility persist, and a hidden widget can come back.
        await js('moveWidgetType("monitor", "terminal"); hideWidgetType("preview", true)');
        assert.deepEqual(await js('widgetBarTypes()'), ['monitor', 'terminal', 'explorer', 'processes']);
        await js('hideWidgetType("preview", false)');

        // Switching workspaces keeps shells alive and parks their tabs.
        await js('setTabBackground(active, "tide"); window.keptSession = activeSession(); window.keptSpace = space; newSpace()');
        await until('activeSession()?.state === "running" && activeSession() !== keptSession');
        assert.deepEqual(await js('[spaces.length, tabs.length, terminals.size, keptSession.state]'), [2, 1, 3, 'running']);
        assert.equal(await js('keptSpace.tabs.every(tab => tab.page.hidden && tab.label.parentElement.hidden)'), true);
        await js('jov.input([...terminals].find(([, value]) => value === keptSession)[0], "echo PARK_$(40+2)\\r"); void 0');
        await until(`Array.from({ length: keptSession.term.buffer.active.length }, (_, i) => keptSession.term.buffer.active.getLine(i).translateToString(true)).includes('PARK_42')`);
        await key('O');
        assert.equal(await js('$("space-menu").matches(":popover-open") && $("space-menu").querySelectorAll("li").length'), 5);
        await shot('shell-workspaces');
        await js('$("space-menu").hidePopover(); space.name = "Second"; enterSpace(keptSpace)');
        assert.deepEqual(await js('[activeSession() === keptSession, tabs.length, active.background]'), [true, 1, 'tide']);
        await shot('shell-background');

        // A remote tab must wait for an explicit connection after an automatic restore.
        await js('addTab({ remote: { id: "x", name: "Lab", host: "127.0.0.1", user: "", port: 9 }, profile: "powershell" }); void 0');
        await wait(300);
        const order = await js('tabs.map(tab => tab.page.querySelectorAll(".pane").length)');
        await reload();
        assert.deepEqual(await js('[spaces.length, space.name, tabs.length]'), [2, 'Workspace', 2]);
        assert.deepEqual(await js('tabs.map(tab => tab.page.querySelectorAll(".pane").length)'), order);
        assert.equal(await js('activeSession().state'), 'Disconnected');
        assert.equal(await js('active.current.querySelector(".pane-restart").textContent'), 'Connect');
        assert.equal(await js('tabs[0].background'), 'tide');
        assert.equal(await js('terminals.size'), 1, 'Only the visible tab should create terminals');
        await js('enterSpace(spaces[1])');
        await until('space.name === "Second" && activeSession()?.state === "running"');

        // Saving is explicit, and an old layout opens as its own workspace.
        await js(`openWorkspaces(); $('workspace-name').value = 'Saved'; $('workspace-color').value = 'teal';
          $('workspace-form').dispatchEvent(new Event('submit', { cancelable: true }))`);
        assert.deepEqual(await js('[workspaces.length, workspaces[0].version, workspaces[0].color, space.name, space.id === workspaces[0].id]'), [1, 2, 'teal', 'Saved', true]);
        await js('openSavedSpace({ id: "legacy", name: "Legacy", layout: [{ title: "Old", root: { profile: "cmd" } }] })');
        await until('space.name === "Legacy" && active.title === "Old" && activeSession()?.state === "running"');
        await js('window.confirm = () => true; closeSpace()');
        await until('spaces.length === 2 && space.name !== "Legacy"');
        const count = await js('spaces.length');
        await js('openSavedSpace({ id: "bad", name: "Bad", version: 99, layout: [{ root: {} }] })');
        assert.equal(await js('spaces.length'), count, 'An invalid layout must not create a workspace');

        // A corrupt session falls back to a fresh terminal and keeps the original for recovery.
        await js('sessionReady = false; localStorage.setItem("session", "{broken")');
        await reload();
        await until('activeSession()?.state === "running"');
        assert.deepEqual(await js('[spaces.length, localStorage.sessionBackup]'), [1, '{broken']);

        // Preferences from the previous layout keep user choices and adopt the new chrome once.
        await js(`sessionReady = false; localStorage.setItem('preferences', JSON.stringify({ theme: 'light', font: 17, showRail: false, showStatus: true, sidebar: 'files', paneHeaders: 'auto' }))`);
        await reload();
        assert.deepEqual(await js('[settings.theme, settings.font, settings.showRail, settings.showStatus, settings.layoutVersion]'), ['light', 17, true, false, 2]);
        assert.deepEqual(errors, []);
        console.log('PASS block layout, magnify, launcher, workspaces, session restore, and preference migration');
        win.close();
      } catch (error) {
        console.error(error, errors);
        app.exit(1);
      }
    });
  });
  require('../main.js');
})().catch(error => { console.error(error); app.exit(1); });
