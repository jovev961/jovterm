'use strict';
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const { system, isId, isLocalPath } = require('./util');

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

module.exports = function registerFiles({ handle, send, grants, getWindow }) {
  const watchers = new Map();
  const leases = new Map();
  const pendingWatches = new Map();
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
    if (original.toLowerCase() !== real.toLowerCase()) throw new Error('Operations through links are unavailable.');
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

  function childPath(directory, name) {
    if (!isLocalPath(directory) || typeof name !== 'string' || !name || name.length > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
      throw new Error('Enter a valid file or folder name.');
    }
    return path.join(directory, name);
  }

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
  // Shows the item selected in Windows File Explorer.
  handle('fs:reveal', async filename => {
    if (!isLocalPath(filename)) throw new Error('Choose a local path.');
    shell.showItemInFolder(await grants.check(path.resolve(filename), true));
  });
  // Opens the Windows "How do you want to open this file?" chooser for one granted file.
  handle('fs:open-with', async filename => {
    if (!isLocalPath(filename)) throw new Error('Choose a local file.');
    const real = await grants.check(path.resolve(filename), true);
    if (!(await fs.stat(real)).isFile()) throw new Error('Choose a file.');
    await new Promise((resolve, reject) => {
      const child = spawn(path.join(system, 'System32', 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', real], {
        detached: true, stdio: 'ignore', windowsHide: false,
      });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  });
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
    if (!grants.rootFor(path.dirname(real)) || grants.roots.some(root => root.toLowerCase() === real.toLowerCase())) {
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
    if (!await confirm('Recycle item', 'Move ' + path.basename(real) + ' to the Recycle Bin?', 'Recycle Item')) return false;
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
    const key = resolved.toLowerCase();
    let entry = watchers.get(key);
    if (!entry) {
      if (watchers.size >= 256) throw new Error('Too many folders are being watched.');
      let timer;
      let all = false;
      const changed = new Set();
      const watcher = fsSync.watch(resolved, { persistent: false }, (_, name) => {
        if (typeof name !== 'string' || changed.size >= 64) all = true;
        else if (!all) changed.add(name.toLowerCase());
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
      for (const lease of [...leases.keys()]) release(lease);
    },
    stats: () => ({ watchers: watchers.size }),
  };
};
module.exports.readFile = readFile;
