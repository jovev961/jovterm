// Captures every widget, its settings panel, empty states, dialogs and menus in all three themes, wide and
// compact, with an isolated profile. Writes to screenshots/ui/. Run with `npm run capture:ui`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

const shots = path.join(__dirname, '..', 'screenshots', 'ui');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-captures-'));
  const folder = path.join(root, 'project');
  await fs.mkdir(path.join(folder, 'src'), { recursive: true });
  await fs.mkdir(path.join(folder, 'docs'));
  const readme = path.join(folder, 'README.md');
  await fs.writeFile(readme, '# Capture fixture\n\nA **short** document with `code`.\n\n- One\n- Two\n');
  await fs.writeFile(path.join(folder, 'package.json'), '{\n  "name": "fixture",\n  "version": "1.0.0"\n}\n');
  await fs.writeFile(path.join(folder, 'src', 'index.js'), 'console.log("fixture");\n');
  await fs.writeFile(path.join(folder, 'notes.txt'), 'Plain text notes.\n');
  await fs.mkdir(shots, { recursive: true });
  app.setPath('userData', path.join(root, 'profile'));
  dialog.showOpenDialog = async (_, options) => ({ canceled: false, filePaths: [options.properties.includes('openDirectory') ? folder : readme] });
  dialog.showMessageBox = async () => ({ response: 0 });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const shot = async name => {
      await wait(250);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    async function until(expression) {
      for (let i = 0; i < 200; i++) {
        if (await js(expression)) return;
        await wait(50);
      }
      throw new Error('Timed out: ' + expression);
    }
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until('activeSession()?.state === "running"');
        await js(`launchWidget('explorer'); window.explorerPane = active.current;`);
        await js(`[...explorerPane.querySelectorAll('button')].find(button => button.textContent === 'Browse…').click()`);
        await until('explorerPane.textContent.includes("README.md")');
        await js(`showPreview(active, { name: 'README.md', path: ${JSON.stringify(readme)} }); window.viewerPane = active.current;`);
        await until('fileEditorFor(viewerPane)?.mounted && fileEditorFor(viewerPane).value().includes("Capture fixture")');
        await js(`launchWidget('monitor'); window.monitorPane = active.current; launchWidget('processes'); window.processPane = active.current;`);
        await until('processPane.querySelector(".process-row:not([hidden])") && [...monitorPane.querySelectorAll(".monitor-section path")].some(path => path.getAttribute("d"))');
        await wait(2500);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await wait(300);
          await shot('widgets-' + theme);
          await js(`workspaceWidgets.get(explorerPane).settings(); workspaceWidgets.get(viewerPane).settings();
            workspaceWidgets.get(monitorPane).settings(); workspaceWidgets.get(processPane).settings();`);
          await shot('widget-settings-' + theme);
          await js(`for (const pane of [explorerPane, viewerPane, monitorPane, processPane]) pane.querySelector('[aria-expanded="true"]')?.click();`);
          await js(`addTab(); addWidget(active, widgetRecord('preview', widgetRegistry.get('preview').validate({}), executionContext('local')));
            addWidget(active, widgetRecord('explorer', widgetRegistry.get('explorer').validate({}), executionContext('local')));
            addWidget(active, { id: crypto.randomUUID(), type: 'retired-widget', version: 1, config: {}, context: { kind: 'local' } });`);
          await wait(600);
          await shot('widget-states-' + theme);
          await js(`fileDialog({ title: 'New File', description: 'In C:\\\\Work\\\\project', label: 'Name', action: 'Create File' }); void 0`);
          await wait(250);
          await shot('file-dialog-' + theme);
          await js(`document.querySelector('dialog[open]').close()`);
          await js(`openWidgetMenu(active, active.current, 420, 120)`);
          await shot('widget-menu-' + theme);
          await js(`$('widget-menu').hidePopover(); closeTab(active)`);
          await js(`$('preferences').showModal(); document.querySelector('[data-settings="terminal"]').click()`);
          await shot('settings-terminal-' + theme);
          await js(`document.querySelector('[data-settings="editor"]').click()`);
          await shot('settings-editor-' + theme);
          await js(`$('preferences').close(); openSsh(); $('ssh-name').value = 'Build box'; $('ssh-host').value = 'bad host'; $('ssh-form').requestSubmit()`);
          await shot('ssh-error-' + theme);
          await js(`$('ssh-dialog').close()`);
          win.setSize(760, 530);
          await wait(400);
          await shot('widgets-compact-' + theme);
        }
        console.log('Captures written to ' + shots);
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      } finally {
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        app.exit(process.exitCode || 0);
      }
    });
  });
  require('../src/main/app.js');
})();
