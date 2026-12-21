'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createDocklyLink, cleanState, linkFile } = require('../src/main/dockly-link');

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

function request(port, method, route, { token, host, origin } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host || '127.0.0.1:' + port };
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
    req.end();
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
  assert.deepEqual(state.workspaces, [{ name: 'a b', current: false, attention: 0, tabs: [] }]);
  assert.equal(state.terminals.length, 2);
  assert.equal(state.terminals[0].screen, undefined);
  assert.deepEqual(state.terminals[0].attention, { kind: 'exit', message: 'exit 1', count: 1 });
  assert.equal(state.terminals[1].name.length, 120);
  assert.equal(state.terminals[1].run, null);
  assert.equal(state.terminals[1].where, 'local');
  assert.equal(state.terminals[1].attention, null);
  assert.deepEqual(cleanState(null), { workspaces: [], terminals: [] });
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
