'use strict';
// macOS privacy permissions that programs in a terminal use through JovTerm: macOS asks about the app that
// started them. An ad-hoc signed build is known to macOS only by the hash of its code, so after an update the
// switch in System Settings stays on for the old build and the new one is refused. Repair removes that entry
// with tccutil and asks again; only the user can allow it, in System Settings.
const { execFile } = require('node:child_process');

const bundleId = 'dev.jovterm.app';
const settingsUrl = 'x-apple.systempreferences:com.apple.preference.security?';
const permissions = {
  screen: { service: 'ScreenCapture', pane: 'Privacy_ScreenCapture', name: 'Screen Recording' },
  accessibility: { service: 'Accessibility', pane: 'Privacy_Accessibility', name: 'Accessibility' },
};

function tccutil(args) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/tccutil', args, { timeout: 10000 }, error => error ? reject(error) : resolve());
  });
}

function registerMacPermissions({ handle, confirm, systemPreferences, desktopCapturer, openExternal, packaged, platform = process.platform, run = tccutil }) {
  const known = id => platform === 'darwin' && typeof id === 'string' && Object.hasOwn(permissions, id);
  const open = id => openExternal(settingsUrl + permissions[id].pane);
  // A source run shares Electron's bundle id with other apps, so its entries are never reset.
  const status = () => platform !== 'darwin' ? null : {
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    repairable: packaged,
  };

  // Asking is what adds JovTerm to the list in System Settings.
  async function request(id) {
    if (id === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
    else await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => {});
  }

  handle('permissions:status', status);
  handle('permissions:open', async id => { if (known(id)) await open(id); });
  handle('permissions:repair', async id => {
    if (!known(id) || !packaged || status()[id]) return status();
    if (!await confirm('mac-permission-reset', permissions[id].name)) return status();
    try {
      await run(['reset', permissions[id].service, bundleId]);
    } catch {
      throw new Error('macOS did not reset the permission. In System Settings, remove JovTerm from ' + permissions[id].name + ' with the minus button, then add it again.');
    }
    await request(id);
    await open(id);
    return status();
  });
}

module.exports = registerMacPermissions;
