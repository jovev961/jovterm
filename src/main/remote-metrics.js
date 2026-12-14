'use strict';
const { posixQuote } = require('./util');
const { toolProbeCommand, parseToolProbe } = require('./ssh-exec');
const { cpuUsage, counterRates, processRates } = require('./metrics');
const { parseRemoteSockets, parseRemoteInterfaces, interfaceRates } = require('./network-data');

// System Monitor and Process Manager on a Linux host over SSH. One persistent ssh process per host runs the
// constant reader below, which answers one request per line from /proc, /sys and df, like the local
// PowerShell helper. Requests carry a number and each reply ends with `jovterm-end <number>`, so a reply
// that arrives after its request timed out is dropped. The script is fixed: requests choose a case, and
// only the `end` case takes arguments, checked as digits by the script itself.
const replyLimit = 8 * 1024 * 1024;
const requestTimeout = 10000;
const processLimit = 8192;
const split = 'jovterm-split';

const reader = [
  'echo jovterm-ready;',
  'while IFS=" " read -r op id a b; do',
  'case $id in ""|*[!0-9]*) continue ;; esac;',
  // Ending a process: only a pid above 1 whose start time still matches, so a reused pid is never ended.
  'if [ "$op" = end ]; then r=stale;',
  'case $a in ""|*[!0-9]*) a= ;; esac; case $b in ""|*[!0-9]*) a= ;; esac;',
  'if [ -n "$a" ] && [ "$a" -gt 1 ]; then s=; read -r s < /proc/$a/stat 2>/dev/null; s=${s##*)}; set -- $s;',
  'if [ $# -ge 20 ]; then shift 19; if [ "$1" = "$b" ]; then if kill -TERM "$a" 2>/dev/null; then r=ok; else r=denied; fi; fi; fi; fi;',
  'echo $r; fi;',
  'case $op in',
  'cpu) grep "^cpu" /proc/stat ;;',
  'mem) cat /proc/meminfo ;;',
  `disk) cat /proc/diskstats 2>/dev/null; echo ${split}; df -P -k 2>/dev/null ;;`,
  'net) cat /proc/net/dev ;;',
  `hw) grep -m 1 -i "^cpu mhz" /proc/cpuinfo 2>/dev/null; echo ${split}; cat /sys/class/thermal/thermal_zone*/temp 2>/dev/null ;;`,
  `procs) grep "^btime" /proc/stat; grep -c "^cpu[0-9]" /proc/stat; echo ${split}; cat /proc/[0-9]*/stat 2>/dev/null; echo ${split}; grep -H "^Uid:" /proc/[0-9]*/status 2>/dev/null ;;`,
  // Network block: the socket tables, then each socket's process from the fd links the user can read
  // (`O pid inode`), with one `S uid stat` line per such process for its name and start time.
  'sockets) for f in tcp tcp6 udp udp6; do echo "jovterm-file $f"; cat /proc/net/$f 2>/dev/null; done;',
  `echo ${split}; ls -l /proc/[0-9]*/fd 2>/dev/null | while IFS= read -r l; do case $l in`,
  '/proc/*/fd:) p=${l#/proc/}; p=${p%%/*}; s= ;;',
  '*"socket:["*) i=${l##*socket:[}; echo "O $p ${i%]}";',
  'if [ -z "$s" ]; then s=1; u=; while read -r k v r; do if [ "$k" = Uid: ]; then u=$v; break; fi; done < /proc/$p/status;',
  't=; read -r t < /proc/$p/stat; [ -n "$t" ] && echo "S $u $t"; fi ;;',
  'esac; done 2>/dev/null ;;',
  `ifaces) cat /proc/net/dev; echo ${split}; ip -o addr show 2>/dev/null; echo ${split}; ip route show default 2>/dev/null; ip -6 route show default 2>/dev/null;`,
  `echo ${split}; grep -H . /sys/class/net/*/operstate /sys/class/net/*/address /sys/class/net/*/speed /sys/class/net/*/type 2>/dev/null;`,
  `echo ${split}; grep "^nameserver" /etc/resolv.conf 2>/dev/null ;;`,
  'esac;',
  'echo "jovterm-end $id";',
  'done',
].join(' ');

const readerCommand = 'exec sh -c ' + posixQuote(reader) + ' jovterm';

// The probe: a POSIX login shell, the user's id, and /proc with the clock tick and page size.
const metricsProbe = {
  command: toolProbeCommand('if [ -r /proc/stat ] && [ -r /proc/meminfo ]; then echo "proc $(getconf CLK_TCK 2>/dev/null || echo 100) $(getconf PAGESIZE 2>/dev/null || echo 4096)"; else echo none; fi'),
  parse(text, name) {
    const probe = parseToolProbe(text, name, 'Monitoring');
    const match = /^proc (\d{1,6}) (\d{1,9})$/.exec(probe.tool);
    if (!match) throw new Error(name + ' has no /proc file system. Monitoring over SSH needs a Linux host.');
    return { home: probe.home, uid: probe.uid, ticks: Number(match[1]) || 100, page: Number(match[2]) || 4096 };
  },
};

const number = value => (/^\d+$/.test(value) ? Number(value) : null);

// Per-core counters from `cpuN` lines: idle includes iowait; the total adds user, nice, system, idle,
// iowait, irq, softirq and steal.
function parseCpu(text) {
  const cores = [];
  for (const line of String(text).split('\n')) {
    const match = /^cpu(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const values = match[2].trim().split(/\s+/).slice(0, 8).map(Number);
    if (values.length < 4 || values.some(value => !Number.isFinite(value))) continue;
    cores[Number(match[1])] = { idle: values[3] + (values[4] || 0), total: values.reduce((sum, value) => sum + value, 0) };
  }
  return cores.filter(Boolean);
}

function parseMeminfo(text) {
  const values = {};
  for (const line of String(text).split('\n')) {
    const match = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (match) values[match[1]] = Number(match[2]) * 1024;
  }
  if (!values.MemTotal) throw new Error('Memory counters unavailable.');
  const available = values.MemAvailable ?? (values.MemFree ?? 0) + (values.Buffers ?? 0) + (values.Cached ?? 0);
  return {
    total: values.MemTotal, used: Math.max(0, values.MemTotal - available),
    swapTotal: values.SwapTotal ?? null, swapUsed: values.SwapTotal != null && values.SwapFree != null ? values.SwapTotal - values.SwapFree : null,
  };
}

// Whole disks only: partitions (sda1, nvme0n1p1, mmcblk0p1) and loop, RAM, optical and mapper devices
// would count the same bytes twice. Sectors are 512 bytes in this file whatever the device uses.
function parseDiskstats(text) {
  const devices = new Map();
  for (const line of String(text).split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10 || /^(loop|ram|zram|sr|fd|dm-|md)/.test(parts[2])) continue;
    devices.set(parts[2], [Number(parts[5]), Number(parts[9])]);
  }
  let read = 0;
  let written = 0;
  for (const [name, [sectorsRead, sectorsWritten]] of devices) {
    const parent = [...devices.keys()].some(other => other !== name && name.startsWith(other) && /^p?\d+$/.test(name.slice(other.length)));
    if (parent || !Number.isFinite(sectorsRead) || !Number.isFinite(sectorsWritten)) continue;
    read += sectorsRead * 512;
    written += sectorsWritten * 512;
  }
  if (!devices.size) throw new Error('Disk counters unavailable.');
  return [read, written];
}

// Mounted block devices from `df -P -k`; the mount point is everything after the fifth column.
function parseDf(text) {
  const seen = new Set();
  const volumes = [];
  for (const line of String(text).split('\n').slice(1)) {
    const match = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(\/.*)$/.exec(line);
    if (!match || !match[1].startsWith('/dev/') || /^\/dev\/loop/.test(match[1]) || seen.has(match[1])) continue;
    seen.add(match[1]);
    const total = Number(match[2]) * 1024;
    if (total > 0) volumes.push({ mount: match[5].slice(0, 260), total, free: Number(match[4]) * 1024 });
  }
  return volumes.slice(0, 32);
}

function parseNetDev(text) {
  let received = 0;
  let sent = 0;
  let found = false;
  for (const line of String(text).split('\n')) {
    const match = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
    if (!match || match[1] === 'lo') continue;
    const values = match[2].trim().split(/\s+/).map(Number);
    if (values.length < 9 || !Number.isFinite(values[0]) || !Number.isFinite(values[8])) continue;
    received += values[0];
    sent += values[8];
    found = true;
  }
  if (!found) throw new Error('Network counters unavailable.');
  return [received, sent];
}

function parseHardware(text) {
  const [cpuinfo = '', thermal = ''] = String(text).split(split + '\n');
  const frequency = Number(/:\s*([\d.]+)/.exec(cpuinfo)?.[1]);
  const temperatures = thermal.split('\n').map(Number).filter(value => Number.isFinite(value) && value > 0).map(value => value / 1000).filter(value => value < 150);
  return { frequency: Number.isFinite(frequency) && frequency > 0 ? frequency : null, temperature: temperatures.length ? Math.max(...temperatures) : null };
}

// `/proc/<pid>/stat` rows. The name sits in parentheses and may hold spaces or parentheses itself, so the
// fields are read after the last `)`. `started` (clock ticks since boot) and the pid identify a process.
function parseProcesses(text, { ticks, page, uid }) {
  const [head = '', stats = '', owners = ''] = String(text).split(split + '\n');
  const [btimeLine = '', coreLine = ''] = head.split('\n');
  const boot = Number(/^btime (\d+)/.exec(btimeLine)?.[1]);
  const cores = Math.max(1, Number(coreLine) || 1);
  const users = new Map();
  for (const line of owners.split('\n')) {
    const match = /^\/proc\/(\d+)\/status:Uid:\s+(\d+)/.exec(line);
    if (match) users.set(Number(match[1]), Number(match[2]));
  }
  const rows = [];
  for (const line of stats.split('\n')) {
    if (rows.length >= processLimit) break;
    const open = line.indexOf(' (');
    const close = line.lastIndexOf(')');
    const pid = number(line.slice(0, open));
    if (open < 0 || close < open || pid == null) continue;
    const fields = line.slice(close + 2).split(' ');
    if (fields.length < 22) continue;
    const started = /^\d{1,20}$/.test(fields[19]) ? fields[19] : null;
    const owner = users.get(pid);
    rows.push({
      pid, name: line.slice(open + 2, close).slice(0, 260),
      cpuMs: (Number(fields[11]) + Number(fields[12])) * 1000 / ticks,
      workingSet: Number(fields[21]) * page, privateBytes: null, started,
      startedAt: started && Number.isFinite(boot) ? boot * 1000 + Number(started) * 1000 / ticks : null,
      session: null, parent: number(fields[1]), user: owner ?? null,
      canEnd: Boolean(started && pid > 1 && uid != null && owner === uid),
    });
  }
  return { rows, cores };
}

// The provider contract of metrics.js for one SSH host. `acquire` opens the reader and `release` ends it;
// a reader that exits by itself is opened again on the next sample, at most every few seconds.
function remoteProvider({ sshExec, key, info }) {
  let stream;
  let buffer = '';
  let ready = false;
  let wanted = false;
  let failedAt = -Infinity;
  let failure = '';
  let nextId = 1;
  let queued = [];
  const pending = new Map();

  function open() {
    if (stream) return;
    if (!wanted) throw new Error('No monitoring block is reading this host.');
    if (!sshExec.hasHost(key)) throw new Error('Not connected to this SSH host.');
    if (Date.now() - failedAt < 3000) throw new Error(failure || 'The SSH host is not answering.');
    buffer = '';
    ready = false;
    const current = sshExec.stream(key, readerCommand, {
      onData: chunk => receive(current, chunk),
      onExit: (code, stderr) => closed(current, stderr),
    });
    stream = current;
  }

  function closed(current, stderr) {
    if (stream !== current) return;
    stream = undefined;
    ready = false;
    queued = [];
    failedAt = Date.now();
    failure = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300) || 'The SSH connection closed.';
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(failure)); }
    pending.clear();
  }

  function receive(current, chunk) {
    if (stream !== current) return;
    buffer += String(chunk);
    if (buffer.length > replyLimit) { current.stop(); return; }
    if (!ready) {
      const start = buffer.indexOf('jovterm-ready\n');
      if (start < 0) return;
      buffer = buffer.slice(start + 14);
      ready = true;
      for (const line of queued) current.write(line);
      queued = [];
    }
    for (;;) {
      const match = /(?:^|\n)jovterm-end (\d+)\n/.exec(buffer);
      if (!match) return;
      const body = buffer.slice(0, match.index + (match[0].startsWith('\n') ? 1 : 0));
      buffer = buffer.slice(match.index + match[0].length);
      const request = pending.get(Number(match[1]));
      if (!request) continue;
      pending.delete(Number(match[1]));
      clearTimeout(request.timer);
      request.resolve(body);
    }
  }

  function request(op, args = [], signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      open();
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('The SSH host did not answer in time.')); }, requestTimeout);
      pending.set(id, { resolve, reject, timer });
      const line = [op, id, ...args].join(' ') + '\n';
      if (ready) stream.write(line);
      else queued.push(line);
    });
  }

  return {
    requiresLease: () => true,
    acquire() { wanted = true; failedAt = -Infinity; },
    release() {
      wanted = false;
      const current = stream;
      if (current) { closed(current, 'Stopped.'); current.stop(); }
    },
    request,
    async collect(field, previous, signal) {
      if (field === 'cpu') {
        const raw = parseCpu(await request('cpu', [], signal));
        if (!raw.length) throw new Error('CPU counters unavailable.');
        return { raw, value: cpuUsage(previous?.raw, raw) };
      }
      if (field === 'memory') return { value: parseMeminfo(await request('mem', [], signal)) };
      if (field === 'disk' || field === 'network') {
        const text = await request(field === 'disk' ? 'disk' : 'net', [], signal);
        const [counters, df = ''] = text.split(split + '\n');
        const raw = field === 'disk' ? parseDiskstats(counters) : parseNetDev(counters);
        const time = performance.now();
        const rates = counterRates(previous?.raw, raw, time - previous?.time);
        return { raw, time, value: field === 'disk' ? { rates, volumes: parseDf(df) } : { rates } };
      }
      if (field === 'hardware') return { value: parseHardware(await request('hw', [], signal)) };
      if (field === 'gpu') return { value: null };
      if (field === 'sockets') return { value: parseRemoteSockets(await request('sockets', [], signal), info) };
      if (field === 'interfaces') {
        const raw = parseRemoteInterfaces(await request('ifaces', [], signal));
        const time = performance.now();
        return { raw, time, value: interfaceRates(previous?.raw, raw, time - previous?.time) };
      }
      const { rows, cores } = parseProcesses(await request('procs', [], signal), info);
      if (!rows.length) throw new Error('Process list unavailable.');
      const time = performance.now();
      return { raw: rows, time, value: processRates(previous?.raw, rows, time - previous?.time, cores) };
    },
    stats: () => ({ open: Boolean(stream), pending: pending.size }),
  };
}

module.exports = {
  remoteProvider, metricsProbe, reader, readerCommand,
  parseCpu, parseMeminfo, parseDiskstats, parseDf, parseNetDev, parseHardware, parseProcesses,
};
