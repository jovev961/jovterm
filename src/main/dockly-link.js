'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isId, which } = require('./util');
const { claudeName, claudePrompt, models: claudeModels, efforts: claudeEfforts } = require('./claude-launch');

// Dockly link: Dockly (https://github.com/Dharma-09/dockly), a desk dashboard that runs on this computer and draws
// on an old phone, lists JovTerm's terminals and brings one to the front. Off until turned on in Settings → Phone.
// Then a small HTTP server listens on 127.0.0.1 on a port the system picks, and its address and a random token go
// into dockly-link.json in JovTerm's data folder, readable by this user only. Dockly reads that file to connect.
//
// What Dockly can do is fixed here and nowhere else. With the link on: read the list of terminals (name, folder,
// run state and attention, grouped by workspace and tab; never their output or input), bring the window forward,
// and focus one terminal or tab, and read the bookmarks (name, web address, project). Two more switches, each
// asked once, add to that:
//   tail     read the last lines a terminal shows, one terminal at a time, only when Dockly asks for it;
//   actions  run an exited shell or a finished block again, open a Claude block in a project or workspace, and
//            open a bookmark on this PC.
// Dockly can never type into a terminal, close one, or name a folder or command of its own. The token changes
// every time the link starts, and the file is removed when it stops or JovTerm quits. Requests from a browser
// (any Origin header) or for another Host are refused.
const protocol = 1;
const linkFile = 'dockly-link.json';
const settingsFile = 'dockly-link-settings.json';
const collectTimeout = 2000;
const cacheTime = 500;
const terminalLimit = 64;
const workspaceLimit = 32;
const tabLimit = 64;
const targetLimit = 64;
const bookmarkLimit = 64;
const tailLines = 20;
const tailWidth = 240;
const bodyLimit = 8 * 1024;
const runStates = ['running', 'ok', 'fail'];
const attentionKinds = ['notify', 'bell', 'exit', 'done'];
const terminalKinds = ['shell', 'command', 'claude'];
// A phone starts Claude in a mode that keeps Claude Code's own questions, or plans or edits only.
const phoneModes = ['manual', 'acceptEdits', 'plan'];
const savedId = /^[\w-]{1,80}$/;
const targetId = /^(project|workspace):[\w-]{1,80}$/;

const text = (value, limit) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, limit);
const count = value => Number.isInteger(value) && value >= 0 ? Math.min(value, 999) : 0;
const seconds = value => Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), 1e7) : null;

function sameSecret(a, b) {
  const hash = value => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

// The renderer's list, cleaned and bounded: only these fields, only these values, reach Dockly.
function cleanState(state) {
  const tabIds = new Set();
  const workspaces = (Array.isArray(state?.workspaces) ? state.workspaces : []).slice(0, workspaceLimit).map(item => ({
    id: typeof item?.id === 'string' && savedId.test(item.id) ? item.id : null,
    name: text(item?.name, 80) || 'Workspace', project: text(item?.project, 48), current: item?.current === true, attention: count(item?.attention),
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
    const kind = terminalKinds.includes(item.kind) ? item.kind : 'shell';
    terminals.push({
      id: item.id,
      tabId: tabIds.has(item.tabId) ? item.tabId : null,
      workspace: text(item.workspace, 80),
      tab: text(item.tab, 120),
      name: text(item.name, 120) || 'Terminal',
      directory: text(item.directory, 400),
      where: ['local', 'ssh', 'container'].includes(item.where) ? item.where : 'local',
      kind,
      claudeSession: kind === 'claude' && isId(item.claudeSession) ? item.claudeSession : null,
      state: text(item.state, 40),
      run: runStates.includes(item.run) ? item.run : null,
      label: text(item.label, 80),
      since: seconds(item.since),
      attention,
      current: item.current === true,
      canRestart: item.canRestart === true,
    });
  }
  const targetIds = new Set();
  const targets = (Array.isArray(state?.targets) ? state.targets : []).slice(0, targetLimit).flatMap(item => {
    if (typeof item?.id !== 'string' || !targetId.test(item.id) || targetIds.has(item.id)) return [];
    targetIds.add(item.id);
    return [{ id: item.id, kind: item.id.split(':')[0], name: text(item.name, 80) || 'Workspace', folder: text(item.folder, 400), current: item.current === true }];
  });
  const bookmarkIds = new Set();
  const bookmarks = (Array.isArray(state?.bookmarks) ? state.bookmarks : []).slice(0, bookmarkLimit).flatMap(item => {
    if (typeof item?.id !== 'string' || !savedId.test(item.id) || bookmarkIds.has(item.id) || !webAddress(item.url)) return [];
    bookmarkIds.add(item.id);
    return [{ id: item.id, name: text(item.name, 48) || 'Bookmark', url: item.url, project: text(item.project, 48) }];
  });
  return { workspaces, terminals, targets, bookmarks };
}

// An http or https address without spaces or control characters, as bookmarks.js keeps them.
function webAddress(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}

// The last lines of a terminal: plain text only, bounded in count and width.
function cleanTail(value) {
  if (!Array.isArray(value)) return null;
  return value.slice(-tailLines).map(line => text(typeof line === 'string' ? line.replace(/\t/g, '  ') : '', tailWidth).replace(/\s+$/, ''));
}

// A Claude launch from Dockly, checked against the targets JovTerm itself listed.
function cleanLaunch(body, targets) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Send a JSON object.');
  if (!targets.some(item => item.id === body.target)) throw new Error('Choose a project or workspace JovTerm listed.');
  const launch = { target: body.target, mode: body.mode || 'manual' };
  if (!phoneModes.includes(launch.mode)) throw new Error('This permission mode cannot be chosen from Dockly.');
  if (body.model) {
    if (typeof body.model !== 'string' || !claudeModels.test(body.model)) throw new Error('Choose a valid model.');
    launch.model = body.model;
  }
  if (body.effort) {
    if (!claudeEfforts.includes(body.effort)) throw new Error('Choose a valid effort level.');
    launch.effort = body.effort;
  }
  const name = claudeName(body.name);
  if (name) launch.name = name;
  const prompt = claudePrompt(body.prompt);
  if (prompt) launch.prompt = prompt;
  return launch;
}

function readSettings(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { enabled: saved?.enabled === true, tail: saved?.tail === true, actions: saved?.actions === true };
  } catch {
    return { enabled: false, tail: false, actions: false };
  }
}

// Written to a temporary name and renamed, so Dockly never reads half a file. Mode 0600 keeps other users out on
// macOS and Linux; on Windows the data folder under the user's profile is already private to them.
function writePrivate(file, data) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// `ask(kind, payload)` reaches the renderer: state, tail (a terminal id), restart (a terminal id) or claude (a
// checked launch). `collect` alone (older callers and tests) answers state only.
function createDocklyLink({
  directory, collect, ask, show, pidOf = () => null, claudeAvailable = async () => false,
  version = '', confirm = async () => true, now = Date.now, timeout = collectTimeout,
}) {
  const statePath = path.join(directory, linkFile);
  const settingsPath = path.join(directory, settingsFile);
  const request = ask || ((kind) => (kind === 'state' ? collect() : null));
  const options = readSettings(settingsPath);
  let server;
  let token = null;
  let port = null;
  let error = null;
  let cache = null;
  let pending = null;
  let lastRequest = 0;

  function asking(kind, payload) {
    let timer;
    return Promise.race([
      Promise.resolve().then(() => request(kind, payload)).catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); }),
    ]).finally(() => clearTimeout(timer));
  }

  async function state() {
    if (cache && now() - cache.time < cacheTime) return cache.value;
    // One renderer round trip at a time, however many requests arrive together.
    pending ||= asking('state').finally(() => { pending = null; });
    const raw = await pending;
    if (!raw) return null;
    const value = cleanState(raw);
    // The process of each terminal comes from main, never from the renderer: Dockly matches Claude Code
    // sessions to the terminal they run in by it.
    for (const item of value.terminals) {
      const pid = pidOf(item.id);
      item.pid = Number.isInteger(pid) && pid > 0 ? pid : null;
      if (!options.actions) item.canRestart = false;
    }
    if (!options.actions) value.targets = [];
    const claude = options.actions && await claudeAvailable().catch(() => false);
    value.capabilities = [...(options.tail ? ['tail'] : []), ...(options.actions ? ['restart', 'bookmark'] : []), ...(claude ? ['claude'] : [])];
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

  async function handleRequest(request, response, body = '') {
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
    const terminal = /^\/v1\/terminal\/([0-9a-f-]{36})\/(tail|restart)$/.exec(url.pathname);
    if (terminal && isId(terminal[1]) && ((terminal[2] === 'tail' && request.method === 'GET') || (terminal[2] === 'restart' && request.method === 'POST'))) {
      const [, id, action] = terminal;
      if (action === 'tail' && !options.tail) return reply(response, 403, { error: 'Turn on "Let Dockly read the last lines" in JovTerm: Settings → Phone.' });
      if (action === 'restart' && !options.actions) return reply(response, 403, { error: 'Turn on "Let Dockly start Claude and restart terminals" in JovTerm: Settings → Phone.' });
      const value = await state();
      const item = value?.terminals.find(entry => entry.id === id);
      if (!item) return reply(response, 404, { error: 'This terminal has closed.' });
      if (action === 'tail') {
        const lines = cleanTail(await asking('tail', id));
        return lines ? reply(response, 200, { id, lines }) : reply(response, 404, { error: 'This terminal has closed.' });
      }
      if (!item.canRestart || await asking('restart', id) !== true) return reply(response, 409, { error: 'Only an exited shell or a finished block can run again.' });
      cache = null;
      return reply(response, 204);
    }
    const bookmark = /^\/v1\/bookmark\/([\w-]{1,80})\/open$/.exec(url.pathname);
    if (request.method === 'POST' && bookmark) {
      if (!options.actions) return reply(response, 403, { error: 'Turn on "Let Dockly start Claude and restart terminals" in JovTerm: Settings → Phone.' });
      const value = await state();
      if (!value?.bookmarks.some(item => item.id === bookmark[1])) return reply(response, 404, { error: 'This bookmark was deleted.' });
      if (await asking('bookmark', bookmark[1]) !== true) return reply(response, 404, { error: 'This bookmark was deleted.' });
      show(null);
      return reply(response, 204);
    }
    if (request.method === 'POST' && url.pathname === '/v1/claude') {
      if (!options.actions) return reply(response, 403, { error: 'Turn on "Let Dockly start Claude and restart terminals" in JovTerm: Settings → Phone.' });
      const value = await state();
      if (!value) return reply(response, 503, { error: 'JovTerm is starting.' });
      if (!value.capabilities.includes('claude')) return reply(response, 409, { error: 'Claude Code was not found on this PC.' });
      let launch;
      try { launch = cleanLaunch(JSON.parse(body || 'null'), value.targets); } catch (failure) { return reply(response, 400, { error: text(failure.message, 200) }); }
      const answer = await asking('claude', launch);
      cache = null;
      if (!isId(answer?.id)) return reply(response, 409, { error: text(answer?.error, 200) || 'JovTerm could not open the session.' });
      show(null);
      return reply(response, 201, { id: answer.id });
    }
    return reply(response, 404, { error: 'Not found.' });
  }

  async function start() {
    if (server) return;
    token = crypto.randomBytes(32).toString('base64url');
    const created = http.createServer((request, response) => {
      // Dockly sends a body only to start Claude; anything beyond that is not Dockly.
      const limit = request.method === 'POST' && request.url === '/v1/claude' ? bodyLimit : 1024;
      const chunks = [];
      let size = 0;
      request.on('data', chunk => {
        size += chunk.length;
        if (size > limit) request.destroy();
        else chunks.push(chunk);
      });
      request.on('end', () => {
        handleRequest(request, response, Buffer.concat(chunks).toString('utf8'))
          .catch(() => { if (!response.headersSent) reply(response, 500, { error: 'Error.' }); else response.end(); });
      });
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

  function save() {
    fs.mkdirSync(directory, { recursive: true });
    writePrivate(settingsPath, { enabled: Boolean(server), tail: options.tail, actions: options.actions });
  }

  // Turning the link on asks once; the choice is kept, so it starts again with JovTerm without asking.
  async function enable(on) {
    error = null;
    if (on && !server) {
      if (!await confirm('dockly-link', 'Dockly')) return status();
      try {
        await start();
        save();
      } catch (failure) {
        await stop();
        error = text(failure.message, 200);
      }
    } else if (!on) {
      await stop();
      try { save(); } catch {}
    }
    return status();
  }

  // The extra switches ask once when turned on; turning one off takes effect at once.
  async function setOption(name, on) {
    if (!['tail', 'actions'].includes(name)) return status();
    if (on && !options[name] && !await confirm('dockly-' + name, 'Dockly')) return status();
    options[name] = on === true;
    cache = null;
    try { save(); } catch (failure) { error = text(failure.message, 200); }
    return status();
  }

  // At launch: start only if the user turned the link on before.
  async function restore() {
    if (!options.enabled) return;
    try { await start(); } catch (failure) { await stop(); error = text(failure.message, 200); }
  }

  function status() {
    return { enabled: Boolean(server), tail: options.tail, actions: options.actions, error, file: statePath, lastRequest: lastRequest || null };
  }

  return { enable, setOption, restore, stop, status, handleRequest, get port() { return port; }, get token() { return token; } };
}

function registerDocklyLink({ handle, send, confirm, getWindow, directory, version, pidOf }) {
  const waiting = new Map();
  const link = createDocklyLink({
    directory, version, confirm, pidOf,
    claudeAvailable: async () => Boolean(await which('claude')),
    ask: (kind, payload) => new Promise(resolve => {
      const win = getWindow();
      if (!win || win.webContents.isDestroyed()) return resolve(null);
      const id = crypto.randomUUID();
      waiting.set(id, resolve);
      setTimeout(() => { if (waiting.delete(id)) resolve(null); }, collectTimeout);
      send('dockly:ask', id, kind, payload ?? null);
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
  handle('dockly:option', (name, on) => link.setOption(name, on === true));
  handle('dockly:answer', (id, answer) => {
    if (!isId(id)) return;
    const resolve = waiting.get(id);
    waiting.delete(id);
    resolve?.(answer === undefined ? null : answer);
  });
  return link;
}

module.exports = registerDocklyLink;
module.exports.createDocklyLink = createDocklyLink;
module.exports.cleanState = cleanState;
module.exports.cleanTail = cleanTail;
module.exports.cleanLaunch = cleanLaunch;
module.exports.linkFile = linkFile;
