'use strict';
// The app icon follows the theme: the renderer names a theme and an accent, and this picks the matching
// file made by scripts/make-icon.cjs. It changes the taskbar icon on Windows and Linux and the Dock icon on
// macOS while the app runs; installers, shortcuts and the Finder keep the Graphite icon in the package.
const path = require('node:path');

const themes = ['dark', 'light', 'midnight'];
const accents = ['', 'teal', 'violet'];
const folder = path.join(__dirname, '..', '..', 'assets', 'icons');

// Windows takes the multi-size .ico, so the small taskbar sizes are drawn for their size, not scaled.
function iconFile(theme, accent, platform = process.platform) {
  if (!themes.includes(theme) || !accents.includes(accent)) return null;
  return path.join(folder, `${theme}-${accent || 'default'}${platform === 'win32' ? '.ico' : '.png'}`);
}

function registerAppIcon({ handle, getWindow, dock, nativeImage, platform = process.platform }) {
  let current = iconFile('dark', '', platform);
  let previews;

  handle('app:icon', (theme, accent) => {
    const file = iconFile(theme, accent, platform);
    if (!file) throw new Error('Choose a valid app icon.');
    if (file === current) return false;
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) return false;
    current = file;
    if (platform === 'darwin') dock?.setIcon(image);
    else getWindow()?.setIcon(platform === 'win32' ? file : image);
    return true;
  });

  // Small pictures of every variant for Settings, whose page may not load files itself.
  handle('app:icon-previews', () => {
    previews ||= Object.fromEntries(themes.flatMap(theme => accents.map(accent => {
      const image = nativeImage.createFromPath(iconFile(theme, accent, platform));
      return [`${theme}-${accent || 'default'}`, image.isEmpty() ? '' : image.resize({ width: 64, height: 64, quality: 'best' }).toDataURL()];
    })));
    return previews;
  });
}

module.exports = { registerAppIcon, iconFile, themes, accents };
