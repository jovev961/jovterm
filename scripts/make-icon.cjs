'use strict';
// Renders the Panes app icon in every theme and accent. Run with: npm run icon
// Writes assets/icons/<theme>-<accent>.ico (Windows, 16 to 256 px) and .png (macOS Dock and Linux, with the
// Dock's margin), build/icon.ico and build/icon.png for the installer and the packaged app, assets/jovterm.png
// for windows without a theme, and share/icon.png for the phone page.
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

// The tile takes the theme's background, the side panes its surfaces and the large pane its accent. Keep the
// accents in step with the theme tokens in src/renderer/style.css.
const themes = {
  dark: { tile: '#16171c', panes: ['#2d3040', '#3b3f55'], edge: '#ffffff12', accents: { default: '#bdc6ff', teal: '#89ded3', violet: '#d5b5f4' } },
  light: { tile: '#f9f9fc', panes: ['#d3d7e4', '#b9bfd2'], edge: '#c3c8d8', accents: { default: '#444e98', teal: '#14665b', violet: '#694092' } },
  midnight: { tile: '#0e1926', panes: ['#1f3245', '#2c435a'], edge: '#ffffff12', accents: { default: '#9ed1ee', teal: '#89ded3', violet: '#d5b5f4' } },
};
const icoSizes = [16, 20, 24, 32, 40, 48, 64, 256];
const root = path.join(__dirname, '..');

function mix(from, to, amount) {
  const channels = color => [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
  const a = channels(from), b = channels(to);
  return '#' + a.map((value, index) => Math.round(value + (b[index] - value) * amount).toString(16).padStart(2, '0')).join('');
}

// The artwork is drawn on 512 units. Below 32 px a simpler 16-unit layout keeps the gaps a whole pixel wide
// and drops the prompt. `square` leaves out the rounded tile for iOS, which rounds home-screen icons itself;
// `inset` is the margin the macOS Dock expects around an icon.
function svg(theme, accent, { size, inset = 0, square = false }) {
  const look = themes[theme];
  const fill = look.accents[accent];
  const light = theme === 'light';
  const top = mix(fill, '#ffffff', light ? 0.14 : 0.1);
  const bottom = mix(fill, '#000000', light ? 0.12 : 0.18);
  const radius = square ? 0 : 114;
  const edge = square ? '' : `<rect x="2" y="2" width="508" height="508" rx="112" fill="none" stroke="${look.edge}" stroke-width="4"/>`;
  const art = size < 32
    ? `<rect width="512" height="512" rx="${radius}" fill="${look.tile}"/>${light ? edge.replace('stroke-width="4"', 'stroke-width="16"') : ''}` +
      `<g transform="scale(32)"><rect x="2" y="2" width="5" height="12" rx="1.2" fill="${fill}"/>` +
      `<rect x="8" y="2" width="6" height="5" rx="1.2" fill="${look.panes[0]}"/><rect x="8" y="8" width="6" height="6" rx="1.2" fill="${look.panes[1]}"/></g>`
    : `<defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>` +
      `<rect width="512" height="512" rx="${radius}" fill="${look.tile}"/>${edge}` +
      `<rect x="88" y="88" width="160" height="336" rx="30" fill="url(#a)"/>` +
      `<rect x="272" y="88" width="152" height="156" rx="30" fill="${look.panes[0]}"/><rect x="272" y="268" width="152" height="156" rx="30" fill="${look.panes[1]}"/>` +
      `<polyline points="130,214 168,250 130,286" fill="none" stroke="${look.tile}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<rect x="184" y="274" width="34" height="16" rx="3" fill="${look.tile}"/>`;
  const scale = (512 - inset * 2) / 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">` +
    `<g transform="translate(${inset} ${inset}) scale(${scale})">${art}</g></svg>`;
}

// An ICO file holding PNG images, which Windows reads at every size since Vista.
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const at = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(image => image.data)]);
}

// Draws each item at its own size, side by side, and captures it at exactly that many pixels.
async function render(win, items) {
  let width = 0;
  const placed = items.map(item => {
    const left = width;
    width += item.size + 8;
    return { ...item, left };
  });
  const height = Math.max(...items.map(item => item.size));
  win.setContentSize(width, height);
  const images = placed.map(item => `<img style="left:${item.left}px" width="${item.size}" height="${item.size}" src="data:image/svg+xml;base64,${Buffer.from(item.svg).toString('base64')}">`);
  await win.loadURL('data:text/html,' + encodeURIComponent(`<style>html,body{margin:0;background:transparent}img{position:absolute;top:0}</style>${images.join('')}`));
  await new Promise(resolve => setTimeout(resolve, 250));
  const result = [];
  for (const item of placed) {
    let image = await win.webContents.capturePage({ x: item.left, y: 0, width: item.size, height: item.size });
    if (image.getSize().width !== item.size) image = image.resize({ width: item.size, height: item.size, quality: 'best' });
    result.push({ size: item.size, data: image.toPNG() });
  }
  return result;
}

async function write(file, data) {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, data);
  console.log('Wrote', file);
}

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 520, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true } });
  for (const theme of Object.keys(themes)) {
    for (const accent of Object.keys(themes[theme].accents)) {
      const name = `assets/icons/${theme}-${accent}`;
      const images = await render(win, [...icoSizes.map(size => ({ size, svg: svg(theme, accent, { size }) })),
        { size: 512, svg: svg(theme, accent, { size: 512, inset: 50 }) }]);
      await write(name + '.ico', ico(images.slice(0, icoSizes.length)));
      await write(name + '.png', images.at(-1).data);
      if (theme === 'dark' && accent === 'default') await write('build/icon.ico', ico(images.slice(0, icoSizes.length)));
    }
  }
  const [build, window, phone] = await render(win, [
    { size: 1024, svg: svg('dark', 'default', { size: 1024, inset: 100 }) },
    { size: 128, svg: svg('dark', 'default', { size: 128 }) },
    { size: 180, svg: svg('dark', 'default', { size: 180, square: true }) },
  ]);
  await write('build/icon.png', build.data);
  await write('assets/jovterm.png', window.data);
  await write('share/icon.png', phone.data);
  app.quit();
});
