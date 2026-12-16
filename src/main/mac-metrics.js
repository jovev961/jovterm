'use strict';
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const { run } = require('./util');
const { socketLimit, interfaceRates } = require('./network-data');
const { cpuUsage, counterRates, processRates } = require('./metrics');

// System Monitor, Process Manager and the Network block on macOS. There is no helper process: each sample
// runs one short system tool from /bin, /sbin or /usr/sbin with an argument array, the C locale, a timeout
// and a bounded reply, so nothing runs while no visible block reads a field. Everything here works without
// root: other users' processes are listed but cannot be ended, and CPU temperature and GPU load (which
// need `powermetrics` as root) are reported as unavailable rather than estimated.
const processLimit = 8192;
const interfaceLimit = 64;
const addressLimit = 32;
const tools = {
  ps: '/bin/ps', df: '/bin/df', vmStat: '/usr/bin/vm_stat', sysctl: '/usr/sbin/sysctl', netstat: '/usr/sbin/netstat',
  ioreg: '/usr/sbin/ioreg', ifconfig: '/sbin/ifconfig', route: '/sbin/route', networksetup: '/usr/sbin/networksetup',
};
const toolEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', LANG: 'C' };
const psColumns = ['-axww', '-o', 'pid=,ppid=,uid=,rss=,time=,lstart=,comm='];

const text = (value, limit = 260) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);
const count = value => (/^\d{1,20}$/.test(value) ? Number(value) : null);
const months = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

async function tool(name, args, signal, maxBuffer = 4 * 1024 * 1024) {
  signal?.throwIfAborted();
  const { stdout } = await run(tools[name], args, { timeout: 8000, maxBuffer, env: toolEnv });
  signal?.throwIfAborted();
  return stdout;
}

// `ps` cputime: [[dd-]hh:]mm:ss.ss, minutes may exceed 59.
function cpuMilliseconds(value) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match) return null;
  const [, days = 0, hours = 0, minutes, seconds] = match;
  return Math.round(((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}

// `lstart` in the C locale: `Mon Nov 23 15:20:29 2026`, local time. Seconds since the epoch, as text.
function startSeconds(weekday, month, day, time, year) {
  const [hours, minutes, seconds] = time.split(':').map(Number);
  if (!(month in months)) return null;
  const date = new Date(Number(year), months[month], Number(day), hours, minutes, seconds);
  const value = date.getTime();
  return Number.isFinite(value) && value > 0 ? String(Math.floor(value / 1000)) : null;
}

// `ps -axww -o pid=,ppid=,uid=,rss=,time=,lstart=,comm=`. `comm` is the executable path and may hold spaces,
// so it is everything after the five lstart words. A process is identified by its pid and start second.
function parseProcesses(textOutput, { uid, protectedPids = new Set() } = {}) {
  const rows = [];
  for (const line of String(textOutput).split('\n')) {
    if (rows.length >= processLimit) break;
    const match = /^\s*(\d{1,10})\s+(\d{1,10})\s+(\d{1,10})\s+(\d{1,15})\s+(\S+)\s+(\w{3}) (\w{3})\s+(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const started = startSeconds(match[6], match[7], match[8], match[9], match[10]);
    const owner = Number(match[3]);
    const command = match[11].trim();
    const name = command.split('/').filter(Boolean).pop() || command;
    rows.push({
      pid, name: text(name), cpuMs: cpuMilliseconds(match[5]), workingSet: Number(match[4]) * 1024, privateBytes: null,
      started, startedAt: started ? Number(started) * 1000 : null, session: null, parent: Number(match[2]), user: owner,
      canEnd: Boolean(started && pid > 1 && uid != null && owner === uid && !protectedPids.has(pid)),
    });
  }
  return rows;
}

// `vm_stat`: used memory the way Activity Monitor counts it, app memory (anonymous minus purgeable pages)
// plus wired and compressed pages.
function parseVmStat(textOutput, total) {
  const page = Number(/page size of (\d+) bytes/.exec(textOutput)?.[1]);
  const values = {};
  for (const line of String(textOutput).split('\n')) {
    const match = /^"?([^:"]+)"?:\s+(\d+)\.?$/.exec(line.trim());
    if (match) values[match[1]] = Number(match[2]);
  }
  const wired = values['Pages wired down'];
  const compressed = values['Pages occupied by compressor'] ?? 0;
  const app = values['Anonymous pages'] != null ? values['Anonymous pages'] - (values['Pages purgeable'] ?? 0) : values['Pages active'];
  if (!page || wired == null || app == null) throw new Error('Memory counters unavailable.');
  return Math.max(0, Math.min(total, (app + wired + compressed) * page));
}

// `sysctl -n vm.swapusage`: `total = 2048.00M  used = 807.75M  free = 1240.25M  (encrypted)`.
function parseSwap(textOutput) {
  const size = name => {
    const match = new RegExp(name + ' = ([\\d.]+)([KMGT])').exec(textOutput);
    return match ? Math.round(Number(match[1]) * 1024 ** ' KMGT'.indexOf(match[2])) : null;
  };
  return { swapTotal: size('total'), swapUsed: size('used') };
}

// `df -k -P -l`: the root volume and volumes mounted elsewhere than /System/Volumes, whose APFS siblings
// share the root container's space. Used space is total minus free, so it covers the whole container.
function parseDf(textOutput) {
  const volumes = [];
  for (const line of String(textOutput).split('\n').slice(1)) {
    const match = /^(\/dev\/\S+)\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s+(\/.*)$/.exec(line);
    if (!match || match[4].startsWith('/System/Volumes/') || match[4].startsWith('/private/')) continue;
    const total = Number(match[2]) * 1024;
    if (total > 0) volumes.push({ mount: text(match[4]), total, free: Number(match[3]) * 1024 });
  }
  return volumes.slice(0, 32);
}

// `ioreg -c IOBlockStorageDriver -r -w 0 -k Statistics`: cumulative bytes read and written by every disk.
function parseDiskBytes(textOutput) {
  let read = 0;
  let written = 0;
  let found = false;
  for (const match of String(textOutput).matchAll(/"Bytes \((Read|Write)\)"=(\d{1,20})/g)) {
    found = true;
    if (match[1] === 'Read') read += Number(match[2]);
    else written += Number(match[2]);
  }
  if (!found) throw new Error('Disk counters unavailable.');
  return [read, written];
}

// `netstat -ibn`: the `<Link#n>` row of each interface carries its byte counters. Columns are counted from
// the end because the address column is empty for interfaces without a hardware address.
function parseLinkCounters(textOutput) {
  const counters = new Map();
  for (const line of String(textOutput).split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10 || !/^<Link#\d+>$/.test(parts[2])) continue;
    const name = parts[0].replace(/\*$/, '');
    const received = count(parts[parts.length - 5]);
    const sent = count(parts[parts.length - 2]);
    if (!/^[\w.-]{1,32}$/.test(name) || received == null || sent == null || counters.has(name)) continue;
    counters.set(name, [received, sent]);
  }
  return counters;
}

function networkTotals(counters) {
  let received = 0;
  let sent = 0;
  let found = false;
  for (const [name, [rx, tx]] of counters) {
    // Loopback, tunnels (a VPN's traffic also crosses the physical link), bridges and Apple's peer-to-peer links.
    if (/^(lo|utun|ipsec|gif|stf|bridge|awdl|llw|anpi|ap)\d*$/.test(name)) continue;
    received += rx;
    sent += tx;
    found = true;
  }
  if (!found) throw new Error('Network counters unavailable.');
  return [received, sent];
}

const states = new Set(['closed', 'listen', 'syn-sent', 'syn-received', 'established', 'close-wait', 'fin-wait-1',
  'closing', 'last-ack', 'fin-wait-2', 'time-wait']);

// `192.168.1.2.443`, `fe80::1%en0.53834`, `*.22`: the port follows the last dot; `*` is any address.
function endpoint(value, ipv6) {
  const index = value.lastIndexOf('.');
  if (index <= 0) return null;
  const host = value.slice(0, index);
  const portText = value.slice(index + 1);
  const port = portText === '*' ? 0 : /^\d{1,5}$/.test(portText) && Number(portText) <= 65535 ? Number(portText) : null;
  if (port == null) return null;
  if (host === '*') return { address: ipv6 ? '::' : '0.0.0.0', port };
  const [bare, zone] = host.split('%');
  if (!net.isIP(bare) || (zone !== undefined && !/^[\w.-]{1,32}$/.test(zone))) return null;
  return { address: zone === undefined ? bare : bare + '%' + zone, port };
}

// `netstat -anvl -p tcp` and `-p udp`: every socket with its owning `process:pid`, also other users'. The
// process name in that column is shortened, so names and start times come from the process list.
function parseNetstatSockets(textOutput, processes, { uid, protectedPids = new Set() } = {}) {
  const byPid = new Map(processes.map(row => [row.pid, row]));
  const rows = [];
  for (const line of String(textOutput).split('\n')) {
    if (rows.length >= socketLimit) break;
    const parts = line.trim().split(/\s+/);
    const family = /^(tcp|udp)(4|6|46)$/.exec(parts[0]);
    if (!family || parts.length < 6) continue;
    const tcp = family[1] === 'tcp';
    const ipv6 = family[2] !== '4';
    const local = endpoint(parts[3], ipv6);
    const remote = endpoint(parts[4], ipv6);
    const owner = /\s\S*:(\d{1,10})\s+[0-9a-f]{5}\s+[0-9a-f]{8}\s/.exec(line);
    // `*.*` as the local end is a socket not yet bound to a port; the Windows tables do not list those either.
    if (!local || !remote || local.port === 0) continue;
    const state = tcp ? parts[5].toLowerCase().replace(/_/g, '-') : null;
    if (tcp && !states.has(state)) continue;
    const pid = owner ? Number(owner[1]) : null;
    const process = pid != null ? byPid.get(pid) : undefined;
    const anyRemote = remote.address === '0.0.0.0' || remote.address === '::';
    const protocol = family[1] + (ipv6 ? '6' : '');
    rows.push({
      protocol, local: local.address, localPort: local.port,
      remote: tcp && !(anyRemote && !remote.port) ? remote.address : null,
      remotePort: tcp && !(anyRemote && !remote.port) && remote.port ? remote.port : null,
      state: tcp ? state : (!anyRemote && remote.port ? 'connected' : 'bound'),
      pid, name: process?.name ?? null, started: process?.started ?? null, user: process?.user ?? null,
      canEnd: Boolean(process?.started && pid > 1 && uid != null && process.user === uid && !protectedPids.has(pid)),
    });
  }
  return rows;
}

// `ifconfig` blocks, the `networksetup -listallhardwareports` names, `netstat -ibn` counters, the default
// routes and the resolver's name servers, into the Network block's interface rows.
function parseIfconfig(textOutput, { ports = new Map(), counters = new Map(), gateways = new Map(), dns = [] } = {}) {
  const rows = [];
  let row = null;
  for (const line of String(textOutput).split('\n')) {
    const head = /^([\w.-]{1,32}): flags=[0-9a-f]+<([^>]*)>/.exec(line);
    if (head) {
      if (rows.length >= interfaceLimit) break;
      const flags = head[2].split(',');
      const port = ports.get(head[1]);
      row = {
        id: head[1], name: head[1], description: port ? text(port, 200) : '',
        type: flags.includes('LOOPBACK') ? 'Loopback' : port === 'Wi-Fi' ? 'Wi-Fi' : /ethernet|thunderbolt|usb.*lan/i.test(port || '') ? 'Ethernet'
          : /^(utun|ipsec|gif|stf)\d*$/.test(head[1]) ? 'Tunnel' : /^bridge\d+$/.test(head[1]) ? 'Bridge' : 'Unknown',
        status: flags.includes('UP') ? 'up' : 'down', up: flags.includes('UP'), speed: null, mac: null,
        counters: counters.get(head[1]) ?? null, addresses: [], gateways: gateways.get(head[1]) ?? [], dns: [],
      };
      rows.push(row);
      continue;
    }
    if (!row) continue;
    const field = line.trim();
    let match = /^ether ([0-9a-f]{2}(?::[0-9a-f]{2}){5})$/i.exec(field);
    if (match) { row.mac = match[1].toUpperCase(); continue; }
    match = /^inet (\d+\.\d+\.\d+\.\d+)(?: --> \S+)? netmask 0x([0-9a-f]{8})/i.exec(field);
    if (match && net.isIPv4(match[1]) && row.addresses.length < addressLimit) {
      const prefix = [...parseInt(match[2], 16).toString(2)].filter(bit => bit === '1').length;
      row.addresses.push(match[1] + '/' + prefix);
      continue;
    }
    match = /^inet6 ([0-9a-f:.]+)(%[\w.-]{1,32})?(?: --> \S+)? prefixlen (\d{1,3})/i.exec(field);
    if (match && net.isIPv6(match[1]) && Number(match[3]) <= 128 && row.addresses.length < addressLimit) {
      row.addresses.push(match[1] + (match[2] || '') + '/' + match[3]);
      continue;
    }
    match = /^status: (active|inactive)$/.exec(field);
    if (match) { row.status = match[1] === 'active' && row.up ? 'up' : 'down'; continue; }
    match = /^media: .*\((\d{1,6})(G?)base/.exec(field);
    if (match) row.speed = Number(match[1]) * (match[2] ? 1e9 : 1e6);
  }
  for (const item of rows) {
    delete item.up;
    if (item.gateways.length) item.dns = dns;
  }
  return rows;
}

// `networksetup -listallhardwareports`: `Hardware Port: Wi-Fi` followed by `Device: en0`.
function parseHardwarePorts(textOutput) {
  const ports = new Map();
  let name = null;
  for (const line of String(textOutput).split('\n')) {
    const port = /^Hardware Port: (.{1,120})$/.exec(line.trim());
    if (port) { name = port[1]; continue; }
    const device = /^Device: ([\w.-]{1,32})$/.exec(line.trim());
    if (device && name) ports.set(device[1], name);
    if (device) name = null;
  }
  return ports;
}

// `route -n get default`: the gateway and the interface it leaves through.
function parseDefaultRoute(textOutput) {
  const gateway = /^\s*gateway: (\S+)$/m.exec(textOutput)?.[1];
  const device = /^\s*interface: ([\w.-]{1,32})$/m.exec(textOutput)?.[1];
  const [bare, zone] = String(gateway ?? '').split('%');
  return gateway && device && net.isIP(bare) ? { device, gateway: zone ? bare : gateway } : null;
}

function parseResolv(textOutput) {
  return String(textOutput).split('\n').map(line => /^nameserver\s+(\S+)/.exec(line.trim())?.[1])
    .filter(value => value && net.isIP(value.split('%')[0])).slice(0, 8);
}

// The provider contract of metrics.js for this Mac. Fields that need no system tool still report
// `requiresLease: false`; there is nothing to acquire.
function macProvider(getAppPids, { uid = process.getuid?.() } = {}) {
  let hardwarePorts = { at: -Infinity, value: new Map() };

  async function processes(signal) {
    const protectedPids = new Set(getAppPids());
    const rows = parseProcesses(await tool('ps', psColumns, signal, 8 * 1024 * 1024), { uid, protectedPids });
    if (!rows.length) throw new Error('Process list unavailable.');
    return rows;
  }

  async function ports(signal) {
    if (performance.now() - hardwarePorts.at < 60000) return hardwarePorts.value;
    const value = parseHardwarePorts(await tool('networksetup', ['-listallhardwareports'], signal).catch(() => ''));
    hardwarePorts = { at: performance.now(), value };
    return value;
  }

  return {
    requiresLease: () => false,
    acquire() {},
    release() {},
    async collect(field, previous, signal) {
      if (field === 'cpu') {
        const raw = os.cpus().map(({ times }) => ({ idle: times.idle, total: times.user + times.nice + times.sys + times.idle + times.irq }));
        return { raw, value: cpuUsage(previous?.raw, raw) };
      }
      if (field === 'memory') {
        const total = os.totalmem();
        const [vm, swap] = await Promise.all([tool('vmStat', [], signal), tool('sysctl', ['-n', 'vm.swapusage'], signal).catch(() => '')]);
        return { value: { total, used: parseVmStat(vm, total), ...parseSwap(swap) } };
      }
      if (field === 'disk' || field === 'network') {
        const raw = field === 'disk'
          ? parseDiskBytes(await tool('ioreg', ['-c', 'IOBlockStorageDriver', '-r', '-w', '0', '-k', 'Statistics'], signal))
          : networkTotals(parseLinkCounters(await tool('netstat', ['-ibn'], signal)));
        const time = performance.now();
        const rates = counterRates(previous?.raw, raw, time - previous?.time);
        if (field === 'network') return { raw, time, value: { rates } };
        let volumes = previous?.value.volumes;
        let capacityTime = previous?.capacityTime;
        if (!volumes || time - capacityTime >= 15000) {
          volumes = parseDf(await tool('df', ['-k', '-P', '-l'], signal).catch(() => ''));
          capacityTime = time;
        }
        return { raw, time, value: { rates, volumes }, capacityTime };
      }
      if (field === 'hardware') {
        // Intel Macs report a nominal clock; Apple silicon reports none. Temperature needs root.
        const hertz = Number(await tool('sysctl', ['-n', 'hw.cpufrequency'], signal).catch(() => ''));
        return { value: { frequency: Number.isFinite(hertz) && hertz > 0 ? Math.round(hertz / 1e6) : null, temperature: null } };
      }
      if (field === 'gpu') return { value: null };
      if (field === 'sockets') {
        const [rows, tcp, udp] = await Promise.all([
          processes(signal),
          tool('netstat', ['-anvl', '-p', 'tcp'], signal, 8 * 1024 * 1024),
          tool('netstat', ['-anvl', '-p', 'udp'], signal, 8 * 1024 * 1024),
        ]);
        return { value: parseNetstatSockets(tcp + '\n' + udp, rows, { uid, protectedPids: new Set(getAppPids()) }) };
      }
      if (field === 'interfaces') {
        const [config, links, route4, route6, resolv, names] = await Promise.all([
          tool('ifconfig', [], signal),
          tool('netstat', ['-ibn'], signal).catch(() => ''),
          tool('route', ['-n', 'get', 'default'], signal).catch(() => ''),
          tool('route', ['-n', 'get', '-inet6', 'default'], signal).catch(() => ''),
          fs.promises.readFile('/etc/resolv.conf', 'utf8').catch(() => ''),
          ports(signal),
        ]);
        const gateways = new Map();
        for (const route of [parseDefaultRoute(route4), parseDefaultRoute(route6)]) {
          if (route) gateways.set(route.device, [...(gateways.get(route.device) ?? []), route.gateway]);
        }
        const raw = parseIfconfig(config, { ports: names, counters: parseLinkCounters(links), gateways, dns: parseResolv(resolv) });
        if (!raw.length) throw new Error('Network adapters unavailable.');
        const time = performance.now();
        return { raw, time, value: interfaceRates(previous?.raw, raw, time - previous?.time) };
      }
      const raw = await processes(signal);
      const time = performance.now();
      return { raw, time, value: processRates(previous?.raw, raw, time - previous?.time, os.availableParallelism()) };
    },
  };
}

// Before ending a process: its current name, owner and start second, read again just before the signal.
async function processIdentity(pid) {
  const { stdout } = await run(tools.ps, ['-ww', '-o', 'pid=,ppid=,uid=,rss=,time=,lstart=,comm=', '-p', String(pid)],
    { timeout: 5000, maxBuffer: 64 * 1024, env: toolEnv }).catch(error => ({ stdout: error.stdout || '' }));
  return parseProcesses(stdout).find(row => row.pid === pid);
}

// SIGTERM to one of the user's own processes whose start time still matches the row the user chose.
async function endProcess(pid, started, confirm, allowed) {
  const row = await processIdentity(pid);
  if (!row || row.started !== started) throw new Error('The process has already exited or its PID was reused.');
  const uid = process.getuid?.();
  if (row.user !== uid) throw new Error('Only your own processes can be ended.');
  if (!await confirm(row.name, pid) || !allowed()) return false;
  const again = await processIdentity(pid);
  if (!again || again.started !== started) throw new Error('The process has already exited or its PID was reused.');
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch (error) {
    if (error.code === 'EPERM') throw new Error('macOS denied ending this process.');
    throw new Error('The process has already exited or its PID was reused.');
  }
}

module.exports = {
  macProvider, endProcess, parseProcesses, cpuMilliseconds, parseVmStat, parseSwap, parseDf, parseDiskBytes,
  parseLinkCounters, networkTotals, parseNetstatSockets, parseIfconfig, parseHardwarePorts, parseDefaultRoute, parseResolv,
};
