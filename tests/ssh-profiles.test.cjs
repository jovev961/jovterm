'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { parseSshConfig, readSshConfig, maxBytes } = require('../src/main/ssh-config');

// The profile check shared by the SSH dialog and the SSH Hosts block (renderer.js).
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/renderer.js'), 'utf8').match(/^function sshProfileProblem[\s\S]*?^}$/m)[0], context);
const problem = entry => context.sshProfileProblem({ name: 'Box', host: 'box', user: '', port: null, ...entry })?.[0];

test('profiles accept host names, IP addresses, aliases, users and ports', () => {
  for (const entry of [{}, { host: 'build-01.example.com' }, { host: '10.0.0.5' }, { host: 'fe80::1' }, { host: 'my_alias' },
    { user: 'DOMAIN\\me' }, { user: 'deploy.user' }, { port: 22 }, { port: 65535 }]) assert.equal(problem(entry), undefined, JSON.stringify(entry));
});

test('profiles refuse option-like hosts, bad users, ports and names', () => {
  assert.equal(problem({ name: '' }), 'name');
  assert.equal(problem({ name: 'x'.repeat(49) }), 'name');
  for (const host of ['', '-oProxyCommand=calc', 'a b', 'host;rm', '.hidden', 'x'.repeat(254)]) assert.equal(problem({ host }), 'host', host);
  for (const user of ['a b', 'me@x', 'x'.repeat(129)]) assert.equal(problem({ user }), 'user', user);
  for (const port of [0, 65536, 1.5, NaN, -22]) assert.equal(problem({ port }), 'port', String(port));
});

test('the OpenSSH config parser keeps single-host entries and their first values', () => {
  const hosts = parseSshConfig([
    '# comment', 'User global', 'Host build  "web-1" *.corp !bad ?x',
    '  HostName 10.0.0.5', '  user deploy', '  Port=2222', '  Port 22', '  HostName ignored',
    'Match host foo', '  User matched',
    'host Lower', '\tHOSTNAME = lower.example', 'Host build', '  Port 9', 'Host -oProxyCommand=x bad.port', '  Port 70000', '  User "a b"',
  ].join('\r\n'));
  assert.deepEqual(hosts, [
    { alias: 'build', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
    { alias: 'web-1', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
    { alias: 'Lower', hostName: 'lower.example' },
    { alias: 'bad.port' },
  ]);
});

test('the OpenSSH config reader reports a missing file and caps large ones', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-ssh-config-'));
  try {
    assert.deepEqual((await readSshConfig(path.join(folder, 'missing'))).found, false);
    const file = path.join(folder, 'config');
    const filler = '# ' + 'x'.repeat(100) + '\n';
    fs.writeFileSync(file, '﻿Host first\n' + filler.repeat(Math.ceil(maxBytes / filler.length)) + 'Host late\n');
    const result = await readSshConfig(file);
    assert.equal(result.found, true);
    assert.equal(result.truncated, true);
    assert.deepEqual(result.hosts.map(entry => entry.alias), ['first']);
    assert.equal((await readSshConfig(folder)).found, false);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
