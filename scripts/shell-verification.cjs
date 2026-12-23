'use strict';
// Drives the real window through the block layout, live workspaces, session restore, commands, snippets, and projects.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
// Native confirmations (delete, close workspace) answer with their action button.
dialog.showMessageBox = async () => ({ response: 1 });
// main.js is loaded after the app is ready here, so the background media scheme is registered first.
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

// Electron otherwise shows a dialog that blocks the run until someone closes it.
process.on('uncaughtException', error => { console.error('Uncaught in the main process', error); app.exit(1); });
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
      console.error('Terminals', await js(`[...terminals.values()].map(session => [session.name || session.profile, session.state, session.term.cols + 'x' + session.term.rows,
        Array.from({ length: session.term.buffer.active.length }, (_, i) => session.term.buffer.active.getLine(i).translateToString(true)).filter(Boolean).slice(-6).join(' / ')].join(' | '))`));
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
    // Fills a library dialog the way a user would and saves it.
    const save = (prefix, values) => js(`(() => {
      for (const [field, value] of Object.entries(${JSON.stringify(values)})) {
        const control = $('${prefix}-' + field);
        if (control.type === 'checkbox') control.checked = value;
        else { control.value = value; if (control.value !== value) throw new Error('Cannot set ' + field); }
      }
      $('${prefix}-form').requestSubmit();
      return $('${prefix}-status').textContent || [...$('${prefix}-form').elements].find(control => control.validationMessage)?.validationMessage;
    })()`);
    const output = `(session => Array.from({ length: session.term.buffer.active.length }, (_, i) => session.term.buffer.active.getLine(i).translateToString(true)).join('\\n'))`;

    async function commandsAndProjects() {
      const work = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm project '));
      const shop = path.join(work, 'shop');
      await fs.mkdir(shop);

      // Commands run as typed, keep their quotes, and report their own result.
      await js('openCommands()');
      assert.match(await save('saved-command', { name: 'Empty', text: '' }), /one-line/);
      for (const [name, profile, text, expected, state] of [
        ['Quotes', 'powershell', `Write-Output "a b" | ForEach-Object { "$($_) & ü" }`, 'a b & ü', 'Finished'],
        ['Batch', 'cmd', 'echo "a b" & echo %OS%| findstr NT & echo 1$2', 'Windows_NT', 'Finished'],
        ['Fails', 'powershell', `node -e "console.log('bye'); process.exit(7)"`, 'ended with exit code 7', 'Failed'],
        ['Batch fails', 'cmd', 'exit /b 3', 'ended with exit code 3', 'Failed'],
      ]) {
        await js(`$('saved-command-list').value = ''; $('saved-command-list').onchange()`);
        assert.equal(await save('saved-command', { name, profile, text, folder: shop }), 'Saved.');
        await js(`$('saved-command-dialog').close(); addTab(); launchCommand(savedCommands.at(-1))`);
        await until(`activeSession().name === '${name}' && activeSession().state === '${state}'`);
        await until(`${output}(activeSession()).includes(${JSON.stringify(expected)})`);
        assert.equal(await js('activeSession().directory'), shop);
        if (name === 'Fails') await shot('command-failed');
        await js('openCommands()');
      }
      await js('$("saved-command-dialog").close()');
      assert.equal(await js('active.current.querySelector(".pane-restart").textContent'), 'Run');
      await js('activeSession().term.clear()');
      await key('R');
      await until(`activeSession().state === 'Failed' && ${output}(activeSession()).includes('exit code 3')`);

      // Ctrl+C reaches the command, and the block offers to run it again.
      await js('openCommands()');
      await save('saved-command', { name: 'Dev server', profile: 'powershell', text: `node -e "console.log('listening'); setInterval(() => {}, 1000)"`, folder: '', icon: 'monitor', autorun: false });
      await shot('command-dialog');
      await js(`$('saved-command-dialog').close(); addTab({ directory: ${JSON.stringify(shop)} }); void 0`);
      await until('activeSession()?.state === "running"');
      await js(`document.querySelector('[data-widget-type="command:' + savedCommands.at(-1).id + '"]').click()`);
      await until(`activeSession().name === 'Dev server' && ${output}(activeSession()).includes('listening')`);
      assert.equal(await js('activeSession().directory'), shop, 'A blank folder follows the terminal');
      await key('R');
      assert.equal(await js('[activeSession().state, $("status").textContent].join()'), 'running,This block is already running.');
      await js('$("status").hidden = true');
      for (const theme of ['light', 'midnight', 'dark']) {
        await js(`settings.theme = '${theme}'; applySettings()`);
        await shot('command-running-' + theme);
      }
      await js('activeSession().term.input("\\x03")');
      await until('activeSession().state === "Stopped"');

      // Pinned commands share the widget bar's order and visibility, and deleting one cleans up.
      const bar = 'widgetBarTypes().filter(type => type.startsWith("command:")).map(type => savedCommands.find(entry => type.endsWith(entry.id)).name)';
      assert.deepEqual(await js(bar), ['Quotes', 'Batch', 'Fails', 'Batch fails', 'Dev server']);
      await js('moveWidgetType("command:" + savedCommands[4].id, "command:" + savedCommands[0].id); hideWidgetType("command:" + savedCommands[1].id, true)');
      assert.deepEqual(await js(bar), ['Dev server', 'Quotes', 'Fails', 'Batch fails']);
      await js('openCommands(savedCommands[1]); $("saved-command-delete").click()');
      await until('savedCommands.length === 4');
      await js('$("saved-command-dialog").close()');
      assert.deepEqual(await js('[savedCommands.length, settings.widgetHidden.length, $("status").hidden]'), [4, 0, true]);

      // A snippet is inserted without running. Running is a separate, explicit choice.
      await js('openSnippets()');
      assert.match(await save('snippet', { name: 'Bad', text: '' }), /Enter text/);
      assert.equal(await save('snippet', { name: 'Sum', text: 'echo SNIP_%OS%' }), 'Saved.');
      await js('$("snippet-list").value = ""; $("snippet-list").onchange()');
      assert.equal(await save('snippet', { name: 'Lines', text: 'echo one\necho two' }), 'Saved.');
      await shot('snippet-dialog');
      await js('$("snippet-dialog").close(); addTab({ profile: "cmd" }); void 0');
      await until('activeSession()?.state === "running" && activeSession().profile === "cmd"');
      await wait(300);
      await key('S');
      assert.equal(await js('$("palette").open && !$("command-hint").hidden && $("command-list").childElementCount'), 3);
      await shot('snippet-picker');
      await win.webContents.insertText('snip_');
      await wait(60);
      assert.equal(await js('$("command-list").childElementCount'), 2, 'Search covers the snippet text');
      await key('Enter', []);
      await until(`${output}(activeSession()).includes('SNIP_%OS%')`);
      await wait(300);
      assert.equal(await js(`${output}(activeSession()).includes('SNIP_Windows_NT')`), false);
      assert.equal(await js('activeSession().term.element.contains(document.activeElement)'), true);
      await js('activeSession().term.input("\\x1b")');
      await key('S');
      await key('Enter', ['control']);
      await until(`${output}(activeSession()).includes('SNIP_Windows_NT')`);
      await js('useSnippet(snippets[1], false)');
      assert.match(await js('$("status").textContent'), /run each line/);
      await wait(200);
      assert.equal(await js(`${output}(activeSession()).includes('echo one')`), false);
      await js('useSnippet(snippets[1], true)');
      await until(`/^two$/m.test(${output}(activeSession()))`);
      await js('launchWidget("explorer"); useSnippet(snippets[0], true)');
      assert.match(await js('$("status").textContent'), /Focus a running terminal/);
      await js('$("status").hidden = true');

      // A project opens its own workspace in its folder. A second click adds to it.
      await js('openProjects()');
      assert.match(await save('project', { folder: 'shop', name: 'Shop' }), /full folder path/);
      await js(`$('project-name').value = ''; $('project-folder').value = ${JSON.stringify('"' + shop + '"')}; $('project-folder').onchange()`);
      assert.equal(await js('$("project-name").value'), 'shop');
      assert.equal(await save('project', { name: 'Shop', color: 'teal' }), 'Saved.');
      for (const theme of ['light', 'midnight', 'dark']) {
        await js(`settings.theme = '${theme}'; applySettings()`);
        await shot('project-dialog-' + theme);
      }
      await js('$("project-dialog").close()');
      const before = await js('spaces.length');
      await key('G');
      for (const theme of ['light', 'midnight', 'dark']) {
        await js(`settings.theme = '${theme}'; applySettings()`);
        await shot('project-menu-' + theme);
      }
      await js('$("project-menu").querySelector(".sidebar-row").click()');
      await until(`space.name === 'Shop' && activeSession()?.state === 'running' && activeSession().directory === ${JSON.stringify(shop)}`);
      assert.deepEqual(await js(`[spaces.length, tabs.length, space.color]`), [before + 1, 1, 'teal']);
      await js('enterSpace(spaces[0]); openProject(projects[0])');
      await until('active.page.querySelectorAll(".pane").length === 2 && activeSession()?.state === "running"');
      assert.deepEqual(await js(`[spaces.length, space.name, tabs.length, activeSession().directory]`), [before + 1, 'Shop', 1, shop]);
      await js('openProject(projects[0], "explorer")');
      assert.equal(await js('workspaceWidgets.get(active.current).record.config.directory'), shop);
      await js('openProject(projects[0], "switch"); addTab(); void 0');
      await until('activeSession()?.state === "running"');
      assert.equal(await js('activeSession().directory'), shop, 'New shells in a project start in its folder');

      // Linked items appear in their project only, and a linked command uses the project folder.
      await js('openCommands(savedCommands.find(entry => entry.name === "Quotes"))');
      await save('saved-command', { folder: '', project: await js('projects[0].id') });
      await js('$("saved-command-dialog").close(); openSnippets(snippets[1])');
      await save('snippet', { project: await js('projects[0].id') });
      await js('$("snippet-dialog").close()');
      assert.deepEqual(await js('[linkedEntries(snippets).map(entry => entry.name), widgetBarTypes().includes("command:" + savedCommands[0].id)]'), [['Lines', 'Sum'], true]);
      await js('projectOptions(projects[0], 500, 120)');
      assert.match(await js('$("project-options").textContent'), /Switch to Workspace.*Open Terminal.*Open File Explorer.*Run Quotes.*Edit Project/);
      await shot('project-options');
      await js('[...$("project-options").querySelectorAll("button")].find(node => node.textContent === "Run Quotes").click()');
      await until('activeSession().name === "Quotes" && activeSession().state === "Finished"');
      assert.equal(await js('activeSession().directory'), shop);
      await js('enterSpace(spaces[0])');
      assert.deepEqual(await js('[linkedEntries(snippets).map(entry => entry.name), widgetBarTypes().includes("command:" + savedCommands[0].id), document.querySelectorAll("[data-widget-type^=command\\\\:]").length]'), [['Sum'], false, 3]);

      // After a reload, only a command the library allows may start by itself.
      await js('saveNamed(savedCommands, "commandBlocks", { ...savedCommands.find(entry => entry.name === "Dev server"), autorun: true })');
      await js(`openProject(projects[0], 'switch'); addTab(); launchCommand(savedCommands.find(entry => entry.name === 'Batch fails')); launchCommand(savedCommands.find(entry => entry.name === 'Dev server')); launchCommand(savedCommands.find(entry => entry.name === 'Fails'))`);
      await until('[...active.page.querySelectorAll(".pane")].every(pane => ["running", "Failed"].includes(terminals.get(pane.dataset.id).state))');
      await js('openCommands(savedCommands.find(entry => entry.name === "Fails")); $("saved-command-delete").click(); $("saved-command-dialog").close()');
      await reload();
      await until('[...terminals.values()].some(session => session.name === "Dev server" && session.state === "running")');
      assert.deepEqual(await js('Object.fromEntries([...terminals.values()].filter(session => session.name).map(session => [session.name, session.state]))'),
        { 'Batch fails': 'Ready', 'Dev server': 'running', Fails: 'Ready' });
      assert.deepEqual(await js('[space.name, currentProject()?.name, projects.length, snippets.length, savedCommands.length]'), ['Shop', 'Shop', 1, 2, 3]);
      await js('focusPane(active, [...active.page.querySelectorAll(".pane")].find(pane => terminals.get(pane.dataset.id).name === "Fails"))');
      await shot('command-waiting');
      win.setSize(760, 530);
      await shot('command-compact');
      win.setSize(1280, 800);
      await key('R');
      await until('activeSession().state === "Failed"');

      // Opening a project restored from the last session does not add to it.
      await js('enterSpace(spaces[0])');
      await reload();
      const panes = await js('spaces.find(item => item.project).pending.layout.length');
      await js('openProject(projects[0])');
      assert.deepEqual(await js('[space.name, tabs.length]'), ['Shop', panes]);

      // Deleting a project keeps its workspace and unlinks its items.
      await js('openProjects(projects[0]); $("project-delete").click()');
      await until('projects.length === 0');
      await js('$("project-dialog").close()');
      assert.deepEqual(await js('[space.name, projects.length, snippets.filter(entry => entry.project).length, savedCommands.filter(entry => entry.project).length, JSON.parse(localStorage.snippets).length]'), ['Shop', 0, 0, 0, 2]);
    }

    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running"');
        assert.equal(await js('document.querySelectorAll("#sidebar, .activity").length'), 0);
        assert.equal(await js('$("status-bar").hidden'), true);
        assert.deepEqual(await js('[...document.querySelectorAll("[data-widget-type]")].map(node => node.dataset.widgetType)'),
          ['terminal', 'explorer', 'preview', 'monitor', 'processes', 'command', 'claude', 'git', 'docker', 'ssh', 'serial', 'network', 'github', 'jira', 'projects']);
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

        // Moving a divider resizes only the blocks that touch it, also through a split in the other direction.
        const held = await js(`(() => {
          const leaf = () => { const pane = document.createElement('div'); pane.className = 'pane'; return pane; };
          const join = (orientation, first, second) => { const split = makeSplit(orientation); split.prepend(first); split.append(second); return split; };
          const [a, b, c, d, e] = Array.from({ length: 5 }, leaf);
          const root = join('horizontal', join('vertical', join('horizontal', a, b), c), join('horizontal', d, e));
          Object.assign(root.style, { position: 'fixed', left: 0, top: 0, width: '1200px', height: '600px' });
          document.body.append(root);
          const widths = () => [a, b, c, d, e].map(pane => pane.getBoundingClientRect().width);
          const before = widths();
          root.children[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
          const change = widths().map((width, index) => Math.round(width - before[index]));
          root.remove();
          return change;
        })()`);
        assert.deepEqual(held, [0, 60, 60, -60, 0]);

        // A real drag beside a stacked column narrows the explorer, and the column's own divider moves only its blocks.
        await js(`addTab(); splitActive('vertical'); window.stacked = active.page.firstElementChild;
          window.outer = makeSplit('horizontal'); stacked.replaceWith(outer); outer.prepend(stacked);
          restoreLayout(active, widgetRecord('explorer', { path: ${JSON.stringify(process.cwd())} }, executionContext('local')), pane => outer.append(pane)); void 0`);
        await wait(800);
        const drag = async (name, dx, dy) => {
          const { x, y } = await js(`(() => { const box = ${name}.children[1].getBoundingClientRect(); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; })()`);
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseMove', x: x + dx, y: y + dy, button: 'left', modifiers: ['leftButtonDown'] });
          await wait(100);
          win.webContents.sendInputEvent({ type: 'mouseUp', x: x + dx, y: y + dy, button: 'left', clickCount: 1 });
          await wait(200);
          return js(`[Math.round(outer.lastElementChild.offsetWidth), Math.round(stacked.firstElementChild.offsetHeight)]`);
        };
        const [explorer, top] = await js('[outer.lastElementChild.offsetWidth, stacked.firstElementChild.offsetHeight]');
        const narrowed = await drag('outer', 400, 0);
        assert.ok(Math.abs(explorer - 400 - narrowed[0]) <= 4 && Math.abs(narrowed[1] - top) <= 1, JSON.stringify([explorer, top, narrowed]));
        const lowered = await drag('stacked', 0, 120);
        assert.ok(lowered[0] === narrowed[0] && Math.abs(lowered[1] - top - 120) <= 4, JSON.stringify([narrowed, lowered]));
        await shot('shell-resize');
        await js('closeTab(active)');
        await wait(300);

        // In a 2 x 2 grid a drag moves only the piece of the line beside the pointer; Shift moves the whole line.
        await js(`addTab(); splitActive('vertical'); window.gridTab = active; window.grid = [...active.page.querySelectorAll('.pane')];
          focusPane(active, grid[0]); splitActive('horizontal'); grid.push(active.current);
          focusPane(active, grid[1]); splitActive('horizontal'); grid.push(active.current);
          window.gridSessions = grid.map(pane => terminals.get(pane.dataset.id)); void 0`);
        await until('gridSessions.every(session => session.state === "running")');
        await until(`!document.getAnimations().some(animation => animation.id === 'morph')`);
        // grid: top left, bottom left, top right, bottom right.
        const heights = () => js('grid.map(pane => pane.offsetHeight)');
        const line = pane => js(`(() => { const box = grid[${pane}].getBoundingClientRect(), gap = active.page.querySelector('.vertical > .divider').offsetHeight;
          return { x: Math.round(box.x + box.width / 2), y: Math.round(box.bottom + gap / 2) }; })()`);
        const mouse = (type, point, modifiers = []) => win.webContents.sendInputEvent({ type, ...point, button: 'left', clickCount: type === 'mouseMove' ? 0 : 1, modifiers });
        const mark = () => js(`(() => { const box = document.querySelector('.divider:is(:hover, [data-drag]) > .divider-mark')?.getBoundingClientRect(); return box && [Math.round(box.x), Math.round(box.width)]; })()`);
        const pull = async (pane, dy, modifiers = [], name) => {
          const from = await line(pane);
          mouse('mouseMove', from, modifiers);
          await wait(200);
          const hovered = await mark();
          if (name) await shot(name + '-hover');
          mouse('mouseDown', from, modifiers);
          mouse('mouseMove', { x: from.x, y: from.y + Math.sign(dy) * 4 }, [...modifiers, 'leftButtonDown']);
          mouse('mouseMove', { x: from.x, y: from.y + dy }, [...modifiers, 'leftButtonDown']);
          await wait(250);
          if (name) await shot(name + '-drag');
          mouse('mouseUp', { x: from.x, y: from.y + dy }, modifiers);
          await wait(200);
          return hovered;
        };
        const near = (actual, expected) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 2), JSON.stringify([actual, expected]));
        const even = await heights();
        const [leftBox, pageWidth] = await js('(() => { const box = grid[0].getBoundingClientRect(); return [[Math.round(box.x), Math.round(box.width)], active.page.firstElementChild.offsetWidth]; })()');
        near(await pull(0, 90, [], 'split-piece-dark'), leftBox);
        near(await heights(), [even[0] + 90, even[1] - 90, even[2], even[3]]);
        assert.equal(await js('grid.every((pane, index) => active.page.contains(pane) && terminals.get(pane.dataset.id) === gridSessions[index] && gridSessions[index].state === "running")'), true);
        // Near its neighbour the edge snaps level again, and Shift then moves both.
        await pull(0, -86);
        near(await heights(), even);
        const wide = await pull(2, -60, ['shift'], 'split-line-dark');
        assert.ok(Math.abs(wide[1] - pageWidth) <= 2, JSON.stringify([wide, pageWidth]));
        near(await heights(), [even[0] - 60, even[1] + 60, even[2] - 60, even[3] + 60]);
        // A click changes nothing, and the arrow keys move the piece beside the active block.
        const layout = () => js('JSON.stringify(captureLayout(active.page.firstElementChild))');
        const still = await layout();
        const spot = await line(0);
        mouse('mouseDown', spot);
        mouse('mouseUp', spot);
        assert.equal(await layout(), still);
        await js(`focusPane(active, grid[1]); active.page.querySelector('.vertical > .divider').focus(); void 0`);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
        await wait(150);
        const stepped = await heights();
        assert.ok(stepped[0] > even[0] - 50 && Math.abs(stepped[2] - even[2] + 60) <= 2 && await js('document.activeElement.matches(".divider")'), JSON.stringify([even, stepped]));
        for (const theme of ['light', 'midnight']) {
          await js(`settings.theme = '${theme}'; applySettings()`);
          await pull(0, 30, [], 'split-piece-' + theme);
        }
        await js('settings.theme = "dark"; applySettings()');
        const kept = JSON.parse(await layout());
        assert.deepEqual(await js(`normalizeWorkspace({ version: workspaceVersion, layout: [{ root: ${JSON.stringify(kept)} }] })[0].root.orientation`), kept.orientation);
        await js('closeTab(active)');
        await wait(300);

        // Magnify must not resize the shells behind it, whichever side of a split it came from. Boxes are read
        // once the layout morph has finished gliding the block.
        const settled = () => until(`!document.getAnimations().some(animation => animation.id === 'morph')`);
        for (const index of [0, 1, 2]) {
          const read = () => js(`[...active.page.querySelectorAll('.pane')].map(pane => {
            const box = pane.getBoundingClientRect(), term = terminals.get(pane.dataset.id)?.term;
            return [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height), term?.cols, term?.rows].join();
          })`);
          const before = await read();
          await js(`focusPane(active, active.page.querySelectorAll('.pane')[${index}])`);
          await key('M');
          await wait(250);
          await settled();
          assert.equal(await js('active.current.matches(".magnified")'), true);
          const during = await read();
          before.forEach((value, position) => { if (position !== index) assert.equal(during[position], value, 'Block ' + position + ' moved behind block ' + index); });
          if (index === 0) await shot('shell-magnified');
          await key('M');
          await wait(250);
          await settled();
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
          first.querySelector('.pane-bar').dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer }));
          const zones = [0.1, 0.5, 0.9].map(x => { second.dispatchEvent(event('dragover', x)); return second.dataset.drop; });
          second.dispatchEvent(event('drop', 0.5));
          first.querySelector('.pane-bar').dispatchEvent(new DragEvent('dragend', { dataTransfer: transfer }));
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
        assert.deepEqual(await js('widgetBarTypes()'), ['monitor', 'terminal', 'explorer', 'processes', 'command', 'claude', 'git', 'docker', 'ssh', 'serial', 'network', 'github', 'jira', 'projects']);
        // Settings → Widget bar shows the same order, lists the removed item under Available, and adds it back at the end.
        await js('openSettings("widgetbar")');
        assert.deepEqual(await js('[[...$("widget-bar-shown").children].map(row => row.dataset.widgetRow).slice(0, 3), [...$("widget-bar-hidden").children].map(row => row.dataset.widgetRow)]'),
          [['monitor', 'terminal', 'explorer'], ['preview']]);
        await js('$("widget-bar-hidden").querySelector("[data-row-action=toggle]").click()');
        assert.deepEqual(await js('[widgetBarTypes().at(-1), $("widget-bar-hidden").textContent]'), ['preview', 'Everything is in the bar.']);
        await js('$("preferences").close(); moveWidgetType("preview", "monitor")');

        // Switching workspaces keeps shells alive and parks their tabs.
        await js('setTabBackground(active, "tide"); window.keptSession = activeSession(); window.keptSpace = space; newSpace()');
        await until('activeSession()?.state === "running" && activeSession() !== keptSession');
        assert.deepEqual(await js('[spaces.length, tabs.length, terminals.size, keptSession.state]'), [2, 1, 3, 'running']);
        assert.equal(await js('keptSpace.tabs.every(tab => tab.page.hidden && tab.label.parentElement.hidden)'), true);
        // Workspaces reorder (drag, Alt+Arrow and the menu share moveSpace), and the session keeps the order.
        await js('window.secondSpace = space; moveSpace(keptSpace, 1); saveSession()');
        assert.deepEqual(await js('[spaces.indexOf(keptSpace), [...$("space-tabs").children].indexOf(keptSpace.tabNode)]'), [1, 1]);
        assert.equal(await js('!settings.restoreSession || JSON.parse(localStorage.getItem("session")).spaces[1].id === keptSpace.id'), true);
        await js('moveSpace(keptSpace, 0)');
        assert.deepEqual(await js('[spaces[0] === keptSpace, $("space-tabs").firstElementChild === keptSpace.tabNode]'), [true, true]);
        // Middle-click closes a tab or a workspace through its usual close path.
        assert.deepEqual(await js(`(() => {
          const closers = [closeTab, closeSpace], seen = [];
          closeTab = tab => seen.push(tab === active);
          closeSpace = item => seen.push(item === secondSpace);
          const click = node => node.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
          click(active.label);
          click(secondSpace.tabNode.querySelector('[role="tab"]'));
          [closeTab, closeSpace] = closers;
          return seen;
        })()`), [true, true]);
        await js('jov.input([...terminals].find(([, value]) => value === keptSession)[0], "echo PARK_$(40+2)\\r"); void 0');
        await until(`Array.from({ length: keptSession.term.buffer.active.length }, (_, i) => keptSession.term.buffer.active.getLine(i).translateToString(true)).includes('PARK_42')`);
        await js('$("space-switch").click()');
        assert.equal(await js('$("space-menu").matches(":popover-open") && $("space-menu").querySelectorAll("li").length'), 6);
        await shot('shell-workspaces');
        await js('$("space-menu").hidePopover(); space.name = "Second"');
        // Ctrl+Shift+O opens the overview on the current tab; a tab's card goes to its workspace and tab.
        await key('O');
        assert.deepEqual(await js('[$("overview").open, document.activeElement.getAttribute("aria-current"), $("overview").querySelectorAll(".overview-space").length >= 2]'), [true, 'true', true]);
        await js('[...$("overview").querySelectorAll(".overview-card")].find(card => card.getAttribute("aria-label").includes(", " + keptSpace.name + ","))?.click()');
        assert.deepEqual(await js('[$("overview").open, space === keptSpace]'), [false, true]);
        assert.deepEqual(await js('[activeSession() === keptSession, tabs.length, active.background]'), [true, 1, 'tide']);
        await shot('shell-background');

        // Background media: an image for every tab, a tab that hides it, and a tab with its own video.
        // The files are drawn here and placed where the native picker would copy them.
        const media = path.join(profile, 'backgrounds');
        await fs.mkdir(media, { recursive: true });
        const image = crypto.randomUUID() + '.png';
        const video = crypto.randomUUID() + '.webm';
        const drawn = await js(`(async () => {
          const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 800 });
          const context = canvas.getContext('2d');
          const paint = phase => {
            const sky = context.createLinearGradient(0, 0, 0, 800);
            sky.addColorStop(0, '#f2b38a'); sky.addColorStop(.55, '#9a6f9e'); sky.addColorStop(1, '#3b3f6b');
            context.fillStyle = sky; context.fillRect(0, 0, 1280, 800);
            context.fillStyle = '#ffe3b0'; context.beginPath(); context.arc(880 + phase * 40, 300, 90, 0, 7); context.fill();
            for (const [y, color] of [[520, '#5b4f80'], [600, '#3f3a66'], [690, '#2a2a4a']]) {
              context.fillStyle = color; context.beginPath(); context.moveTo(0, 800);
              for (let x = 0; x <= 1280; x += 40) context.lineTo(x, y + Math.sin(x / 140 + y + phase) * 38);
              context.lineTo(1280, 800); context.fill();
            }
          };
          paint(0);
          const png = canvas.toDataURL('image/png').split(',')[1];
          const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm' });
          const chunks = [];
          recorder.ondataavailable = event => chunks.push(event.data);
          const stopped = new Promise(resolve => { recorder.onstop = resolve; });
          recorder.start();
          for (let frame = 0; frame < 36; frame++) { paint(frame / 6); await new Promise(resolve => setTimeout(resolve, 33)); }
          recorder.stop();
          await stopped;
          const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
          let binary = '';
          for (const value of bytes) binary += String.fromCharCode(value);
          return [png, btoa(binary)];
        })()`);
        await fs.writeFile(path.join(media, image), Buffer.from(drawn[0], 'base64'));
        await fs.writeFile(path.join(media, video), Buffer.from(drawn[1], 'base64'));
        await js(`setBackground({ backgroundMedia: '${image}', backgroundName: 'Dusk.png' })`);
        assert.equal(await js(`document.documentElement.hasAttribute('data-backdrop') && $('backdrop').firstElementChild.style.backgroundImage.includes('${image}')`), true);
        assert.equal(await js(`(async () => { const probe = new Image(); probe.src = 'jov-media://media/${image}'; await probe.decode(); return probe.naturalWidth; })()`), 1280);
        // The image is sampled so block text keeps its contrast: Porcelain over this dusk scene raises the fill
        // above a 0% Block background; the dark theme's light text needs less of it.
        await until(`backdropSamples?.length === 144`);
        const before = await js(`[settings.theme, settings.backgroundOpacity]`);
        await js(`settings.theme = 'light'; settings.backgroundOpacity = 0; applySettings(); updateBackdrop()`);
        const raised = await js(`[parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pane-alpha')), $('background-opacity-note').hidden]`);
        assert.ok(raised[0] > 0 && raised[1] === false, 'Porcelain text over the image raises the block fill: ' + raised);
        await js(`settings.backgroundOpacity = 100; updateBackdrop()`);
        assert.equal(await js(`getComputedStyle(document.documentElement).getPropertyValue('--pane-alpha') === '100%' && $('background-opacity-note').hidden`), true);
        await js(`settings.theme = ${JSON.stringify(before[0])}; settings.backgroundOpacity = ${before[1]}; applySettings(); updateBackdrop()`);
        assert.equal(await js(`(async () => { const probe = new Image(); probe.src = 'jov-media://media/../filesystem-grants.json'; try { await probe.decode(); return 'loaded'; } catch { return 'refused'; } })()`), 'refused');
        assert.equal(await js('getComputedStyle(active.current).backgroundColor.startsWith("color(srgb") || getComputedStyle(active.current).backgroundColor.startsWith("rgba")'), true, 'Blocks are translucent over the image');
        await js('$("preferences").showModal(); document.querySelector("[data-settings=appearance]").click()');
        await shot('backdrop-settings');
        await js('$("preferences").close()');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').onchange()`);
          await shot('backdrop-' + theme);
        }
        await js(`$('theme').value = 'dark'; $('theme').onchange(); setBackground({ backgroundBlur: true })`);
        await shot('backdrop-blur');
        await js('setBackground({ backgroundBlur: false }); setTabMedia(active, "none")');
        assert.equal(await js(`document.documentElement.hasAttribute('data-backdrop')`), false, 'A tab can hide the default image');
        await js(`setTabMedia(active, '${video}')`);
        try {
          await until(`(v => v && v.readyState >= 2 && !v.paused && v.currentTime > 0)($('backdrop').querySelector('video'))`);
        } catch (error) {
          console.error('Video', await js(`(v => v && JSON.stringify({ ready: v.readyState, network: v.networkState, paused: v.paused, time: v.currentTime, error: v.error?.message || v.error?.code, src: v.currentSrc, visible: document.visibilityState }))($('backdrop').querySelector('video'))`));
          throw error;
        }
        assert.equal(await js('captureTabs(tabs, active).layout[0].media'), video);
        await shot('backdrop-video');
        await js('setTabMedia(active, undefined); setBackground({ backgroundMedia: "", backgroundName: "" })');
        assert.equal(await js(`!document.documentElement.hasAttribute('data-backdrop') && $('backdrop').childElementCount === 0`), true, 'Removing the image releases the media element');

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
        await js('closeSpace(); void 0');
        await until('spaces.length === 2 && space.name !== "Legacy"');
        const count = await js('spaces.length');
        await js('openSavedSpace({ id: "bad", name: "Bad", version: 99, layout: [{ root: {} }] })');
        assert.equal(await js('spaces.length'), count, 'An invalid layout must not create a workspace');

        // A corrupt session falls back to a fresh terminal and keeps the original for recovery.
        await js('sessionReady = false; localStorage.setItem("session", "{broken")');
        await reload();
        await until('activeSession()?.state === "running"');
        assert.deepEqual(await js('[spaces.length, localStorage.sessionBackup]'), [1, '{broken']);

        await commandsAndProjects();

        // Preferences from the previous layout keep user choices and adopt the new chrome once.
        await js(`sessionReady = false; localStorage.setItem('preferences', JSON.stringify({ theme: 'light', font: 17, showRail: false, showStatus: true, sidebar: 'files', paneHeaders: 'auto' }))`);
        await reload();
        assert.deepEqual(await js('[settings.theme, settings.font, settings.showRail, settings.showStatus, settings.layoutVersion]'), ['light', 17, true, false, 2]);
        assert.deepEqual(errors, []);
        console.log('PASS block layout, magnify, launcher, workspaces, session restore, commands, snippets, projects, and preference migration');
        win.close();
      } catch (error) {
        console.error(error, errors);
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
