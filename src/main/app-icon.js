'use strict';
// The app icon follows the theme: the renderer names a theme and an accent, and this picks the matching
// file made by scripts/make-icon.cjs. It changes the taskbar icon on Windows and Linux and the Dock icon on
// macOS while the app runs; installers, shortcuts and the Finder keep the Graphite icon in the package.
const fs = require('node:fs');
const path = require('node:path');

const themes = ['dark', 'light', 'midnight'];
const accents = ['', 'teal', 'violet'];
const folder = path.join(__dirname, '..', '..', 'assets', 'icons');

// Windows takes the multi-size .ico, so the small taskbar sizes are drawn for their size, not scaled.
function iconFile(theme, accent, platform = process.platform) {
  if (!themes.includes(theme) || !accents.includes(accent)) return null;
  return path.join(folder, `${theme}-${accent || 'default'}${platform === 'win32' ? '.ico' : '.png'}`);
}

// The PNG stored for one size in an .ico written by make-icon.cjs, or null.
function icoImage(data, size) {
  if (data.length < 6 || data.readUInt16LE(2) !== 1) return null;
  const count = data.readUInt16LE(4);
  for (let index = 0; index < count && 6 + 16 * (index + 1) <= data.length; index++) {
    const at = 6 + 16 * index;
    if ((data[at] || 256) !== size) continue;
    const length = data.readUInt32LE(at + 8), offset = data.readUInt32LE(at + 12);
    const image = data.subarray(offset, offset + length);
    return image.length === length && image.subarray(1, 4).toString() === 'PNG' ? image : null;
  }
  return null;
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

  // Small pictures of every variant for Settings, whose page may not load files itself. They come from the
  // .ico's 64 px image, drawn for that size and without the Dock margin the .png carries.
  handle('app:icon-previews', () => {
    previews ||= Object.fromEntries(themes.flatMap(theme => accents.map(accent => {
      let image;
      try { image = icoImage(fs.readFileSync(iconFile(theme, accent, 'win32')), 64); } catch {}
      return [`${theme}-${accent || 'default'}`, image ? 'data:image/png;base64,' + image.toString('base64') : ''];
    })));
    return previews;
  });
}

module.exports = { registerAppIcon, iconFile, icoImage, themes, accents };
