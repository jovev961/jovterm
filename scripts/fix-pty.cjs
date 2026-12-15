'use strict';
// node-pty 1.1.0 ships its macOS and Linux spawn-helper without the execute bit, and every shell then
// fails with "posix_spawnp failed". Runs after npm install, and from the build for the packaged copy.
const fs = require('node:fs');
const path = require('node:path');

function fixPty(root = path.join(__dirname, '..', 'node_modules', 'node-pty')) {
  if (process.platform === 'win32') return [];
  const fixed = [];
  for (const folder of ['prebuilds', path.join('build', 'Release')]) {
    let entries = [];
    try { entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true }); } catch { continue; }
    const helpers = folder === 'prebuilds'
      ? entries.filter(entry => entry.isDirectory()).map(entry => path.join(root, folder, entry.name, 'spawn-helper'))
      : [path.join(root, folder, 'spawn-helper')];
    for (const helper of helpers) {
      try {
        const { mode } = fs.statSync(helper);
        if ((mode & 0o111) !== 0o111) {
          fs.chmodSync(helper, mode | 0o755);
          fixed.push(helper);
        }
      } catch {}
    }
  }
  return fixed;
}

if (require.main === module) {
  for (const helper of fixPty(process.argv[2])) console.log('Made executable: ' + path.relative(process.cwd(), helper));
}

module.exports = fixPty;
