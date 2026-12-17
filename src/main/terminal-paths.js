'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { isId, isLocalPath } = require('./util');

// File paths printed in a local terminal open in File Viewer (files) or File Explorer (folders) on Ctrl+click.
// The path and the folder it is relative to come from terminal output, which any program can write, so they
// never grant access by themselves: a path outside the granted folders opens only after a native
// confirmation that names its real path.

// The places a path printed in a terminal may refer to, most likely first. Throws for a malformed request.
function candidatePaths(request, platform = process.platform, home = os.homedir()) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const value = typeof request?.path === 'string' ? request.path.trim() : '';
  if (!value || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('This is not a file path.');
  let target = value;
  // Network paths (\\server\share, //server/share, \\?\…) are never touched: even reading one makes
  // Windows sign in to that server, which would let terminal output send the user's credentials anywhere.
  if (platform === 'win32' && /^[\\/]{2}/.test(target)) throw new Error('Network paths are not opened from the terminal.');
  if (/^~(?:[\\/]|$)/.test(target)) target = paths.join(home, target.slice(1));
  let found;
  if (paths.isAbsolute(target) && (platform !== 'win32' || /^[a-z]:[\\/]/i.test(target))) {
    found = [paths.normalize(target)];
  } else {
    const base = request.base;
    if (!isLocalPath(base, platform)) throw new Error('The terminal\'s folder is not known, so ' + value + ' cannot be found.');
    found = [paths.resolve(base, target)];
    // `git diff` names files a/path and b/path.
    if (/^[ab][\\/]/.test(target)) found.push(paths.resolve(base, target.slice(2)));
  }
  if (platform === 'win32' && found.some(item => !/^[a-z]:\\/i.test(item))) throw new Error('Network paths are not opened from the terminal.');
  return found;
}

function registerTerminalPaths({ handle, grants, confirm, terminals, readFile }) {
  // Returns { kind: 'file', file } or { kind: 'folder', path }, or null when the user declines.
  handle('term:open-path', async (id, request) => {
    if (!isId(id) || !request || typeof request !== 'object') return null;
    const kind = terminals.kind(id);
    if (kind === 'wsl') throw new Error('Paths in WSL terminals cannot be opened yet.');
    if (kind !== 'local') throw new Error('This terminal is not on this PC.');
    for (const candidate of candidatePaths(request)) {
      let real;
      let stat;
      try {
        real = await fs.realpath(candidate);
        stat = await fs.stat(real);
      } catch { continue; }
      if (stat.isDirectory()) {
        if (!grants.rootFor(real)) {
          if (!await confirm('open-folder', real)) return null;
          real = grants.addRoot(real);
        }
        return { kind: 'folder', path: real };
      }
      if (!stat.isFile()) throw new Error(real + ' is not a file or folder.');
      try {
        await grants.check(real, true);
      } catch {
        if (!await confirm('open-file', real)) return null;
        real = grants.addFile(real);
      }
      return { kind: 'file', file: await readFile(real) };
    }
    throw new Error('No file or folder named ' + request.path + ' was found.');
  });
}

module.exports = registerTerminalPaths;
module.exports.candidatePaths = candidatePaths;
