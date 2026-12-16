// macOS captures of the title bar (traffic lights beside the logo and tabs), a shell with directory
// tracking, System Monitor, Process Manager and Network on this Mac, the palette and settings, in all three themes, with an isolated profile.
// Uses the system screencapture tool, because the traffic lights are not part of the web contents.
// Writes to screenshots/macos/. Run with `npm run capture:macos` (needs Screen Recording permission).
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

const shots = path.join(__dirname, '..', 'screenshots', 'macos');
const run = promisify(execFile);

(async () => {
  if (process.platform !== 'darwin') throw new Error('Run the macOS captures on a Mac.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-macos-'));
  const folder = path.join(root, 'project folder');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(shots, { recursive: true });
  app.setPath('userData', path.join(root, 'profile'));
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const shot = async (name, full = true) => {
      await wait(400);
      win.focus();
      const { x, y, width, height } = win.getBounds();
      const region = full ? [x, y, width, height] : [x, y, Math.min(width, 640), 90];
      await run('/usr/sbin/screencapture', ['-x', '-o', '-R', region.join(','), path.join(shots, name + '.png')]);
    };
    async function until(expression) {
      for (let i = 0; i < 300; i++) {
        if (await js(expression)) return;
        await wait(50);
      }
      throw new Error('Timed out: ' + expression);
    }
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setBounds({ x: 80, y: 80, width: 1440, height: 900 });
        await until('activeSession()?.state === "running"');
        await wait(1500);
        await js(`activeSession().term.focus()`);
        await js(`window.jov.input(active.current.dataset.id, 'cd ' + ${JSON.stringify(JSON.stringify(folder))} + ' && printf "\\\\nTracking %s\\\\n" "$PWD"\\r')`);
        await until(`activeSession().directory === ${JSON.stringify(folder)}`);
        console.log('Directory tracked: ' + await js('activeSession().directory'));
        await js(`launchWidget('monitor')`);
        await wait(800);
        // System Monitor, Process Manager and Network read this Mac through src/main/mac-metrics.js; wait for
        // two samples so rates have values.
        await js(`launchWidget('processes')`);
        await js(`launchWidget('network')`);
        await wait(5000);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await shot('window-' + theme);
          await shot('titlebar-' + theme, false);
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change')); openPalette();`);
        await shot('palette-dark');
        await js(`$('palette').close?.(); document.querySelector('dialog[open]')?.close(); $('preferences').showModal(); document.querySelector('[data-settings="terminal"]')?.click();`);
        await shot('settings-terminal-dark');
        await js(`$('preferences').close()`);
        win.setFullScreen(true);
        await wait(1500);
        await shot('titlebar-fullscreen-dark', false);
        win.setFullScreen(false);
        await wait(1200);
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
