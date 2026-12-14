'use strict';
const net = require('node:net');

// Parsers for the Network block's two collector fields, `sockets` and `interfaces`, on this PC (the helper's
// JovNet tables) and on Linux hosts (/proc/net and `ip`). Every row is rebuilt from validated pieces, so a
// malformed or hostile reply cannot put anything but plain text and numbers into the renderer.
const socketLimit = 8192;
const interfaceLimit = 64;
const addressLimit = 32;

// MIB_TCP_STATE numbers on Windows, and the hex `st` column of /proc/net/tcp on Linux.
const windowsStates = [null, 'closed', 'listen', 'syn-sent', 'syn-received', 'established', 'fin-wait-1', 'fin-wait-2',
  'close-wait', 'closing', 'last-ack', 'time-wait', 'delete'];
const linuxStates = [null, 'established', 'syn-sent', 'syn-received', 'fin-wait-1', 'fin-wait-2', 'time-wait', 'closed',
  'close-wait', 'last-ack', 'listen', 'closing'];

const text = (value, limit = 260) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);
const port = value => (/^\d{1,5}$/.test(value) && Number(value) <= 65535 ? Number(value) : null);
const count = value => (/^\d{1,20}$/.test(value) ? Number(value) : null);
// An address with an optional %zone (fe80::1%12); anything else is dropped.
function address(value) {
  const [host, zone] = String(value ?? '').split('%');
  if (!net.isIP(host) || (zone !== undefined && !/^[\w.-]{1,32}$/.test(zone))) return null;
  return zone === undefined ? host : host + '%' + zone;
}
const unspecified = value => value === '0.0.0.0' || value === '::';

function socketRow(protocol, local, localPort, remote, remotePort, state, pid, name, started, extra = {}) {
  const tcp = protocol.startsWith('tcp');
  return {
    protocol, local, localPort,
    remote: tcp && remote && !(unspecified(remote) && !remotePort) ? remote : null,
    remotePort: tcp && remote && remotePort ? remotePort : null,
    state: tcp ? state || 'unknown' : (remote && !unspecified(remote) && remotePort ? 'connected' : 'bound'),
    pid, name: name ? text(name) : null, started: started || null, ...extra,
  };
}

// This PC: `proto local localPort remote remotePort state pid name started` records from JovNet.Sockets().
function parseSockets(reply) {
  const rows = [];
  for (const record of String(reply).split('\x1e')) {
    if (rows.length >= socketLimit) break;
    const parts = record.split('\t');
    if (parts.length !== 9 || !/^(tcp|udp)6?$/.test(parts[0])) continue;
    const tcp = parts[0].startsWith('tcp');
    const local = address(parts[1]);
    const localPort = port(parts[2]);
    const pid = count(parts[6]);
    if (!local || localPort == null || pid == null) continue;
    const remote = tcp ? address(parts[3]) : null;
    const state = tcp ? windowsStates[count(parts[5])] : null;
    if (tcp && (!remote || port(parts[4]) == null || !state)) continue;
    rows.push(socketRow(parts[0], local, localPort, remote, tcp ? port(parts[4]) : null, state, pid,
      pid === 0 ? 'System Idle Process' : parts[7], /^\d{1,20}$/.test(parts[8]) ? parts[8] : null));
  }
  return rows;
}

function counterPair(rx, tx) {
  const received = count(rx);
  const sent = count(tx);
  return received == null || sent == null ? null : [received, sent];
}

// This PC: `id name description type status speed mac rx tx addresses gateways dns` from JovNet.Interfaces().
function parseInterfaces(reply) {
  const rows = [];
  for (const record of String(reply).split('\x1e')) {
    if (rows.length >= interfaceLimit) break;
    const parts = record.split('\t');
    if (parts.length !== 12 || !parts[0] || !parts[1]) continue;
    const list = (value, limit) => value.split(',').map(item => {
      const [host, prefix] = item.split('/');
      const clean = address(host);
      if (!clean) return null;
      return prefix === undefined ? clean : /^\d{1,3}$/.test(prefix) && Number(prefix) <= 128 ? clean + '/' + prefix : null;
    }).filter(Boolean).slice(0, limit);
    const status = /^[A-Za-z]{1,24}$/.test(parts[4]) ? parts[4].toLowerCase() : 'unknown';
    const type = /^[A-Za-z0-9]{1,40}$/.test(parts[3]) ? parts[3] : 'Unknown';
    rows.push({
      id: text(parts[0], 80), name: text(parts[1], 120), description: text(parts[2], 200),
      type: type === 'Wireless80211' ? 'Wi-Fi' : type === 'Ethernet' ? 'Ethernet' : type === 'Loopback' ? 'Loopback' : type,
      status: status === 'up' ? 'up' : status === 'down' ? 'down' : status,
      speed: count(parts[5]), mac: /^[0-9A-F]{12,40}$/i.test(parts[6]) ? parts[6].toUpperCase().match(/../g).join(':') : null,
      counters: counterPair(parts[7], parts[8]),
      addresses: list(parts[9], addressLimit), gateways: list(parts[10], 8), dns: list(parts[11], 8),
    });
  }
  return rows;
}

// Per-interface receive and send rates in bytes per second, against the previous sample's counters.
function interfaceRates(previous, rows, elapsed) {
  const before = new Map((previous ?? []).map(row => [row.id, row.counters]));
  return rows.map(({ counters, ...row }) => {
    const prior = before.get(row.id);
    const rates = counters && prior && elapsed > 0
      ? counters.map((value, index) => (value >= prior[index] ? 1000 * (value - prior[index]) / elapsed : null))
      : [null, null];
    return { ...row, rates };
  });
}

// /proc/net addresses are hex in host byte order: one 32-bit word for IPv4, four for IPv6. Every Linux
// architecture JovTerm targets over SSH is little-endian.
function procAddress(hex) {
  if (/^[0-9A-F]{8}$/i.test(hex)) {
    return [6, 4, 2, 0].map(index => parseInt(hex.slice(index, index + 2), 16)).join('.');
  }
  if (!/^[0-9A-F]{32}$/i.test(hex)) return null;
  const bytes = [];
  for (let word = 0; word < 4; word++) {
    for (const index of [6, 4, 2, 0]) bytes.push(hex.slice(word * 8 + index, word * 8 + index + 2));
  }
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(bytes[i] + bytes[i + 1]);
  const mapped = groups.slice(0, 5).every(group => group === '0000') && groups[5].toLowerCase() === 'ffff';
  if (mapped) return '::ffff:' + [12, 13, 14, 15].map(i => parseInt(bytes[i], 16)).join('.');
  // Normalize through the URL parser's IPv6 serializer (compressed, lower-case).
  try { return new URL('http://[' + groups.join(':') + ']').hostname.slice(1, -1); } catch { return null; }
}

// `jovterm-file <tcp|tcp6|udp|udp6>` headers, each followed by that /proc/net table.
function parseProcNet(body) {
  const rows = [];
  let protocol = null;
  for (const line of String(body).split('\n')) {
    const header = /^jovterm-file (tcp6?|udp6?)$/.exec(line.trim());
    if (header) { protocol = header[1]; continue; }
    if (!protocol || rows.length >= socketLimit) continue;
    const match = /^\s*\d+:\s+([0-9A-F]+):([0-9A-F]{4})\s+([0-9A-F]+):([0-9A-F]{4})\s+([0-9A-F]{2})\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\d+\s+(\d+)/i.exec(line);
    if (!match) continue;
    const local = procAddress(match[1]);
    const remote = procAddress(match[3]);
    if (!local || !remote) continue;
    const tcp = protocol.startsWith('tcp');
    const state = tcp ? linuxStates[parseInt(match[5], 16)] : null;
    if (tcp && !state) continue;
    const remotePort = parseInt(match[4], 16);
    // Linux marks a connected UDP socket ESTABLISHED (01); an unconnected one is CLOSE (07) with 0.0.0.0:0.
    rows.push({ ...socketRow(protocol, local, parseInt(match[2], 16), remote, remotePort, state, null, null, null),
      uid: Number(match[6]), inode: match[7] });
  }
  return rows;
}

// `O <pid> <inode>` lines name each socket's process; `S <uid> <stat line>` gives its name and start time.
// Only processes whose /proc/<pid>/fd the SSH user can read appear, so other users' sockets have no owner.
function parseSocketOwners(body, { uid }) {
  const owners = new Map();
  const processes = new Map();
  for (const line of String(body).split('\n')) {
    let match = /^O (\d{1,10}) (\d{1,20})$/.exec(line);
    if (match) {
      if (!owners.has(match[2])) owners.set(match[2], Number(match[1]));
      continue;
    }
    match = /^S (\d{1,10}) (\d{1,10}) \((.*)\) (.*)$/.exec(line);
    if (!match) continue;
    const fields = match[4].split(' ');
    processes.set(Number(match[2]), {
      name: text(match[3]), user: Number(match[1]),
      started: fields.length >= 20 && /^\d{1,20}$/.test(fields[19]) ? fields[19] : null,
    });
  }
  return { owners, processes, uid };
}

function parseRemoteSockets(reply, info) {
  const [tables = '', owners = ''] = String(reply).split('jovterm-split\n');
  const sockets = parseProcNet(tables);
  const known = parseSocketOwners(owners, info);
  return sockets.map(({ inode, uid: socketUid, ...row }) => {
    const pid = inode !== '0' ? known.owners.get(inode) : undefined;
    const owner = pid != null ? known.processes.get(pid) : undefined;
    return {
      ...row, pid: pid ?? null, name: owner?.name ?? null, started: owner?.started ?? null, user: socketUid,
      canEnd: Boolean(owner?.started && pid > 1 && info.uid != null && owner.user === info.uid),
    };
  });
}

// Linux interfaces: /proc/net/dev counters, `ip -o addr` addresses, the default routes, /sys attributes
// (`grep -H` lines) and the resolver's name servers. `ip` may be missing; then addresses stay unknown.
function parseRemoteInterfaces(reply) {
  const [dev = '', addr = '', routes = '', attributes = '', resolv = ''] = String(reply).split('jovterm-split\n');
  const rows = new Map();
  for (const line of dev.split('\n')) {
    const match = /^\s*([^:\s]{1,32}):\s*(.*)$/.exec(line);
    if (!match || rows.size >= interfaceLimit) continue;
    const values = match[2].trim().split(/\s+/);
    rows.set(match[1], {
      id: text(match[1], 32), name: text(match[1], 32), description: '', type: match[1] === 'lo' ? 'Loopback' : 'Unknown',
      status: 'unknown', speed: null, mac: null, counters: counterPair(values[0], values[8]),
      addresses: [], gateways: [], dns: [],
    });
  }
  const known = addr.trim() !== '';
  for (const line of addr.split('\n')) {
    const match = /^\d+:\s+([^\s:@]+)(?:@\S+)?\s+inet6?\s+([0-9a-f.:]+)\/(\d{1,3})/i.exec(line);
    const row = match && rows.get(match[1]);
    const clean = match && address(match[2]);
    if (row && clean && row.addresses.length < addressLimit) row.addresses.push(clean + '/' + match[3]);
  }
  for (const line of routes.split('\n')) {
    const match = /^default via (\S+) dev (\S+)/.exec(line.trim());
    const row = match && rows.get(match[2]);
    const clean = match && address(match[1]);
    if (row && clean && row.gateways.length < 8) row.gateways.push(clean);
  }
  for (const line of attributes.split('\n')) {
    const match = /^\/sys\/class\/net\/([^/]{1,32})\/(operstate|address|speed|type):(.*)$/.exec(line.trim());
    const row = match && rows.get(match[1]);
    if (!row) continue;
    const value = match[3].trim();
    if (match[2] === 'operstate') row.status = /^[a-z]{1,16}$/.test(value) ? value : 'unknown';
    if (match[2] === 'address' && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value) && value !== '00:00:00:00:00:00') row.mac = value.toUpperCase();
    if (match[2] === 'speed' && /^\d{1,7}$/.test(value) && Number(value) > 0) row.speed = Number(value) * 1e6;
    // ARPHRD types: 1 Ethernet, 772 loopback, 801 Wi-Fi (rarely reported), 65534 tunnels without hardware.
    if (match[2] === 'type') row.type = { 1: 'Ethernet', 772: 'Loopback', 801: 'Wi-Fi', 65534: 'Tunnel' }[value] || row.type;
  }
  const dns = resolv.split('\n').map(line => /^nameserver\s+(\S+)/.exec(line.trim())?.[1]).map(address).filter(Boolean).slice(0, 8);
  for (const row of rows.values()) {
    if (row.name === 'lo') row.status = 'up';
    if (row.status === 'unknown' && row.addresses.length) row.status = 'up';
    if (row.gateways.length) row.dns = dns;
    if (!known) row.addresses = null;
  }
  return [...rows.values()];
}

module.exports = {
  socketLimit, parseSockets, parseInterfaces, interfaceRates, procAddress, parseProcNet, parseSocketOwners,
  parseRemoteSockets, parseRemoteInterfaces,
};
