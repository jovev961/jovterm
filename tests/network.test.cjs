'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const {
  parseSockets, parseInterfaces, interfaceRates, procAddress, parseProcNet, parseRemoteSockets, parseRemoteInterfaces,
} = require('../src/main/network-data');
const { reader } = require('../src/main/remote-metrics');
const registerMetrics = require('../src/main/metrics');
const registerNetwork = require('../src/main/network');
const { probeMarker } = require('../src/main/ssh-exec');

const lease = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const wait = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); };
let shInstalled = true;
try { execFileSync('sh', ['-c', 'true'], { windowsHide: true }); } catch { shInstalled = false; }

const localSockets = [
  'tcp\t0.0.0.0\t135\t0.0.0.0\t0\t2\t1812\tsvchost\t',
  'tcp\t127.0.0.1\t5000\t127.0.0.1\t61000\t5\t4242\tnode\t133000000000000000',
  'tcp6\t::\t445\t::\t0\t2\t4\tSystem\t',
  'udp\t0.0.0.0\t5353\t\t\t\t2000\tchrome\t133000000000000001',
  'udp6\tfe80::1%12\t546\t\t\t\t0\t\t',
  'tcp\t999.1.1.1\t80\t0.0.0.0\t0\t2\t1\tbad\t',
  'tcp\t1.1.1.1\t70000\t0.0.0.0\t0\t2\t1\tbad\t',
  'tcp\t1.1.1.1\t80\t0.0.0.0\t0\t99\t1\tbad\t',
  'tcp\t1.1.1.1\t80\t0.0.0.0\t0\t2\tx\tbad\t',
  'junk',
].join('\x1e') + '\x1e';

test('local socket rows are validated and states are named', () => {
  const rows = parseSockets(localSockets);
  assert.deepEqual(rows.map(row => [row.protocol, row.local, row.localPort, row.remote, row.remotePort, row.state, row.pid, row.name, row.started]), [
    ['tcp', '0.0.0.0', 135, null, null, 'listen', 1812, 'svchost', null],
    ['tcp', '127.0.0.1', 5000, '127.0.0.1', 61000, 'established', 4242, 'node', '133000000000000000'],
    ['tcp6', '::', 445, null, null, 'listen', 4, 'System', null],
    ['udp', '0.0.0.0', 5353, null, null, 'bound', 2000, 'chrome', '133000000000000001'],
    ['udp6', 'fe80::1%12', 546, null, null, 'bound', 0, 'System Idle Process', null],
  ]);
  assert.equal(parseSockets('tcp\t1.1.1.1\t1\t0.0.0.0\t0\t2\t1\tname\twith\textra').length, 0);
});

test('local adapters keep checked addresses and get per-adapter rates', () => {
  const reply = [
    '{A}\tEthernet\tIntel NIC\tEthernet\tUp\t1000000000\t54B45D8FB001\t1000\t500\t192.168.0.13/24,fe80::1%10/64,bad/24\t192.168.0.1\t1.1.1.1,8.8.8.8',
    '{B}\tWi-Fi\tWireless\tWireless80211\tDown\t\t\t0\t0\t\t\t',
    'short\trecord',
  ].join('\x1e');
  const rows = parseInterfaces(reply);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].addresses, ['192.168.0.13/24', 'fe80::1%10/64']);
  assert.equal(rows[0].mac, '54:B4:5D:8F:B0:01');
  assert.equal(rows[1].type, 'Wi-Fi');
  assert.equal(rows[1].status, 'down');
  const later = parseInterfaces(reply.replace('\t1000\t500\t', '\t3000\t1500\t'));
  const rates = interfaceRates(rows, later, 2000);
  assert.deepEqual(rates[0].rates, [1000, 500]);
  assert.deepEqual(rates[1].rates, [0, 0]);
  assert.equal('counters' in rates[0], false);
  assert.deepEqual(interfaceRates(undefined, rows, 0)[0].rates, [null, null]);
});

test('/proc/net addresses decode IPv4, IPv6 and mapped IPv4', () => {
  assert.equal(procAddress('0100007F'), '127.0.0.1');
  assert.equal(procAddress('00000000'), '0.0.0.0');
  assert.equal(procAddress('00000000000000000000000001000000'), '::1');
  assert.equal(procAddress('00000000000000000000000000000000'), '::');
  assert.equal(procAddress('0000000000000000FFFF00000100007F'), '::ffff:127.0.0.1');
  assert.equal(procAddress('000080FE00000000FF0042A0FE5A1B2C'), 'fe80::a042:ff:2c1b:5afe');
  assert.equal(procAddress('xyz'), null);
});

const procNet = [
  'jovterm-file tcp',
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 0100007F:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0000000000000000 100 0 0 10 0',
  '   1: 0F02000A:0016 0202000A:D431 01 00000000:00000000 02:000A7D2B 00000000     0        0 222 4 0000000000000000 20 4 31 10 -1',
  'jovterm-file tcp6',
  '   0: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 333 1',
  'jovterm-file udp',
  '   0: 00000000:0044 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 444 2',
  'jovterm-file udp6',
].join('\n');

test('/proc/net tables, owners and own processes', () => {
  const rows = parseProcNet(procNet);
  assert.deepEqual(rows.map(row => [row.protocol, row.local, row.localPort, row.remote, row.remotePort, row.state, row.inode]), [
    ['tcp', '127.0.0.1', 3306, null, null, 'listen', '111'],
    ['tcp', '10.0.2.15', 22, '10.0.2.2', 54321, 'established', '222'],
    ['tcp6', '::', 8080, null, null, 'listen', '333'],
    ['udp', '0.0.0.0', 68, null, null, 'bound', '444'],
  ]);
  const owners = ['O 77 111', 'S 1000 77 (my (db)) S 1 77 77 0 -1 4194560 0 0 0 0 1 1 0 0 20 0 1 0 5000 10 2', 'O 90 333',
    'S 1000 90 (node) S 1 90 90 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 6000 10 2', 'O x 1', 'S bad'].join('\n');
  const merged = parseRemoteSockets(procNet + '\njovterm-split\n' + owners + '\n', { uid: 1000 });
  assert.deepEqual(merged.map(row => [row.localPort, row.pid, row.name, row.started, row.canEnd]), [
    [3306, 77, 'my (db)', '5000', true], [22, null, null, null, false], [8080, 90, 'node', '6000', true], [68, null, null, null, false],
  ]);
  assert.deepEqual(parseRemoteSockets(procNet + '\njovterm-split\n' + owners + '\n', { uid: 0 }).map(row => row.canEnd), [false, false, false, false]);
});

test('Linux adapters from /proc/net/dev, ip, /sys and resolv.conf', () => {
  const reply = [
    'Inter-|   Receive\n face |bytes\n    lo: 10 1 0 0 0 0 0 0 10 1 0 0 0 0 0 0\n  eth0: 100 1 0 0 0 0 0 0 200 1 0 0 0 0 0 0\n',
    '1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever\n2: eth0    inet 10.0.2.15/24 brd 10.0.2.255 scope global eth0\n2: eth0    inet6 fe80::1/64 scope link\n',
    'default via 10.0.2.2 dev eth0 proto dhcp\n',
    '/sys/class/net/eth0/operstate:up\n/sys/class/net/eth0/address:08:00:27:aa:bb:cc\n/sys/class/net/eth0/speed:1000\n/sys/class/net/eth0/type:1\n/sys/class/net/lo/type:772\n',
    'nameserver 10.0.2.3\nnameserver bogus\n',
  ].join('jovterm-split\n');
  const [lo, eth0] = parseRemoteInterfaces(reply);
  assert.deepEqual([lo.type, lo.status, lo.addresses], ['Loopback', 'up', ['127.0.0.1/8']]);
  assert.deepEqual([eth0.type, eth0.status, eth0.speed, eth0.mac], ['Ethernet', 'up', 1e9, '08:00:27:AA:BB:CC']);
  assert.deepEqual(eth0.addresses, ['10.0.2.15/24', 'fe80::1/64']);
  assert.deepEqual(eth0.gateways, ['10.0.2.2']);
  assert.deepEqual(eth0.dns, ['10.0.2.3']);
  assert.deepEqual(eth0.counters, [100, 200]);
  // Without `ip` the addresses are unknown, not empty.
  assert.equal(parseRemoteInterfaces(reply.replace(/jovterm-split\n1: lo[^]*?jovterm-split/, 'jovterm-split\njovterm-split'))[1].addresses, null);
});

test('the reader answers sockets and ifaces with an end marker', { skip: !shInstalled }, () => {
  const output = execFileSync('sh', ['-c', reader, 'jovterm'], { input: 'sockets 7\nifaces 8\n', encoding: 'utf8', windowsHide: true });
  assert.match(output, /^jovterm-ready\n[^]*jovterm-file udp6\n[^]*jovterm-split\n[^]*jovterm-end 7\n[^]*jovterm-end 8\n$/);
});

function fakeHelper(replies) {
  const requests = [];
  let compiled = false;
  return {
    requests,
    acquire() {}, release() {},
    async request(command) {
      requests.push(command.split(' ')[0]);
      if (command.startsWith('netsource ')) { compiled = true; return 'ok'; }
      if ((command === 'sockets' || command === 'ifaces') && !compiled) return 'jovnet-missing';
      const [name, arg] = command.split(' ');
      return typeof replies[name] === 'function' ? replies[name](arg) : replies[name] ?? '';
    },
  };
}

test('a Network block lease ends only a process that owns a socket in its snapshot', async () => {
  const handlers = {};
  const sent = [];
  const confirms = [];
  const helper = fakeHelper({
    sockets: localSockets,
    proc: pid => (pid === '4242' ? 'node\t133000000000000000' : pid === '2000' ? 'chrome\t133000000000000001' : ''),
    end: () => 'ok',
  });
  const monitoring = registerMetrics({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args), helper, platform: 'win32',
    getAppPids: () => [2000], confirmEnd: async (name, pid) => { confirms.push([name, pid]); return true; },
  });
  handlers['metrics:subscribe'](lease(1), { kind: 'local', reference: null }, ['sockets'], 2000);
  await wait(() => sent.length);
  const [, values, targets] = sent[0];
  assert.deepEqual(targets, [[lease(1), ['sockets']]]);
  assert.deepEqual(helper.requests.slice(0, 3), ['sockets', 'netsource', 'sockets']);
  assert.deepEqual(values.sockets.value.filter(row => row.canEnd).map(row => row.pid), [4242]);
  await assert.rejects(handlers['process:kill'](lease(2), 4242, '133000000000000000'), /Choose an available process/);
  await assert.rejects(handlers['process:kill'](lease(1), 4242, '133000000000000009'), /already exited/);
  await assert.rejects(handlers['process:kill'](lease(1), 2000, '133000000000000001'), /protects its own/);
  assert.equal(await handlers['process:kill'](lease(1), 4242, '133000000000000000'), true);
  assert.deepEqual(confirms, [['node', 4242]]);
  monitoring.stopAll();
});

function fakeSsh(replies) {
  const streams = [];
  return {
    streams,
    hasHost: key => key === 'me@box:22',
    nameOf: () => 'box',
    async connect(id, profile, probe) {
      return { key: 'me@box:22', ...probe.parse(probeMarker + '\n/home/me\n1000\nproc 100 4096\n', 'box'), askedSecret: false };
    },
    release() {},
    stream(key, command, { onData, onExit }) {
      const stream = {
        command, stopped: false,
        write(line) {
          const [op, id, ...args] = line.trim().split(' ');
          const reply = typeof replies[op] === 'function' ? replies[op](...args) : replies[op];
          if (reply !== undefined) setImmediate(() => onData(Buffer.from(reply + 'jovterm-end ' + id + '\n')));
        },
        stop() { if (stream.stopped) return; stream.stopped = true; setImmediate(() => onExit(null, '')); },
      };
      streams.push(stream);
      if (replies.direct) setImmediate(() => replies.direct(command, onData, onExit, stream));
      else setImmediate(() => onData(Buffer.from('jovterm-ready\n')));
      return stream;
    },
  };
}

test('on an SSH host a sockets lease ends only the user’s own socket owner', async () => {
  const handlers = {};
  const sent = [];
  const owners = 'O 77 111\nS 1000 77 (mysqld) S 1 77 77 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 5000 10 2\n';
  const ssh = fakeSsh({ sockets: procNet + '\njovterm-split\n' + owners, end: (pid, started) => (pid === '77' && started === '5000' ? 'ok\n' : 'stale\n') });
  const monitoring = registerMetrics({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args),
    helper: fakeHelper({}), getAppPids: () => [], confirmEnd: async () => true, sshExec: () => ssh,
  });
  await handlers['metrics:ssh-connect'](lease(9), { host: 'box', user: 'me' });
  assert.equal(monitoring.sshKeyFor(lease(9)), 'me@box:22');
  assert.equal(monitoring.sshKeyFor(lease(8)), null);
  handlers['metrics:subscribe'](lease(1), { kind: 'ssh', reference: 'me@box:22' }, ['sockets'], 2000, lease(9));
  await wait(() => sent.length);
  assert.deepEqual(sent[0][1].sockets.value.map(row => [row.localPort, row.pid, row.canEnd]), [[3306, 77, true], [22, null, false], [8080, null, false], [68, null, false]]);
  await assert.rejects(handlers['process:kill'](lease(1), 78, '5000'), /already exited/);
  assert.equal(await handlers['process:kill'](lease(1), 77, '5000'), true);
  monitoring.stopAll();
});

test('probe arguments are checked before anything runs', async () => {
  const handlers = {};
  registerNetwork({ handle: (channel, action) => { handlers[channel] = action; }, send() {}, sshKeyFor: () => null, spawn: () => assert.fail('no spawn') });
  for (const [kind, host, port] of [['ping', '-oProxyCommand=x', null], ['ping', 'a b', null], ['tcp', 'example.com', 0], ['tcp', 'example.com', 70000], ['dig', 'example.com', null], ['ping', 'x'.repeat(300), null]]) {
    await assert.rejects(handlers['network:probe'](lease(1), null, kind, host, port), /Enter a host name/);
  }
  await assert.rejects(handlers['network:probe']('nope', null, 'ping', 'example.com', null), /Enter a host name/);
  await assert.rejects(handlers['network:probe'](lease(1), lease(9), 'ping', 'example.com', null), /Not connected/);
});

test('a local port test connects directly and reports refused ports', async () => {
  const handlers = {};
  registerNetwork({ handle: (channel, action) => { handlers[channel] = action; }, send() {}, sshKeyFor: () => null });
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const open = await handlers['network:probe'](lease(1), null, 'tcp', '127.0.0.1', port);
  assert.equal(open.open, true);
  assert.ok(Number.isFinite(open.ms));
  await new Promise(resolve => server.close(resolve));
  const closed = await handlers['network:probe'](lease(1), null, 'tcp', '127.0.0.1', port);
  assert.deepEqual(closed, { open: false, reason: 'refused' });
});

test('local ping streams replies and Cancel ends the process', async () => {
  const handlers = {};
  const sent = [];
  const children = [];
  const network = registerNetwork({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args), sshKeyFor: () => null, platform: 'win32',
    spawn(file, args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.options = options;
      child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
      children.push(child);
      return child;
    },
  });
  const pending = handlers['network:probe'](lease(1), null, 'ping', 'example.com', null);
  assert.equal(children[0].options.env.JOVTERM_PING_HOST, 'example.com');
  children[0].stdout.write('reply Success 12 93.184.216.34\nreply TimedOut 0 0.0.0.0\ngarbage\n');
  await wait(() => sent.length === 2);
  assert.deepEqual(sent.map(([channel, id, reply]) => [channel, id, reply.status, reply.ms]), [
    ['network:probe-reply', lease(1), 'reply', 12], ['network:probe-reply', lease(1), 'timeout', null],
  ]);
  assert.equal(network.stats().running, 1);
  handlers['network:cancel'](lease(1));
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(children[0].killed, true);
  assert.equal(network.stats().running, 0);
});

test('local ping on macOS runs the system ping and pads lost replies', async () => {
  const handlers = {};
  const sent = [];
  const children = [];
  registerNetwork({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args), sshKeyFor: () => null, platform: 'darwin',
    spawn(file, args, options) {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      Object.assign(child, { file, args, options, kill() {} });
      children.push(child);
      return child;
    },
  });
  const pending = handlers['network:probe'](lease(2), null, 'ping', 'example.com', null);
  assert.equal(children[0].file, '/sbin/ping');
  assert.deepEqual(children[0].args, ['-n', '-c', '4', '-W', '1000', '--', 'example.com']);
  children[0].stdout.end('PING example.com (93.184.216.34): 56 data bytes\n64 bytes from 93.184.216.34: icmp_seq=0 ttl=56 time=12.5 ms\nRequest timeout for icmp_seq 1\n');
  await wait(() => sent.length === 2);
  children[0].emit('close', 2);
  const result = await pending;
  assert.deepEqual(result.replies.map(reply => reply.status), ['reply', 'timeout', 'timeout', 'timeout']);
  assert.equal(result.replies[0].ms, 12.5);

  const unknown = handlers['network:probe'](lease(3), null, 'ping', 'nowhere.invalid', null);
  children[1].stderr.write('ping: cannot resolve nowhere.invalid: Unknown host\n');
  await new Promise(resolve => setImmediate(resolve));
  children[1].emit('close', 68);
  assert.deepEqual((await unknown).replies.map(reply => reply.status), ['unresolved']);
  handlers['network:probe'](lease(4), null, 'ping', '::1', null);
  assert.equal(children[2].file, '/sbin/ping6');
  children[2].emit('close', 0);
});

test('remote ping and port tests run one quoted ssh command each', async () => {
  const handlers = {};
  const sent = [];
  const commands = [];
  const ssh = fakeSsh({
    direct(command, onData, onExit) {
      commands.push(command);
      if (command.includes('ping -n')) onData(Buffer.from('PING x (10.0.0.1) 56(84) bytes of data.\n64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=0.42 ms\n'));
      else onData(Buffer.from('jovterm-open\n'));
      onExit(0, '');
    },
  });
  registerNetwork({ handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args), sshExec: ssh, sshKeyFor: id => (id === lease(9) ? 'me@box:22' : null) });
  const ping = await handlers['network:probe'](lease(1), lease(9), 'ping', 'db.internal', null);
  assert.deepEqual(ping.replies.map(reply => reply.status), ['reply', 'timeout', 'timeout', 'timeout']);
  assert.equal(ping.replies[0].ms, 0.42);
  assert.match(commands[0], /ping -n -c 4 -W 1 -- 'db\.internal'/);
  const tcp = await handlers['network:probe'](lease(1), lease(9), 'tcp', 'db.internal', 5432);
  assert.equal(tcp.open, true);
  assert.match(commands[1], /nc -z -w 3 'db\.internal' 5432/);
});
