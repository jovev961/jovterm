'use strict';
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const { system, isId, isLocalPath, pathKey, validName, localChildPath } = require('./util');

const listLimit = 10000;
const { readContent, encodeText, editLimit } = require('./file-content');

async function mapLimit(items, limit, action) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await action(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function fileRevision(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
}

async function readFile(filename, tail = false) {
  const file = await fs.open(filename);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Choose a regular file.');
    const base = { name: path.basename(filename), path: filename, size: info.size, mtime: info.mtimeMs, revision: fileRevision(info) };
    return await readContent(base, async (buffer, position) => (await file.read(buffer, 0, buffer.length, position)).bytesRead, tail);
  } finally {
    await file.close();
  }
}

// Folders Quick Open leaves out: version control data and installed packages.
const findSkipped = new Set(['.git', '.hg', '.svn', 'node_modules']);
const findFileLimit = 20000;
const findEntryLimit = 100000;

// Lists the files under `root` as paths relative to it, for Quick Open. The walk starts in `start` (inside
// `root`), folder by folder, then goes up one parent at a time, so when a limit stops it in a very large folder
// the files nearest to `start` are already listed. Links are not followed, so it never leaves `root`.
async function findFiles(root, start, { signal, fileLimit = findFileLimit, entryLimit = findEntryLimit } = {}) {
  const files = [];
  let entries = 0;
  let truncated = false;

  async function walk(top, done) {
    const queue = [top];
    for (let index = 0; index < queue.length && !truncated; index++) {
      signal?.throwIfAborted();
      const names = [];
      const folders = [];
      let directory;
      try {
        directory = await fs.opendir(queue[index], { bufferSize: 256 });
        for await (const entry of directory) {
          signal?.throwIfAborted();
          if (++entries > entryLimit) { truncated = true; break; }
          if (entry.isFile()) names.push(entry.name);
          else if (entry.isDirectory() && !findSkipped.has(entry.name)) folders.push(entry.name);
        }
      } catch (error) {
        // A folder that cannot be read is left out; a cancelled search ends.
        if (signal?.aborted) throw error;
      }
      for (const name of names.sort()) {
        if (files.length >= fileLimit) { truncated = true; break; }
        files.push(path.relative(root, path.join(queue[index], name)));
      }
      for (const name of folders.sort()) {
        const child = path.join(queue[index], name);
        if (!done || pathKey(child) !== pathKey(done)) queue.push(child);
      }
    }
  }

  let folder = start;
  let done;
  while (!truncated) {
    await walk(folder, done);
    const parent = path.dirname(folder);
    if (pathKey(folder) === pathKey(root) || parent === folder) break;
    done = folder;
    folder = parent;
  }
  return { files, truncated };
}

module.exports = function registerFiles({ handle, send, grants, getWindow }) {
  const watchers = new Map();
  const leases = new Map();
  const pendingWatches = new Map();
  const searches = new Map();
  let mutations = Promise.resolve();
  let queuedMutations = 0;

  function mutate(action) {
    return (...args) => {
      if (queuedMutations >= 32) return Promise.reject(new Error('File operations are busy. Try again shortly.'));
      queuedMutations++;
      const result = mutations.then(() => action(...args)).finally(() => { queuedMutations--; });
      mutations = result.catch(() => {});
      return result;
    };
  }

  async function confirm(title, message, action) {
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', title, message, buttons: ['Cancel', action], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  }

  async function regularTarget(filename, allowFile = false) {
    if (!isLocalPath(filename)) throw new Error('Choose a local path.');
    const original = path.resolve(filename);
    const real = await grants.check(original, allowFile);
    if (pathKey(original) !== pathKey(real)) throw new Error('Operations through links are unavailable.');
    return real;
  }


  async function list(directory) {
    if (!isLocalPath(directory)) throw new Error('Choose a local folder.');
    const resolved = await grants.check(directory);
    const info = await fs.stat(resolved);
    if (!info.isDirectory()) throw new Error('Choose a folder.');
    const handleDir = await fs.opendir(resolved, { bufferSize: 256 });
    const raw = [];
    let truncated = false;
    try {
      for await (const entry of handleDir) {
        if (raw.length >= listLimit) { truncated = true; break; }
        raw.push(entry);
      }
    } finally {
      try { await handleDir.close(); } catch {}
    }
    const entries = (await mapLimit(raw, 48, async entry => {
      const full = path.join(resolved, entry.name);
      const link = entry.isSymbolicLink();
      let stats;
      try { stats = await fs.lstat(full); } catch { stats = null; }
      const directory = stats ? stats.isDirectory() : entry.isDirectory();
      if (!link && !directory && !(stats ? stats.isFile() : entry.isFile())) return null;
      return {
        name: entry.name, directory, link,
        size: directory || !stats ? null : stats.size,
        mtime: stats ? stats.mtimeMs : null,
        mode: stats ? stats.mode : null,
        hidden: entry.name.startsWith('.'),
      };
    })).filter(Boolean).sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const root = grants.rootFor(resolved);
    const parent = path.dirname(resolved);
    const parentInfo = await fs.stat(parent).catch(() => null);
    return {
      directory: resolved, root,
      parent: parent !== resolved && grants.rootFor(parent) ? parent : null,
      parentMtime: parentInfo?.mtimeMs ?? null, parentMode: parentInfo?.mode ?? null,
      entries, truncated,
    };
  }

  const childPath = localChildPath;

  handle('fs:choose-folder', async defaultPath => {
    const result = await dialog.showOpenDialog(getWindow(), {
      defaultPath: isLocalPath(defaultPath) ? defaultPath : undefined, properties: ['openDirectory'],
    });
    if (result.canceled) return null;
    const root = grants.addRoot(await fs.realpath(result.filePaths[0]));
    return list(root);
  });
  handle('fs:list', list);
  handle('fs:read', async (filename, tail) => {
    if (!isLocalPath(filename)) throw new Error('Choose a local file.');
    return readFile(await grants.check(filename, true), tail === true);
  });
  // The files under the granted folder that holds `location` (a file or folder), or a null root when no folder
  // around it is granted. A lease runs one search at a time.
  handle('fs:find', async (lease, location) => {
    if (!isId(lease)) throw new Error('Invalid search.');
    if (!isLocalPath(location)) throw new Error('Choose a local path.');
    cancelFind(lease);
    if (searches.size >= 8) throw new Error('Too many searches are running. Try again shortly.');
    const controller = new AbortController();
    searches.set(lease, controller);
    try {
      const target = path.resolve(location);
      const real = await fs.realpath(target).catch(() => fs.realpath(path.dirname(target))).catch(() => null);
      const root = real && grants.rootFor(real);
      if (!root) return { root: null };
      const start = (await fs.stat(real)).isDirectory() ? real : path.dirname(real);
      return { root, ...await findFiles(root, start, { signal: controller.signal }) };
    } catch (error) {
      throw controller.signal.aborted ? new Error('The search was cancelled.') : error;
    } finally {
      if (searches.get(lease) === controller) searches.delete(lease);
    }
  });
  function cancelFind(lease) {
    searches.get(lease)?.abort();
    searches.delete(lease);
  }
  handle('fs:find-cancel', lease => { if (isId(lease)) cancelFind(lease); });
  // Shows the item selected in Windows File Explorer.
  handle('fs:reveal', async filename => {
    if (!isLocalPath(filename)) throw new Error('Choose a local path.');
    shell.showItemInFolder(await grants.check(path.resolve(filename), true));
  });
  // Opens one granted file in an app the user picks: the Windows "How do you want to open this file?" chooser,
  // or on macOS an app chosen from Applications and opened with `open -a`.
  handle('fs:open-with', async filename => {
    if (!isLocalPath(filename)) throw new Error('Choose a local file.');
    const real = await grants.check(path.resolve(filename), true);
    if (!(await fs.stat(real)).isFile()) throw new Error('Choose a file.');
    const launch = await openWithCommand(real, { platform: process.platform, chooseApp });
    if (!launch) return;
    await new Promise((resolve, reject) => {
      const child = spawn(launch[0], launch[1], { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  });
  async function chooseApp() {
    const options = {
      title: 'Open With', buttonLabel: 'Open', defaultPath: '/Applications',
      properties: ['openFile'], filters: [{ name: 'Applications', extensions: ['app'] }],
    };
    const window = getWindow();
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return canceled ? null : filePaths[0] || null;
  }
  handle('fs:confirm-discard',() => confirm('Unsaved changes', 'Discard unsaved changes?', 'Discard Changes'));

  handle('fs:write', mutate(async (filename, text, revision, encoding) => {
    const content = encodeText(text, revision, encoding);
    const real = await regularTarget(filename, true);
    const info = await fs.stat(real);
    if (!info.isFile() || info.size > editLimit) throw new Error('Choose a regular file up to 1 MiB.');
    const temporary = path.join(path.dirname(real), '.jovterm-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, content, { mode: info.mode, flag: 'wx' });
      const current = await fs.stat(real);
      if (fileRevision(current) !== revision) {
        throw new Error('The file changed on disk. Copy your edits before reloading.');
      }
      await fs.rename(temporary, real);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    const updated = await fs.stat(real);
    return { size: updated.size, mtime: updated.mtimeMs, revision: fileRevision(updated) };
  }));

  handle('fs:create', mutate(async (directory, name, folder) => {
    const target = childPath(await regularTarget(directory), name);
    if (folder === true) await fs.mkdir(target);
    else await (await fs.open(target, 'wx')).close();
    return target;
  }));

  async function ensureVacant(target) {
    try {
      await fs.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    throw new Error('An item with that name already exists.');
  }

  async function movable(filename) {
    const real = await regularTarget(filename);
    if (!grants.rootFor(path.dirname(real)) || grants.roots.some(root => pathKey(root) === pathKey(real))) {
      throw new Error('Choose an item inside the granted folder.');
    }
    return real;
  }

  handle('fs:rename', mutate(async (filename, name) => {
    const real = await movable(filename);
    const target = childPath(path.dirname(real), name);
    await ensureVacant(target);
    await fs.rename(real, target);
    return target;
  }));

  handle('fs:transfer', mutate(async (filename, directory, move) => {
    const source = move === true ? await movable(filename) : await regularTarget(filename);
    const target = childPath(await regularTarget(directory), path.basename(source));
    const relative = path.relative(source, target);
    if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error('Choose a destination outside the source.');
    }
    if (move === true) {
      if (!await confirm('Move item', 'Move ' + path.basename(source) + ' to ' + directory + '?', 'Move Item')) return null;
      await ensureVacant(target);
      await fs.rename(source, target);
    } else {
      await ensureVacant(target);
      const staging = await fs.mkdtemp(path.join(path.dirname(target), '.jovterm-copy-'));
      const staged = path.join(staging, 'item');
      try {
        await fs.cp(source, staged, { recursive: true, force: false, errorOnExist: true, filter: async item => {
          return !(await fs.lstat(item)).isSymbolicLink();
        } });
        if ((await fs.lstat(staged)).isFile()) await fs.link(staged, target);
        else {
          await ensureVacant(target);
          await fs.rename(staged, target);
        }
      } finally {
        await fs.rm(staging, { recursive: true, force: true });
      }
    }
    return target;
  }));

  handle('fs:trash', mutate(async filename => {
    const real = await movable(filename);
    const bin = process.platform === 'win32' ? ['Recycle item', 'the Recycle Bin', 'Recycle Item'] : ['Move to Trash', 'the Trash', 'Move to Trash'];
    if (!await confirm(bin[0], 'Move ' + path.basename(real) + ' to ' + bin[1] + '?', bin[2])) return false;
    await shell.trashItem(real);
    return true;
  }));
  async function watchPath(lease, directory, file) {
    if (!isId(lease) || !isLocalPath(directory)) return;
    const request = {};
    pendingWatches.set(lease, request);
    let resolved;
    try {
      resolved = await grants.check(directory, file === true);
      if (file === true) resolved = path.dirname(resolved);
      if (pendingWatches.get(lease) !== request) return;
    } finally {
      if (pendingWatches.get(lease) === request) pendingWatches.delete(lease);
    }
    release(lease);
    const key = pathKey(resolved);
    let entry = watchers.get(key);
    if (!entry) {
      if (watchers.size >= 256) throw new Error('Too many folders are being watched.');
      let timer;
      let all = false;
      const changed = new Set();
      const watcher = fsSync.watch(resolved, { persistent: false }, (_, name) => {
        if (typeof name !== 'string' || changed.size >= 64) all = true;
        else if (!all) changed.add(pathKey(name));
        timer ??= setTimeout(() => {
          timer = undefined;
          if (watchers.get(key) !== entry) return;
          send('fs:changed', resolved, all ? null : [...changed]);
          all = false;
          changed.clear();
        }, 250);
      });
      watcher.on('error', () => {
        if (watchers.get(key) !== entry) return;
        for (const id of [...entry.leases]) release(id);
        send('fs:changed', resolved);
      });
      entry = { watcher, leases: new Set(), clear: () => clearTimeout(timer) };
      watchers.set(key, entry);
    }
    entry.leases.add(lease);
    leases.set(lease, key);
  }

  function unwatchPath(lease) {
    pendingWatches.delete(lease);
    if (isId(lease)) release(lease);
  }

  handle('fs:watch', watchPath);
  handle('fs:unwatch', unwatchPath);

  function release(lease) {
    const key = leases.get(lease);
    if (!key) return;
    leases.delete(lease);
    const entry = watchers.get(key);
    entry?.leases.delete(lease);
    if (entry && !entry.leases.size) {
      entry.clear();
      entry.watcher.close();
      watchers.delete(key);
    }
  }

  return {
    watchPath, unwatchPath,
    stopAll() {
      pendingWatches.clear();
      for (const lease of [...searches.keys()]) cancelFind(lease);
      for (const lease of [...leases.keys()]) release(lease);
    },
    stats: () => ({ watchers: watchers.size }),
  };
};
// The program and arguments that open `real` in a chosen app, or null when the user cancels the choice.
async function openWithCommand(real, { platform, chooseApp }) {
  if (platform === 'win32') return [path.win32.join(system, 'System32', 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', real]];
  if (platform !== 'darwin') throw new Error('Open With is available on Windows and macOS.');
  const app = await chooseApp();
  if (!app) return null;
  if (!path.isAbsolute(app) || !/\.app$/i.test(app)) throw new Error('Choose an application.');
  return ['/usr/bin/open', ['-a', app, real]];
}

module.exports.readFile = readFile;
module.exports.findFiles = findFiles;
module.exports.openWithCommand = openWithCommand;
module.exports.validName = validName;
