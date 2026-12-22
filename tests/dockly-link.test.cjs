'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createDocklyLink, cleanState, cleanTail, linkFile } = require('../src/main/dockly-link');

const termId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const tabId = '33333333-3333-4333-8333-333333333333';

function folder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-dockly-'));
}

function sample() {
  return {
    workspaces: [{ name: 'Main', current: true, attention: 1, tabs: [{ id: tabId, title: 'api', current: true, attention: 1 }] }],
    terminals: [
      { id: termId, tabId, workspace: 'Main', tab: 'api', name: 'npm test', directory: path.join(os.tmpdir(), 'api'), where: 'local',
        state: 'running', run: 'fail', label: 'npm test', attention: { kind: 'exit', message: 'exit 1', count: 1 }, current: false,
        screen: 'secret output' },
    ],
  };
}

function request(port, method, route, { token, host, origin, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host || '127.0.0.1:' + port };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (origin) headers.Origin = origin;
    const req = http.request({ host: '127.0.0.1', port, method, path: route, agent: false, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}

test('state is cleaned: bad ids, unknown fields and values never reach Dockly', () => {
  const state = cleanState({
    workspaces: [{ name: 'a\nb', current: 'yes', attention: -3 }],
    terminals: [
      ...sample().terminals,
      { id: 'not-an-id', name: 'x' },
      { ...sample().terminals[0] },
      { id: otherId, name: 'n'.repeat(500), run: 'exploded', where: 'mars', attention: { kind: 'virus' } },
    ],
  });
  assert.deepEqual(state.workspaces, [{ id: null, name: 'a b', project: '', current: false, attention: 0, tabs: [] }]);
  assert.equal(state.terminals.length, 2);
  assert.equal(state.terminals[0].screen, undefined);
  assert.deepEqual(state.terminals[0].attention, { kind: 'exit', message: 'exit 1', count: 1 });
  assert.equal(state.terminals[1].name.length, 120);
  assert.equal(state.terminals[1].run, null);
  assert.equal(state.terminals[1].where, 'local');
  assert.equal(state.terminals[1].attention, null);
  assert.deepEqual(cleanState(null), { workspaces: [], terminals: [], targets: [], bookmarks: [] });
  const tabbed = cleanState({
    workspaces: [{ name: 'A', tabs: [{ id: tabId, title: 'one\x07', current: true, attention: 2, extra: 1 }, { id: 'bad', title: 'x' }, { id: tabId, title: 'dup' }] }],
    terminals: [{ id: termId, tabId }, { id: otherId, tabId: 'not-a-tab' }],
  });
  assert.deepEqual(tabbed.workspaces[0].tabs, [{ id: tabId, title: 'one ', current: true, attention: 2 }]);
  assert.equal(tabbed.terminals[0].tabId, tabId);
  assert.equal(tabbed.terminals[1].tabId, null);
});

test('the link is off until turned on, and a declined confirmation keeps it off', async () => {
  const directory = folder();
  const link = createDocklyLink({ directory, collect: sample, show() {}, confirm: async () => false });
  await link.restore();
  assert.equal(link.status().enabled, false);
  assert.equal((await link.enable(true)).enabled, false);
  assert.equal(fs.existsSync(path.join(directory, linkFile)), false);
});

test('turning it on writes a private address file, and it starts again at the next launch', async t => {
  const directory = folder();
  const link = createDocklyLink({ directory, collect: sample, show() {}, version: '0.4.1' });
  t.after(() => link.stop());
  assert.equal((await link.enable(true)).enabled, true);
  const file = path.join(directory, linkFile);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.url, 'http://127.0.0.1:' + link.port);
  assert.equal(saved.token, link.token);
  assert.equal(saved.protocol, 1);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const firstToken = link.token;
  await link.stop();
  assert.equal(fs.existsSync(file), false);

  const again = createDocklyLink({ directory, collect: sample, show() {}, confirm: async () => assert.fail('no question at launch') });
  t.after(() => again.stop());
  await again.restore();
  assert.equal(again.status().enabled, true);
  assert.notEqual(again.token, firstToken);
  await again.enable(false);
  assert.equal(fs.existsSync(file), false);
  const third = createDocklyLink({ directory, collect: sample, show() {} });
  await third.restore();
  assert.equal(third.status().enabled, false);
});

test('only a request with the token, for the local host and without an Origin, is answered', async t => {
  const link = createDocklyLink({ directory: folder(), collect: sample, show() {}, version: '0.4.1' });
  t.after(() => link.stop());
  await link.enable(true);
  const { port, token } = link;
  assert.equal((await request(port, 'GET', '/v1/state')).status, 403);
  assert.equal((await request(port, 'GET', '/v1/state', { token: 'x'.repeat(43) })).status, 403);
  assert.equal((await request(port, 'GET', '/v1/state', { token, host: 'evil.example:' + port })).status, 403);
  assert.equal((await request(port, 'GET', '/v1/state', { token, origin: 'http://evil.example' })).status, 403);
  const ok = await request(port, 'GET', '/v1/state', { token });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.app, 'JovTerm');
  assert.equal(ok.json.version, '0.4.1');
  assert.equal(ok.json.terminals[0].id, termId);
  assert.equal(ok.json.terminals[0].screen, undefined);
  assert.equal((await request(port, 'GET', '/v1/state', { token, host: 'localhost:' + port })).status, 200);
  assert.equal((await request(port, 'POST', '/v1/input/' + termId, { token })).status, 404);
  assert.equal(link.status().lastRequest > 0, true);
});

test('focus brings forward only a terminal that exists; show brings the window forward', async t => {
  const shown = [];
  const link = createDocklyLink({ directory: folder(), collect: sample, show: id => shown.push(id) });
  t.after(() => link.stop());
  await link.enable(true);
  const { port, token } = link;
  assert.equal((await request(port, 'POST', '/v1/focus/' + otherId, { token })).status, 404);
  assert.equal((await request(port, 'POST', '/v1/focus/' + termId, { token })).status, 204);
  assert.equal((await request(port, 'GET', '/v1/focus/' + termId, { token })).status, 404);
  assert.equal((await request(port, 'POST', '/v1/show', { token })).status, 204);
  assert.equal((await request(port, 'POST', '/v1/focus/' + tabId, { token })).status, 204);
  assert.deepEqual(shown, [termId, null, tabId]);
});

test('a renderer that does not answer gives 503, and answers are cached briefly', async t => {
  let calls = 0;
  let answer = null;
  const link = createDocklyLink({ directory: folder(), timeout: 50, collect: () => { calls++; return answer ? answer : new Promise(() => {}); }, show() {} });
  t.after(() => link.stop());
  await link.enable(true);
  const { port, token } = link;
  assert.equal((await request(port, 'GET', '/v1/state', { token })).status, 503);
  answer = sample();
  await Promise.all([request(port, 'GET', '/v1/state', { token }), request(port, 'GET', '/v1/state', { token })]);
  assert.equal((await request(port, 'GET', '/v1/state', { token })).status, 200);
  assert.equal(calls, 2);
});

const claudeSession = '44444444-4444-4444-8444-444444444444';
const newBlock = '55555555-5555-4555-8555-555555555555';

function richer() {
  const state = sample();
  state.workspaces[0] = { ...state.workspaces[0], id: 'space-1', project: 'API' };
  state.terminals.push({ id: otherId, tabId, name: 'Claude', kind: 'claude', claudeSession, state: 'Exited', canRestart: true, since: 12.4 });
  state.targets = [{ id: 'project:api', name: 'API', folder: 'D:\\work\\api', current: true }, { id: 'workspace:space-1', name: 'Main' }, { id: '../etc', name: 'x' }];
  state.bookmarks = [{ id: 'web-dev', name: 'Web (dev)', url: 'http://localhost:4200', project: 'API' }, { id: 'evil', name: 'x', url: 'javascript:alert(1)' },
    { id: 'file', name: 'f', url: 'file:///C:/secret' }, { id: '../x', name: 'y', url: 'https://example.com' }];
  return state;
}

// A renderer stand-in that records what main asked it.
function renderer(state = richer()) {
  const asked = [];
  const ask = async (kind, payload) => {
    asked.push([kind, payload]);
    if (kind === 'state') return state;
    if (kind === 'tail') return ['PS D:\\api> npm test', '\x1b[31mfailed\x1b[0m\tnow', 'x'.repeat(500), ...Array(30).fill('')];
    if (kind === 'restart') return true;
    if (kind === 'claude') return { id: newBlock };
    if (kind === 'bookmark') return payload === 'web-dev';
    return null;
  };
  return { ask, asked };
}

test('new fields are cleaned, and tail lines are plain and bounded', () => {
  const state = cleanState(richer());
  assert.equal(state.workspaces[0].id, 'space-1');
  assert.equal(state.workspaces[0].project, 'API');
  const claude = state.terminals[1];
  assert.equal(claude.kind, 'claude');
  assert.equal(claude.claudeSession, claudeSession);
  assert.equal(claude.since, 12);
  assert.equal(state.terminals[0].kind, 'shell');
  assert.equal(state.terminals[0].claudeSession, null);
  assert.deepEqual(state.targets.map(item => item.id), ['project:api', 'workspace:space-1']);
  assert.deepEqual(state.bookmarks, [{ id: 'web-dev', name: 'Web (dev)', url: 'http://localhost:4200', project: 'API' }]);
  assert.equal(cleanState({ terminals: [{ id: termId, kind: 'shell', claudeSession }] }).terminals[0].claudeSession, null);
  const lines = cleanTail(['a\tb', '\x1b[1mbold', 'y'.repeat(400), 5, ...Array(30).fill('z')]);
  assert.equal(lines.length, 20);
  assert.deepEqual(cleanTail(['a\tb', '\x1b[1mx']), ['a  b', ' [1mx']);
  assert.equal(cleanTail('nope'), null);
});

test('without the extra switches Dockly gets no lines, no restart, no Claude and no targets', async t => {
  const { ask, asked } = renderer();
  const link = createDocklyLink({ directory: folder(), ask, show() {}, pidOf: id => (id === termId ? 4242 : null), claudeAvailable: async () => true });
  t.after(() => link.stop());
  await link.enable(true);
  const { port, token } = link;
  const state = await request(port, 'GET', '/v1/state', { token });
  assert.deepEqual(state.json.capabilities, []);
  assert.deepEqual(state.json.targets, []);
  assert.equal(state.json.terminals[0].pid, 4242);
  assert.equal(state.json.terminals[1].pid, null);
  assert.equal(state.json.terminals[1].canRestart, false);
  assert.equal((await request(port, 'GET', '/v1/terminal/' + termId + '/tail', { token })).status, 403);
  assert.equal((await request(port, 'POST', '/v1/terminal/' + otherId + '/restart', { token })).status, 403);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api' } })).status, 403);
  assert.equal((await request(port, 'POST', '/v1/bookmark/web-dev/open', { token })).status, 403);
  assert.equal(state.json.bookmarks.length, 1);
  assert.deepEqual(asked.map(([kind]) => kind).filter(kind => kind !== 'state'), []);
});

test('each extra switch asks once and is kept for the next launch', async t => {
  const directory = folder();
  const asked = [];
  const link = createDocklyLink({ directory, collect: sample, show() {}, confirm: async kind => { asked.push(kind); return kind !== 'dockly-actions'; } });
  t.after(() => link.stop());
  await link.enable(true);
  assert.equal((await link.setOption('tail', true)).tail, true);
  assert.equal((await link.setOption('actions', true)).actions, false);
  assert.equal((await link.setOption('nonsense', true)).tail, true);
  assert.deepEqual(asked, ['dockly-link', 'dockly-tail', 'dockly-actions']);
  await link.stop();
  const again = createDocklyLink({ directory, collect: sample, show() {}, confirm: async () => assert.fail('no question at launch') });
  t.after(() => again.stop());
  await again.restore();
  assert.deepEqual([again.status().enabled, again.status().tail, again.status().actions], [true, true, false]);
  assert.equal((await again.setOption('tail', false)).tail, false);
});

test('with the switches on: last lines, restart only when allowed, and Claude only in a listed place', async t => {
  const { ask, asked } = renderer();
  const shown = [];
  const link = createDocklyLink({ directory: folder(), ask, show: id => shown.push(id), claudeAvailable: async () => true });
  t.after(() => link.stop());
  await link.enable(true);
  await link.setOption('tail', true);
  await link.setOption('actions', true);
  const { port, token } = link;
  const state = await request(port, 'GET', '/v1/state', { token });
  assert.deepEqual(state.json.capabilities, ['tail', 'restart', 'bookmark', 'claude']);
  assert.equal((await request(port, 'POST', '/v1/bookmark/web-dev/open', { token })).status, 204);
  assert.equal((await request(port, 'POST', '/v1/bookmark/evil/open', { token })).status, 404);
  assert.equal(state.json.targets.length, 2);

  const tail = await request(port, 'GET', '/v1/terminal/' + termId + '/tail', { token });
  assert.equal(tail.status, 200);
  assert.equal(tail.json.lines.length, 20);
  assert.ok(tail.json.lines.every(line => line.length <= 240 && !/[\x00-\x1f]/.test(line)));
  assert.equal((await request(port, 'GET', '/v1/terminal/' + newBlock + '/tail', { token })).status, 404);
  assert.equal((await request(port, 'POST', '/v1/terminal/' + termId + '/tail', { token })).status, 404);

  // The running command cannot be restarted; the exited Claude block can.
  assert.equal((await request(port, 'POST', '/v1/terminal/' + termId + '/restart', { token })).status, 409);
  assert.equal((await request(port, 'POST', '/v1/terminal/' + otherId + '/restart', { token })).status, 204);

  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:elsewhere' } })).status, 400);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api', mode: 'bypassPermissions' } })).status, 400);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api', mode: 'auto' } })).status, 400);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api', effort: 'huge' } })).status, 400);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: '{not json' })).status, 400);
  const started = await request(port, 'POST', '/v1/claude', {
    token, body: { target: 'project:api', model: 'opus', effort: 'high', mode: 'plan', name: 'phone: fix', prompt: 'Fix the\nfailing test', extra: 'dropped' },
  });
  assert.equal(started.status, 201);
  assert.equal(started.json.id, newBlock);
  const launch = asked.find(([kind]) => kind === 'claude')[1];
  assert.deepEqual(launch, { target: 'project:api', mode: 'plan', model: 'opus', effort: 'high', name: 'phone fix', prompt: 'Fix the failing test' });
  assert.deepEqual(shown, [null, null]);
  // A body far larger than a launch is cut off.
  await assert.rejects(request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api', prompt: 'p'.repeat(20000) } }));
});

test('Claude is not offered when the claude command is missing', async t => {
  const { ask } = renderer();
  const link = createDocklyLink({ directory: folder(), ask, show() {}, claudeAvailable: async () => false });
  t.after(() => link.stop());
  await link.enable(true);
  await link.setOption('actions', true);
  const { port, token } = link;
  assert.deepEqual((await request(port, 'GET', '/v1/state', { token })).json.capabilities, ['restart', 'bookmark']);
  assert.equal((await request(port, 'POST', '/v1/claude', { token, body: { target: 'project:api' } })).status, 409);
});
