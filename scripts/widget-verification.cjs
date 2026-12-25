const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
// main.js is loaded after the app is ready here, so the background media scheme is registered first.
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-widgets-'));
  const folder = path.join(root, 'files');
  await fs.mkdir(folder);
  const file = path.join(folder, 'example.txt');
  const big = path.join(folder, 'large');
  const log = path.join(folder, 'service.log');
  const binary = path.join(folder, 'sample.bin');
  const markdown = path.join(folder, 'sample.md');
  const imageFile = path.join(folder, 'sample.png');
  await fs.mkdir(big);
  for (let offset = 0; offset < 2500; offset += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, index) => fs.writeFile(
      path.join(big, 'entry-' + String(offset + index).padStart(4, '0') + '.txt'), '')));
  }
  const logFile = await fs.open(log, 'w');
  await logFile.write('head\n'.repeat(2048), 0, 'utf8');
  await logFile.write('\nfirst tail marker\n', 2 ** 31, 'utf8');
  await logFile.close();
  await fs.writeFile(binary, Buffer.from([0, 65, 255, 66]));
  await fs.writeFile(markdown, '# Markdown fixture\n\n**Strong text**\n\n<script>Untrusted HTML</script>');
  await fs.writeFile(imageFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=', 'base64'));
  await fs.writeFile(file, 'JovTerm widget verification');
  app.setPath('userData', path.join(root, 'profile'));
  dialog.showOpenDialog = async (_, options) => ({
    canceled: false, filePaths: [options.properties.includes('openDirectory') ? folder : file],
  });
  dialog.showMessageBox = async () => ({ response: 1 });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const messages = [];
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel, ...args) => { messages.push(channel); return send(channel, ...args); };
    const js = source => win.webContents.executeJavaScript(source);
    async function until(expression) {
      for (let i = 0; i < 120; i++) {
        if (await js(expression)) return;
        await wait(50);
      }
      assert.fail(expression + " | " + await js("active?.current?.textContent?.slice(0, 900)"));
    }
    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running"');
        await js(`(() => {
          window.firstTerm = activeSession();
          splitActive('horizontal');
          window.secondTerm = activeSession();
          window.originalPanes = [...active.page.querySelectorAll('.pane')];
          const transfer = new DataTransfer();
          originalPanes[1].querySelector('.pane-bar').dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer }));
          const bounds = originalPanes[0].getBoundingClientRect();
          originalPanes[0].dispatchEvent(new DragEvent('drop', {
            dataTransfer: transfer, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2,
          }));
          originalPanes[1].querySelector('.pane-bar').dispatchEvent(new DragEvent('dragend', { dataTransfer: transfer }));
        })()`);
        assert.equal(await js('active.page.querySelector(".pane") === originalPanes[1] && activeSession() === secondTerm'), true);
        await js(`(() => {
          const divider = active.page.querySelector('.divider');
          divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
          originalPanes[1].querySelector('.pane-title').click();
          document.querySelector('#widget-menu button').click();
        })()`);
        assert.equal(await js("originalPanes[0].inert && originalPanes[1].matches('.magnified') && active.maximized === originalPanes[1]"), true);
        await js('setMaximized(active); openPalette(); $("command-query").value="add widget file explorer"; renderCommands(); $("command-list").querySelector("button").click()');
        const action = (pane, label) => js(`[...${pane}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)} || button.getAttribute('aria-label') === ${JSON.stringify(label)})?.click()`);
        await action('active.current', 'Browse…');
        await until('active.current.textContent.includes("example.txt")');
        await fs.writeFile(path.join(folder, '.second.txt'), 'watch test');
        await until('active.current.textContent.includes(".second.txt")');
        await js(`active.current.querySelector('[aria-label="Show hidden files"]').click()`);
        assert.equal(await js('active.current.textContent.includes(".second.txt")'), false);
        await js('window.fileExplorerPane = active.current');
        const started = performance.now();
        await js(`(() => {
          const input = fileExplorerPane.querySelector('[aria-label="Folder path"]');
          input.value = ${JSON.stringify(big)};
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        })()`);
        await until('fileExplorerPane.textContent.includes("2,500 items")');
        const directoryMs = performance.now() - started;
        const rowCount = await js('fileExplorerPane.querySelectorAll(".file-row").length');
        assert.ok(rowCount < 60);
        await js(`fileExplorerPane.querySelector('.file-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }))`);
        await until('fileExplorerPane.textContent.includes("entry-2499.txt")');
        // Scrolled to the end, the row highlight still sits exactly on the row under the pointer.
        const highlight = await js(`(() => {
          const view = fileExplorerPane.querySelector('.file-scroll');
          const canvas = view.querySelector('.file-canvas');
          const row = [...canvas.children].find(node => node.textContent.includes('entry-2495.txt'));
          view.dispatchEvent(new PointerEvent('pointermove', { clientY: row.getBoundingClientRect().top + 12 }));
          const shown = [canvas.style.getPropertyValue('--glide-y') === row.style.top, canvas.style.getPropertyValue('--glide-h')];
          view.dispatchEvent(new PointerEvent('pointerleave'));
          return [...shown, canvas.style.getPropertyValue('--glide-h')];
        })()`);
        assert.deepEqual(highlight, [true, '24px', '0px']);
        await js(`fileExplorerPane.querySelector('.file-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))`);
        await until('fileExplorerPane.textContent.includes("example.txt")');

        // Real mouse input: a double-click must survive the selection repaint, and Back must return.
        const rowPoint = name => js(`(() => {
          const row = [...fileExplorerPane.querySelectorAll('.file-row')].find(row => row.querySelector('.file-label').textContent === ${JSON.stringify(name)});
          const box = row.getBoundingClientRect();
          return { x: Math.round(box.x + 60), y: Math.round(box.y + 12) };
        })()`);
        const doubleClick = async point => {
          for (const clickCount of [1, 2]) {
            win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount, ...point });
            win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount, ...point });
          }
        };
        await doubleClick(await rowPoint('large'));
        await until('fileExplorerPane.textContent.includes("2,500 items")');
        assert.equal(await js('fileExplorerPane.querySelector(".file-label").textContent'), '..');
        await doubleClick(await rowPoint('..'));
        await until('fileExplorerPane.textContent.includes("example.txt")');
        await js(`fileExplorerPane.querySelector('[aria-label="Back"]').click()`);
        await until('fileExplorerPane.textContent.includes("2,500 items")');
        const offsets = await js(`['modified', 'type'].map(key => Math.abs(fileExplorerPane.querySelector('[data-column=' + key + ']').getBoundingClientRect().x - fileExplorerPane.querySelector('.file-row .file-' + key).getBoundingClientRect().x))`);
        assert.ok(offsets.every(offset => offset < 1.5), 'Column headers align with scrolling rows: ' + offsets);
        await js(`fileExplorerPane.querySelector('[aria-label="Back"]').click()`);
        await until('fileExplorerPane.textContent.includes("example.txt")');
        const names = () => js('[...fileExplorerPane.querySelectorAll(".file-label")].map(node => node.textContent)');
        assert.deepEqual((await names()).slice(0, 3), ['..', 'example.txt', 'large']);
        await js(`fileExplorerPane.querySelector('[data-column="size"]').click(); fileExplorerPane.querySelector('[data-column="size"]').click()`);
        assert.deepEqual((await names()).slice(0, 2), ['..', 'service.log']);
        await js(`fileExplorerPane.querySelector('[data-column="name"]').click()`);
        assert.match(await js(`fileExplorerPane.querySelector('[aria-label="example.txt"]').innerText`), /-rw-rw-rw-[^]*27b[^]*text\/plain/);
        await js(`fileExplorerPane.querySelector('.file-scroll').focus()`);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'b' });
        win.webContents.sendInputEvent({ type: 'char', keyCode: 'b' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'b' });
        await until('fileExplorerPane.querySelector("[aria-label=\'Filter files\']").value === "b"');
        assert.deepEqual(await names(), ['..', 'sample.bin']);
        // The filter is the shared search field; its clear button empties it and keeps the row open.
        assert.equal(await js('Boolean(fileExplorerPane.querySelector(".explorer-filter > .pane-search input[name=\'filter-files\']"))'), true);
        await fs.writeFile(path.join(__dirname, '..', 'screenshots', 'ui', 'explorer-filter.png'), (await win.capturePage()).toPNG());
        await js('fileExplorerPane.querySelector(".explorer-filter [aria-label=\'Clear Search\']").click()');
        assert.equal((await names()).length, 7);
        assert.equal(await js('fileExplorerPane.querySelector(".explorer-filter").hidden'), false);
        await js(`fileExplorerPane.querySelector('[aria-label="Filter files"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        assert.equal((await names()).length, 7);
        await js(`fileExplorerPane.querySelector('[aria-label="example.txt"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }))`);
        assert.match(await js('$("widget-menu").textContent'), /Open in File Viewer.*Open in New Block.*Open in Terminal.*Rename.*Recycle/);
        await js('$("widget-menu").hidePopover()');

        const results = await js(`Promise.allSettled([
          jov.fsCreate(${JSON.stringify(folder)}, "concurrent.txt", false),
          jov.fsCreate(${JSON.stringify(folder)}, "concurrent.txt", false),
          jov.fsCreate(${JSON.stringify(folder)}, "other.txt", false),
        ])`);
        assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled']);
        assert.equal(await js(`jov.fsList(${JSON.stringify(root)}).then(() => false, () => true)`), true);
        await js(`jov.fsRename(${JSON.stringify(path.join(folder, 'concurrent.txt'))}, "renamed.txt")`);
        await js(`jov.fsTransfer(${JSON.stringify(path.join(folder, 'renamed.txt'))}, ${JSON.stringify(big)}, false)`);
        await js(`jov.fsTransfer(${JSON.stringify(path.join(folder, 'other.txt'))}, ${JSON.stringify(big)}, true)`);
        assert.ok(await fs.stat(path.join(big, 'renamed.txt')));
        assert.ok(await fs.stat(path.join(big, 'other.txt')));
        await assert.rejects(fs.stat(path.join(folder, 'other.txt')));
        await until('fileExplorerPane.textContent.includes("example.txt")');
        await js(`[...fileExplorerPane.querySelectorAll('.file-row')].find(row => row.getAttribute('aria-label') === 'example.txt')
          .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await until('fileEditorFor(active.current)?.mounted && fileEditorFor(active.current).value() === "JovTerm widget verification"');
        assert.equal(await js('fileEditorFor(active.current).model.getLanguageId()'), 'plaintext');
        await js(`fileEditorFor(active.current).replaceText('JovTerm widget verification\\nEdited')`);
        assert.equal(await js('dirtyFilePanes.has(active.current)'), true);
        await js(`fileEditorFor(active.current).model.undo()`);
        assert.equal(await js('dirtyFilePanes.has(active.current)'), false, 'undoing back to the saved text is clean');
        await js(`fileEditorFor(active.current).model.redo()`);
        await action('active.current', 'Save');
        await until('active.current.querySelector(".widget-status").textContent.includes("Saved")');
        assert.ok((await fs.readFile(file, 'utf8')).includes('Edited'));
        await js(`active.current.querySelector('input[name="wrap-lines"]').click()`);
        await js(`(() => {
          openWorkspaces();
          $('workspace-name').value = 'Mixed layout';
          $('workspace-form').dispatchEvent(new Event('submit', { cancelable: true }));
          window.savedTab = active;
          window.snapshot = JSON.parse(localStorage.workspaces)[0];
        })()`);
        assert.equal(await js('snapshot.version'), 2);
        assert.equal(await js('JSON.stringify(snapshot).includes("JovTerm widget verification")'), false);
        await js(`(() => {
          for (const pane of [...active.page.querySelectorAll('.pane[data-terminal]')]) closePane(active, pane);
        })()`);
        await until('fileExplorerPane.textContent.includes("renamed.txt") && fileExplorerPane.textContent.includes("34b")');
        await js(`active.current.querySelector('input[name="wrap-lines"]').click()`);
        const repo = path.join(__dirname, '..');
        for (const [width, height, variant] of [[1350, 800, 'wide'], [820, 600, 'compact']]) {
          win.setSize(width, height);
          if (variant === 'compact') {
            await js(`(() => {
              const select = fileExplorerPane.querySelector('[aria-label="Explorer view"]');
              select.value = 'tree';
              select.dispatchEvent(new Event('change'));
            })()`);
            await js(`fileExplorerPane.querySelector('[aria-label="large"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
            await until('fileExplorerPane.textContent.includes("entry-0000.txt")');
          }
          for (const theme of ['dark', 'light', 'midnight']) {
            await js(`settings.theme = '${theme}'; applySettings()`);
            await wait(120);
            await fs.writeFile(path.join(repo, 'screenshots', 'wave', 'files-' + theme + '-' + variant + '.png'), (await win.capturePage()).toPNG());
          }
        }
        assert.equal(await js(`formatFileJson(${JSON.stringify('{"count":9007199254740993}')})`), '{\n  "count": 9007199254740993\n}\n');
        assert.ok((await js('formatFileXml("<root><item>value</item></root>")')).includes('\n  <item>value</item>'));
        await js(`(host => host.replaceText(host.value() + '\\nUnsaved local edit'))(fileEditorFor(active.current))`);
        await fs.appendFile(file, '\nExternal change');
        await until('active.current.querySelector(".widget-status").textContent.includes("Changed on disk")');
        assert.equal(await js('fileEditorFor(active.current).value().includes("Unsaved local edit")'), true);
        await action('active.current', 'Reload');
        await until('fileEditorFor(active.current).value().includes("External change")');
        // Quick Open: real keys, the file opens in the same block, and unsaved edits ask first.
        const press = async (keyCode, modifiers = []) => {
          for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers });
          await wait(60);
        };
        const mod = process.platform === 'darwin' ? 'meta' : 'control';
        const quick = '.quick-open:popover-open';
        await js('$("workspace-dialog").close(); window.quickPane = active.current; fileEditorFor(quickPane).focus()');
        await press('P', [mod]);
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 100`);
        assert.equal(await js(`document.querySelector('${quick} .quick-open-row .quick-open-name').textContent`), '.second.txt', 'nearest files first');
        await press('Escape');
        assert.equal(await js(`!document.querySelector('.quick-open') && fileEditorFor(quickPane).hasFocus()`), true, 'Escape goes back to the text');
        await press('P', [mod]);
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 100`);
        await win.webContents.insertText('sample');
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 3`);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`settings.theme = '${theme}'; applySettings()`);
          await wait(150);
          await fs.writeFile(path.join(repo, 'screenshots', 'ui', 'quick-open-' + theme + '.png'), (await win.capturePage()).toPNG());
        }
        assert.equal(await js(`(() => {
          const name = quickPane.querySelector('.pane-title span').getBoundingClientRect();
          const first = [...quickPane.querySelectorAll('.pane-actions button')].find(node => node.offsetWidth);
          return name.right <= first.getBoundingClientRect().left;
        })()`), true, 'header tools stay clear of the file name');
        // The chosen file opens as a file tab after this one; the unsaved edits stay and nothing is asked.
        const ask = dialog.showMessageBox;
        let asked = 0;
        const answer = response => { dialog.showMessageBox = async () => { asked++; return { response }; }; };
        const tabNames = pane => js(`[...${pane}.querySelectorAll('.file-tab-name')].map(node => node.textContent)`);
        const chosen = pane => js(`${pane}.querySelector('.file-tab [aria-selected="true"] .file-tab-name')?.textContent`);
        const tabPoint = name => js(`(() => {
          const box = [...quickPane.querySelectorAll('.file-tab')].find(node => node.querySelector('.file-tab-name').textContent === ${JSON.stringify(name)}).getBoundingClientRect();
          return { x: Math.round(box.x + 30), y: Math.round(box.y + box.height / 2) };
        })()`);
        const middleClick = async name => {
          const point = await tabPoint(name);
          win.webContents.sendInputEvent({ type: 'mouseDown', button: 'middle', clickCount: 1, ...point });
          win.webContents.sendInputEvent({ type: 'mouseUp', button: 'middle', clickCount: 1, ...point });
          await wait(200);
        };
        answer(0);
        assert.deepEqual(await tabNames('quickPane'), [], 'no strip for one file');
        // The first Escape can clear the search text; the popup closes at the latest with the second.
        await press('Escape');
        if (await js('Boolean(document.querySelector(".quick-open"))')) await press('Escape');
        await until('!document.querySelector(".quick-open")');
        await js(`(host => host.replaceText(host.value() + '\\nUnsaved'))(fileEditorFor(quickPane))`);
        await press('P', [mod]);
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 100`);
        await win.webContents.insertText('sample.md');
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 1`);
        await press('Return');
        await until('fileEditorFor(quickPane).value().includes("Markdown fixture")');
        assert.equal(asked, 0);
        assert.equal(await js('active.current === quickPane && fileEditorFor(quickPane).hasFocus() && dirtyFilePanes.has(quickPane)'), true);
        assert.deepEqual(await tabNames('quickPane'), ['example.txt', 'sample.md']);
        assert.equal(await chosen('quickPane'), 'sample.md');
        assert.equal(await js('quickPane.querySelectorAll(".file-tab[data-dirty]").length'), 1);
        for (const [width, height, variant] of [[1350, 800, ''], [820, 600, '-compact']]) {
          win.setSize(width, height);
          for (const theme of ['dark', 'light', 'midnight']) {
            await js(`settings.theme = '${theme}'; applySettings()`);
            await wait(150);
            await fs.writeFile(path.join(repo, 'screenshots', 'ui', 'file-tabs-' + theme + variant + '.png'), (await win.capturePage()).toPNG());
          }
        }
        // Real keys step through the files; edits, undo history and the scroll position stay with each file.
        await press('PageUp', ['control']);
        assert.equal(await chosen('quickPane'), 'example.txt');
        assert.equal(await js('fileEditorFor(quickPane).value().endsWith("Unsaved") && fileEditorFor(quickPane).hasFocus()'), true);
        await js('fileEditorFor(quickPane).model.undo()');
        assert.equal(await js('dirtyFilePanes.has(quickPane)'), false, 'undo survives the switch');
        await js('fileEditorFor(quickPane).model.redo()');
        assert.equal(await js('dirtyFilePanes.has(quickPane)'), true);
        // A save that ends after another file was selected lands in the file it was for.
        await js(`(() => {
          quickPane.querySelector('[aria-label="Save"]').click();
          quickPane.querySelectorAll('.file-tab [role="tab"]')[1].click();
        })()`);
        await until('!dirtyFilePanes.has(quickPane)');
        assert.ok((await fs.readFile(file, 'utf8')).endsWith('Unsaved'));
        assert.ok(!(await fs.readFile(markdown, 'utf8')).includes('Unsaved'));
        assert.equal(await chosen('quickPane'), 'sample.md');
        assert.ok(await js('fileEditorFor(quickPane).value().includes("Markdown fixture")'));
        // A change on disk to a file in the background shows when it is selected.
        await fs.appendFile(file, '\nWhile in the background');
        await press('PageUp', ['control']);
        await until('fileEditorFor(quickPane).value().includes("While in the background")');
        // Middle-click on an unsaved file selects it and asks: Cancel keeps it, Discard closes it.
        await js(`(host => host.replaceText(host.value() + '\\nDropped'))(fileEditorFor(quickPane))`);
        await press('PageDown', ['control']);
        await middleClick('example.txt');
        assert.equal(asked, 1);
        assert.equal(await chosen('quickPane'), 'example.txt');
        assert.equal(await js('fileEditorFor(quickPane).value().includes("Dropped") && dirtyFilePanes.has(quickPane)'), true, 'Cancel keeps the edits');
        answer(1);
        await middleClick('example.txt');
        assert.equal(asked, 2);
        assert.equal(await js('dirtyFilePanes.has(quickPane) || quickPane.querySelector(".file-tabs").hidden === false'), false);
        await until('fileEditorFor(quickPane).value().includes("Markdown fixture")');
        dialog.showMessageBox = ask;
        // Explorer opens into this viewer, and into a block of its own when asked.
        const viewers = `[...active.page.querySelectorAll('.viewer-block')]`;
        const viewerCount = await js(viewers + '.length');
        const fromExplorer = `[...fileExplorerPane.querySelectorAll('.file-row')].find(row => row.getAttribute('aria-label') === 'example.txt')`;
        await js(`fileExplorerPane.querySelector('[aria-label="Folder path"]').value = ${JSON.stringify(folder)};
          fileExplorerPane.querySelector('[aria-label="Folder path"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
        await until(fromExplorer);
        await js(fromExplorer + `.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await until('active.current === quickPane && fileEditorFor(quickPane).value().includes("While in the background")');
        assert.deepEqual(await tabNames('quickPane'), ['sample.md', 'example.txt']);
        await js(fromExplorer + `.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }))`);
        await action('$("widget-menu")', 'Open in New Block');
        await until(viewers + `.length === ${viewerCount + 1}`);
        assert.equal(await js('active.current !== quickPane'), true);
        await js('closePane(active, active.current); focusPane(active, quickPane)');
        // The saved layout has the paths and no text, and opens the same tabs again.
        await js('window.tabsLayout = JSON.parse(JSON.stringify(workspaceWidgets.get(quickPane).serialize()))');
        assert.deepEqual(await js('tabsLayout.config.files.map(entry => entry.name)'), ['sample.md', 'example.txt']);
        assert.equal(await js('/Markdown fixture|While in the background/.test(JSON.stringify(tabsLayout))'), false);
        await js(`window.tabsWorkspace = { version: 2, name: 'Tabs', layout: [{ root: tabsLayout }] }; openWorkspace(tabsWorkspace); void 0`);
        await until('active !== savedTab && fileEditorFor(active.current)?.mounted && fileEditorFor(active.current).value().includes("While in the background")');
        assert.deepEqual(await tabNames('active.current'), ['sample.md', 'example.txt']);
        // The strip's own keys: the arrows move with the focus staying there, Delete closes.
        await js('active.current.querySelector(\'.file-tab [aria-selected="true"]\').focus()');
        await press('Left');
        await until('fileEditorFor(active.current).value().includes("Markdown fixture")');
        assert.equal(await js('document.activeElement.getAttribute("role")'), 'tab');
        await press('Delete');
        await until('active.current.querySelector(".file-tabs").hidden');
        await until('fileEditorFor(active.current).value().includes("While in the background")');
        // Closing the last file leaves an empty block.
        await js('fileEditorFor(active.current).focus()');
        await press('W', [mod]);
        await until('active.current.textContent.includes("No file open")');
        await js('closeTab(active); activate(savedTab); focusPane(active, quickPane)');
        await until('fileEditorFor(quickPane)?.mounted');
        // The palette opens it too; a click outside closes it and hiding the tab ends it.
        await js('openPalette(); $("command-query").value = "quick open"; renderCommands(); $("command-list").querySelector("button").click()');
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 100`);
        await win.webContents.insertText('example');
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 1`);
        await js(`document.querySelector('${quick} .quick-open-row').click()`);
        await until('fileEditorFor(quickPane).value().includes("External change")');
        await press('P', [mod]);
        await until(`Boolean(document.querySelector('${quick}'))`);
        await js('addTab({profile:"cmd"}); void 0');
        await until('!document.querySelector(".quick-open")');
        await js('closeTab(active); activate(savedTab)');
        await until('fileEditorFor(quickPane).mounted');
        // A file opened with the picker grants no folder, so Quick Open asks for one and then searches it.
        const alone = path.join(root, 'alone');
        await fs.mkdir(alone);
        await fs.writeFile(path.join(alone, 'note.txt'), 'A lone note');
        await fs.writeFile(path.join(alone, 'neighbour.txt'), 'The file beside it');
        const picker = dialog.showOpenDialog;
        dialog.showOpenDialog = async (_, options) => ({ canceled: false, filePaths: [options.properties.includes('openDirectory') ? alone : path.join(alone, 'note.txt')] });
        await js('jov.preview().then(file => { showPreview(active, file); window.lonePane = active.current; })');
        await until('fileEditorFor(lonePane)?.mounted && fileEditorFor(lonePane).value() === "A lone note"');
        await js('fileEditorFor(lonePane).focus()');
        await press('P', [mod]);
        await until(`document.querySelector('${quick}')?.textContent.includes('Choose a folder to search')`);
        await action('document.querySelector(".quick-open")', 'Choose Folder…');
        await until(`document.querySelectorAll('${quick} .quick-open-row').length === 2`);
        await win.webContents.insertText('neigh');
        await press('Return');
        await until('fileEditorFor(lonePane).value() === "The file beside it"');
        dialog.showOpenDialog = picker;
        await js('closePane(active, lonePane); focusPane(active, quickPane)');
        // A hidden tab drops the editor widget but keeps the model: unsaved edits and undo survive.
        await js(`window.keptViewer = active.current; (host => host.replaceText(host.value() + '\\nKept while hidden'))(fileEditorFor(keptViewer))`);
        await js('addTab({profile:"cmd"}); void 0');
        await until('!fileEditorFor(keptViewer).mounted');
        assert.equal(await js('fileEditorFor(keptViewer).value().includes("Kept while hidden") && dirtyFilePanes.has(keptViewer)'), true);
        await wait(350);
        const watcherMessages = messages.filter(name => name === 'fs:changed').length;
        await fs.writeFile(path.join(folder, 'hidden-tab.txt'), 'hidden');
        await wait(450);
        assert.equal(messages.filter(name => name === 'fs:changed').length, watcherMessages);
        await js('activate(savedTab)');
        await until('fileExplorerPane.textContent.includes("hidden-tab.txt")');
        await until('fileEditorFor(keptViewer).mounted');
        await js('fileEditorFor(keptViewer).model.undo()');
        assert.equal(await js('fileEditorFor(keptViewer).value().includes("Kept while hidden") || dirtyFilePanes.has(keptViewer)'), false);
        await js('openWorkspace(snapshot)');
        await until('fileEditorFor(active.current)?.mounted && fileEditorFor(active.current).value().includes("Edited")');
        assert.equal(await js('workspaceWidgets.get(active.current).record.type'), 'preview');
        assert.equal(await js(`active.page.querySelector('[aria-label="Show hidden files"]').getAttribute('aria-pressed')`), 'false');
        assert.equal(await js('fileEditorFor(active.current).editor.getOption(monaco.editor.EditorOption.wordWrap)'), 'on');
        await js('closeTab(active); closeTab(savedTab)');
        assert.equal(await js('terminals.size'), 1);
        assert.equal(await js('workspaceWidgets.size'), 1);
        const logStarted = performance.now();
        const tail = await js(`jov.fsRead(${JSON.stringify(log)}, true)`);
        const logMs = performance.now() - logStarted;
        assert.ok(tail.size > 2 ** 31 && tail.offset > 0 && tail.text.length <= 256 * 1024);
        assert.ok(tail.text.endsWith('first tail marker\n'));
        assert.equal(await js(`jov.fsRead(${JSON.stringify(binary)}).then(file => file.hex)`), '0041ff42');
        await js(`showPreview(active, { name: 'sample.md', path: ${JSON.stringify(markdown)} }); void 0`);
        await until('fileEditorFor(active.current)?.mounted && fileEditorFor(active.current).value().includes("Markdown fixture")');
        await action('active.current', 'Rendered Markdown');
        await until('active.current.querySelector(".file-rendered h1")?.textContent === "Markdown fixture"');
        assert.equal(await js('active.current.querySelector(".file-rendered strong")?.textContent'), 'Strong text');
        assert.equal(await js('active.current.querySelector(".file-rendered script")'), null);
        await js('closePane(active, active.current)');
        await js(`showPreview(active, { name: 'sample.png', path: ${JSON.stringify(imageFile)} }); void 0`);
        await until('active.current.querySelector("img")?.naturalWidth === 1');
        await js('closePane(active, active.current)');
        await js(`showPreview(active, { name: 'service.log', path: ${JSON.stringify(log)} }); void 0`);
        await until('active.current.querySelector(".widget-status").textContent.includes("First 256 KiB")');
        await js(`active.current.querySelector('input[name="follow-end-of-file"]').click()`);
        await until('fileEditorFor(active.current).value().includes("first tail marker")');
        assert.equal(await js('fileEditorFor(active.current).editor.getOption(monaco.editor.EditorOption.readOnly)'), true);
        await fs.appendFile(log, 'second tail marker\n');
        await until('fileEditorFor(active.current).value().includes("second tail marker")');
        await js('closePane(active, active.current)');
        await js(`(() => {
          for (let index = 0; index < 12; index++) {
            showPreview(active, { name: 'example.txt', path: ${JSON.stringify(file)} });
            closePane(active, active.current);
          }
        })()`);
        await wait(350);
        const afterChurn = messages.filter(name => name === 'fs:changed').length;
        await fs.appendFile(file, '\nChanged after close');
        await wait(450);
        assert.equal(messages.filter(name => name === 'fs:changed').length, afterChurn);
        console.log(JSON.stringify({ directoryMs: +directoryMs.toFixed(1), directoryRows: 2500, mountedRows: rowCount,
          logMs: +logMs.toFixed(1), logBytes: tail.size, tailCharacters: tail.text.length }));
        await js('openWorkspace({layout:[{title:"Legacy",root:{profile:"cmd"}}]})');
        await until('active.title === "Legacy" && activeSession()?.state === "running"');
        await js('openWorkspace({version:1,active:1,layout:[{root:{id:"unknown",type:"future",version:99}},{root:{id:"known",type:"terminal",version:1,config:{profile:"cmd"},context:{kind:"local"}}}]})');
        const before = await js('terminals.size');
        await js('activate(tabs.at(-2))');
        assert.equal(await js('terminals.size'), before);
        assert.equal(await js('active.current.querySelector(".widget-state").textContent.includes("unavailable")'), true);
        await js(`(() => {
          while (tabs.length > 1) closeTab(tabs.at(-1));
          const leaf = { profile: 'cmd' };
          const split = { ratio: 50, orientation: 'horizontal', first: leaf, second: leaf };
          openWorkspace({ layout: [{ title: 'Bench A', root: split }, { title: 'Bench B', root: split }] });
        })()`);
        assert.equal(await js('terminals.size'), 3, 'Only the active restored tab should start');
        await js('activate(tabs[1], false)');
        await until('terminals.size === 5 && [...terminals.values()].every(session => session.state === "running")');
        await fs.rm(log, { force: true });
        console.log('PASS widget layout, lifecycle, launcher, explorer watch, preview settings, migration and disposal');
        win.close();
      } catch (error) {
        console.error(error);
        await fs.rm(log, { force: true }).catch(() => {});
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });


