'use strict';
// Unpacks the tar stream of `docker cp <container>:<path> -` into a local folder. A container can hold
// anything, so the archive is untrusted: it only creates new files and folders under the target, never links
// (a second name of a file it already made becomes a copy of that file),
// and anything it cannot place there is an error. Go's archive/tar writes the stream, so this reads ustar,
// PAX and the GNU long names and sizes.
const fs = require('node:fs/promises');
const path = require('node:path');
const { isLocalPath, localChildPath } = require('./util');

const blockSize = 512;
const gibibyte = 1024 * 1024 * 1024;
const extendedLimit = 1024 * 1024;
const pathLimit = 4096;
const trailingLimit = 1024 * 1024;
const zeroBlock = Buffer.alloc(blockSize);
// ignoreBOM keeps a leading U+FEFF, which is part of the name, instead of dropping it.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const damaged = detail => new Error('The copy could not be read: ' + detail);
const incomplete = () => new Error('The copy ended before it was complete.');

// Names in messages come from the container: bounded, without control or direction characters.
function shown(name) {
  const text = name.replace(/[\p{Cc}\p{Cf}]/gu, '?');
  return '"' + (text.length > 200 ? text.slice(0, 200) + '…' : text) + '"';
}

function checkCancel(budget) {
  if (budget.cancelled) throw new Error('The copy was cancelled.');
}

// Pulls a chunk only when the last one is used up, so a pending write holds the producer back.
function createReader(source, budget) {
  const iterator = source[Symbol.asyncIterator]();
  let chunk = zeroBlock.subarray(0, 0);
  let ended = false;

  // Up to `limit` bytes, or null when the stream has ended.
  async function take(limit) {
    while (!chunk.length) {
      if (ended) return null;
      checkCancel(budget);
      let next;
      try {
        next = await iterator.next();
      } catch (error) {
        ended = true;
        throw error;
      }
      if (next.done) ended = true;
      else chunk = next.value;
    }
    checkCancel(budget);
    const part = chunk.subarray(0, limit);
    chunk = chunk.subarray(part.length);
    return part;
  }

  // Passes exactly `size` bytes to `use`, one piece at a time.
  async function each(size, use) {
    for (let left = size; left > 0;) {
      const part = await take(left);
      if (!part) throw incomplete();
      await use?.(part);
      left -= part.length;
    }
  }

  async function read(size) {
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    await each(size, part => { offset += part.copy(buffer, offset); });
    return buffer;
  }

  return {
    take,
    each,
    read,
    // Entry data is padded to whole blocks.
    pad: size => each((blockSize - size % blockSize) % blockSize),
    // Lets the producer clean up when extraction stops early. Its own failure must not hide the first one.
    async close() {
      if (ended) return;
      ended = true;
      try { await iterator.return?.(); } catch {}
    },
  };
}

function untilNul(bytes) {
  const end = bytes.indexOf(0);
  return end < 0 ? bytes : bytes.subarray(0, end);
}

function decodeName(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    throw damaged('the name ' + shown(bytes.toString('utf8')) + ' is unreadable.');
  }
}

function parseOctal(bytes) {
  const text = bytes.toString('latin1').replace(/^[\0 ]+|[\0 ]+$/g, '');
  if (!/^[0-7]*$/.test(text)) throw damaged('its archive has an invalid number.');
  return text ? parseInt(text, 8) : 0;
}

// Octal text, or GNU base-256 (big endian, first bit set) for numbers that do not fit.
function parseNumber(bytes) {
  let value = 0;
  if (bytes[0] & 0x80) {
    // The second bit is the sign.
    if (bytes[0] & 0x40) throw damaged('its archive has a negative number.');
    value = bytes[0] & 0x3f;
    for (const byte of bytes.subarray(1)) {
      value = value * 256 + byte;
      if (!Number.isSafeInteger(value)) break;
    }
  } else value = parseOctal(bytes);
  if (!Number.isSafeInteger(value)) throw damaged('its archive has a number that is too large.');
  return value;
}

function parseHeader(block) {
  let sum = 0;
  // The checksum counts its own field as spaces.
  for (let index = 0; index < blockSize; index++) sum += index >= 148 && index < 156 ? 32 : block[index];
  if (parseOctal(block.subarray(148, 156)) !== sum) throw damaged('its archive has a wrong checksum.');
  return {
    type: String.fromCharCode(block[156]),
    size: parseNumber(block.subarray(124, 136)),
    // Decoded only when no extended header replaces it. GNU headers use the prefix field for other values.
    link: () => untilNul(block.subarray(157, 257)),
    name() {
      const name = decodeName(untilNul(block.subarray(0, 100)));
      const prefix = block.toString('latin1', 257, 263) === 'ustar\0' ? decodeName(untilNul(block.subarray(345, 500))) : '';
      return prefix ? prefix + '/' + name : name;
    },
  };
}

// PAX records are "<length> <key>=<value>\n", where the length counts the whole record. Only the path, size and link
// target matter here. A link target is decoded only for a hard link; other values can be binary and stay undecoded.
function parsePax(data) {
  const values = {};
  for (let start = 0; start < data.length;) {
    const space = data.indexOf(32, start);
    const digits = space < 0 || space - start > 10 ? '' : data.toString('latin1', start, space);
    const end = start + Number(digits);
    const equals = data.indexOf(61, space + 1);
    if (!/^[1-9]\d*$/.test(digits) || end > data.length || equals <= space + 1 || equals >= end - 1 || data[end - 1] !== 10) {
      throw damaged('its archive has an invalid extended header.');
    }
    const key = data.toString('latin1', space + 1, equals);
    const value = data.subarray(equals + 1, end - 1);
    if (key === 'path') values.path = decodeName(value);
    if (key === 'linkpath') values.link = value;
    if (key === 'size') values.size = parseSize(value.toString('latin1'));
    start = end;
  }
  return values;
}

// An empty value takes back an earlier one, so the header's own field counts again.
function parseSize(text) {
  if (!text) return undefined;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw damaged('its archive has an invalid size.');
  return Number(text);
}

// The parts of an entry's path. Only a folder may end with a slash. The system's own separator is refused
// inside a part, which covers the backslash on Windows.
function splitPath(name, folder) {
  if (name.length > pathLimit) throw damaged('the name ' + shown(name) + ' is too long.');
  const parts = (folder ? name.replace(/\/$/, '') : name).split('/');
  if (path.isAbsolute(name) || parts.some(part => !part || part === '.' || part === '..' || part.includes(path.sep) || part.includes('\0'))) {
    throw new Error('The copy contains an item with an unsafe path: ' + shown(name) + '.');
  }
  return parts;
}

// A name that cannot be read matches no file, so its link is left out like any other.
function hardLinkTarget(bytes) {
  try { return utf8.decode(bytes); } catch { return undefined; }
}

// A FileHandle may write less than it was given.
async function writeAll(output, bytes) {
  for (let offset = 0; offset < bytes.length;) {
    offset += (await output.write(bytes, offset, bytes.length - offset)).bytesWritten;
  }
}

// `target` is the path the archive's top entry becomes; its name in the archive is ignored. What was created is
// added to `budget.created` for the caller to roll back.
async function extractTar(source, { target, budget, entryLimit = 10000, byteLimit = gibibyte }) {
  const reader = createReader(source, budget);
  // Folders made here, by their path in the archive. An item is placed only in one of these, so nothing is
  // written through a skipped link or into a folder that was there before.
  const folders = new Map();
  // Files made here, by their path in the archive: { path, size }. Docker sends every further name of a file (a hard
  // link) without its data, and only these can be meant.
  const files = new Map();
  const result = { kind: null, entries: 0, bytes: 0, skipped: 0 };
  let top = null;

  function spend(bytes) {
    checkCancel(budget);
    if (++budget.entries > entryLimit) throw new Error('Copies are limited to ' + entryLimit + ' items.');
    budget.bytes += bytes;
    if (budget.bytes > byteLimit) throw new Error('Copies are limited to ' + (byteLimit === gibibyte ? '1 GiB' : byteLimit + ' bytes') + '.');
    result.entries++;
    result.bytes += bytes;
  }

  function place(parts, name) {
    if (top === null && parts.length === 1) return target;
    if (parts[0] !== top) throw new Error('The copy contains an item outside the copied folder: ' + shown(name) + '.');
    if (parts.length === 1) return target;
    const parent = folders.get(parts.slice(0, -1).join('/'));
    if (!parent) throw new Error('The copy contains an item whose folder was not copied: ' + shown(name) + '.');
    try {
      return localChildPath(parent, parts.at(-1));
    } catch {
      throw new Error('The name of ' + shown(name) + ' cannot be used on this computer.');
    }
  }

  // Both ways of creating an item fail when the name is taken. Below the top, only this copy fills the folder.
  async function create(action, first, name) {
    try {
      return await action();
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (first) throw new Error('An item with that name already exists.');
      throw new Error('An item named ' + shown(name) + ' appears twice in the copy, or its name differs from another only in upper and lower case.');
    }
  }

  async function extractEntry(type, name, size, link) {
    const folder = type === '5' || (type === '\0' && name.endsWith('/'));
    const file = !folder && (type === '0' || type === '\0');
    // As in Go, links, devices, folders and pipes carry no data, whatever their size field says.
    const length = folder || /[1-6]/.test(type) ? 0 : size;
    const parts = splitPath(name, !file);
    const first = top === null;
    const written = place(parts, name);
    if (first) {
      if (!file && !folder) throw new Error('Only files and folders can be copied, not links.');
      top = parts[0];
      result.kind = folder ? 'folder' : 'file';
    }
    if (folder) {
      const key = parts.join('/');
      spend(0);
      if (folders.has(key)) return;
      await create(() => fs.mkdir(written), first, name);
      budget.created.push(written);
      folders.set(key, written);
      return;
    }
    const original = type === '1' ? files.get(hardLinkTarget(link)) : undefined;
    if (original) {
      spend(original.size);
      await (await create(() => fs.open(written, 'wx'), first, name)).close();
      budget.created.push(written);
      await fs.copyFile(original.path, written);
      files.set(parts.join('/'), { path: written, size: original.size });
      return;
    }
    if (!file) {
      result.skipped++;
      await reader.each(length);
      return reader.pad(length);
    }
    spend(length);
    const output = await create(() => fs.open(written, 'wx'), first, name);
    budget.created.push(written);
    try {
      await reader.each(length, part => writeAll(output, part));
    } finally {
      await output.close();
    }
    files.set(parts.join('/'), { path: written, size: length });
    return reader.pad(length);
  }

  async function readExtended(size) {
    if (size > extendedLimit) throw damaged('its archive has an extended header that is too large.');
    const data = await reader.read(size);
    await reader.pad(size);
    return data;
  }

  try {
    if (!isLocalPath(target)) throw new Error('Choose a local path.');
    let common = {};
    let own = {};
    let longName = '';
    let longLink;
    // An extended header describes the entry after it, so the archive cannot end there.
    let pending = false;
    for (;;) {
      const block = await reader.read(blockSize);
      if (block.equals(zeroBlock)) {
        if (!(await reader.read(blockSize)).equals(zeroBlock)) throw damaged('its archive has an empty header.');
        if (pending) throw incomplete();
        break;
      }
      const header = parseHeader(block);
      if (header.type === 'g') Object.assign(common, parsePax(await readExtended(header.size)));
      else if (header.type === 'x') own = parsePax(await readExtended(header.size));
      else if (header.type === 'L') longName = decodeName(untilNul(await readExtended(header.size)));
      else if (header.type === 'K') longLink = untilNul(await readExtended(header.size));
      else {
        const values = { ...common, ...own };
        await extractEntry(header.type, longName || values.path || header.name(), values.size ?? header.size, longLink || values.link || header.link());
        own = {};
        longName = '';
        longLink = undefined;
        pending = false;
        continue;
      }
      if (header.type !== 'g') pending = true;
    }
    if (top === null) throw new Error('The copy contains no file or folder.');
    // Lets the producer finish by itself after the end marker; one that keeps sending is stopped.
    for (let left = trailingLimit; left > 0;) {
      const part = await reader.take(left);
      if (!part) break;
      left -= part.length;
    }
    return result;
  } finally {
    await reader.close();
  }
}

module.exports = { extractTar };
