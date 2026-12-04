'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const net = require('node:net');
const { execFile } = require('node:child_process');

// Downloads a background from a pasted link: a direct image or video, a page that names one in its preview
// tags (Pinterest pins among them), or, if yt-dlp is installed, a video page it understands. Every request
// is https only, carries no cookies, refuses this computer and the local network at each redirect, and is
// bounded in size and time. The saved file is identified by its bytes, never by the link or the server.
const maxPage = 3 * 1024 * 1024;
const maxMedia = 512 * 1024 * 1024;
const maxImage = 64 * 1024 * 1024;
const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

function privateAddress(host) {
  const version = net.isIP(host);
  if (version === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (version === 6) {
    const value = host.toLowerCase();
    return value === '::' || value === '::1' || /^(fc|fd|fe[89ab])/.test(value) || value.startsWith('::ffff:');
  }
  return false;
}

function checkUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('Paste a link.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('That is not a valid link.'); }
  if (url.protocol !== 'https:') throw new Error('Use an https:// link.');
  if (url.username || url.password) throw new Error('Links with a user name or password are not downloaded.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(localhost|local|internal|home|lan)$/.test(host) || !host.includes('.') && !net.isIP(host) || privateAddress(host)) {
    throw new Error('Links to this computer or the local network are not downloaded.');
  }
  return url;
}

// Identifies a supported image or video from its first bytes.
function sniff(bytes) {
  const text = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && text(1, 4) === 'PNG') return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (text(0, 4) === 'GIF8') return 'gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (text(0, 2) === 'BM' && bytes.readUInt32LE?.(2) > 26) return 'bmp';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  if (text(4, 8) === 'ftyp') {
    const brand = text(8, 12);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (/^(iso\d|isom|mp4[12]|avc1|M4V |dash|mmp4|msnv|3gp\d|f4v )$/.test(brand)) return 'mp4';
  }
  return null;
}

function decodeEntities(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Pinterest serves smaller copies under a size folder; `originals` holds the uploaded file.
function pinterestSizes(value) {
  const match = /^(https:\/\/i\.pinimg\.com\/)(?:\d+x\d*|originals)\/(.+)$/.exec(value);
  if (!match) return [value];
  return [...new Set([match[1] + 'originals/' + match[2], match[1] + '736x/' + match[2], value])];
}

// Media a page names for previews and sharing, best first: videos, then full-size images.
function mediaCandidates(html, base) {
  const unescaped = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const videos = [...new Set(unescaped.match(/https:\/\/v\d*\.pinimg\.com\/videos\/[^"'\s\\<>]+?\.mp4/g) || [])]
    .sort((a, b) => (Number(/(\d+)p/i.exec(b)?.[1]) || 0) - (Number(/(\d+)p/i.exec(a)?.[1]) || 0));
  const meta = new Map();
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const attributes = {};
    for (const [, name, , double, single] of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attributes[name.toLowerCase()] = decodeEntities(double ?? single);
    const key = (attributes.property || attributes.name || '').toLowerCase();
    if (key && attributes.content && !meta.has(key)) meta.set(key, attributes.content);
  }
  const named = ['og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream', 'og:image:secure_url', 'og:image', 'twitter:image']
    .map(key => meta.get(key)).filter(Boolean);
  const absolute = value => { try { return new URL(value, base).href; } catch { return null; } };
  return [...new Set([...videos, ...named].map(absolute).filter(Boolean).flatMap(pinterestSizes))].slice(0, 12);
}

async function request(start, signal, accept) {
  let url = start;
  for (let hop = 0; hop < 6; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal, headers: { 'user-agent': userAgent, accept, 'accept-language': 'en' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw new Error('The site redirected without a destination.');
      url = checkUrl(new URL(next, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('The site answered ' + response.status + (response.status === 403 ? ' (access refused).' : '.'));
    }
    return { response, url };
  }
  throw new Error('The link redirected too many times.');
}

async function readText(response, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    chunks.push(chunk);
    if (total >= limit) { await response.body.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8');
}

async function adopt(temporary, directory) {
  const handle = await fs.open(temporary);
  let head;
  let size;
  try {
    head = Buffer.alloc(32);
    await handle.read(head, 0, 32, 0);
    size = (await handle.stat()).size;
  } finally { await handle.close(); }
  const extension = sniff(head);
  const kind = ['mp4', 'webm'].includes(extension) ? 'video' : 'image';
  if (!extension || (kind === 'image' && size > maxImage)) {
    await fs.rm(temporary, { force: true });
    throw new Error(extension ? 'The image is larger than 64 MB.' : 'The link did not lead to an image or video JovTerm can show.');
  }
  const id = crypto.randomUUID() + '.' + extension;
  await fs.rename(temporary, path.join(directory, id));
  return { id, kind };
}

async function save(response, directory) {
  if (Number(response.headers.get('content-length')) > maxMedia) {
    await response.body?.cancel();
    throw new Error('The file is larger than 512 MB.');
  }
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, crypto.randomUUID() + '.download');
  const file = await fs.open(temporary, 'w');
  try {
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > maxMedia) throw new Error('The file is larger than 512 MB.');
      await file.write(chunk);
    }
  } catch (error) {
    await file.close();
    await fs.rm(temporary, { force: true });
    throw error;
  }
  await file.close();
  return adopt(temporary, directory);
}

const isMedia = response => /^(image|video)\/|^application\/octet-stream|^binary\//i.test(response.headers.get('content-type') || '');

function run(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr: String(stderr || '') }));
      else resolve(String(stdout));
    });
  });
}

let ytDlpVersion;
async function ytDlpAvailable() {
  ytDlpVersion ??= run('yt-dlp', ['--version'], { timeout: 8000 }).then(() => true, () => false);
  const available = await ytDlpVersion;
  if (!available) ytDlpVersion = undefined;
  return available;
}

// yt-dlp gets the link as a single argument after `--`, ignores user configuration, and writes one file.
async function viaYtDlp(url, directory, signal) {
  await fs.mkdir(directory, { recursive: true });
  const stem = crypto.randomUUID();
  try {
    await run('yt-dlp', [
      '--ignore-config', '--no-playlist', '--quiet', '--no-warnings', '--no-progress', '--no-part', '--no-mtime',
      '--max-filesize', '512M', '-f', 'b[ext=mp4]/bv*[ext=mp4]/b[ext=webm]/bv*[ext=webm]/b',
      '-o', path.join(directory, stem + '.yt.%(ext)s'), '--', url.href,
    ], { signal, timeout: 10 * 60 * 1000 });
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = /ERROR: (.+)/.exec(error.stderr || '')?.[1]?.trim();
    throw new Error('yt-dlp could not download it' + (reason ? ': ' + reason.slice(0, 200) : '.'));
  } finally {
    for (const name of await fs.readdir(directory).catch(() => [])) {
      if (name.startsWith(stem + '.yt.') && /\.(part|ytdl|temp)$/.test(name)) await fs.rm(path.join(directory, name), { force: true });
    }
  }
  const produced = (await fs.readdir(directory)).find(name => name.startsWith(stem + '.yt.'));
  if (!produced) throw new Error('yt-dlp did not produce a file.');
  return adopt(path.join(directory, produced), directory);
}

// A pin can link to the page it was saved from, which often has the creator's sharper original. Only the
// first pin record counts, which is the pin itself; related pins come later in the page.
function pinSource(html, page) {
  if (!/(^|\.)pinterest\.[a-z.]+$/.test(page.hostname)) return undefined;
  const unescaped = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const link = /"link":(null|"([^"]{1,2048})"),"linkDomain"/.exec(unescaped)?.[2];
  if (!link) return undefined;
  try {
    const url = checkUrl(decodeEntities(link));
    return /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/.test(url.hostname) ? undefined : { url: url.href, domain: url.hostname.replace(/^www\./, '') };
  } catch { return undefined; }
}

function displayName(url) {
  const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) || '').replace(/[\x00-\x1f\x7f]/g, '');
  return (url.hostname.replace(/^www\./, '') + (last ? ' · ' + last : '')).slice(0, 120);
}

async function fetchLink(value, { directory, signal }) {
  const start = checkUrl(value);
  const name = displayName(start);
  const { response, url } = await request(start, signal, 'text/html,image/*,video/*;q=0.9,*/*;q=0.5');
  if (isMedia(response)) return { ...(await save(response, directory)), name };
  let lastError;
  if (/html|xml/i.test(response.headers.get('content-type') || '')) {
    const html = await readText(response, maxPage);
    const source = pinSource(html, url);
    for (const candidate of mediaCandidates(html, url)) {
      try {
        const found = await request(checkUrl(candidate), signal, 'image/*,video/*;q=0.9,*/*;q=0.5');
        if (!isMedia(found.response)) { await found.response.body?.cancel(); continue; }
        return { ...(await save(found.response, directory)), name, source };
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
    }
  } else await response.body?.cancel();
  if (await ytDlpAvailable()) return { ...(await viaYtDlp(url, directory, signal)), name };
  throw new Error((lastError ? lastError.message + ' ' : 'No image or video was found on that page. ') +
    'For video pages, install yt-dlp (winget install yt-dlp) and try again.');
}

module.exports = { fetchLink, checkUrl, sniff, mediaCandidates, pinterestSizes, privateAddress, pinSource };
