'use strict';
const path = require('node:path');

// Shared by the local and SFTP file providers so both apply the same read limits, encoding
// detection and save encoding.
const previewLimit = 256 * 1024;
const editLimit = 1024 * 1024;
const imageLimit = 4 * 1024 * 1024;
const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon'],
]);
const encodings = ['utf8', 'utf8bom', 'utf16le', 'utf16be'];

// `base` holds name, path, size, mtime and revision. `read(buffer, position)` fills the buffer from
// `position` and returns the number of bytes read. `extname` picks the path flavor.
async function readContent(base, read, tail = false, extname = path.extname) {
  const { size } = base;
  const mime = imageTypes.get(extname(base.path).toLowerCase());
  if (mime) {
    if (size > imageLimit) throw new Error('Image previews are limited to 4 MiB.');
    const buffer = Buffer.alloc(size);
    const bytesRead = await read(buffer, 0);
    return { ...base, image: 'data:' + mime + ';base64,' + buffer.subarray(0, bytesRead).toString('base64') };
  }
  const head = Buffer.alloc(Math.min(size, 8192));
  const prefix = head.subarray(0, await read(head, 0));
  const encoding = prefix[0] === 255 && prefix[1] === 254 ? 'utf16le'
    : prefix[0] === 254 && prefix[1] === 255 ? 'utf16be'
    : prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 'utf8bom' : 'utf8';
  const utf16 = encoding.startsWith('utf16');
  const binary = !utf16 && prefix.includes(0);
  const limit = binary ? 8192 : tail || size > editLimit ? previewLimit : editLimit;
  let offset = tail && !binary ? Math.max(0, size - limit) : 0;
  if (utf16) offset -= offset % 2;
  const buffer = Buffer.alloc(Math.min(size - offset, limit));
  const bytesRead = await read(buffer, offset);
  const data = buffer.subarray(0, bytesRead);
  if (binary) return { ...base, hex: data.toString('hex'), truncated: size > bytesRead };
  let text;
  let editable = offset === 0 && bytesRead === size;
  const codec = encoding === 'utf16le' ? 'utf-16le' : encoding === 'utf16be' ? 'utf-16be' : 'utf-8';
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
}

// Validates an editor save and returns the bytes to write.
function encodeText(text, revision, encoding) {
  if (typeof text !== 'string' || text.length > editLimit || typeof revision !== 'string' || revision.length > 160 || !encodings.includes(encoding)) {
    throw new Error('Invalid editor save.');
  }
  const utf16 = encoding.startsWith('utf16');
  const body = Buffer.from(text, utf16 ? 'utf16le' : 'utf8');
  const bom = encoding === 'utf16be' ? [254, 255] : encoding === 'utf16le' ? [255, 254]
    : encoding === 'utf8bom' ? [239, 187, 191] : [];
  if (body.length + bom.length > editLimit) throw new Error('The edited file exceeds 1 MiB.');
  if (encoding === 'utf16be') body.swap16();
  return Buffer.concat([Buffer.from(bom), body]);
}

module.exports = { readContent, encodeText, previewLimit, editLimit, imageLimit, imageTypes };
