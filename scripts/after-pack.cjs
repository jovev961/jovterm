'use strict';
// electron-builder afterPack hook. On macOS and Linux the packaged node-pty must keep spawn-helper
// executable, or no shell starts. Runs before signing, so the signature covers the fixed mode.
const fs = require('node:fs');
const path = require('node:path');
const fixPty = require('./fix-pty.cjs');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') return;
  const resources = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const root = path.join(resources, 'app', 'node_modules', 'node-pty');
  fixPty(root);
  const arch = { 1: 'x64', 3: 'arm64' }[context.arch] || 'arm64';
  const helper = path.join(root, 'prebuilds', context.electronPlatformName + '-' + arch, 'spawn-helper');
  if (fs.existsSync(helper) && (fs.statSync(helper).mode & 0o111) !== 0o111) throw new Error('spawn-helper is not executable: ' + helper);
};
