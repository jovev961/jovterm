'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isId } = require('./util');

// Dockly link: Dockly (https://github.com/Dharma-09/dockly), a desk dashboard that runs on this computer and draws
// on an old phone, lists JovTerm's terminals and brings one to the front. Off until turned on in Settings → Phone.
// Then a small HTTP server listens on 127.0.0.1 on a port the system picks, and its address and a random token go
// into dockly-link.json in JovTerm's data folder, readable by this user only. Dockly reads that file to connect.
//
// What Dockly can do is fixed here and nowhere else: read the list of terminals (name, folder, run state and
// attention, grouped by workspace and tab; never their output or input), bring the window forward, and focus one
// terminal or tab. It cannot type,
// start, close or change anything. The token changes every time the link starts, and the file is removed when
// it stops or JovTerm quits. Requests from a browser (any Origin header) or for another Host are refused.
const protocol = 1;
const linkFile = 'dockly-link.json';
const settingsFile = 'dockly-link-settings.json';
const collectTimeout = 2000;
const cacheTime = 500;
const terminalLimit = 64;
const workspaceLimit = 32;
const tabLimit = 64;
const runStates = ['running', 'ok', 'fail'];
const attentionKinds = ['notify', 'bell', 'exit', 'done'];

const text = (value, limit) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, limit);
const count = value => Number.isInteger(value) && value >= 0 ? Math.min(value, 999) : 0;

function sameSecret(a, b) {
  const hash = value => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

// The renderer's list, cleaned and bounded: only these fields, only these values, reach Dockly.
function cleanState(state) {
  const tabIds = new Set();
  const workspaces = (Array.isArray(state?.workspaces) ? state.workspaces : []).slice(0, workspaceLimit).map(item => ({
    name: text(item?.name, 80) || 'Workspace', current: item?.current === true, attention: count(item?.attention),
    tabs: (Array.isArray(item?.tabs) ? item.tabs : []).slice(0, tabLimit).flatMap(tab => {
      if (!isId(tab?.id) || tabIds.has(tab.id)) return [];
      tabIds.add(tab.id);
      return [{ id: tab.id, title: text(tab.title, 120) || 'Tab', current: tab.current === true, attention: count(tab.attention) }];
    }),
  }));
  const seen = new Set();
  const terminals = [];
  for (const item of Array.isArray(state?.terminals) ? state.terminals : []) {
    if (terminals.length >= terminalLimit) break;
    if (!isId(item?.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    const attention = item.attention && attentionKinds.includes(item.attention.kind)
      ? { kind: item.attention.kind, message: text(item.attention.message, 240), count: count(item.attention.count) || 1 }
      : null;
    terminals.push({
      id: item.id,
      tabId: tabIds.has(item.tabId) ? item.tabId : null,
      workspace: text(item.workspace, 80),
      tab: text(item.tab, 120),
      name: text(item.name, 120) || 'Terminal',
      directory: text(item.directory, 400),
      where: ['local', 'ssh', 'container'].includes(item.where) ? item.where : 'local',
      state: text(item.state, 40),
      run: runStates.includes(item.run) ? item.run : null,
      label: text(item.label, 80),
      attention,
      current: item.current === true,
    });
  }
  return { workspaces, terminals };
}

function readSettings(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8'))?.enabled === true; } catch { return false; }
}

// Written to a temporary name and renamed, so Dockly never reads half a file. Mode 0600 keeps other users out on
// macOS and Linux; on Windows the data folder under the user's profile is already private to them.
function writePrivate(file, data) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function createDocklyLink({ directory, collect, show, version = '', confirm = async () => true, now = Date.now, timeout = collectTimeout }) {
  const statePath = path.join(directory, linkFile);
  const settingsPath = path.join(directory, settingsFile);
  let server;
  let token = null;
  let port = null;
  let error = null;
  let cache = null;
  let pending = null;
  let lastRequest = 0;

  async function state() {
    if (cache && now() - cache.time < cacheTime) return cache.value;
    // One renderer round trip at a time, however many requests arrive together.
    if (!pending) {
      let timer;
      pending = Promise.race([
        Promise.resolve().then(collect).catch(() => null),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); }),
      ]).finally(() => { clearTimeout(timer); pending = null; });
    }
    const raw = await pending;
    if (!raw) return null;
    const value = cleanState(raw);
    cache = { time: now(), value };
    return value;
  }

  function reply(response, status, body) {
    const data = body === undefined ? '' : JSON.stringify(body);
    response.writeHead(status, {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    response.end(data);
  }

  // Only Dockly's agent, a program on this computer holding the token. A web page cannot read the token file, and
  // any request a browser makes carries an Origin or comes for another Host (DNS rebinding); both are refused.
  function allowed(request) {
    const host = String(request.headers.host || '').toLowerCase();
    if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) return false;
    if (request.headers.origin !== undefined) return false;
    const match = /^Bearer ([\w-]{20,64})$/.exec(String(request.headers.authorization || ''));
    return Boolean(match && token && sameSecret(match[1], token));
  }

  async function handleRequest(request, response) {
    if (!allowed(request)) return reply(response, 403, { error: 'Not allowed.' });
    lastRequest = now();
    const url = new URL(request.url, 'http://local');
    if (request.method === 'GET' && url.pathname === '/v1/state') {
      const value = await state();
      if (!value) return reply(response, 503, { error: 'JovTerm is starting.' });
      return reply(response, 200, { protocol, app: 'JovTerm', version, ...value });
    }
    if (request.method === 'POST' && url.pathname === '/v1/show') {
      show(null);
      return reply(response, 204);
    }
    const focus = /^\/v1\/focus\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method === 'POST' && focus) {
      if (!isId(focus[1])) return reply(response, 404, { error: 'No such terminal.' });
      const value = await state();
      // A terminal id focuses that block; a tab id switches to that tab.
      const known = value && (value.terminals.some(item => item.id === focus[1]) || value.workspaces.some(item => item.tabs.some(tab => tab.id === focus[1])));
      if (!known) return reply(response, 404, { error: 'This terminal or tab has closed.' });
      cache = null;
      show(focus[1]);
      return reply(response, 204);
    }
    return reply(response, 404, { error: 'Not found.' });
  }

  async function start() {
    if (server) return;
    token = crypto.randomBytes(32).toString('base64url');
    const created = http.createServer((request, response) => {
      // Dockly sends no body; anything beyond a few bytes is not Dockly.
      let size = 0;
      request.on('data', chunk => { size += chunk.length; if (size > 1024) request.destroy(); });
      handleRequest(request, response).catch(() => { if (!response.headersSent) reply(response, 500, { error: 'Error.' }); else response.end(); });
    });
    created.headersTimeout = 5000;
    created.requestTimeout = 10000;
    await new Promise((resolve, reject) => {
      created.once('error', reject);
      created.listen(0, '127.0.0.1', resolve);
    });
    server = created;
    port = server.address().port;
    fs.mkdirSync(directory, { recursive: true });
    writePrivate(statePath, { protocol, app: 'JovTerm', url: 'http://127.0.0.1:' + port, token, pid: process.pid });
  }

  async function stop() {
    const closing = server;
    server = undefined;
    token = null;
    port = null;
    cache = null;
    try { fs.rmSync(statePath, { force: true }); } catch {}
    if (closing) await new Promise(resolve => { closing.close(() => resolve()); closing.closeAllConnections?.(); });
  }

  // Turning the link on asks once; the choice is kept, so it starts again with JovTerm without asking.
  async function enable(on) {
    error = null;
    if (on && !server) {
      if (!await confirm('dockly-link', 'Dockly')) return status();
      try {
        await start();
        writePrivate(settingsPath, { enabled: true });
      } catch (failure) {
        await stop();
        error = text(failure.message, 200);
      }
    } else if (!on) {
      await stop();
      try { writePrivate(settingsPath, { enabled: false }); } catch {}
    }
    return status();
  }

  // At launch: start only if the user turned the link on before.
  async function restore() {
    if (!readSettings(settingsPath)) return;
    try { await start(); } catch (failure) { await stop(); error = text(failure.message, 200); }
  }

  function status() {
    return { enabled: Boolean(server), error, file: statePath, lastRequest: lastRequest || null };
  }

  return { enable, restore, stop, status, handleRequest, get port() { return port; }, get token() { return token; } };
}

function registerDocklyLink({ handle, send, confirm, getWindow, directory, version }) {
  const waiting = new Map();
  const link = createDocklyLink({
    directory, version,
    confirm,
    collect: () => new Promise(resolve => {
      const win = getWindow();
      if (!win || win.webContents.isDestroyed()) return resolve(null);
      const id = crypto.randomUUID();
      waiting.set(id, resolve);
      setTimeout(() => { if (waiting.delete(id)) resolve(null); }, collectTimeout);
      send('dockly:collect', id);
    }),
    show: id => {
      const win = getWindow();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (id) send('dockly:focus', id);
    },
  });
  handle('dockly:status', () => link.status());
  handle('dockly:enable', on => link.enable(on === true));
  handle('dockly:collect-reply', (id, state) => {
    if (!isId(id)) return;
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(state && typeof state === 'object' ? state : null);
  });
  return link;
}

module.exports = registerDocklyLink;
module.exports.createDocklyLink = createDocklyLink;
module.exports.cleanState = cleanState;
module.exports.linkFile = linkFile;
