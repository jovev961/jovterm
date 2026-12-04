'use strict';
// Renders the JovTerm mark to build/icon.png at 512 px for the installer and the packaged app.
// Run with: npx electron scripts/make-icon.cjs
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const size = 512;
const mark = '<path fill="#bdc6ff" d="M6 3h10v8c0 3.8-2.5 6-6.4 6H6l-3-3 2-2 2 2h2.6c2 0 3.4-1.1 3.4-3V6H6z"/>' +
  '<path fill="#bdc6ff" d="M16 15h3v2h-3z" opacity=".7"/>';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect x="16" y="16" width="${size - 32}" height="${size - 32}" rx="104" fill="#22242b"/>
  <rect x="16.5" y="16.5" width="${size - 33}" height="${size - 33}" rx="103.5" fill="none" stroke="#3a3c47" stroke-width="3"/>
  <g transform="translate(${size / 2 - 11 * 15.5} ${size / 2 - 10 * 15.5}) scale(15.5)">${mark}</g>
</svg>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: size, height: size, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(`<style>html,body{margin:0;background:transparent}</style>${svg}`));
  await new Promise(resolve => setTimeout(resolve, 300));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  const target = path.join(__dirname, '..', 'build', 'icon.png');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, image.resize({ width: size, height: size }).toPNG());
  console.log('Wrote', target);
  app.quit();
});
