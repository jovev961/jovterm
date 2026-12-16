'use strict';
// Syntax check (node --check) of every JavaScript file the app, its harnesses and its tests are made of.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const folders = ['src', 'share', 'scripts', 'tests'];
const files = folders.flatMap(folder => fs.readdirSync(path.join(root, folder), { recursive: true })
  .filter(name => /\.c?js$/.test(name))
  .map(name => path.join(folder, name)));

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    failed++;
    process.stderr.write(String(error.stderr || error.message));
  }
}
console.log(failed ? `${failed} of ${files.length} files failed the syntax check.` : `${files.length} files passed the syntax check.`);
process.exitCode = failed ? 1 : 0;
