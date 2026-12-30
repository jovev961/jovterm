'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { createShareService, parseTailscaleStatus, deviceLabel, qrMatrix } = require('../src/main/share');

const termId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';

function freePort() {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function request(port, method, path, { headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path, agent: false, headers: {
      Host: host || '127.0.0.1:' + port, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers,
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

// Server-Sent Events as a list of { event, data } that fills as they arrive.
function listen(port, path, cookie) {
  const events = [];
  let res;
  const req = http.get({ host: '127.0.0.1', port, path, headers: { Host: '127.0.0.1:' + port, Cookie: cookie } }, response => {
    res = response;
    let buffer = '';
    response.setEncoding('utf8');
    response.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (name) events.push({ event: name, data: JSON.parse(data) });
      }
    });
  });
  return { events, close: () => req.destroy(), status: () => res?.statusCode };
}

const wait = async (check, limit = 2000) => {
  const end = Date.now() + limit;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

async function setup({ tailscale, confirmed = true } = {}) {
  const port = await freePort();
  const sent = [];
  const written = [];
  const commands = [];
  let clock = Date.now();
  const terminals = {
    size: id => (id === termId || id === otherId ? [100, 30] : null),
    write: (id, data) => { written.push([id, data]); return id === termId || id === otherId; },
  };
  const service = createShareService({
    terminals, port, send: (...args) => sent.push(args), confirm: async () => confirmed, now: () => clock,
    locate: async () => (tailscale ? '/fake/tailscale' : null),
    run: async (file, args) => { commands.push(args); return { stdout: await tailscale?.(args) ?? '' }; },
  });
  return { port, sent, written, commands, service, terminals, advance: ms => { clock += ms; } };
}

async function paired(context) {
  const { url } = context.service.pair();
  const code = /#pair=(.*)$/.exec(url)[1];
  const result = await request(context.port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }, body: { code } });
  assert.equal(result.status, 200);
  return result.headers['set-cookie'][0].split(';')[0];
}

test('Tailscale status, device labels and the QR matrix', () => {
  assert.deepEqual(parseTailscaleStatus(JSON.stringify({
    BackendState: 'Running', Self: { DNSName: 'Mac.tail1234.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } },
  })), { state: 'running', host: 'mac.tail1234.ts.net', login: 'me@example.com' });
  assert.equal(parseTailscaleStatus('{"BackendState":"NeedsLogin"}').state, 'signed-out');
  assert.equal(parseTailscaleStatus('{"BackendState":"Stopped"}').state, 'stopped');
  assert.equal(parseTailscaleStatus('nope').state, 'error');
  assert.equal(deviceLabel('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', 'Ana'), 'iPad (Ana)');
  assert.equal(deviceLabel('curl/8'), 'Browser');
  const matrix = qrMatrix('https://mac.tail1234.ts.net:8443/#pair=abc');
  assert.ok(matrix.length >= 21 && matrix.every(row => /^[01]+$/.test(row) && row.length === matrix.length));
});

test('nothing listens until the user confirms, and shares need phone access on', async () => {
  const context = await setup({ confirmed: false });
  assert.throws(() => context.service.setShare(termId, 'read'), /Turn on phone access/);
  assert.equal((await context.service.enable(true)).enabled, false);
  await assert.rejects(request(context.port, 'GET', '/'), /ECONNREFUSED/);
  assert.throws(() => context.service.pair(), /Turn on phone access/);
});

test('the page is served with a strict policy, and only to this computer or the owner on the tailnet', async () => {
  const context = await setup();
  const status = await context.service.enable(true);
  assert.equal(status.tailscale.state, 'missing');
  try {
    const page = await request(context.port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.match(page.text, /client\.js/);
    assert.equal((await request(context.port, 'GET', '/xterm.js')).status, 200);
    assert.equal((await request(context.port, 'GET', '/../main.js')).status, 404);
    // A DNS rebinding page reaches the port under its own host name.
    assert.equal((await request(context.port, 'GET', '/', { host: 'evil.example:' + context.port })).status, 403);
    // A Tailscale identity on the local address means the request did not come the way it claims.
    assert.equal((await request(context.port, 'GET', '/', { headers: { 'Tailscale-User-Login': 'me@example.com' } })).status, 403);
  } finally {
    await context.service.stop();
  }
});

test('pairing codes are single use and expire; the API needs the device cookie', async () => {
  const context = await setup();
  await context.service.enable(true);
  try {
    assert.equal((await request(context.port, 'GET', '/api/sessions')).status, 401);
    const { url } = context.service.pair();
    const code = /#pair=(.*)$/.exec(url)[1];
    assert.equal((await request(context.port, 'POST', '/api/pair', { body: { code } })).status, 403, 'needs the X-JovTerm header');
    assert.equal((await request(context.port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1' }, body: { code: code + 'x' } })).status, 403);
    const first = await request(context.port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1' }, body: { code } });
    assert.equal(first.status, 200);
    assert.match(first.headers['set-cookie'][0], /; Max-Age=2592000; HttpOnly; SameSite=Strict$/, 'outlives the page');
    assert.equal((await request(context.port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1' }, body: { code } })).status, 403, 'used once');
    const late = /#pair=(.*)$/.exec(context.service.pair().url)[1];
    context.advance(5 * 60 * 1000 + 1);
    assert.equal((await request(context.port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1' }, body: { code: late } })).status, 403, 'expired');
    const cookie = first.headers['set-cookie'][0].split(';')[0];
    const list = await request(context.port, 'GET', '/api/sessions', { headers: { Cookie: cookie } });
    assert.deepEqual(list.json.shares, []);
    assert.equal(list.headers['set-cookie'][0], first.headers['set-cookie'][0], 'each visit renews the cookie');
    assert.equal((await request(context.port, 'GET', '/api/sessions', { headers: { Cookie: cookie.slice(0, -2) + 'zz' } })).status, 401);
  } finally {
    await context.service.stop();
  }
});

test('a viewer gets the snapshot, then output in order; read-only shares refuse input', async () => {
  const context = await setup();
  await context.service.enable(true);
  try {
    const cookie = await paired(context);
    assert.throws(() => context.service.setShare('33333333-3333-4333-8333-333333333333', 'read'), /running terminal/);
    context.service.setShare(termId, 'read', { title: 'build\x1b[31m', directory: '/tmp' });
    const list = await request(context.port, 'GET', '/api/sessions', { headers: { Cookie: cookie } });
    assert.deepEqual(list.json.shares, [{ id: termId, title: 'build [31m', directory: '/tmp', mode: 'read', cols: 100, rows: 30 }]);
    assert.equal((await request(context.port, 'GET', '/api/attach/' + otherId, { headers: { Cookie: cookie } })).status, 404, 'not shared');

    context.service.tap.output(termId, 'before ');
    const viewer = listen(context.port, '/api/attach/' + termId, cookie);
    await wait(() => context.sent.some(([channel]) => channel === 'share:snapshot'));
    const [, sharedId, requestId] = context.sent.find(([channel]) => channel === 'share:snapshot');
    assert.equal(sharedId, termId);
    // Output after the request waits for the snapshot, which already holds everything before it.
    context.service.tap.output(termId, 'during');
    context.service.snapshotReply(requestId, 'SCREEN');
    context.service.tap.output(termId, ' after');
    context.service.tap.resize(termId, 120, 40);
    await wait(() => viewer.events.length >= 5);
    assert.deepEqual(viewer.events.map(({ event }) => event), ['hello', 'snapshot', 'data', 'data', 'resize']);
    assert.deepEqual(viewer.events[0].data, { title: 'build [31m', mode: 'read', cols: 100, rows: 30, look: null });
    assert.deepEqual(viewer.events[1].data, { screen: 'SCREEN', cols: 100, rows: 30 });
    assert.deepEqual(viewer.events.slice(2, 4).map(({ data }) => data), ['during', ' after']);
    assert.equal(context.service.status().shares[0].viewers, 1);

    const typed = await request(context.port, 'POST', '/api/input/' + termId, { headers: { Cookie: cookie, 'X-JovTerm': '1' }, body: { data: 'ls\r' } });
    assert.equal(typed.status, 403);
    assert.deepEqual(context.written, []);

    // Upgrading to Can type tells the viewer; closing the terminal ends the share.
    context.service.setShare(termId, 'type', { title: 'build' });
    assert.equal((await request(context.port, 'POST', '/api/input/' + termId, { headers: { Cookie: cookie }, body: { data: 'x' } })).status, 403, 'needs the header');
    assert.equal((await request(context.port, 'POST', '/api/input/' + termId, { headers: { Cookie: cookie, 'X-JovTerm': '1' }, body: { data: 'ls\r' } })).status, 204);
    assert.deepEqual(context.written, [[termId, 'ls\r']]);
    assert.equal((await request(context.port, 'POST', '/api/input/' + termId, { headers: { Cookie: cookie, 'X-JovTerm': '1' }, body: { data: 'x'.repeat(4097) } })).status, 400);
    context.service.tap.end(termId);
    await wait(() => viewer.events.some(({ event }) => event === 'end'));
    assert.deepEqual(viewer.events.find(({ event }) => event === 'mode').data, { mode: 'type' });
    assert.deepEqual(viewer.events.at(-1), { event: 'end', data: { reason: 'closed' } });
    assert.deepEqual(context.service.status().shares, []);
    viewer.close();
  } finally {
    await context.service.stop();
  }
});

test('typing is rate limited per device', async () => {
  const context = await setup();
  await context.service.enable(true);
  try {
    const cookie = await paired(context);
    context.service.setShare(termId, 'type');
    const send = () => request(context.port, 'POST', '/api/input/' + termId, { headers: { Cookie: cookie, 'X-JovTerm': '1' }, body: { data: 'y'.repeat(4096) } });
    const results = [];
    for (let i = 0; i < 9; i++) results.push((await send()).status);
    assert.deepEqual(results, [204, 204, 204, 204, 204, 204, 204, 204, 429]);
    context.advance(1000);
    assert.equal((await send()).status, 204);
  } finally {
    await context.service.stop();
  }
});

test('a snapshot that waits too long for output is requested again, and a missing reply still unblocks the viewer', async () => {
  const context = await setup();
  await context.service.enable(true);
  try {
    const cookie = await paired(context);
    context.service.setShare(termId, 'read');
    const viewer = listen(context.port, '/api/attach/' + termId, cookie);
    await wait(() => context.sent.filter(([channel]) => channel === 'share:snapshot').length === 1);
    const firstRequest = context.sent.find(([channel]) => channel === 'share:snapshot')[2];
    context.service.tap.output(termId, 'z'.repeat(1024 * 1024 + 1));
    const requests = context.sent.filter(([channel]) => channel === 'share:snapshot');
    assert.equal(requests.length, 2);
    context.service.snapshotReply(firstRequest, 'STALE');
    context.service.snapshotReply(requests[1][2], null);
    await wait(() => viewer.events.some(({ event }) => event === 'snapshot'));
    assert.deepEqual(viewer.events.filter(({ event }) => event === 'snapshot').map(({ data }) => data.screen), ['']);
    viewer.close();
  } finally {
    await context.service.stop();
  }
});

test('revoking a device closes its viewers and refuses its cookie', async () => {
  const context = await setup();
  await context.service.enable(true);
  try {
    const cookie = await paired(context);
    context.service.setShare(termId, 'read');
    const viewer = listen(context.port, '/api/attach/' + termId, cookie);
    await wait(() => context.service.status().devices[0]?.watching === 1);
    const [device] = context.service.status().devices;
    assert.equal(device.name, 'iPhone');
    context.service.revoke(device.id);
    await wait(() => context.service.status().shares[0].viewers === 0);
    assert.equal((await request(context.port, 'GET', '/api/sessions', { headers: { Cookie: cookie } })).status, 401);
    assert.deepEqual(context.service.status().activity.map(entry => entry.kind).slice(0, 3), ['revoked', 'left', 'watching']);
    viewer.close();
  } finally {
    await context.service.stop();
  }
});

test('with Tailscale running, the service is published on 8443 and only the owner gets in', async () => {
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.tail1234.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } } });
  const context = await setup({ tailscale: args => (args[0] === 'status' ? status : '') });
  const result = await context.service.enable(true);
  try {
    assert.equal(result.tailscale.url, 'https://mac.tail1234.ts.net:8443');
    assert.deepEqual(context.commands, [['status', '--json'], ['serve', '--bg', '--https=8443', 'http://127.0.0.1:' + context.port]]);
    assert.match(context.service.pair().url, /^https:\/\/mac\.tail1234\.ts\.net:8443\/#pair=/);
    const host = 'mac.tail1234.ts.net:8443';
    assert.equal((await request(context.port, 'GET', '/', { host, headers: { 'Tailscale-User-Login': 'me@example.com' } })).status, 200);
    assert.equal((await request(context.port, 'GET', '/', { host, headers: { 'Tailscale-User-Login': 'someone@else.com' } })).status, 403);
    assert.equal((await request(context.port, 'GET', '/', { host })).status, 403, 'no identity');
    // A device paired over the tailnet gets a Secure cookie.
    const code = /#pair=(.*)$/.exec(context.service.pair().url)[1];
    const pairedResult = await request(context.port, 'POST', '/api/pair', { host, headers: { 'X-JovTerm': '1', 'Tailscale-User-Login': 'me@example.com', 'Tailscale-User-Name': 'Me' }, body: { code } });
    assert.match(pairedResult.headers['set-cookie'][0], /; Secure$/);
    assert.equal(context.service.status().devices[0].name, 'Browser (Me)');
  } finally {
    await context.service.enable(false);
  }
  assert.deepEqual(context.commands.at(-1), ['serve', '--https=8443', 'off']);
  await assert.rejects(request(context.port, 'GET', '/'), /ECONNREFUSED/);
});

test('Check Again keeps the working address, and turning access off meanwhile unpublishes', async () => {
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.tail1234.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } } });
  let release;
  let held = null;
  const context = await setup({ tailscale: args => (args[0] === 'status' ? held || status : '') });
  await context.service.enable(true);
  const visit = () => request(context.port, 'GET', '/', { host: 'mac.tail1234.ts.net:8443', headers: { 'Tailscale-User-Login': 'me@example.com' } });
  try {
    held = new Promise(resolve => { release = resolve; });
    const again = context.service.refresh();
    assert.equal((await visit()).status, 200, 'while Tailscale is asked again');
    release(status);
    assert.equal((await again).tailscale.state, 'running');
    held = new Promise(resolve => { release = resolve; });
    const late = context.service.refresh();
    await context.service.enable(false);
    release(status);
    assert.equal((await late).enabled, false);
    assert.deepEqual(context.commands.at(-1), ['serve', '--https=8443', 'off']);
    assert.equal(context.service.status().tailscale, null);
  } finally {
    await context.service.stop();
  }
});

test('a tailnet without Serve gets its enable link, and only that link opens', async () => {
  const { serveLink } = require('../src/main/share');
  const port = await freePort();
  const opened = [];
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.tail1234.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } } });
  const service = createShareService({
    terminals: { size: () => null, write: () => false }, port, send() {}, confirm: async () => true, openExternal: async url => opened.push(url),
    locate: async () => '/fake/tailscale',
    run: async (file, args) => {
      if (args[0] === 'status') return { stdout: status };
      throw Object.assign(new Error('Command failed'), { stdout: '\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nAbc123CNTRL\n\n', stderr: '', killed: true });
    },
  });
  const result = await service.enable(true);
  try {
    assert.equal(result.tailscale.state, 'needs-serve');
    assert.equal(result.tailscale.link, 'https://login.tailscale.com/f/serve?node=nAbc123CNTRL');
    await service.openServeLink();
    assert.deepEqual(opened, ['https://login.tailscale.com/f/serve?node=nAbc123CNTRL']);
    assert.equal(serveLink('visit https://evil.example/f/serve?node=x'), null);
    // The page still works on this computer while Serve is off.
    assert.match(service.pair().url, /^http:\/\/127\.0\.0\.1:/);
  } finally {
    await service.stop();
  }
});

test('a shared terminal carries its background: checked values, its file only, updates while open', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { cleanLook } = require('../src/main/share');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-share-media-'));
  const media = '0b0e7c2a-1f2e-4a5b-8c9d-0e1f2a3b4c5d.png';
  await fs.writeFile(path.join(directory, media), Buffer.from('0123456789'));
  const port = await freePort();
  const sent = [];
  const service = createShareService({
    terminals: { size: id => (id === termId ? [80, 24] : null), write: () => true }, port, mediaDirectory: directory,
    send: (...args) => sent.push(args), confirm: async () => true, locate: async () => null,
  });
  await service.enable(true);
  try {
    assert.deepEqual(cleanLook({ media: '../secret.png', fit: 'stretch', rotate: 45, dim: 500, opacity: -3, theme: { background: 'red', foreground: '#ECEDF3', evil: '#000000' }, unicode: '15' }),
      { media: '', kind: null, fit: 'cover', rotate: 0, dim: 80, opacity: 0, chrome: '#0d0e12', unicode: '11', theme: { foreground: '#ecedf3' } });
    assert.equal(cleanLook({ unicode: '6' }).unicode, '6', 'the desktop can turn wide characters off');
    const { url } = service.pair();
    const code = /#pair=(.*)$/.exec(url)[1];
    const cookie = (await request(port, 'POST', '/api/pair', { headers: { 'X-JovTerm': '1' }, body: { code } })).headers['set-cookie'][0].split(';')[0];
    const look = { media, fit: 'contain', rotate: 90, dim: 20, opacity: 40, theme: { background: '#16171c00', foreground: '#ecedf3' } };
    service.setShare(termId, 'read', { title: 'T', look });
    const viewer = listen(port, '/api/attach/' + termId, cookie);
    await wait(() => viewer.events.length >= 1);
    const shown = viewer.events[0].data.look;
    assert.match(shown.media, new RegExp('^/api/media/' + termId + '\\?v=[0-9a-f]{12}$'));
    assert.ok(!JSON.stringify(shown).includes(media), 'the file id stays on the computer');
    assert.deepEqual({ ...shown, media: undefined }, { media: undefined, kind: 'image', fit: 'contain', rotate: 90, dim: 20, opacity: 40, chrome: '#0d0e12', unicode: '11', theme: { background: '#16171c', foreground: '#ecedf3' } });
    const whole = await request(port, 'GET', shown.media, { headers: { Cookie: cookie } });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers['content-type'], 'image/png');
    assert.equal(whole.text, '0123456789');
    const part = await request(port, 'GET', shown.media, { headers: { Cookie: cookie, Range: 'bytes=2-4' } });
    assert.equal(part.status, 206);
    assert.equal(part.text, '234');
    assert.equal((await request(port, 'GET', shown.media)).status, 401, 'needs the device');
    assert.equal((await request(port, 'GET', '/api/media/' + otherId, { headers: { Cookie: cookie } })).status, 404, 'only shared terminals');
    // A change on the desktop reaches the open phone; the same look again sends nothing.
    service.setShare(termId, 'read', { title: 'T', look: { ...look, media: '', dim: 0 } });
    service.setShare(termId, 'read', { title: 'T', look: { ...look, media: '', dim: 0 } });
    await wait(() => viewer.events.some(item => item.event === 'look'));
    assert.equal(viewer.events.filter(item => item.event === 'look').length, 1);
    assert.equal(viewer.events.find(item => item.event === 'look').data.media, null);
    assert.equal((await request(port, 'GET', shown.media, { headers: { Cookie: cookie } })).status, 404);
    viewer.close();
  } finally {
    await service.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
