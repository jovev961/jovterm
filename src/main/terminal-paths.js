'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { isId, isLocalPath } = require('./util');

// File paths printed in a local terminal: Ctrl+click shows a menu to open them in File Viewer (files) or File
// Explorer (folders), show them in the system file manager, open a file with another app, or run a program.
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

// Files a shell runs by name: on Windows by extension, elsewhere by the execute bit.
const windowsPrograms = new Set(['.exe', '.com', '.bat', '.cmd', '.ps1']);
function isProgram(file, stat, platform = process.platform) {
  if (!stat.isFile()) return false;
  if (platform === 'win32') return windowsPrograms.has(path.win32.extname(file).toLowerCase());
  return (stat.mode & 0o111) !== 0;
}

function registerTerminalPaths({ handle, grants, confirm, terminals, readFile, shell, platform = process.platform }) {
  // The first place the path names that exists, as { real, stat }. Only paths in terminals on this PC.
  async function locate(id, request) {
    const kind = terminals.kind(id);
    if (kind === 'wsl') throw new Error('Paths in WSL terminals cannot be opened yet.');
    if (kind !== 'local') throw new Error('This terminal is not on this PC.');
    for (const candidate of candidatePaths(request, platform)) {
      try {
        const real = await fs.realpath(candidate);
        const stat = await fs.stat(real);
        if (stat.isFile() || stat.isDirectory()) return { real, stat };
        throw new Error(real + ' is not a file or folder.');
      } catch (error) {
        if (error.code) continue;
        throw error;
      }
    }
    throw new Error('No file or folder named ' + request.path + ' was found.');
  }
  const valid = (id, request) => isId(id) && request && typeof request === 'object';

  // What a Ctrl+clicked path is, for its menu: { kind: 'file' | 'folder', path, program }. Reads nothing
  // from the file and grants nothing.
  handle('term:inspect-path', async (id, request) => {
    if (!valid(id, request)) return null;
    const { real, stat } = await locate(id, request);
    return { kind: stat.isDirectory() ? 'folder' : 'file', path: real, program: isProgram(real, stat, platform) };
  });

  // Returns { kind: 'file', file } or { kind: 'folder', path }, or null when the user declines.
  handle('term:open-path', async (id, request) => {
    if (!valid(id, request)) return null;
    let { real, stat } = await locate(id, request);
    if (stat.isDirectory()) {
      if (!grants.rootFor(real)) {
        if (!await confirm('open-folder', real)) return null;
        real = grants.addRoot(real);
      }
      return { kind: 'folder', path: real };
    }
    try {
      await grants.check(real, true);
    } catch {
      if (!await confirm('open-file', real)) return null;
      real = grants.addFile(real);
    }
    return { kind: 'file', file: await readFile(real) };
  });

  // `reveal` shows a file selected in the system file manager, or opens a folder there; nothing is read or
  // run. `open-with` grants one file, asking first when it is outside the granted folders, and returns its
  // path for `fs:open-with`, which lets the user pick the app; null when the user declines.
  handle('term:path-action', async (id, request, action) => {
    if (!valid(id, request) || !['reveal', 'open-with'].includes(action)) return null;
    let { real, stat } = await locate(id, request);
    if (action === 'reveal') {
      if (!stat.isDirectory()) return shell.showItemInFolder(real), true;
      const failure = await shell.openPath(real);
      if (failure) throw new Error(failure);
      return true;
    }
    if (stat.isDirectory()) throw new Error('Open With needs a file.');
    try {
      await grants.check(real, true);
    } catch {
      if (!await confirm('open-file', real)) return null;
      real = grants.addFile(real);
    }
    return { path: real };
  });
}

module.exports = registerTerminalPaths;
module.exports.candidatePaths = candidatePaths;
module.exports.isProgram = isProgram;
