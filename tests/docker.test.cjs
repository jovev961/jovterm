'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registerDocker = require('../src/main/docker');
const { parseLines, container, image, validTarget, dockerError } = registerDocker;
const { confirmation } = require('../src/main/confirm');

const lease = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const containerRow = (id, name, state = 'running') => JSON.stringify({ ID: id, Names: name, Image: 'nginx', State: state });

// A service wired to fake handle/send/confirm and a fake Docker CLI.
function service({ which = async () => 'C:\\docker.exe', confirm = async () => true, outputs = {}, sshExec } = {}) {
  const handlers = new Map();
  const sent = [];
  const runs = [];
  const children = [];
  const docker = registerDocker({
    sshExec,
    handle: (channel, action) => handlers.set(channel, action),
    send: (...args) => sent.push(args),
    confirm: async (...args) => { runs.push(['confirm', ...args]); return confirm(...args); },
    tools: {
      which,
      run: async (file, args) => {
        runs.push(args);
        const output = outputs[args[0]];
        if (output instanceof Error) throw output;
        return { stdout: output ?? '', stderr: '' };
      },
      spawn: (file, args) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.args = args;
        child.killed = false;
        child.kill = () => { child.killed = true; child.emit('exit', null); };
        children.push(child);
        return child;
      },
    },
  });
  const call = (channel, ...args) => handlers.get(channel)(...args);
  return { docker, call, sent, runs, children };
}

test('docker rows normalize and ignore malformed lines', () => {
  const [row, other] = parseLines('{"ID":"abc","Names":"web,alias","State":"Running","Labels":"com.docker.compose.project=shop,x=y"}\nnot json\n42\nnull\n');
  assert.equal(other, undefined);
  const value = container(row);
  assert.deepEqual([value.id, value.name, value.state, value.compose], ['abc', 'web', 'running', 'shop']);
  assert.equal(container({ ID: 'x' }).compose, null);
});

test('images are removed by tag, or by id when untagged', () => {
  assert.equal(image({ ID: 'a1b2', Repository: 'nginx', Tag: 'latest', Size: '187MB' }).ref, 'nginx:latest');
  assert.equal(image({ ID: 'a1b2', Repository: '<none>', Tag: '<none>' }).ref, 'a1b2');
  assert.equal(image({ ID: 'a1b2', Repository: 'ghcr.io/o/app', Tag: '<none>' }).ref, 'a1b2');
});

test('targets cannot be read as options', () => {
  for (const value of ['abc', 'nginx:latest', 'ghcr.io/o/app:1.0', 'a'.repeat(64)]) assert.equal(validTarget(value), true, value);
  for (const value of ['-f', '--help', '', 'a b', 'a;b', 'a'.repeat(256), 42, undefined]) assert.equal(validTarget(value), false, String(value));
});

test('engine failures map to NODAEMON', () => {
  assert.match(dockerError({ stderr: 'error during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.' }).message, /^NODAEMON: /);
  assert.equal(dockerError({ stderr: 'Error: No such container: x' }).message, 'Error: No such container: x');
});

test('removal confirmations name the item and keep Cancel focused', () => {
  for (const kind of ['docker-remove', 'docker-remove-image']) {
    const options = confirmation(kind, 'web');
    assert.match(options.message, /web\?$/);
    assert.deepEqual(options.buttons, ['Cancel', 'Remove']);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
  }
});

test('actions accept only allowed verbs on listed items, and removals ask first', async () => {
  let answer = false;
  const { call, runs } = service({
    confirm: async () => answer,
    outputs: { ps: containerRow('c1', 'web') + '\n' + containerRow('-x', 'bad'), images: JSON.stringify({ ID: 'i1', Repository: 'nginx', Tag: 'latest' }) },
  });
  await assert.rejects(call('docker:action', null, 'start', 'c1'), /Refresh the list/);
  const rows = await call('docker:containers');
  assert.deepEqual(rows.map(row => row.id), ['c1']);
  await call('docker:images');
  await assert.rejects(call('docker:action', null, 'exec', 'c1'), /supported Docker action/);
  await assert.rejects(call('docker:action', null, '__proto__', 'c1'), /supported Docker action/);
  await assert.rejects(call('docker:action', null, 'start', 'nginx:latest'), /Refresh the list/);
  assert.equal(await call('docker:action', null, 'start', 'c1'), true);
  assert.deepEqual(runs.at(-1), ['start', 'c1']);
  assert.equal(await call('docker:action', null, 'remove', 'c1'), false);
  assert.deepEqual(runs.at(-1), ['confirm', 'docker-remove', 'web']);
  answer = true;
  assert.equal(await call('docker:action', null, 'remove-image', 'nginx:latest'), true);
  assert.deepEqual(runs.slice(-2), [['confirm', 'docker-remove-image', 'nginx:latest'], ['rmi', 'nginx:latest']]);
  await assert.rejects(call('docker:logs', null, 'nginx:latest', 100), /Refresh the list/);
  await call('docker:logs', null, 'c1', 99999);
  assert.deepEqual(runs.at(-1), ['logs', '--tail', '5000', '--timestamps', 'c1']);
});

test('a missing CLI reports NODOCKER', async () => {
  const { call } = service({ which: async () => null });
  await assert.rejects(call('docker:containers'), /^Error: NODOCKER: /);
});

test('one events reader serves every lease and stops with the last', async () => {
  const { docker, call, children } = service();
  assert.equal(await call('docker:subscribe', 'not-a-lease'), false);
  await call('docker:subscribe', lease(1));
  await call('docker:subscribe', lease(2));
  assert.equal(children.length, 1);
  assert.deepEqual(children[0].args, ['events', '--format', '{{.Type}}']);
  assert.deepEqual([docker.stats().leases, docker.stats().eventsProcess], [2, true]);
  call('docker:unsubscribe', lease(1));
  assert.equal(children[0].killed, false);
  call('docker:unsubscribe', lease(2));
  assert.equal(children[0].killed, true);
  assert.deepEqual([docker.stats().leases, docker.stats().eventsProcess], [0, false]);
  // A reader stopped on purpose starts again at once, as when a hidden block is shown.
  await call('docker:subscribe', lease(3));
  assert.equal(children.length, 2);
  assert.equal(docker.stats().eventsProcess, true);
});

test('a lease released while the CLI is located starts nothing', async () => {
  let resolve;
  const { docker, call, children } = service({ which: () => new Promise(done => { resolve = done; }) });
  const pending = call('docker:subscribe', lease(1));
  call('docker:unsubscribe', lease(1));
  resolve('C:\\docker.exe');
  await pending;
  assert.equal(children.length, 0);
  assert.equal(docker.stats().eventsProcess, false);
});

test('events are debounced, and an engine exit is reported once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { docker, call, sent, children } = service();
  await call('docker:subscribe', lease(1));
  children[0].stdout.emit('data', 'container\n');
  children[0].stdout.emit('data', 'network\n');
  t.mock.timers.tick(349);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, [['docker:changed', 'local']]);
  children[0].emit('exit', 1);
  t.mock.timers.tick(0);
  assert.equal(sent.length, 2);
  assert.equal(docker.stats().eventsProcess, false);
  // A resubscribe right after an exit waits; a later one starts a new reader.
  await call('docker:subscribe', lease(1));
  assert.equal(children.length, 1);
  t.mock.timers.tick(3000);
  await call('docker:subscribe', lease(1));
  assert.equal(children.length, 2);
  docker.stopAll();
  assert.equal(children[1].killed, true);
  assert.equal(docker.stats().leases, 0);
});

// A stand-in for ssh-exec: one host, Docker replies by first argument, and streams recorded.
function fakeSsh(outputs = {}) {
  const hosts = new Set();
  const leases = new Map();
  const streams = [];
  const calls = [];
  return {
    calls, streams, hosts,
    async connect(id, profile, probe) {
      calls.push(['connect', id, probe.command.includes('command -v docker')]);
      if (profile.host === 'nodocker') throw new Error('NODOCKER: The Docker CLI was not found on nodocker.');
      const key = (profile.user || '') + '@' + profile.host + ':' + (profile.port || 22);
      hosts.add(key);
      leases.set(id, key);
      return { key, home: '/home/me', uid: 1000, askedSecret: profile.host === 'secret' };
    },
    release(id) { const key = leases.get(id); leases.delete(id); if (![...leases.values()].includes(key)) hosts.delete(key); },
    hasHost: key => hosts.has(key),
    nameOf: key => key.split('@')[1].split(':')[0],
    askedSecret: key => key.includes('secret'),
    async docker(key, args) {
      calls.push([key, ...args]);
      const output = outputs[args[0]];
      if (output instanceof Error) throw output;
      return { stdout: output ?? '', stderr: '' };
    },
    stream(key, command, handlers) {
      const reader = { key, command, handlers, stopped: false, stop() { reader.stopped = true; handlers.onExit?.(null, ''); } };
      streams.push(reader);
      return reader;
    },
  };
}

test('a block on an SSH host reaches that host only through its own lease', async () => {
  const ssh = fakeSsh({ ps: containerRow('r1', 'api') });
  const { call, runs, docker } = service({ sshExec: ssh, outputs: { ps: containerRow('c1', 'web') } });
  await assert.rejects(call('docker:containers', lease(9)), /Not connected/);
  assert.deepEqual(await call('docker:ssh-connect', lease(9), { host: 'box', user: 'me' }), { key: 'me@box:22', askedSecret: false });
  assert.deepEqual(ssh.calls[0], ['connect', lease(9), true]);
  assert.deepEqual((await call('docker:containers', lease(9))).map(row => row.id), ['r1']);
  assert.deepEqual((await call('docker:containers', null)).map(row => row.id), ['c1']);
  // Listings are kept per engine: a local container cannot be acted on through the host, nor the reverse.
  await assert.rejects(call('docker:action', lease(9), 'start', 'c1'), /Refresh the list/);
  await assert.rejects(call('docker:action', null, 'start', 'r1'), /Refresh the list/);
  assert.equal(await call('docker:action', lease(9), 'remove', 'r1'), true);
  assert.deepEqual(runs.at(-1), ['confirm', 'docker-remove', 'api on box']);
  assert.deepEqual(ssh.calls.at(-1), ['me@box:22', 'rm', '-f', 'r1']);
  await assert.rejects(call('docker:containers', 'not-a-lease'), /Not connected/);
  call('docker:ssh-release', lease(9));
  await assert.rejects(call('docker:containers', lease(9)), /Not connected/);
  assert.equal(docker.stats().remoteBlocks, 0);
  await assert.rejects(call('docker:ssh-connect', lease(8), { host: 'nodocker' }), /^Error: NODOCKER: /);
});

test('remote engine failures name the host', async () => {
  const ssh = fakeSsh({ ps: Object.assign(new Error('failed'), { stderr: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' }) });
  const { call } = service({ sshExec: ssh });
  await call('docker:ssh-connect', lease(1), { host: 'box' });
  await assert.rejects(call('docker:containers', lease(1)), /NODAEMON: The Docker engine on box is not running, or this user cannot reach it/);
});

test('one events stream per host, scoped change events, none on password hosts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ssh = fakeSsh();
  const { call, sent, children, docker } = service({ sshExec: ssh });
  await call('docker:ssh-connect', lease(1), { host: 'box' });
  await call('docker:ssh-connect', lease(2), { host: 'box' });
  await call('docker:subscribe', lease(11), lease(1));
  await call('docker:subscribe', lease(12), lease(2));
  await call('docker:subscribe', lease(13), null);
  assert.equal(ssh.streams.length, 1);
  assert.equal(children.length, 1);
  assert.equal(ssh.streams[0].command, "exec 'env' 'LC_ALL=C' 'docker' 'events' '--format' '{{.Type}}'");
  ssh.streams[0].handlers.onData('container\n');
  t.mock.timers.tick(350);
  assert.deepEqual(sent, [['docker:changed', '@box:22']]);
  call('docker:unsubscribe', lease(11));
  assert.equal(ssh.streams[0].stopped, false);
  call('docker:unsubscribe', lease(12));
  assert.equal(ssh.streams[0].stopped, true);
  // Releasing the last block lease forgets the host's engine.
  call('docker:ssh-release', lease(1));
  call('docker:ssh-release', lease(2));
  assert.equal(docker.stats().engines, 1);
  await call('docker:ssh-connect', lease(3), { host: 'secret' });
  await call('docker:subscribe', lease(14), lease(3));
  assert.equal(ssh.streams.length, 1);
  docker.stopAll();
  assert.equal(ssh.hosts.size, 0);
});
