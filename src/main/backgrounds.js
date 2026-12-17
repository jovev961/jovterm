'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { Readable } = require('node:stream');
const crypto = require('node:crypto');
const { fetchLink } = require('./media-links');

// Background images and videos. A chosen file is copied into the app's own folder under a random name,
// so the renderer never names a path and the internal scheme can serve nothing but these copies.
const scheme = 'jov-media';
const types = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
};
const limits = { image: 64 * 1024 * 1024, video: 512 * 1024 * 1024 };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|gif|webp|avif|bmp|mp4|m4v|webm)$/;

function mediaKind(id) {
  return /\.(mp4|m4v|webm)$/.test(id) ? 'video' : 'image';
}

function size(bytes) {
  return Math.round(bytes / 1024 / 1024) + ' MB';
}

// Parses a single byte range. Returns null for a range that cannot be satisfied.
function byteRange(header, length) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2])) return { start: 0, end: length - 1, partial: false };
  let start;
  let end;
  if (match[1]) {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
  } else {
    start = Math.max(0, length - Number(match[2]));
    end = length - 1;
  }
  return start <= end && start < length ? { start, end, partial: true } : null;
}

function registerBackgrounds({ handle, protocol, dialog, getWindow, directory }) {
  handle('background:choose', async () => {
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose a background image or video', properties: ['openFile'],
      filters: [{ name: 'Images and videos', extensions: Object.keys(types) }],
    });
    if (result.canceled) return null;
    const source = result.filePaths[0];
    const extension = path.extname(source).slice(1).toLowerCase();
    if (!Object.hasOwn(types, extension)) throw new Error('Choose a PNG, JPEG, GIF, WebP, AVIF, BMP, MP4, or WebM file.');
    const info = await fs.stat(source);
    if (!info.isFile()) throw new Error('Choose a file.');
    const id = crypto.randomUUID() + '.' + extension;
    const kind = mediaKind(id);
    if (info.size > limits[kind]) throw new Error('Choose a ' + kind + ' under ' + size(limits[kind]) + '.');
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, id);
    await fs.copyFile(source, target + '.tmp');
    await fs.rename(target + '.tmp', target);
    return { id, kind, name: path.basename(source).slice(0, 120) };
  });

  // Removes copies no setting, saved workspace, or session refers to.
  handle('background:prune', async keep => {
    if (!Array.isArray(keep) || keep.length > 1024) return;
    const wanted = new Set(keep.filter(id => typeof id === 'string' && idPattern.test(id)));
    let names;
    try { names = await fs.readdir(directory); } catch { return; }
    // Unfinished downloads from an earlier run are removed too; none can be in progress at launch.
    await Promise.all(names.filter(name => (idPattern.test(name) && !wanted.has(name)) || /\.download$|\.yt\./.test(name))
      .map(name => fs.rm(path.join(directory, name), { force: true }).catch(() => {})));
  });

  // The saved copies with their sizes, for the background library.
  handle('background:list', async () => {
    let names;
    try { names = await fs.readdir(directory); } catch { return []; }
    const found = await Promise.all(names.filter(name => idPattern.test(name)).slice(0, 1024).map(async id => {
      try {
        const info = await fs.stat(path.join(directory, id));
        return info.isFile() ? { id, size: info.size } : null;
      } catch { return null; }
    }));
    return found.filter(Boolean);
  });

  // Deletes one saved copy the user removed from the library.
  handle('background:remove', async id => {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Unknown background.');
    await fs.rm(path.join(directory, id), { force: true });
  });

  // One link download at a time. A new one or Cancel stops the previous one; ten minutes is the limit.
  let download;
  handle('background:fetch', async value => {
    download?.abort();
    const controller = new AbortController();
    download = controller;
    try {
      return await fetchLink(value, { directory, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000)]) });
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Download cancelled.');
      if (error?.name === 'TimeoutError') throw new Error('The download took longer than ten minutes.');
      throw new Error(error?.message || 'The download failed.');
    } finally {
      if (download === controller) download = undefined;
    }
  });
  handle('background:cancel', () => { download?.abort(); });

  protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    const id = url.hostname === 'media' ? url.pathname.slice(1) : '';
    if (!idPattern.test(id)) return new Response(null, { status: 404 });
    const filename = path.join(directory, id);
    let info;
    try { info = await fs.stat(filename); } catch { return new Response(null, { status: 404 }); }
    const range = byteRange(request.headers.get('range'), info.size);
    if (!range) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + info.size } });
    const headers = {
      'content-type': types[path.extname(id).slice(1)], 'content-length': String(range.end - range.start + 1),
      'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
    };
    if (range.partial) headers['content-range'] = 'bytes ' + range.start + '-' + range.end + '/' + info.size;
    if (info.size === 0) return new Response(null, { status: 200, headers });
    const body = Readable.toWeb(createReadStream(filename, { start: range.start, end: range.end }));
    return new Response(body, { status: range.partial ? 206 : 200, headers });
  });
}

registerBackgrounds.scheme = scheme;
registerBackgrounds.idPattern = idPattern;
registerBackgrounds.types = types;
registerBackgrounds.byteRange = byteRange;
registerBackgrounds.mediaKind = mediaKind;
// Must be registered before the app is ready. `stream` lets video seek and loop through range requests.
// `corsEnabled` and the allow-origin header let the app window read its backgrounds' pixels to keep text
// readable over them. The scheme is handled only in the app window's session; the Browser block's
// partition cannot reach it.
registerBackgrounds.privilegedScheme = { scheme, privileges: { standard: true, secure: true, stream: true, corsEnabled: true } };
registerBackgrounds.byteRange = byteRange;
registerBackgrounds.idPattern = idPattern;
module.exports = registerBackgrounds;
