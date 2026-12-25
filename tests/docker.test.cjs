'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registerDocker = require('../src/main/docker');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseLines, container, image, validTarget, dockerError, volume, network, volumeUsers, createArgs, volumeSizes, parseBuildArgs, contextArgs } = registerDocker;
const { confirmation } = require('../src/main/confirm');

const settle = () => new Promise(resolve => setImmediate(resolve));
const lease = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const containerRow = (id, name, state = 'running') => JSON.stringify({ ID: id, Names: name, Image: 'nginx', State: state });

// A service wired to fake handle/send/confirm and a fake Docker CLI.
function service({ which = async () => 'C:\\docker.exe', confirm = async () => true, outputs = {}, sshExec, grants, chooseFile } = {}) {
  const handlers = new Map();
  const sent = [];
  const runs = [];
  const children = [];
  const docker = registerDocker({
    sshExec, grants, chooseFile,
    handle: (channel, action) => handlers.set(channel, action),
    send: (...args) => sent.push(args),
    confirm: async (...args) => { runs.push(['confirm', ...args]); return confirm(...args); },
    tools: {
      which,
      run: async (file, args) => {
        runs.push(args);
        const entry = outputs[args[0]];
        const output = typeof entry === 'function' ? entry(args) : entry;
        if (output instanceof Error) throw output;
        return { stdout: output ?? '', stderr: '' };
      },
      spawn: (file, args) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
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

test('compose labels give the project folder and files, commas included', () => {
  const labels = 'com.docker.compose.project=shop,com.docker.compose.project.config_files=/srv/shop/compose.yml,/srv/shop/compose.override.yml,com.docker.compose.project.working_dir=/srv/shop,x=y';
  assert.deepEqual(registerDocker.parseLabels(labels)['com.docker.compose.project.config_files'], '/srv/shop/compose.yml,/srv/shop/compose.override.yml');
  const value = container({ ID: 'a', Labels: labels });
  assert.deepEqual([value.compose, value.composeDir, value.composeFiles], ['shop', '/srv/shop', ['/srv/shop/compose.yml', '/srv/shop/compose.override.yml']]);
  const windows = container({ ID: 'a', Labels: 'com.docker.compose.project.working_dir=C:\\code\\shop,com.docker.compose.project=shop' });
  assert.equal(windows.composeDir, 'C:\\code\\shop');
  assert.deepEqual(container({ ID: 'a' }).composeFiles, []);
});

test('compose arguments: a fixed verb table, files only for up', () => {
  const { composeArgs } = registerDocker;
  const project = { dir: '/srv/shop', files: ['/srv/shop/compose.yml'] };
  assert.deepEqual(composeArgs('stop', 'shop', project), ['compose', '-p', 'shop', 'stop']);
  assert.deepEqual(composeArgs('down', 'shop', project), ['compose', '-p', 'shop', 'down']);
  assert.deepEqual(composeArgs('up', 'shop', project), ['compose', '-p', 'shop', '--project-directory', '/srv/shop', '-f', '/srv/shop/compose.yml', 'up', '-d']);
  assert.throws(() => composeArgs('up', 'shop', { dir: null, files: [] }), /compose files/);
  assert.throws(() => composeArgs('exec', 'shop', project), /supported Compose action/);
  assert.throws(() => composeArgs('__proto__', 'shop', project), /supported Compose action/);
});

test('compose actions accept only listed projects, and Down asks first', async () => {
  let answer = false;
  const labels = 'com.docker.compose.project=shop,com.docker.compose.project.working_dir=/srv/shop,com.docker.compose.project.config_files=/srv/shop/compose.yml';
  const { call, runs } = service({ confirm: async () => answer, outputs: { ps: JSON.stringify({ ID: 'c1', Names: 'web', State: 'running', Labels: labels }) } });
  await assert.rejects(call('docker:compose', null, 'stop', 'shop'), /Refresh the list/);
  await call('docker:containers');
  await assert.rejects(call('docker:compose', null, 'stop', 'other'), /Refresh the list/);
  await assert.rejects(call('docker:compose', null, 'build', 'shop'), /supported Compose action/);
  assert.equal(await call('docker:compose', null, 'restart', 'shop'), true);
  assert.deepEqual(runs.at(-1), ['compose', '-p', 'shop', 'restart']);
  assert.equal(await call('docker:compose', null, 'down', 'shop'), false);
  assert.deepEqual(runs.at(-1), ['confirm', 'docker-compose-down', 'shop']);
  answer = true;
  assert.equal(await call('docker:compose', null, 'down', 'shop'), true);
  assert.deepEqual(runs.at(-1), ['compose', '-p', 'shop', 'down']);
  const options = confirmation('docker-compose-down', 'shop');
  assert.deepEqual([options.buttons, options.defaultId, options.cancelId], [['Cancel', 'Down'], 0, 0]);
});

test('a missing Compose plugin maps to NOCOMPOSE', () => {
  assert.match(dockerError({ stderr: "docker: 'compose' is not a docker command." }).message, /^NOCOMPOSE: /);
  assert.match(dockerError({ stderr: "unknown shorthand flag: 'p' in -p" }, '', 'box').message, /^NOCOMPOSE: .* on box\.$/);
});

test('image references for pull cannot be read as options', () => {
  const { validImage } = registerDocker;
  for (const value of ['nginx', 'nginx:latest', 'library/nginx:1.27-alpine', 'ghcr.io/owner/app:v1.2.3', 'localhost:5000/app', 'redis@sha256:' + 'a'.repeat(64)]) assert.equal(validImage(value), true, value);
  for (const value of ['-q', '--all-tags', '', 'nginx latest', 'nginx;rm', 'a'.repeat(256), 'nginx:', ':tag', 42, undefined]) assert.equal(validImage(value), false, String(value));
});

test('stats rows: escapes stripped, partial lines kept, unknown containers dropped, sends throttled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { docker, call, sent, children } = service({ outputs: { ps: containerRow('a'.repeat(64), 'web') + '\n' + containerRow('b'.repeat(64), 'db') } });
  await call('docker:containers');
  assert.equal(await call('docker:stats-subscribe', 'bad'), false);
  assert.equal(await call('docker:stats-subscribe', lease(1)), true);
  await call('docker:stats-subscribe', lease(2));
  assert.equal(children.length, 1);
  assert.deepEqual(children[0].args, ['stats', '--format', '{{json .}}']);
  const row = (id, cpu) => JSON.stringify({ ID: id, Name: 'x', CPUPerc: cpu, MemUsage: '12.5MiB / 7.6GiB', MemPerc: '0.16%', NetIO: '1kB / 2kB', BlockIO: '0B / 0B', PIDs: '3' });
  children[0].stdout.emit('data', '\x1b[2J\x1b[H' + row('a'.repeat(12), '1.50%') + '\n' + row('c'.repeat(12), '9%') + '\n' + row('b'.repeat(12), '0.2').slice(0, 20));
  t.mock.timers.tick(100);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1].rows, [{ id: 'a'.repeat(64), cpu: 1.5, memPct: 0.16, mem: '12.5MiB', memLimit: '7.6GiB', net: '1kB / 2kB', block: '0B / 0B', pids: '3' }]);
  children[0].stdout.emit('data', row('b'.repeat(12), '0.2').slice(20) + '\n');
  t.mock.timers.tick(999);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(sent[1][1].rows.map(item => item.id), ['a'.repeat(64), 'b'.repeat(64)]);
  // A container unseen for a few seconds has stopped.
  t.mock.timers.tick(5000);
  children[0].stdout.emit('data', row('b'.repeat(12), '0.3') + '\n');
  t.mock.timers.tick(1000);
  assert.deepEqual(sent.at(-1)[1].rows.map(item => item.id), ['b'.repeat(64)]);
  call('docker:stats-unsubscribe', lease(1));
  assert.equal(children[0].killed, false);
  call('docker:stats-unsubscribe', lease(2));
  assert.equal(children[0].killed, true);
  assert.deepEqual([docker.stats().usageLeases, docker.stats().usageReaders], [0, 0]);
});

test('no stats stream on hosts that ask for a password; one per host otherwise', async () => {
  const ssh = fakeSsh();
  const { call, docker } = service({ sshExec: ssh });
  await call('docker:ssh-connect', lease(1), { host: 'box' });
  await call('docker:ssh-connect', lease(2), { host: 'secret' });
  assert.equal(await call('docker:stats-subscribe', lease(11), lease(1)), true);
  assert.equal(await call('docker:stats-subscribe', lease(12), lease(1)), true);
  assert.equal(await call('docker:stats-subscribe', lease(13), lease(2)), false);
  assert.equal(ssh.streams.length, 1);
  assert.equal(ssh.streams[0].command, "exec 'env' 'LC_ALL=C' 'docker' 'stats' '--format' '{{json .}}'");
  // Releasing the block forgets its engine and stops the stream.
  call('docker:ssh-release', lease(1));
  assert.equal(ssh.streams[0].stopped, true);
  assert.equal(docker.stats().usageReaders, 0);
});

test('pull streams progress, can be cancelled, and reports failures', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, sent, children, docker } = service();
  await assert.rejects(call('docker:pull', null, lease(1), '--all-tags'), /image name/);
  await assert.rejects(call('docker:pull', null, 'bad', 'nginx'), /is running in this block/);
  const pulled = call('docker:pull', null, lease(1), 'nginx:latest');
  await settle();
  const child = children.at(-1);
  assert.deepEqual(child.args, ['pull', 'nginx:latest']);
  await assert.rejects(call('docker:pull', null, lease(1), 'redis'), /is running in this block/);
  child.stdout.emit('data', 'latest: Pulling from library/nginx\r\nabc123: Downloading\n');
  t.mock.timers.tick(100);
  assert.deepEqual(sent.at(-1), ['docker:job-progress', { lease: lease(1), line: 'abc123: Downloading' }]);
  child.emit('exit', 0);
  assert.equal(await pulled, true);
  const cancelled = call('docker:pull', null, lease(2), 'redis');
  await settle();
  call('docker:job-cancel', lease(2));
  assert.equal(await cancelled, false);
  const failed = call('docker:pull', null, lease(3), 'nothing/here');
  await settle();
  children.at(-1).stderr?.emit('data', 'Error response from daemon: pull access denied');
  children.at(-1).emit('exit', 1);
  await assert.rejects(failed, /pull access denied|could not pull/);
  assert.equal(docker.stats().jobs, 0);
});

test('volumes list the containers that mount them; networks carry subnets and attached containers', () => {
  const users = volumeUsers([{ Names: 'web', Mounts: 'shop_data,/srv/conf' }, { Names: 'db', Mounts: 'shop_data' }, { Names: 'x', Mounts: '' }]);
  assert.deepEqual(users.get('shop_data'), ['web', 'db']);
  const row = volume({ Name: 'shop_data', Driver: 'local', Mountpoint: '/var/lib/docker/volumes/shop_data/_data', Labels: 'com.docker.compose.project=shop' }, users.get('shop_data'));
  assert.deepEqual([row.name, row.driver, row.labels['com.docker.compose.project'], row.users.length], ['shop_data', 'local', 'shop', 2]);
  const net = network({ ID: 'n1', Name: 'shop_default', Driver: 'bridge', Scope: 'local', Internal: 'false' },
    { IPAM: { Config: [{ Subnet: '172.18.0.0/16', Gateway: '172.18.0.1' }] }, Containers: { a: { Name: 'web', IPv4Address: '172.18.0.2/16' } } });
  assert.deepEqual([net.subnet, net.gateway, net.containers[0].name, net.internal, net.builtin], ['172.18.0.0/16', '172.18.0.1', 'web', false, false]);
  assert.equal(network({ ID: 'n2', Name: 'bridge' }).builtin, true);
  assert.deepEqual(network({ ID: 'n3', Name: 'x' }, { IPAM: null, Containers: 'bad' }).containers, []);
});

test('create arguments: plain names, a driver list and a CIDR subnet', () => {
  assert.deepEqual(createArgs('volume', 'data'), ['volume', 'create', 'data']);
  assert.deepEqual(createArgs('network', 'backend', { driver: 'bridge', subnet: '10.10.0.0/24', internal: true }),
    ['network', 'create', '--driver', 'bridge', '--subnet', '10.10.0.0/24', '--internal', 'backend']);
  for (const name of ['-x', '--help', 'a b', 'a/b', 'a:b', '']) assert.throws(() => createArgs('volume', name), /Enter a name/, name);
  assert.throws(() => createArgs('network', 'n', { driver: 'host' }), /driver/);
  assert.throws(() => createArgs('network', 'n', { subnet: '--opt' }), /subnet/);
  assert.throws(() => createArgs('secret', 'n'), /volume or a network/);
});

test('volume sizes come from system df -v', () => {
  const sizes = volumeSizes(JSON.stringify({ Volumes: [{ Name: 'data', Size: '1.2GB' }, { Name: 'cache', Size: '0B' }] }));
  assert.deepEqual([...sizes], [['data', '1.2GB'], ['cache', '0B']]);
});

test('volume and network removals act on listed items, ask first, and spare built-in networks', async () => {
  const { call, runs } = service({
    outputs: {
      volume: JSON.stringify({ Name: 'data', Driver: 'local' }),
      ps: JSON.stringify({ ID: 'c1', Names: 'web', Mounts: 'data' }),
      network: args => args[1] === 'ls'
        ? [{ ID: 'n1', Name: 'bridge', Driver: 'bridge' }, { ID: 'n2', Name: 'backend', Driver: 'bridge' }].map(row => JSON.stringify(row)).join('\n')
        : JSON.stringify({ Id: 'n2', IPAM: { Config: [{ Subnet: '10.0.0.0/24' }] } }),
    },
  });
  await assert.rejects(call('docker:action', null, 'remove-volume', 'data'), /Refresh the list/);
  const volumes = await call('docker:volumes');
  assert.deepEqual(volumes[0].users, ['web']);
  const networks = await call('docker:networks');
  assert.deepEqual(networks.map(row => [row.name, row.subnet, row.builtin]), [['bridge', '', true], ['backend', '10.0.0.0/24', false]]);
  assert.deepEqual(runs.at(-1), ['network', 'inspect', '--format', '{{json .}}', 'n1', 'n2']);
  await assert.rejects(call('docker:action', null, 'remove-network', 'bridge'), /cannot be removed/);
  assert.equal(await call('docker:action', null, 'remove-volume', 'data'), true);
  assert.deepEqual(runs.slice(-2), [['confirm', 'docker-remove-volume', 'data'], ['volume', 'rm', 'data']]);
  assert.equal(await call('docker:action', null, 'remove-network', 'backend'), true);
  assert.deepEqual(runs.at(-1), ['network', 'rm', 'backend']);
});

test('prune asks first, names the engine and reports the reclaimed space', async () => {
  let answer = false;
  const { call, runs } = service({ confirm: async () => answer, outputs: { volume: 'Deleted Volumes:\nold\n\nTotal reclaimed space: 1.5GB\n' } });
  await assert.rejects(call('docker:prune', null, 'containers'), /what to prune/);
  assert.equal(await call('docker:prune', null, 'volumes'), false);
  assert.deepEqual(runs.at(-1), ['confirm', 'docker-prune-volumes', 'this PC']);
  answer = true;
  assert.equal(await call('docker:prune', null, 'volumes'), 'Total reclaimed space: 1.5GB');
  assert.deepEqual(runs.at(-1), ['volume', 'prune', '-f']);
  for (const kind of ['docker-remove-volume', 'docker-remove-network', 'docker-prune-volumes', 'docker-prune-networks', 'docker-prune-images']) {
    assert.equal(confirmation(kind, 'x').defaultId, 0, kind);
  }
});

test('build arguments are NAME=value lines, at most 16', () => {
  assert.deepEqual(parseBuildArgs(['A=1', ' B_2=x y ']), ['A=1', 'B_2=x y']);
  assert.deepEqual(parseBuildArgs(undefined), []);
  for (const value of [['=1'], ['1A=x'], ['A'], ['--x=1'], ['A=1\nB=2'], 'A=1', Array(17).fill('A=1')]) assert.throws(() => parseBuildArgs(value), /build arguments/);
});

test('builds run in a granted folder, find the Dockerfile, stream progress and report failures with the log', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'Containerfile'), 'FROM scratch\n');
  fs.mkdirSync(path.join(dir, 'docker'));
  fs.writeFileSync(path.join(dir, 'docker', 'dev.Dockerfile'), 'FROM scratch\n');
  const grants = { check: async target => {
    const real = fs.realpathSync(target);
    if (!real.startsWith(fs.realpathSync(dir))) throw new Error('JovTerm does not have access to this location.');
    return real;
  } };
  const { call, sent, children, docker } = service({ grants });
  const real = fs.realpathSync(dir);
  await assert.rejects(call('docker:build', null, lease(1), { dir: outside, tag: 'app:dev' }), /does not have access/);
  await assert.rejects(call('docker:build', null, lease(1), { dir, tag: '--push' }), /Enter a tag/);
  await assert.rejects(call('docker:build', null, lease(1), { dir, tag: 'app', file: '../x' }), /inside the build folder/);
  await assert.rejects(call('docker:build', null, lease(1), { dir, tag: 'app', file: 'missing' }), /no file/);
  await assert.rejects(call('docker:build', null, lease(1), { dir, tag: 'app', args: ['bad'] }), /build arguments/);

  // Builds read the folder first, so wait for the CLI to start.
  const started = async count => { while (children.length < count) await settle(); };
  const built = call('docker:build', null, lease(1), { dir, tag: 'app:dev', args: ['VERSION=1'] });
  await started(1);
  const child = children.at(-1);
  assert.deepEqual(child.args, ['build', '--progress=plain', '-t', 'app:dev', '-f', path.join(real, 'Containerfile'), '--build-arg', 'VERSION=1', real]);
  child.stderr.emit('data', '#5 [2/3] RUN make\n');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.deepEqual(sent.at(-1), ['docker:job-progress', { lease: lease(1), line: '#5 [2/3] RUN make' }]);
  child.emit('exit', 0);
  const result = await built;
  assert.equal(result.built, true);
  assert.match(result.log, /RUN make/);

  const explicit = call('docker:build', null, lease(2), { dir, tag: 'app', file: 'docker/dev.Dockerfile' });
  await started(2);
  assert.deepEqual(children.at(-1).args.slice(4, 6), ['-f', path.join(real, 'docker', 'dev.Dockerfile')]);
  call('docker:job-cancel', lease(2));
  assert.equal((await explicit).built, false);

  const failed = call('docker:build', null, lease(3), { dir, tag: 'app' });
  await started(3);
  children.at(-1).stderr.emit('data', '#6 ERROR: process "/bin/sh -c make" did not complete successfully: exit code: 2\n');
  children.at(-1).emit('exit', 1);
  const failure = await failed;
  assert.deepEqual([failure.built, failure.failed], [false, true]);
  assert.match(failure.message, /^#6 ERROR: .*exit code: 2$/);
  assert.match(failure.log, /\n$/);

  // A step that finds no engine of its own is a failed build; without any step the engine is off.
  const noEngine = 'failed to connect to the docker API at unix:///var/run/docker.sock\n';
  const nested = call('docker:build', null, lease(4), { dir, tag: 'app' });
  await started(4);
  children.at(-1).stderr.emit('data', '#6 [2/2] RUN docker ps\n#6 0.2 ' + noEngine + 'ERROR: ' + noEngine);
  children.at(-1).emit('exit', 1);
  assert.equal((await nested).failed, true);
  const off = call('docker:build', null, lease(5), { dir, tag: 'app' });
  await started(5);
  children.at(-1).stderr.emit('data', 'ERROR: ' + noEngine);
  children.at(-1).emit('exit', 1);
  await assert.rejects(off, /^Error: NODAEMON: /);
  assert.equal(docker.stats().jobs, 0);
});

test('remote builds take an absolute host path and merge stderr into the stream', async () => {
  const streams = [];
  const sshExec = {
    connect: async () => ({ key: 'me@box:22', askedSecret: false }), hasHost: () => true, nameOf: () => 'box', askedSecret: () => false, release() {},
    stream: (key, command, handlers) => { streams.push({ command, handlers }); return { stop() { handlers.onExit(null, ''); } }; },
  };
  const { call } = service({ sshExec });
  await call('docker:ssh-connect', lease(9), { host: 'box' });
  await assert.rejects(call('docker:build', lease(9), lease(1), { dir: 'srv/app', tag: 'app' }), /absolute path/);
  await assert.rejects(call('docker:build', lease(9), lease(1), { dir: '/srv/app', tag: 'app', file: '-x' }), /inside the build folder/);
  await assert.rejects(call('docker:build', lease(9), lease(1), { dir: '/srv/app', tag: 'app', file: 'a/../../etc' }), /inside the build folder/);
  const built = call('docker:build', lease(9), lease(1), { dir: '/srv/my app/', tag: 'app', file: 'ci/Dockerfile' });
  await settle();
  assert.equal(streams[0].command, "exec 'env' 'LC_ALL=C' 'docker' 'build' '--progress=plain' '-t' 'app' '-f' '/srv/my app/ci/Dockerfile' '/srv/my app' 2>&1");
  streams[0].handlers.onData('#1 DONE\n');
  streams[0].handlers.onExit(0, '');
  assert.equal((await built).built, true);
});

test('Docker contexts: listed from the CLI, every call and reader prefixed, separate engines, missing ones named', async () => {
  const { call, runs, children, docker } = service({
    outputs: {
      context: [{ Name: 'default', Current: true, DockerEndpoint: 'npipe:////./pipe/docker_engine' },
        { Name: 'lab-tls', Current: false, Description: 'Lab', DockerEndpoint: 'tcp://10.0.0.5:2376' }, { Name: '-bad' }].map(row => JSON.stringify(row)).join('\n'),
      '--context': args => args[1] === 'gone' ? Object.assign(new Error('exit 1'), { stderr: 'context "gone" does not exist' }) : containerRow('c9', 'api'),
    },
  });
  assert.deepEqual(await call('docker:contexts'), [
    { name: 'default', description: '', endpoint: 'npipe:////./pipe/docker_engine', current: true },
    { name: 'lab-tls', description: 'Lab', endpoint: 'tcp://10.0.0.5:2376', current: false },
  ]);
  for (const context of ['-H', '--host=x', '', 'a b', 42]) await assert.rejects(call('docker:containers', { context }), /valid Docker context/);
  const rows = await call('docker:containers', { context: 'lab-tls' });
  assert.deepEqual(rows.map(row => row.id), ['c9']);
  assert.deepEqual(runs.at(-1), ['--context', 'lab-tls', 'ps', '-a', '--no-trunc', '--format', '{{json .}}']);
  // Items listed on a context are not items of the default engine.
  await assert.rejects(call('docker:action', null, 'start', 'c9'), /Refresh the list/);
  assert.equal(await call('docker:action', { context: 'lab-tls' }, 'remove', 'c9'), true);
  assert.deepEqual(runs.slice(-2), [['confirm', 'docker-remove', 'api on context lab-tls'], ['--context', 'lab-tls', 'rm', '-f', 'c9']]);
  await call('docker:subscribe', lease(1), { context: 'lab-tls' });
  await call('docker:subscribe', lease(2), null);
  assert.deepEqual(children.map(child => child.args), [['--context', 'lab-tls', 'events', '--format', '{{.Type}}'], ['events', '--format', '{{.Type}}']]);
  call('docker:unsubscribe', lease(1));
  call('docker:unsubscribe', lease(2));
  assert.equal(docker.stats().readers, 0);
  await assert.rejects(call('docker:containers', { context: 'gone' }), /^Error: NOCONTEXT: /);
});

test('Docker 29 wording for an engine that is off or refused', () => {
  for (const text of ['failed to connect to the docker API at unix:///Users/me/.docker/run/docker.sock; check if the path is correct and if the daemon is running',
    'failed to connect to the docker API at tcp://10.0.0.5:2376: dial tcp 10.0.0.5:2376: connect: connection refused',
    'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock']) {
    assert.match(dockerError({ stderr: text }).message, /^permission/.test(text) ? /^NODAEMON: This user may not use .* permission denied/ : /^NODAEMON: The Docker engine is not running/);
    assert.match(dockerError({ stderr: text }, '', 'context lab').message, /^NODAEMON: The Docker engine on context lab /);
  }
});

test('new context addresses: known schemes only, no password, nothing ssh could read as an option', () => {
  const host = address => contextArgs({ name: 'lab', address }, new Set())[3];
  for (const address of ['tcp://build-box:2376', 'tcp://10.0.0.5:2375', 'tcp://[fe80::1]:2376', 'ssh://build-box', 'ssh://me@build-box:2222',
    'ssh://me+ci@build-box/run/user/1000/docker.sock', 'tcp://[fe80::1%25eth0]:2376', 'tcp://build-box.lan.:2376',
    'unix:///var/run/docker.sock', 'unix:///Users/Jane Doe/a,b.sock', 'npipe:////./pipe/docker_engine']) assert.equal(host(address), 'host=' + address);
  assert.equal(host(' TCP://build-box:2376/ '), 'host=tcp://build-box:2376');
  for (const [address, message] of [
    ['', /such as tcp/], [null, /such as tcp/], ['build-box:2376', /Start the address/], ['http://build-box:80', /Start the address/], ['fd://3', /Start the address/],
    ['tcp://build-box', /Add the port/], ['tcp://build-box:0', /port from 1/], ['tcp://build-box:70000', /port from 1/], ['tcp://me@build-box:2376', /no user name/],
    ['tcp://build-box:2376?x=1', /only the host/], ['tcp://build-box:2376,skip-tls-verify=true', /only the host/], ['tcp://a\nb:1', /such as tcp/], ['tcp://"a":1', /such as tcp/],
    ['ssh://me:secret@build-box', /password out/], ['tcp://me:secret@build-box:2376', /password out/], ['ssh://-oProxyCommand=x', /host name/], ['ssh://-l@build-box', /valid user/],
    ['ssh://build-box/run/$(id)', /only the host/], ['tcp://build-box:2376/run/docker.sock', /only the host/], ['tcp://b\u00fccher.example:2376', /host name/], ['unix://run/docker.sock', /full path/], ['npipe://docker', /named pipe/],
  ]) assert.throws(() => host(address), error => /^ADDRESS: /.test(error.message) && message.test(error.message), String(address));
});

test('new context arguments: names, quoting and certificate files', () => {
  const chosen = new Set(['/certs/ca.pem', '/certs/a,"b"=c.pem', '/certs/key.pem']);
  const request = { name: 'lab', address: 'tcp://build-box:2376' };
  assert.deepEqual(contextArgs({ ...request, description: ' -x Lab ' }, chosen), ['context', 'create', '--description=-x Lab', '--docker', 'host=tcp://build-box:2376', 'lab']);
  assert.equal(contextArgs({ ...request, ca: '/certs/ca.pem' }, chosen)[3], 'host=tcp://build-box:2376,ca=/certs/ca.pem');
  assert.equal(contextArgs({ ...request, ca: '/certs/ca.pem', cert: '/certs/a,"b"=c.pem', key: '/certs/key.pem' }, chosen)[3],
    'host=tcp://build-box:2376,ca=/certs/ca.pem,"cert=/certs/a,""b""=c.pem",key=/certs/key.pem');
  // With a second `=` the CLI reads the value as CSV.
  assert.equal(contextArgs({ name: 'lab', address: 'unix:///run/a=b,c.sock' }, chosen)[3], '"host=unix:///run/a=b,c.sock"');
  assert.throws(() => contextArgs({ ...request, cert: '/certs/ca.pem' }, chosen), /together with its key/);
  assert.throws(() => contextArgs({ ...request, ca: '/etc/passwd' }, chosen), /with Browse/);
  assert.throws(() => contextArgs({ ...request, description: 'a\nb' }, chosen), /one line/);
  // Certificates belong to TCP; another address ignores them.
  assert.equal(contextArgs({ name: 'lab', address: 'ssh://build-box', ca: '/certs/ca.pem' }, chosen)[3], 'host=ssh://build-box');
  for (const name of ['', 'x', 'default', '-H', 'a b', 'a/b', undefined]) assert.throws(() => contextArgs({ ...request, name }, chosen), /^Error: NAME: /);
});

test('a context is created on this PC with files from the native picker, and errors name their field', async () => {
  const titles = [];
  let result = '';
  const { call, runs } = service({ chooseFile: async title => { titles.push(title); return titles.length === 1 ? null : '/certs/ca.pem'; }, outputs: { context: () => result } });
  const request = { name: 'lab', address: 'tcp://build-box:2376', ca: '/certs/ca.pem' };
  assert.equal(await call('docker:context-file', 'ca'), null);
  await assert.rejects(call('docker:context-create', request), /with Browse/);
  assert.equal(await call('docker:context-file', 'ca'), '/certs/ca.pem');
  await assert.rejects(call('docker:context-file', 'toString'), /certificate or a key/);
  assert.equal(await call('docker:context-create', request), 'lab');
  assert.deepEqual(runs, [['context', 'create', '--docker', 'host=tcp://build-box:2376,ca=/certs/ca.pem', 'lab']]);
  result = Object.assign(new Error('exit 1'), { stderr: 'context "lab" already exists' });
  await assert.rejects(call('docker:context-create', request), /^Error: NAME: context "lab" already exists/);
  // A missing file is not an engine that is off.
  result = Object.assign(new Error('exit 1'), { stderr: 'open C:\\certs\\ca.pem: The system cannot find the file specified.' });
  await assert.rejects(call('docker:context-create', request), /^Error: open C:/);
  const without = service({ which: async () => null });
  await assert.rejects(without.call('docker:context-create', { name: 'lab', address: 'ssh://build-box' }), /^Error: NODOCKER: /);
});
