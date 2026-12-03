'use strict';
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { dialog, shell } = require('electron');
const { isId, isLocalPath } = require('./util');

const listLimit = 10000;
const previewLimit = 256 * 1024;
const editLimit = 1024 * 1024;
const imageLimit = 4 * 1024 * 1024;
const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon'],
]);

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
    const { size } = info;
    const name = path.basename(filename);
    const base = { name, path: filename, size, mtime: info.mtimeMs, revision: fileRevision(info) };
    const mime = imageTypes.get(path.extname(filename).toLowerCase());
    if (mime) {
      if (size > imageLimit) throw new Error('Image previews are limited to 4 MiB.');
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, 0);
      return { ...base, image: 'data:' + mime + ';base64,' + buffer.subarray(0, bytesRead).toString('base64') };
    }
    const head = Buffer.alloc(Math.min(size, 8192));
    const sample = await file.read(head, 0, head.length, 0);
    const prefix = head.subarray(0, sample.bytesRead);
    const encoding = prefix[0] === 255 && prefix[1] === 254 ? 'utf16le'
      : prefix[0] === 254 && prefix[1] === 255 ? 'utf16be'
      : prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 'utf8bom' : 'utf8';
    const utf16 = encoding.startsWith('utf16');
    const binary = !utf16 && prefix.includes(0);
    const limit = binary ? 8192 : tail || size > editLimit ? previewLimit : editLimit;
    let offset = tail && !binary ? Math.max(0, size - limit) : 0;
    if (utf16) offset -= offset % 2;
    const buffer = Buffer.alloc(Math.min(size - offset, limit));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const data = buffer.subarray(0, bytesRead);
    if (binary) return { ...base, hex: data.toString('hex'), truncated: size > bytesRead };
    let text;
    let editable = offset === 0 && bytesRead === size;
    const codec = utf16 ? encoding : 'utf-8';
    try {
      text = new TextDecoder(codec, { fatal: editable }).decode(data);
    } catch {
      text = new TextDecoder('windows-1252').decode(data);
      editable = false;
    }
    if (offset && text.includes('\n')) text = text.slice(text.indexOf('\n') + 1);
    return {
      ...base, text, truncated: offset > 0 || bytesRead < size, offset,
      encoding: editable || offset || bytesRead < size ? encoding : 'windows-1252',
      editable, eol: text.includes('\r\n') ? 'crlf' : 'lf',
    };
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
  handle('fs:confirm-discard', () => confirm('Unsaved changes', 'Discard unsaved changes?', 'Discard Changes'));

  handle('fs:write', mutate(async (filename, text, revision, encoding) => {
    if (typeof text !== 'string' || text.length > editLimit || typeof revision !== 'string' || revision.length > 160 || !['utf8', 'utf8bom', 'utf16le', 'utf16be'].includes(encoding)) {
      throw new Error('Invalid editor save.');
    }
    const real = await regularTarget(filename, true);
    const info = await fs.stat(real);
    if (!info.isFile() || info.size > editLimit) throw new Error('Choose a regular file up to 1 MiB.');
    const utf16 = encoding.startsWith('utf16');
    const body = Buffer.from(text, utf16 ? 'utf16le' : 'utf8');
    const bom = encoding === 'utf16be' ? [254, 255] : encoding === 'utf16le' ? [255, 254]
      : encoding === 'utf8bom' ? [239, 187, 191] : [];
    if (body.length + bom.length > editLimit) throw new Error('The edited file exceeds 1 MiB.');
    if (encoding === 'utf16be') body.swap16();
    const temporary = path.join(path.dirname(real), '.jovterm-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, Buffer.concat([Buffer.from(bom), body]), { mode: info.mode, flag: 'wx' });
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
