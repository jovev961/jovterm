'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mac = require('../src/main/mac-metrics');
const { parseMacPing } = require('../src/main/network');

const ps = [
  '    1     0     0  21824  84:29.38 Mon Nov 23 15:20:29 2026     /sbin/launchd',
  '  391     1    88 101456 917:52.35 Mon Nov 23 15:20:48 2026     /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer',
  ' 4242   391   501   2048   0:01.50 Tue Dec  1 09:05:07 2026     /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ' 4243  4242   501   1024   0:00.00 Tue Dec  1 09:05:08 2026     node',
  'garbage line',
].join('\n');

test('ps rows keep pid, owner, start second and the executable name', () => {
  const rows = mac.parseProcesses(ps, { uid: 501, protectedPids: new Set([4243]) });
  assert.equal(rows.length, 4);
  const chrome = rows.find(row => row.pid === 4242);
  assert.equal(chrome.name, 'Google Chrome');
  assert.equal(chrome.parent, 391);
  assert.equal(chrome.user, 501);
  assert.equal(chrome.workingSet, 2048 * 1024);
  assert.equal(chrome.cpuMs, 1500);
  assert.equal(chrome.started, String(new Date(2026, 11, 1, 9, 5, 7).getTime() / 1000));
  assert.equal(chrome.startedAt, new Date(2026, 11, 1, 9, 5, 7).getTime());
  assert.equal(chrome.canEnd, true);
  // Another user's process, pid 1, and a protected JovTerm process cannot be ended.
  assert.equal(rows.find(row => row.pid === 391).canEnd, false);
  assert.equal(rows.find(row => row.pid === 1).canEnd, false);
  assert.equal(rows.find(row => row.pid === 4243).canEnd, false);
  assert.equal(rows.find(row => row.pid === 391).cpuMs, (917 * 60 + 52.35) * 1000);
});

test('ps cputime accepts days and hours', () => {
  assert.equal(mac.cpuMilliseconds('1-02:03:04.5'), ((26 * 3600) + 3 * 60 + 4.5) * 1000);
  assert.equal(mac.cpuMilliseconds('12:00.00'), 720000);
  assert.equal(mac.cpuMilliseconds('nope'), null);
});

test('vm_stat counts app, wired and compressed memory; swapusage gives swap', () => {
  const vm = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                   176923.',
    'Pages active:                                 264155.',
    'Pages wired down:                             114439.',
    'Pages purgeable:                                9410.',
    '"Translation faults":                     1375521117.',
    'Anonymous pages:                              284947.',
    'Pages occupied by compressor:                 158340.',
  ].join('\n');
  assert.equal(mac.parseVmStat(vm, 64 * 2 ** 30), (284947 - 9410 + 114439 + 158340) * 16384);
  assert.equal(mac.parseVmStat(vm, 1000), 1000);
  assert.throws(() => mac.parseVmStat('nothing', 1));
  assert.deepEqual(mac.parseSwap('total = 2048.00M  used = 807.75M  free = 1240.25M  (encrypted)'),
    { swapTotal: 2048 * 1024 ** 2, swapUsed: Math.round(807.75 * 1024 ** 2) });
  assert.deepEqual(mac.parseSwap(''), { swapTotal: null, swapUsed: null });
});

test('df keeps the root and external volumes, not the APFS system siblings', () => {
  const df = [
    'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
    '/dev/disk3s1s1   482797652  16226896 149261164    10%    /',
    '/dev/disk3s6     482797652   2097172 149261164     2%    /System/Volumes/VM',
    '/dev/disk3s5     482797652 295559720 149261164    67%    /System/Volumes/Data',
    '/dev/disk5s1       1000000    500000    500000    50%    /Volumes/My Drive',
    'map auto_home            0         0         0   100%    /System/Volumes/Data/home',
  ].join('\n');
  assert.deepEqual(mac.parseDf(df).map(volume => volume.mount), ['/', '/Volumes/My Drive']);
  assert.equal(mac.parseDf(df)[0].free, 149261164 * 1024);
});

test('ioreg statistics sum every disk', () => {
  const text = '"Statistics" = {"Bytes (Read)"=100,"Bytes (Write)"=5}\n"Statistics" = {"Bytes (Read)"=20,"Bytes (Write)"=7}';
  assert.deepEqual(mac.parseDiskBytes(text), [120, 12]);
  assert.throws(() => mac.parseDiskBytes(''));
});

const netstatIbn = [
  'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
  'lo0        16384 <Link#1>                       9085784     0 11428964737  9085784     0 11428964737     0',
  'lo0        16384 127           127.0.0.1        9085784     - 11428964737  9085784     - 11428964737     -',
  'en0        1500  <Link#14>   42:39:37:00:3c:b0 1000     0 5000    900     0 3000     0',
  'en0        1500  192.168.72    192.168.72.7     1000     - 5000    900     - 3000     -',
  'utun0      1380  <Link#20>                      10     0 70    11     0 80     0',
].join('\n');

test('netstat -ibn counters per interface, totals without loopback', () => {
  const counters = mac.parseLinkCounters(netstatIbn);
  assert.deepEqual(counters.get('en0'), [5000, 3000]);
  assert.deepEqual(counters.get('utun0'), [70, 80]);
  assert.deepEqual(mac.networkTotals(counters), [5000, 3000]);
});

test('netstat sockets take names and start times from the process list', () => {
  const processes = mac.parseProcesses(ps, { uid: 501 });
  const text = [
    'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs',
    'tcp4       0      0  192.168.72.7.53826     160.79.104.10.443      ESTABLISHED         7078       137060  131072  131860          Google Chr:4242  00102 00000008 0000000000466fcc 00000081 04000900      2      0 000000',
    'tcp6       0      0  fe80::1%en0.53834            fe80::2%en0.52031           SYN_SENT         8978         3597  131072  131376          WindowServer:391    00102 00000000 0000000000467074 00000081 04000900      2      0 000000',
    'tcp46      0      0  *.22                   *.*                    LISTEN                 0            0  131072  131072          launchd:1  00100 00000006 0000000000466ecf 00000001 00000800      1      0 000000',
    'udp4       0      0  *.3722                 *.*                                           0           20  786896    9216   remotepairingd:4039   00100 00010200 00000000004411b1 00000001 04000800      1      0 000002',
    'udp4       0      0  *.*                    *.*                                           0            0  786896    9216   wifip2pd:90844   00100 00010200 00000000004411b1 00000001 04000800      1      0 000002',
    'tcp4       0      0  bogus                  *.*                    LISTEN                 0            0  131072  131072          x:5  00100 00000006 0000000000466ecf 00000001 00000800      1      0 000000',
  ].join('\n');
  const rows = mac.parseNetstatSockets(text, processes, { uid: 501 });
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    protocol: 'tcp', local: '192.168.72.7', localPort: 53826, remote: '160.79.104.10', remotePort: 443, state: 'established',
    pid: 4242, name: 'Google Chrome', started: processes.find(row => row.pid === 4242).started, user: 501, canEnd: true,
  });
  assert.equal(rows[1].local, 'fe80::1%en0');
  assert.equal(rows[1].state, 'syn-sent');
  assert.equal(rows[1].canEnd, false);
  assert.deepEqual([rows[2].protocol, rows[2].local, rows[2].localPort, rows[2].remote, rows[2].state], ['tcp6', '::', 22, null, 'listen']);
  // A process missing from the list has a pid but no name and cannot be ended.
  assert.deepEqual([rows[3].protocol, rows[3].state, rows[3].pid, rows[3].name, rows[3].canEnd], ['udp', 'bound', 4039, null, false]);
});

test('ifconfig, hardware ports and routes become interface rows', () => {
  const ifconfig = [
    'lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384',
    '\tinet 127.0.0.1 netmask 0xff000000',
    '\tinet6 ::1 prefixlen 128 ',
    'en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500',
    '\tether 42:39:37:00:3c:b0',
    '\tinet6 fe80::187e:d3fb:d797:420%en0 prefixlen 64 secured scopeid 0xe ',
    '\tinet 192.168.72.7 netmask 0xffffff00 broadcast 192.168.72.255',
    '\tmedia: autoselect',
    '\tstatus: active',
    'en7: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500',
    '\tether 56:c8:97:d2:4a:10',
    '\tmedia: autoselect (1000baseT <full-duplex>)',
    '\tstatus: inactive',
    'utun0: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1380',
  ].join('\n');
  const ports = mac.parseHardwarePorts('Hardware Port: Wi-Fi\nDevice: en0\nEthernet Address: 42:39\n\nHardware Port: USB 10/100/1000 LAN\nDevice: en7\n');
  const route = mac.parseDefaultRoute('   route to: default\n    gateway: 192.168.72.1\n  interface: en0\n');
  assert.deepEqual(route, { device: 'en0', gateway: '192.168.72.1' });
  assert.equal(mac.parseDefaultRoute('route: writing to routing socket: not in table'), null);
  const rows = mac.parseIfconfig(ifconfig, {
    ports, counters: mac.parseLinkCounters(netstatIbn), gateways: new Map([['en0', ['192.168.72.1']]]),
    dns: mac.parseResolv('# comment\nnameserver 192.168.72.1\nnameserver bogus\n'),
  });
  assert.deepEqual(rows.map(row => [row.id, row.type, row.status]), [['lo0', 'Loopback', 'up'], ['en0', 'Wi-Fi', 'up'], ['en7', 'Ethernet', 'down'], ['utun0', 'Tunnel', 'up']]);
  const wifi = rows[1];
  assert.deepEqual(wifi.addresses, ['fe80::187e:d3fb:d797:420%en0/64', '192.168.72.7/24']);
  assert.equal(wifi.mac, '42:39:37:00:3C:B0');
  assert.deepEqual(wifi.counters, [5000, 3000]);
  assert.deepEqual(wifi.dns, ['192.168.72.1']);
  assert.equal(rows[2].speed, 1e9);
  assert.equal(rows[2].description, 'USB 10/100/1000 LAN');
  assert.deepEqual(rows[0].dns, []);
});

test('macOS ping lines', () => {
  assert.deepEqual(parseMacPing('64 bytes from 127.0.0.1: icmp_seq=0 ttl=64 time=0.101 ms'), { status: 'reply', ms: 0.101, address: '127.0.0.1' });
  assert.deepEqual(parseMacPing('16 bytes from ::1, icmp_seq=0 hlim=64 time=0.086 ms'), { status: 'reply', ms: 0.086, address: '::1' });
  assert.deepEqual(parseMacPing('Request timeout for icmp_seq 0'), { status: 'timeout', ms: null, address: null });
  assert.equal(parseMacPing('PING 127.0.0.1 (127.0.0.1): 56 data bytes'), null);
});

test('the provider reads this Mac when run on one', { skip: process.platform !== 'darwin' }, async () => {
  const { createCollector } = require('../src/main/metrics');
  const provider = mac.macProvider(() => [process.pid]);
  const signal = new AbortController().signal;
  for (const field of ['memory', 'disk', 'network', 'hardware', 'gpu', 'interfaces', 'sockets', 'processes']) {
    const first = await provider.collect(field, undefined, signal);
    assert.ok(first, field);
  }
  const processes = await provider.collect('processes', undefined, signal);
  assert.ok(processes.value.some(row => row.pid === process.pid && !row.canEnd));
  assert.equal(typeof createCollector, 'function');
});

test('on a Mac the local collector samples only while a block subscribes', { skip: process.platform !== 'darwin' }, async () => {
  const registerMetrics = require('../src/main/metrics');
  const handlers = {};
  const sent = [];
  const monitoring = registerMetrics({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args), helper: {},
    getAppPids: () => [process.pid], confirmEnd: async () => false, platform: 'darwin',
  });
  const id = '11111111-1111-4111-8111-111111111111';
  handlers['metrics:subscribe'](id, { kind: 'local', reference: null }, ['memory', 'processes'], 1000);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(sent[0][1].memory.value.total > 0);
  handlers['metrics:unsubscribe'](id);
  const before = JSON.stringify(monitoring.stats().queries);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(monitoring.stats().timer, false);
  assert.equal(JSON.stringify(monitoring.stats().queries), before);
  // Ending needs a row from the latest snapshot; pid 1 never qualifies.
  await assert.rejects(handlers['process:kill'](id, 1, '1'), /Choose an available process/);
  monitoring.stopAll();
});
