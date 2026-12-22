// Checks custom keyboard shortcuts (Settings → Keyboard) in the running app with real key events: the default
// chords, recording a new one, cancel, refused keys, the conflict question with Replace, the warnings for keys that
// terminal programs or blocks use, blocks' own keys (a Docker view and Git's update), unbinding, Reset, Reset All with Undo, that a changed key shows in the palette,
// tooltip and command center, that text fields keep copy and paste, and that changes survive a reload.
// Uses an isolated profile and writes captures to screenshots/ui/ (screenshots/macos/ on macOS).
// Run with `npm run verify:shortcuts`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, clipboard, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
const darwin = process.platform === 'darwin';
const mod = darwin ? 'meta' : 'control';
// The key as the app writes it on this platform.
const label = (held, key) => darwin ? ['alt', 'shift', 'mod'].filter(name => held.includes(name)).map(name => ({ alt: '⌥', shift: '⇧', mod: '⌘' })[name]).join('') + key
  : ['mod', 'alt', 'shift'].filter(name => held.includes(name)).map(name => ({ mod: 'Ctrl', alt: 'Alt', shift: 'Shift' })[name] + '+').join('') + key;

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-shortcuts-'));
  app.setPath('userData', path.join(root, 'profile'));
  const shots = path.join(repo, 'screenshots', darwin ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const until = async (expression, tries = 200) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const press = async (keyCode, ...modifiers) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await wait(120);
    };
    const shot = async name => {
      await wait(300);
      // Electron sometimes cannot copy the first frame after a reload (UnknownVizError); the next one works.
      const capture = async tries => {
        try { return await win.capturePage(); } catch (error) {
          if (!tries || !String(error).includes('UnknownVizError')) throw error;
          await wait(300);
          return capture(tries - 1);
        }
      };
      await fs.writeFile(path.join(shots, name + '.png'), (await capture(3)).toPNG());
    };
    const row = id => `document.querySelector('#shortcut-list [data-id="${id}"]')`;
    const keys = id => js(`${row(id)}.querySelector('.shortcut-key').textContent`);
    const note = id => js(`${row(id)}.querySelector('.shortcut-note').textContent`);
    const record = async id => {
      await js(`${row(id)}.querySelector('.shortcut-key').focus(); ${row(id)}.querySelector('.shortcut-key').click()`);
      assert.equal(await keys(id), 'Press keys…');
    };
    const choose = (id, text) => js(`[...${row(id)}.querySelectorAll('.shortcut-choices button')].find(item => item.textContent === '${text}').click()`);
    const stored = () => js(`JSON.parse(localStorage.getItem('keybindings'))?.bindings ?? null`);
    const settingsOpen = () => js(`openSettings('shortcuts')`);
    const settingsClose = async () => { await js(`$('preferences').close(); activeSession()?.term.focus()`); await wait(100); };
    const tabCount = () => js('tabs.length');
    const ready = () => until('typeof activeSession === "function" && activeSession()?.state === "running"');
    let step = 'start';
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        win.focus();
        await ready();
        await js('activeSession().term.focus()');

        step = 'defaults';
        assert.equal(await js(`$('command-center-key').textContent`), label(['mod', 'shift'], 'P'));
        assert.equal(await stored(), null, 'nothing is saved before a change');
        await press('P', mod, 'shift');
        assert.ok(await js(`$('palette').open`));
        await js(`$('palette').close(); activeSession().term.focus()`);
        await press('T', mod, 'shift');
        await until('tabs.length === 2');
        await ready();
        await press('Tab', 'control');
        assert.equal(await js('tabs.indexOf(active)'), 0);
        await press('Tab', 'control', 'shift');
        assert.equal(await js('tabs.indexOf(active)'), 1);
        await js('activeSession().term.focus()');
        await press('=', mod);
        assert.equal(await js('terminalZoom.get(activeSession().term)'), 1);
        await press('0', mod);
        assert.equal(await js('terminalZoom.get(activeSession().term)'), undefined);

        step = 'record a free chord';
        await settingsOpen();
        assert.equal(await js(`$('font-note').textContent.startsWith(${JSON.stringify(label(['mod'], '=') + ' and ')})`), true);
        await record('settings.open');
        await shot('shortcuts-recording');
        await press(',', mod);
        assert.equal(await keys('settings.open'), label(['mod'], ','));
        assert.deepEqual(await stored(), { 'settings.open': 'Mod+Comma' });
        assert.equal(await js(`document.activeElement === ${row('settings.open')}.querySelector('.shortcut-key')`), true, 'focus stays on the key');
        await settingsClose();
        await press(',', mod);
        assert.ok(await js(`$('preferences').open`), 'the new chord works at once');

        step = 'cancel and refuse';
        await record('zen.toggle');
        await press('Escape');
        assert.ok(await js(`$('preferences').open`), 'Escape stops the recording, not Settings');
        assert.equal(await keys('zen.toggle'), label(['mod', 'shift'], 'J'));
        await record('zen.toggle');
        await press('K');
        assert.match(await note('zen.toggle'), /needed for typing/);
        await press(darwin ? 'Q' : 'F4', darwin ? 'meta' : 'alt');
        assert.match(await note('zen.toggle'), /used by the system/);
        await press('Escape');
        assert.equal((await stored())['zen.toggle'], undefined);

        step = 'conflict';
        await record('zen.toggle');
        await press('D', mod, 'shift');
        assert.match(await note('zen.toggle'), /Already used by Split right/);
        await shot('shortcuts-conflict');
        await choose('zen.toggle', 'Cancel');
        assert.equal(await keys('zen.toggle'), label(['mod', 'shift'], 'J'));
        await record('zen.toggle');
        await press('D', mod, 'shift');
        await choose('zen.toggle', 'Replace');
        assert.equal(await keys('zen.toggle'), label(['mod', 'shift'], 'D'));
        assert.equal(await keys('block.split-right'), 'Not set');
        assert.deepEqual(await stored(), { 'settings.open': 'Mod+Comma', 'block.split-right': null, 'zen.toggle': 'Mod+Shift+KeyD' });
        await settingsClose();
        const blocks = await js(`active.page.querySelectorAll('.pane').length`);
        await press('D', mod, 'shift');
        assert.equal(await js('settings.zen'), true);
        assert.equal(await js(`active.page.querySelectorAll('.pane').length`), blocks, 'the old action no longer answers');
        await press('D', mod, 'shift');
        assert.equal(await js('settings.zen'), false);

        step = 'reset over a conflict';
        await settingsOpen();
        await js(`${row('block.split-right')}.querySelector('.shortcut-reset').click()`);
        assert.match(await note('block.split-right'), /Already used by Toggle distraction-free mode/);
        await choose('block.split-right', 'Replace');
        assert.equal(await keys('block.split-right'), label(['mod', 'shift'], 'D'));
        assert.equal(await keys('zen.toggle'), 'Not set');
        await js(`${row('zen.toggle')}.querySelector('.shortcut-reset').click()`);
        assert.deepEqual(await stored(), { 'settings.open': 'Mod+Comma' });

        step = 'warnings';
        await record('tab.new');
        // On macOS the Control key is what terminal programs read; elsewhere it is also the app modifier.
        await press('T', 'control');
        assert.match(await note('tab.new'), /Programs in the terminal will no longer get/);
        if (!darwin) assert.match(await note('tab.new'), /Git uses Ctrl\+T too/);
        await choose('tab.new', 'Use Anyway');
        await settingsClose();
        let count = await tabCount();
        await press('T', 'control');
        await until('tabs.length === ' + (count + 1));
        await ready();
        await js(`openPalette(); $('command-query').value = 'new tab'; renderCommands()`);
        assert.equal(await js(`[...document.querySelectorAll('.command-row')].find(item => item.querySelector('span').textContent === 'New tab').querySelector('kbd').textContent`), darwin ? '⌃T' : 'Ctrl+T');
        await js(`$('palette').close()`);
        assert.match(await js(`withShortcut($('add').dataset.tooltip, $('add').dataset.shortcut)`), darwin ? /^New tab \(⌃T\)$/ : /^New tab \(Ctrl\+T\)$/);

        step = 'unbind';
        await settingsOpen();
        await record('palette.open');
        await press('Backspace');
        assert.equal(await keys('palette.open'), 'Not set');
        assert.equal(await js(`$('command-center-key').hidden`), true);
        await settingsClose();
        await press('P', mod, 'shift');
        assert.equal(await js(`$('palette').open`), false);

        step = 'text fields keep paste';
        if (!darwin) {
          await js(`setShortcut('zen.toggle', 'Mod+KeyV')`);
          clipboard.writeText('pasted');
          await js(`showFind(); $('query').value = ''; $('query').focus()`);
          await press('V', 'control');
          assert.equal(await js('settings.zen'), false, 'an app shortcut on Ctrl+V leaves the field alone');
          await js('hideFind(); activeSession().term.focus()');
          await press('V', 'control');
          assert.equal(await js('settings.zen'), true, 'and works in the terminal');
          await js(`updateChromeSetting('zen', false); setShortcut('zen.toggle', 'Mod+Shift+KeyJ')`);
        }

        step = 'block keys';
        await js(`globalThis.dockerPane = addWidget(active, dockerRecord({})); globalThis.gitPane = addWidget(active, gitRecord({})); 0`);
        await until(`dockerPane.querySelector('[data-value="images"]') && gitPane.querySelector('[aria-label="Push"]')`);
        const dockerView = () => js(`dockerPane.querySelector('.ui-segmented').value`);
        const inDocker = () => js(`focusPane(active, dockerPane); dockerPane.querySelector('[data-value="' + dockerPane.querySelector('.ui-segmented').value + '"]').focus()`);
        const tip = selector => js(`(() => { const node = ${selector}; return withShortcut(node.dataset.tooltip, node.dataset.shortcut); })()`);
        await inDocker();
        await press('2', 'alt');
        assert.equal(await dockerView(), 'images', 'the default works');
        await settingsOpen();
        await record('docker.volumes');
        await press('2', 'alt');
        assert.match(await note('docker.volumes'), /Already used by Docker: Show Images/);
        await choose('docker.volumes', 'Cancel');
        await record('docker.volumes');
        await press('Y', mod);
        assert.equal(await keys('docker.volumes'), label(['mod'], 'Y'), 'a block key costs terminal programs nothing');
        await js(`$('preferences').close()`);
        await inDocker();
        await press('3', 'alt');
        assert.equal(await dockerView(), 'images', 'the old key is free');
        await press('Y', mod);
        assert.equal(await dockerView(), 'volumes');
        assert.equal(await tip(`dockerPane.querySelector('[data-value="volumes"]')`), 'Volumes (' + label(['mod'], 'Y') + ')');
        await js(`openPalette(); $('command-query').value = 'docker: show volumes'; renderCommands()`);
        assert.equal(await js(`document.querySelector('.command-row kbd').textContent`), label(['mod'], 'Y') + ' in Docker');
        await js(`$('palette').close(); setShortcut('git.push', 'Mod+Shift+KeyU')`);
        assert.equal(await tip(`gitPane.querySelector('[aria-label="Push"]')`), 'Push (' + label(['mod', 'shift'], 'U') + ')');
        // An app shortcut covers the block's key and gives it back.
        await settingsOpen();
        await record('zen.toggle');
        await press('Y', mod);
        assert.match(await note('zen.toggle'), /Docker uses .+ too and will no longer get it/);
        await choose('zen.toggle', 'Use Anyway');
        assert.match(await note('docker.volumes'), /Not working: Toggle distraction-free mode uses these keys/);
        await js(`${row('docker.volumes')}.scrollIntoView({ block: 'center' })`);
        await shot('shortcuts-blocks');
        await js(`${row('zen.toggle')}.querySelector('.shortcut-reset').click()`);
        assert.equal(await note('docker.volumes'), '');
        await js(`$('preferences').close(); closePane(active, dockerPane); closePane(active, gitPane)`);
        assert.equal((await stored())['docker.volumes'], 'Mod+KeyY');

        step = 'search';
        await settingsOpen();
        const search = value => js(`$('shortcut-query').value = ${JSON.stringify(value)}; $('shortcut-query').dispatchEvent(new Event('input')); document.querySelectorAll('.shortcut-row').length`);
        assert.equal(await search('magnify'), 1);
        assert.equal(await search(label(['mod', 'shift'], 'M')), 1);
        assert.ok(await search('docker') >= 4, 'keys inside blocks are listed too');
        assert.equal(await search('no such action'), 0);
        assert.equal(await js(`document.querySelector('#shortcut-list .library-empty').textContent`), 'No action or key matches.');
        await search('');

        step = 'reload';
        const before = await stored();
        win.webContents.reload();
        await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
        await ready();
        assert.deepEqual(await stored(), before);
        assert.equal(await js(`shortcutText('settings.open')`), label(['mod'], ','));
        assert.equal(await js(`shortcutText('palette.open')`), '');

        step = 'reset all and undo';
        await settingsOpen();
        await js(`$('shortcut-reset-all').click()`);
        assert.equal(await stored(), null);
        assert.equal(await js(`$('shortcut-reset-all').disabled`), true);
        await js(`$('shortcut-status').querySelector('button').click()`);
        assert.deepEqual(await stored(), before);
        await js(`$('shortcut-reset-all').click()`);
        await js(`$('preferences').close()`);

        step = 'captures';
        // A saved key that clashes with another shows why it does not work.
        await js(`customShortcuts = readShortcuts({ version: 1, bindings: { 'zen.toggle': 'Mod+Shift+KeyM', 'settings.open': 'Mod+Comma' } }, platform); applyShortcuts()`);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await settingsOpen();
          await js(`document.querySelector('.settings-content').scrollTop = 0`);
          await shot('shortcuts-' + theme);
          await js(`${row('git.commit')}.scrollIntoView({ block: 'start' })`);
          await shot('shortcuts-blocks-' + theme);
          await record('settings.open');
          await press('D', mod, 'shift');
          await shot('shortcuts-question-' + theme);
          await press('Escape');
          await js(`$('preferences').close()`);
        }
        win.setSize(660, 520);
        await settingsOpen();
        await js(`${row('block.magnify')}.scrollIntoView({ block: 'center' })`);
        await shot('shortcuts-narrow');
        assert.ok(await js(`document.querySelector('.settings-content').scrollWidth <= document.querySelector('.settings-content').clientWidth`), 'no sideways scrolling in a small window');
        assert.equal(await js(`$('preferences').scrollTop`), 0, 'the Settings header stays in view in a small window');
        console.log('Shortcut verification passed.');
        app.exit(0);
      } catch (error) {
        console.error('Failed at: ' + step);
        console.error(error);
        await shot('shortcuts-failure').catch(() => {});
        app.exit(1);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
