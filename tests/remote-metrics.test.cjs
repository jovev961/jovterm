'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const {
  remoteProvider, metricsProbe, reader, readerCommand,
  parseCpu, parseMeminfo, parseDiskstats, parseDf, parseNetDev, parseHardware, parseProcesses,
} = require('../src/main/remote-metrics');
const registerMetrics = require('../src/main/metrics');
const { probeMarker } = require('../src/main/ssh-exec');

const lease = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
let shInstalled = true;
try { execFileSync('sh', ['-c', 'true'], { windowsHide: true }); } catch { shInstalled = false; }

test('the reader is one constant line a POSIX shell accepts', { skip: !shInstalled }, () => {
  assert.equal(reader.includes('\n'), false);
  assert.match(readerCommand, /^exec sh -c '.*' jovterm$/s);
  // Unknown requests and bad ids get no reply; malformed pids are stale; nothing is ever killed by them.
  const output = execFileSync('sh', ['-c', reader, 'jovterm'], { input: 'nope 1\ncpu x\nend 2 1 5\nend 3 $(id) 5\nend 4 12a 5\n', encoding: 'utf8', windowsHide: true });
  assert.equal(output, 'jovterm-ready\njovterm-end 1\nstale\njovterm-end 2\nstale\njovterm-end 3\nstale\njovterm-end 4\n');
});

test('the probe needs /proc and reads the clock tick and page size', () => {
  assert.deepEqual(metricsProbe.parse(probeMarker + '\n/home/me\n1000\nproc 100 4096\n', 'box'), { home: '/home/me', uid: 1000, ticks: 100, page: 4096 });
  assert.throws(() => metricsProbe.parse(probeMarker + '\n/Users/me\n501\nnone\n', 'mac'), /mac has no \/proc.*Linux host/);
  assert.throws(() => metricsProbe.parse('jovterm-probe\n', 'box'), /Monitoring over SSH needs sh/);
});

test('CPU, memory, disk, network and hardware counters', () => {
  const cores = parseCpu('cpu  10 0 10 80 0 0 0 0\ncpu0 5 0 5 40 10 0 0 0 0 0\ncpu1 5 0 5 40 0 0 0 0\nintr 1 2\n');
  assert.deepEqual(cores, [{ idle: 50, total: 60 }, { idle: 40, total: 50 }]);
  assert.deepEqual(parseMeminfo('MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nSwapTotal: 200 kB\nSwapFree: 50 kB\n'),
    { total: 1024000, used: 614400, swapTotal: 204800, swapUsed: 153600 });
  assert.deepEqual(parseMeminfo('MemTotal: 1000 kB\nMemFree: 100 kB\nCached: 100 kB\n').swapTotal, null);
  assert.throws(() => parseMeminfo(''), /unavailable/);
  const diskstats = [
    '   8       0 sda 100 0 1000 0 50 0 2000 0 0 0 0',
    '   8       1 sda1 100 0 999 0 50 0 1999 0 0 0 0',
    ' 259       0 nvme0n1 1 0 10 0 1 0 20 0 0 0 0',
    ' 259       1 nvme0n1p1 1 0 10 0 1 0 20 0 0 0 0',
    '   7       0 loop0 9 0 9999 0 0 0 0 0 0 0 0',
    ' 253       0 dm-0 9 0 9999 0 9 0 9999 0 0 0 0',
  ].join('\n');
  assert.deepEqual(parseDiskstats(diskstats), [1010 * 512, 2020 * 512]);
  const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 400 600 40% /\ntmpfs 10 0 10 0% /run\n/dev/sdb1 2000 0 2000 0% /mnt/my data\n/dev/sda1 1000 400 600 40% /bind\n/dev/loop0 5 5 0 100% /snap/x\n';
  assert.deepEqual(parseDf(df), [{ mount: '/', total: 1024000, free: 614400 }, { mount: '/mnt/my data', total: 2048000, free: 2048000 }]);
  const netdev = 'Inter-|   Receive\n face |bytes packets\n    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n  eth0: 100 1 0 0 0 0 0 0 200 1 0 0 0 0 0 0\n  wlan0:50 1 0 0 0 0 0 0 25 1 0 0 0 0 0 0\n';
  assert.deepEqual(parseNetDev(netdev), [150, 225]);
  assert.throws(() => parseNetDev('    lo: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n'), /unavailable/);
  assert.deepEqual(parseHardware('cpu MHz\t\t: 2400.500\njovterm-split\n45000\n61000\n-1\n'), { frequency: 2400.5, temperature: 61 });
  assert.deepEqual(parseHardware('jovterm-split\n'), { frequency: null, temperature: null });
});

test('process rows read fields after the last parenthesis and mark only own processes', () => {
  const stat = (pid, name, ppid, utime, stime, start, rss) =>
    [pid, '(' + name + ')', 'S', ppid, ...Array(9).fill(0), utime, stime, ...Array(6).fill(0), start, 0, rss, ...Array(20).fill(0)].join(' ');
  const text = [
    'btime 1700000000', '4', 'jovterm-split',
    stat(1, 'systemd', 0, 100, 50, 1, 2000),
    stat(42, 'my (odd) name', 1, 300, 100, 5000, 1000),
    stat(43, 'sshd', 1, 1, 1, 6000, 10),
    'garbage line',
    'jovterm-split',
    '/proc/1/status:Uid:\t0\t0\t0\t0', '/proc/42/status:Uid:\t1000\t1000\t1000\t1000', '/proc/43/status:Uid:\t0\t0\t0\t0',
  ].join('\n') + '\n';
  const { rows, cores } = parseProcesses(text, { ticks: 100, page: 4096, uid: 1000 });
  assert.equal(cores, 4);
  assert.deepEqual(rows.map(row => [row.pid, row.name, row.parent, row.cpuMs, row.workingSet, row.started, row.user, row.canEnd]), [
    [1, 'systemd', 0, 1500, 2000 * 4096, '1', 0, false],
    [42, 'my (odd) name', 1, 4000, 1000 * 4096, '5000', 1000, true],
    [43, 'sshd', 1, 20, 10 * 4096, '6000', 0, false],
  ]);
  assert.equal(rows[1].startedAt, 1700000000000 + 50000);
  // Root may end anything but PID 1.
  assert.deepEqual(parseProcesses(text, { ticks: 100, page: 4096, uid: 0 }).rows.map(row => row.canEnd), [false, false, true]);
});

// A stand-in for ssh-exec's stream: answers each request line from canned replies.
function fakeSsh(replies) {
  const streams = [];
  const written = [];
  return {
    streams, written,
    hasHost: key => key === 'me@box:22',
    nameOf: () => 'box',
    async connect(id, profile, probe) {
      if (profile.host !== 'box') throw new Error('box only');
      return { key: 'me@box:22', ...probe.parse(probeMarker + '\n/home/me\n1000\nproc 100 4096\n', 'box'), askedSecret: false };
    },
    release() {},
    stream(key, command, { onData, onExit }) {
      const stream = {
        command, stopped: false,
        write(line) {
          written.push(line.trim());
          const [op, id, ...args] = line.trim().split(' ');
          const reply = typeof replies[op] === 'function' ? replies[op](...args) : replies[op];
          if (reply !== undefined) setImmediate(() => onData(Buffer.from(reply + 'jovterm-end ' + id + '\n')));
        },
        stop() { if (stream.stopped) return; stream.stopped = true; setImmediate(() => onExit(null, '')); },
      };
      streams.push(stream);
      setImmediate(() => onData(Buffer.from('noise from a login banner\njovterm-ready\n')));
      return stream;
    },
  };
}

test('the provider opens one reader, matches replies by number and closes on release', async () => {
  const ssh = fakeSsh({ cpu: 'cpu0 1 0 1 8 0 0 0 0\n', mem: 'MemTotal: 100 kB\nMemAvailable: 50 kB\n' });
  const provider = remoteProvider({ sshExec: ssh, key: 'me@box:22', info: { ticks: 100, page: 4096, uid: 1000 } });
  await assert.rejects(provider.collect('cpu', undefined, new AbortController().signal), /No monitoring block/);
  provider.acquire();
  const signal = new AbortController().signal;
  const [cpu, memory] = await Promise.all([provider.collect('cpu', undefined, signal), provider.collect('memory', undefined, signal)]);
  assert.deepEqual(cpu.raw, [{ idle: 8, total: 10 }]);
  assert.deepEqual(memory.value, { total: 102400, used: 51200, swapTotal: null, swapUsed: null });
  assert.deepEqual((await provider.collect('gpu', undefined, signal)).value, null);
  assert.equal(ssh.streams.length, 1);
  assert.equal(provider.stats().open, true);
  provider.release();
  assert.equal(ssh.streams[0].stopped, true);
  assert.equal(provider.stats().open, false);
});

test('a reply that never comes times out, and a later one is dropped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ssh = fakeSsh({});
  const provider = remoteProvider({ sshExec: ssh, key: 'me@box:22', info: { ticks: 100, page: 4096, uid: 1000 } });
  provider.acquire();
  const pending = provider.request('cpu');
  t.mock.timers.tick(10000);
  await assert.rejects(pending, /did not answer/);
  assert.equal(provider.stats().pending, 0);
});

test('SSH subscriptions get their own collector, and ending checks the snapshot and the owner', async () => {
  const handlers = {};
  const sent = [];
  const confirms = [];
  const stat = (pid, name, start) => [pid, '(' + name + ')', 'S', 1, ...Array(9).fill(0), 1, 1, ...Array(6).fill(0), start, 0, 10, ...Array(20).fill(0)].join(' ');
  const procs = ['btime 1700000000', '2', 'jovterm-split', stat(42, 'node', 5000), stat(43, 'sshd', 6000), 'jovterm-split',
    '/proc/42/status:Uid:\t1000', '/proc/43/status:Uid:\t0'].join('\n') + '\n';
  const ssh = fakeSsh({ procs, end: (pid, started) => (pid === '42' && started === '5000' ? 'ok\n' : 'stale\n') });
  const monitoring = registerMetrics({
    handle: (channel, action) => { handlers[channel] = action; }, send: (...args) => sent.push(args),
    helper: { acquire() {}, release() {}, request: async () => '' }, getAppPids: () => [],
    confirmEnd: async (name, pid) => { confirms.push([name, pid]); return true; }, sshExec: () => ssh,
  });
  const context = { kind: 'ssh', reference: 'me@box:22' };
  assert.throws(() => handlers['metrics:subscribe'](lease(1), context, ['processes'], 2000, lease(9)), /Not connected/);
  assert.deepEqual(await handlers['metrics:ssh-connect'](lease(9), { host: 'box', user: 'me' }), { key: 'me@box:22', askedSecret: false });
  assert.throws(() => handlers['metrics:subscribe'](lease(1), { kind: 'ssh', reference: 'other@x:22' }, ['processes'], 2000, lease(9)), /Not connected/);
  handlers['metrics:subscribe'](lease(1), context, ['processes'], 2000, lease(9));
  assert.equal(monitoring.stats().leases, 0);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(monitoring.remoteStats(), { hosts: 1, blocks: 1, subscriptions: 1, readers: 1 });
  const [, values, targets] = sent[0];
  assert.deepEqual(targets, [[lease(1), ['processes']]]);
  assert.deepEqual(values.processes.value.map(row => [row.pid, row.canEnd]), [[42, true], [43, false]]);
  await assert.rejects(handlers['process:kill'](lease(1), 43, '6000'), /Only your own processes on box/);
  await assert.rejects(handlers['process:kill'](lease(1), 42, '4999'), /already exited/);
  await assert.rejects(handlers['process:kill'](lease(1), 1, '1'), /Choose an available process/);
  assert.equal(await handlers['process:kill'](lease(1), 42, '5000'), true);
  assert.deepEqual(confirms, [['node on box', 42]]);
  assert.ok(ssh.written.some(line => /^end \d+ 42 5000$/.test(line)));
  handlers['metrics:unsubscribe'](lease(1));
  assert.equal(ssh.streams[0].stopped, true);
  // The host's collector is forgotten with its last block lease.
  ssh.hasHost = () => false;
  handlers['metrics:ssh-release'](lease(9));
  assert.deepEqual(monitoring.remoteStats(), { hosts: 0, blocks: 0, subscriptions: 0, readers: 0 });
  monitoring.stopAll();
});
