'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isId, which, run: runFile } = require('./util');
const backgrounds = require('./backgrounds');

// Phone access to shared terminals. Off until the user turns it on in Settings → Phone. Then a small HTTP
// server listens on 127.0.0.1 only, and Tailscale Serve (when installed and running) publishes it inside the
// user's tailnet over HTTPS on port 8443; never Funnel, never a public address.
//
// What a phone can do is fixed here and nowhere else: list the terminals the user shared, watch one (Server-
// Sent Events), and type into one shared as "Can type". There is no other route into the app. A phone must be
// paired first with a one-time code from the desktop (shown as a QR code, valid five minutes); it then holds
// a random device secret in an HttpOnly cookie, kept only in memory here, so quitting JovTerm unpairs every
// phone. Until then the phone may close the page and come back: its cookie outlives the page. Requests through Tailscale Serve must also carry the user's own Tailscale login.
const localPort = 47821;
const servePort = 8443;
const pairingLifetime = 5 * 60 * 1000;
// How long the phone's browser keeps its cookie; every visit starts the time again. A cookie without this goes when
// the page or the browser closes. The secret is worth nothing once JovTerm quits or the device is revoked.
const cookieLifetime = 30 * 24 * 60 * 60;
const deviceLimit = 8;
const viewerLimit = 16;
const inputLimit = 4096;
const inputRate = 32 * 1024;
const viewerBufferLimit = 1024 * 1024;
const snapshotLimit = 4 * 1024 * 1024;
const snapshotTimeout = 3000;
const heartbeat = 20000;
const activityLimit = 50;

const root = path.join(__dirname, '..', '..');
const assets = {
  '/': ['share/index.html', 'text/html; charset=utf-8'],
  '/client.js': ['share/client.js', 'text/javascript; charset=utf-8'],
  '/client.css': ['share/client.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['share/manifest.webmanifest', 'application/manifest+json'],
  '/icon.png': ['share/icon.png', 'image/png'],
  '/symbols.ttf': ['assets/fonts/SymbolsNerdFontMono-Regular.ttf', 'font/ttf'],
  '/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript; charset=utf-8'],
  '/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css; charset=utf-8'],
  '/addon-unicode11.js': ['node_modules/@xterm/addon-unicode11/lib/addon-unicode11.js', 'text/javascript; charset=utf-8'],
};
// xterm.js adds <style> elements for its theme and cell sizes, so inline styles are allowed; scripts are not.
const securityHeaders = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const text = (value, limit) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);
const hash = value => crypto.createHash('sha256').update(value).digest();
const randomToken = () => crypto.randomBytes(32).toString('base64url');
function sameSecret(a, b) {
  const left = hash(String(a));
  const right = hash(String(b));
  return crypto.timingSafeEqual(left, right);
}

// A short device label from the browser's User-Agent; it names the phone in Settings and the audit list.
function deviceLabel(agent, person) {
  const kind = /iPad/.test(agent) ? 'iPad' : /iPhone/.test(agent) ? 'iPhone' : /Android/.test(agent) ? 'Android phone'
    : /Macintosh/.test(agent) ? 'Mac browser' : /Windows/.test(agent) ? 'Windows browser' : 'Browser';
  return person ? kind + ' (' + text(person, 60) + ')' : kind;
}

// The Tailscale CLI: on PATH, or inside the macOS app, or in its Windows install folder.
async function findTailscale(platform = process.platform) {
  const found = await which('tailscale', true).catch(() => null);
  if (found) return found;
  const candidates = platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : platform === 'win32' ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')] : [];
  return candidates.find(file => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || null;
}

// `tailscale status --json`: whether it runs, this machine's tailnet name and the signed-in login.
function parseTailscaleStatus(json) {
  let status;
  try { status = JSON.parse(json); } catch { return { state: 'error', error: 'Tailscale returned an unreadable status.' }; }
  const backend = String(status?.BackendState || '');
  if (backend !== 'Running') return { state: backend === 'NeedsLogin' ? 'signed-out' : 'stopped', backend: text(backend, 40) };
  const name = String(status?.Self?.DNSName || '').replace(/\.$/, '');
  const login = String(status?.User?.[status?.Self?.UserID]?.LoginName || '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name)) return { state: 'error', error: 'Tailscale has no MagicDNS name for this computer. Turn on MagicDNS and HTTPS certificates in the Tailscale admin console.' };
  return { state: 'running', host: name.toLowerCase(), login: text(login, 200) };
}

// What the phone shows behind a shared terminal, as the desktop shows it: one of the app's own background
// files (by its random id), how it is fitted, turned and dimmed, how see-through the terminal fill is, and the
// terminal colors. Everything is checked here; the file itself is served only through /api/media/<share>.
const themeKeys = ['background', 'foreground', 'cursor', 'selectionBackground', 'black', 'red', 'green', 'yellow', 'blue', 'magenta',
  'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
function cleanLook(look) {
  if (!look || typeof look !== 'object') return null;
  const number = (value, low, high, fallback) => (Number.isFinite(value) ? Math.max(low, Math.min(high, Math.round(value))) : fallback);
  const theme = {};
  for (const key of themeKeys) {
    const value = look.theme?.[key];
    if (typeof value === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) theme[key] = value.slice(0, 7).toLowerCase() + (key === 'selectionBackground' ? value.slice(7, 9) : '');
  }
  const media = typeof look.media === 'string' && backgrounds.idPattern.test(look.media) ? look.media : '';
  return {
    media, kind: media ? backgrounds.mediaKind(media) : null,
    fit: ['cover', 'contain', 'center', 'tile'].includes(look.fit) ? look.fit : 'cover',
    rotate: [0, 90, 180, 270].includes(look.rotate) ? look.rotate : 0,
    dim: number(look.dim, 0, 80, 10), opacity: number(look.opacity, 0, 100, 55),
    chrome: typeof look.chrome === 'string' && /^#[0-9a-f]{6}$/i.test(look.chrome) ? look.chrome.toLowerCase() : '#0d0e12',
    // The character widths the desktop terminal uses, so wide characters line up the same on the phone.
    unicode: look.unicode === '6' ? '6' : '11',
    theme,
  };
}

// The part of a look a phone sees: the file is named only by a version for caching, never by its id.
function publicLook(id, look) {
  if (!look) return null;
  const { media, ...rest } = look;
  return { ...rest, media: media ? '/api/media/' + id + '?v=' + crypto.createHash('sha256').update(media).digest('hex').slice(0, 12) : null };
}

function createShareService({ terminals, send, confirm, mediaDirectory = null, openExternal = async () => {}, run = runFile, locate = findTailscale, port = localPort, now = Date.now }) {
  let server;
  let enabled = false;
  let tailnet = null;
  let pairing = null;
  let accepted = false;
  const devices = new Map();
  const shares = new Map();
  const viewers = new Set();
  const snapshots = new Map();
  const activity = [];

  function changed() { send('share:changed'); }

  function record(kind, device, share) {
    activity.unshift({ time: now(), kind, device: device?.name || '', title: share?.title || '' });
    activity.length = Math.min(activity.length, activityLimit);
    changed();
  }

  // ---- Tailscale ----------------------------------------------------------------------------------------
  async function tailscale(args, timeout = 15000) {
    const cli = await locate();
    if (!cli) throw Object.assign(new Error('Tailscale is not installed.'), { missing: true });
    const { stdout } = await run(cli, args, { timeout, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  }

  // The address found before stays in use until the new answer is in, so Check Again never shuts a phone out.
  async function publish() {
    const found = await findTailnet();
    if (enabled) tailnet = found;
    // Phone access was turned off meanwhile.
    else if (found.state === 'running') await tailscale(['serve', '--https=' + servePort, 'off']).catch(() => {});
  }

  async function findTailnet() {
    try {
      const status = parseTailscaleStatus(await tailscale(['status', '--json']));
      if (status.state !== 'running') {
        return { state: status.state, error: status.state === 'signed-out' ? 'Sign in to Tailscale on this computer.' : status.error || 'Tailscale is not running.' };
      }
      // On a tailnet without Serve, `tailscale serve` prints a link to turn it on and waits until someone does.
      await tailscale(['serve', '--bg', '--https=' + servePort, 'http://127.0.0.1:' + port], 8000);
      return { ...status, url: 'https://' + status.host + ':' + servePort };
    } catch (error) {
      const output = String(error.stdout || '') + '\n' + String(error.stderr || '');
      const link = serveLink(output);
      if (error.missing) return { state: 'missing' };
      if (link) return { state: 'needs-serve', link, error: 'Tailscale Serve is not enabled on your tailnet. Choose Enable Serve…, approve it in the browser, then Check Again.' };
      return { state: 'error', error: text(output.trim() || error.message, 300) };
    }
  }

  async function unpublish() {
    const published = tailnet?.state === 'running';
    tailnet = null;
    if (!published) return;
    await tailscale(['serve', '--https=' + servePort, 'off']).catch(() => {});
  }

  // ---- Requests ------------------------------------------------------------------------------------------
  // A request either comes straight to 127.0.0.1 (a browser on this computer) or through Tailscale Serve, which
  // names the tailnet host and the signed-in user. Anything else (another Host, such as a DNS rebinding page,
  // or another tailnet user) is refused before any route runs.
  function origin(request) {
    const host = String(request.headers.host || '').toLowerCase();
    const login = request.headers['tailscale-user-login'];
    if (host === '127.0.0.1:' + port || host === 'localhost:' + port) return login === undefined ? { local: true } : null;
    if (tailnet?.state === 'running' && (host === tailnet.host + ':' + servePort || host === tailnet.host)) {
      return typeof login === 'string' && tailnet.login && login.toLowerCase() === tailnet.login.toLowerCase()
        ? { local: false, person: request.headers['tailscale-user-name'] } : null;
    }
    return null;
  }

  function cookieDevice(request) {
    const match = /(?:^|;\s*)jov_device=([\w-]{8,64})\.([\w-]{20,64})(?:;|$)/.exec(String(request.headers.cookie || ''));
    const device = match && devices.get(match[1]);
    if (!device || !sameSecret(device.secret, match[2])) return null;
    device.lastSeen = now();
    return device;
  }

  function deviceCookie(device, place) {
    return 'jov_device=' + device.id + '.' + device.secret + '; Path=/; Max-Age=' + cookieLifetime + '; HttpOnly; SameSite=Strict' + (place.local ? '' : '; Secure');
  }

  function reply(response, status, body, headers = {}) {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    response.writeHead(status, { ...securityHeaders, 'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
    response.end(data);
  }

  function readBody(request, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      request.on('data', chunk => {
        size += chunk.length;
        if (size > limit) { reject(new Error('Too large.')); request.destroy(); return; }
        chunks.push(chunk);
      });
      request.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Bad request.')); }
      });
      request.on('error', reject);
    });
  }

  function listShares() {
    return [...shares.entries()].map(([id, share]) => ({
      id, title: share.title, directory: share.directory, mode: share.mode, cols: share.cols, rows: share.rows,
    }));
  }

  async function handleRequest(request, response) {
    const place = origin(request);
    if (!place) return reply(response, 403, 'Not allowed.');
    const url = new URL(request.url, 'http://local');
    const asset = assets[url.pathname];
    if (request.method === 'GET' && asset) {
      fs.readFile(path.join(root, asset[0]), (error, data) => {
        if (error) reply(response, 404, 'Not found.');
        else reply(response, 200, data, { 'Content-Type': asset[1], ...(asset[1] === 'font/ttf' ? { 'Cache-Control': 'private, max-age=604800' } : {}) });
      });
      return;
    }
    if (!url.pathname.startsWith('/api/')) return reply(response, 404, 'Not found.');
    // Every state change needs this header, which a page on another site cannot send without a preflight.
    if (request.method === 'POST' && request.headers['x-jovterm'] !== '1') return reply(response, 403, 'Not allowed.');

    if (request.method === 'POST' && url.pathname === '/api/pair') {
      const body = await readBody(request, 1024).catch(() => null);
      const valid = pairing && now() < pairing.expires && typeof body?.code === 'string' && sameSecret(pairing.token, body.code);
      if (!valid) return reply(response, 403, { error: 'This pairing code is not valid. Show a new code on the computer.' });
      pairing = null;
      if (devices.size >= deviceLimit) return reply(response, 409, { error: 'Too many paired devices. Revoke one in Settings → Phone.' });
      const id = crypto.randomBytes(9).toString('base64url');
      const secret = randomToken();
      const device = { id, secret, name: deviceLabel(String(request.headers['user-agent'] || ''), place.person), paired: now(), lastSeen: now(), bucket: inputRate, refill: now() };
      devices.set(id, device);
      record('paired', device);
      return reply(response, 200, { name: device.name }, { 'Set-Cookie': deviceCookie(device, place) });
    }

    const device = cookieDevice(request);
    if (!device) return reply(response, 401, { error: 'Pair this device first.' });

    if (request.method === 'GET' && url.pathname === '/api/sessions') return reply(response, 200, { device: device.name, shares: listShares() }, { 'Set-Cookie': deviceCookie(device, place) });

    const media = /^\/api\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method === 'GET' && media) return serveMedia(shares.get(media[1]), request, response);

    const attach = /^\/api\/attach\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method === 'GET' && attach) return openViewer(attach[1], device, request, response);

    const input = /^\/api\/input\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method === 'POST' && input) {
      const share = shares.get(input[1]);
      if (!share) return reply(response, 404, { error: 'This terminal is no longer shared.' });
      if (share.mode !== 'type') return reply(response, 403, { error: 'This terminal is shared read only.' });
      const body = await readBody(request, inputLimit * 6 + 64).catch(() => null);
      const data = body?.data;
      if (typeof data !== 'string' || !data.length || data.length > inputLimit) return reply(response, 400, { error: 'Bad input.' });
      // A token bucket per device: 32 KiB a second, so a stuck key or a runaway paste cannot flood the shell.
      const time = now();
      device.bucket = Math.min(inputRate, device.bucket + (time - device.refill) * inputRate / 1000);
      device.refill = time;
      if (device.bucket < data.length) return reply(response, 429, { error: 'Typing too fast.' });
      device.bucket -= data.length;
      if (!terminals.write(input[1], data)) return reply(response, 404, { error: 'This terminal has closed.' });
      if (time - (share.typedAt || 0) > 2000) {
        share.typedAt = time;
        send('share:activity', input[1], 'typing', device.name);
      }
      return reply(response, 204, '');
    }
    return reply(response, 404, { error: 'Not found.' });
  }

  // The background of a shared terminal, with byte ranges so a phone can stream and loop a video.
  async function serveMedia(share, request, response) {
    const id = share?.look?.media;
    if (!id || !mediaDirectory) return reply(response, 404, { error: 'No background.' });
    const file = path.join(mediaDirectory, id);
    let info;
    try { info = await fs.promises.stat(file); } catch { return reply(response, 404, { error: 'No background.' }); }
    const range = backgrounds.byteRange(request.headers.range, info.size);
    if (!range) return reply(response, 416, '', { 'Content-Range': 'bytes */' + info.size });
    response.writeHead(range.partial ? 206 : 200, {
      ...securityHeaders, 'Cache-Control': 'private, max-age=86400',
      'Content-Type': backgrounds.types[path.extname(id).slice(1)], 'Accept-Ranges': 'bytes',
      'Content-Length': String(info.size ? range.end - range.start + 1 : 0),
      ...(range.partial ? { 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + info.size } : {}),
    });
    if (!info.size) return response.end();
    const stream = fs.createReadStream(file, { start: range.start, end: range.end });
    stream.on('error', () => response.destroy());
    response.on('close', () => stream.destroy());
    stream.pipe(response);
  }

  // ---- Viewers ---------------------------------------------------------------------------------------------
  // A viewer gets `hello`, then a `snapshot` of the screen serialized by the desktop's xterm, then live `data`.
  // Output that arrives while the snapshot is being made waits in the viewer's buffer, so nothing is lost or
  // reordered. A viewer that cannot keep up (1 MiB unsent) stops receiving and gets a fresh snapshot once its
  // connection drains, instead of the app buffering without bound.
  function event(viewer, name, payload) {
    if (viewer.closed) return;
    viewer.response.write('event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n');
    if (viewer.response.writableLength > viewerBufferLimit) {
      viewer.behind = true;
      viewer.waiting = null;
    }
  }

  function requestSnapshot(viewer) {
    const requestId = crypto.randomUUID();
    viewer.waiting = { requestId, buffer: [], size: 0 };
    viewer.behind = false;
    snapshots.set(requestId, viewer);
    viewer.snapshotTimer = setTimeout(() => finishSnapshot(requestId, null), snapshotTimeout);
    send('share:snapshot', viewer.share, requestId);
  }

  function finishSnapshot(requestId, screen) {
    const viewer = snapshots.get(requestId);
    snapshots.delete(requestId);
    if (!viewer || viewer.closed || viewer.waiting?.requestId !== requestId) return;
    clearTimeout(viewer.snapshotTimer);
    const { buffer } = viewer.waiting;
    viewer.waiting = null;
    const share = shares.get(viewer.share);
    event(viewer, 'snapshot', { screen: typeof screen === 'string' ? screen : '', cols: share?.cols, rows: share?.rows });
    for (const chunk of buffer) event(viewer, 'data', chunk);
  }

  function openViewer(id, device, request, response) {
    const share = shares.get(id);
    if (!share) return reply(response, 404, { error: 'This terminal is no longer shared.' });
    if (viewers.size >= viewerLimit) return reply(response, 429, { error: 'Too many viewers.' });
    response.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const viewer = { share: id, device, response, closed: false, waiting: null, behind: false };
    viewers.add(viewer);
    share.viewers.add(viewer);
    viewer.beat = setInterval(() => { if (!viewer.closed) response.write(': keep-alive\n\n'); }, heartbeat);
    response.on('drain', () => { if (viewer.behind && !viewer.closed) requestSnapshot(viewer); });
    const close = () => {
      if (viewer.closed) return;
      viewer.closed = true;
      clearInterval(viewer.beat);
      clearTimeout(viewer.snapshotTimer);
      viewers.delete(viewer);
      share.viewers.delete(viewer);
      record('left', device, share);
      send('share:activity', id, 'viewers', String(share.viewers.size));
    };
    request.on('close', close);
    response.on('close', close);
    viewer.close = () => { close(); response.end(); };
    event(viewer, 'hello', { title: share.title, mode: share.mode, cols: share.cols, rows: share.rows, look: publicLook(id, share.look) });
    requestSnapshot(viewer);
    record('watching', device, share);
    send('share:activity', id, 'viewers', String(share.viewers.size));
  }

  function endShare(id, reason) {
    const share = shares.get(id);
    if (!share) return;
    shares.delete(id);
    for (const viewer of [...share.viewers]) {
      event(viewer, 'end', { reason });
      viewer.close();
    }
    changed();
  }

  // ---- Terminal taps (called by terminal.js, in output order) ------------------------------------------------
  const tap = {
    output(id, data) {
      const share = shares.get(id);
      if (!share) return;
      for (const viewer of share.viewers) {
        if (viewer.behind) continue;
        if (viewer.waiting) {
          viewer.waiting.buffer.push(data);
          viewer.waiting.size += data.length;
          if (viewer.waiting.size > viewerBufferLimit) { snapshots.delete(viewer.waiting.requestId); clearTimeout(viewer.snapshotTimer); requestSnapshot(viewer); }
        } else event(viewer, 'data', data);
      }
    },
    resize(id, cols, rows) {
      const share = shares.get(id);
      if (!share) return;
      share.cols = cols;
      share.rows = rows;
      for (const viewer of share.viewers) if (!viewer.waiting && !viewer.behind) event(viewer, 'resize', { cols, rows });
    },
    end(id) { endShare(id, 'closed'); },
  };

  // ---- Desktop controls ----------------------------------------------------------------------------------------
  async function enable(on) {
    if (on === enabled) return status();
    if (on) {
      if (!accepted && !await confirm('share-enable', 'your phone')) return status();
      accepted = true;
      server = http.createServer((request, response) => {
        handleRequest(request, response).catch(() => { if (!response.headersSent) reply(response, 500, 'Error.'); else response.end(); });
      });
      server.headersTimeout = 10000;
      server.requestTimeout = 0;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      }).catch(error => {
        server = undefined;
        throw new Error(error.code === 'EADDRINUSE' ? 'Port ' + port + ' on this computer is in use by another program.' : error.message);
      });
      enabled = true;
      await publish();
    } else {
      await stop();
    }
    changed();
    return status();
  }

  async function stop() {
    enabled = false;
    pairing = null;
    for (const id of [...shares.keys()]) endShare(id, 'stopped');
    for (const viewer of [...viewers]) viewer.close();
    const closing = server;
    server = undefined;
    if (closing) await new Promise(resolve => { closing.close(() => resolve()); closing.closeAllConnections?.(); });
    await unpublish();
  }

  function pair() {
    if (!enabled) throw new Error('Turn on phone access first.');
    pairing = { token: randomToken(), expires: now() + pairingLifetime };
    const base = tailnet?.state === 'running' ? tailnet.url : 'http://127.0.0.1:' + port;
    const url = base + '/#pair=' + pairing.token;
    return { url, local: tailnet?.state !== 'running', expires: pairing.expires, matrix: qrMatrix(url) };
  }

  function revoke(id) {
    const device = typeof id === 'string' ? devices.get(id) : undefined;
    if (!device) return status();
    devices.delete(id);
    for (const viewer of [...viewers]) if (viewer.device === device) viewer.close();
    record('revoked', device);
    return status();
  }

  function setShare(id, mode, details = {}) {
    if (!isId(id) || !['off', 'read', 'type'].includes(mode)) throw new Error('Choose how to share this terminal.');
    if (mode === 'off') { endShare(id, 'stopped'); return status(); }
    if (!enabled) throw new Error('Turn on phone access in Settings → Phone first.');
    const size = terminals.size(id);
    if (!size) throw new Error('Only a running terminal can be shared.');
    const share = shares.get(id) || { viewers: new Set(), cols: size[0], rows: size[1] };
    const look = cleanLook(details.look);
    const lookChanged = JSON.stringify(look) !== JSON.stringify(share.look ?? null);
    const modeChanged = share.mode !== mode;
    Object.assign(share, { mode, title: text(details.title, 120) || 'Terminal', directory: text(details.directory, 400), look });
    shares.set(id, share);
    for (const viewer of share.viewers) {
      if (modeChanged) event(viewer, 'mode', { mode });
      if (lookChanged) event(viewer, 'look', publicLook(id, look));
    }
    changed();
    return status();
  }

  function snapshotReply(requestId, screen) {
    if (!isId(requestId) || (screen !== null && (typeof screen !== 'string' || screen.length > snapshotLimit))) return;
    finishSnapshot(requestId, screen);
  }

  function status() {
    return {
      enabled, port, servePort,
      tailscale: enabled ? tailnet : null,
      pairing: Boolean(pairing && now() < pairing.expires),
      devices: [...devices.values()].map(device => ({
        id: device.id, name: device.name, paired: device.paired, lastSeen: device.lastSeen,
        watching: [...viewers].filter(viewer => viewer.device === device).length,
      })),
      shares: [...shares.entries()].map(([id, share]) => ({ id, mode: share.mode, viewers: share.viewers.size })),
      activity: activity.slice(0, 20),
    };
  }

  // Opens only the Tailscale admin link that `tailscale serve` itself printed.
  async function openServeLink() {
    if (tailnet?.state === 'needs-serve' && serveLink(tailnet.link) === tailnet.link) await openExternal(tailnet.link);
  }

  return { tap, enable, stop, pair, revoke, setShare, snapshotReply, status, openServeLink, refresh: async () => { if (enabled) { await publish(); changed(); } return status(); } };
}

// The admin console link `tailscale serve` prints when Serve is off for the tailnet; nothing else is opened.
function serveLink(output) {
  return /https:\/\/login\.tailscale\.com\/f\/serve\?node=[\w-]{1,64}/.exec(String(output))?.[0] || null;
}

// QR code modules as rows of '0'/'1' for the renderer to draw; medium error correction.
function qrMatrix(value) {
  const qrcode = require('qrcode-generator');
  const code = qrcode(0, 'M');
  code.addData(value);
  code.make();
  const size = code.getModuleCount();
  const rows = [];
  for (let row = 0; row < size; row++) {
    let line = '';
    for (let column = 0; column < size; column++) line += code.isDark(row, column) ? '1' : '0';
    rows.push(line);
  }
  return rows;
}

function registerShare({ handle, send, confirm, terminals, ...options }) {
  const service = createShareService({ terminals, send, confirm, ...options });
  handle('share:status', () => service.status());
  handle('share:enable', on => service.enable(on === true));
  handle('share:refresh', () => service.refresh());
  handle('share:open-serve-link', () => service.openServeLink());
  handle('share:pair', () => service.pair());
  handle('share:revoke', id => service.revoke(id));
  handle('share:set', (id, mode, details) => service.setShare(id, mode, details && typeof details === 'object' ? details : {}));
  handle('share:snapshot-reply', (requestId, screen) => service.snapshotReply(requestId, screen));
  return service;
}

module.exports = registerShare;
module.exports.createShareService = createShareService;
module.exports.parseTailscaleStatus = parseTailscaleStatus;
module.exports.deviceLabel = deviceLabel;
module.exports.qrMatrix = qrMatrix;
module.exports.serveLink = serveLink;
module.exports.cleanLook = cleanLook;
module.exports.localPort = localPort;
module.exports.servePort = servePort;
