'use strict';

// Updates from GitHub Releases for the installed app. Checks happen at launch and every six hours while
// automatic checks are on, plus on request. A new version downloads in the background and installs when
// the user restarts or quits; nothing installs without that choice. Development runs never check.
const interval = 6 * 60 * 60 * 1000;

function registerUpdates({ app, handle, send }) {
  let updater;
  let timer;
  let first;
  let status = app.isPackaged ? { state: 'idle' } : { state: 'unavailable', message: 'Updates work in the installed app.' };
  const publish = next => {
    status = { ...next, version: app.getVersion() };
    send('update:status', status);
  };

  function load() {
    if (updater || !app.isPackaged) return updater;
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.logger = null;
    updater.on('checking-for-update', () => publish({ state: 'checking' }));
    updater.on('update-not-available', () => publish({ state: 'current' }));
    updater.on('update-available', info => publish({ state: 'downloading', next: info.version, percent: 0 }));
    updater.on('download-progress', progress => publish({ state: 'downloading', next: status.next, percent: Math.round(progress.percent) }));
    updater.on('update-downloaded', info => publish({ state: 'ready', next: info.version }));
    updater.on('error', error => publish({ state: 'error', message: String(error?.message || error).split('\n')[0].slice(0, 200) }));
    return updater;
  }

  async function check() {
    if (!load() || ['checking', 'downloading', 'ready'].includes(status.state)) return status;
    try { await updater.checkForUpdates(); } catch {}
    return status;
  }

  handle('update:status', () => ({ ...status, version: app.getVersion() }));
  handle('update:check', () => check());
  handle('update:configure', enabled => {
    clearInterval(timer);
    clearTimeout(first);
    timer = first = undefined;
    if (enabled !== true || !app.isPackaged) return;
    first = setTimeout(check, 15000);
    timer = setInterval(check, interval);
  });
  handle('update:install', () => {
    if (status.state === 'ready') setImmediate(() => updater.quitAndInstall(false, true));
  });
  return { stop: () => { clearInterval(timer); clearTimeout(first); } };
}

module.exports = registerUpdates;
