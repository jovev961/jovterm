'use strict';
const net = require('node:net');
const { spawn: spawnProcess } = require('node:child_process');
const { isId, powershellPath, encodeScript, posixQuote } = require('./util');

// Reachability checks for the Network block: ping a host, or open a TCP connection to one port. On this
// PC ping runs a short-lived PowerShell with .NET's Ping (statuses are enum names, not localized text)
// and the TCP test uses Node's socket directly. On an SSH host both run through the block's monitoring
// lease as one ssh command. One check per block, at most four at once; Cancel and closing the block end it.
const attempts = 4;
const maxRunning = 4;
const replyLimit = 64 * 1024;

const pingScript = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:JOVTERM_PING_HOST
$ping = New-Object Net.NetworkInformation.Ping
for ($i = 0; $i -lt ${attempts}; $i++) {
  if ($i) { Start-Sleep -Milliseconds 500 }
  try {
    $reply = $ping.Send($target, 1000)
    [Console]::Out.WriteLine("reply $($reply.Status) $($reply.RoundtripTime) $($reply.Address)")
  } catch {
    [Console]::Out.WriteLine('reply Unresolved 0')
    break
  }
  [Console]::Out.Flush()
}
`;

// A host name, an IPv4 address or an IPv6 address (without brackets). Never starts with '-'.
function validHost(value) {
  if (typeof value !== 'string' || !value || value.length > 253) return false;
  if (net.isIP(value)) return true;
  return /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(value);
}

const validPort = value => Number.isInteger(value) && value >= 1 && value <= 65535;

const statusText = {
  Success: 'reply', TimedOut: 'timeout', DestinationHostUnreachable: 'unreachable', DestinationNetworkUnreachable: 'unreachable',
  DestinationUnreachable: 'unreachable', Unresolved: 'unresolved',
};

// One `reply <Status> <ms> <address>` line from the local ping script.
function parseLocalPing(line) {
  const match = /^reply (\w{1,40}) (\d{1,6})(?: (\S{1,64}))?$/.exec(line.trim());
  if (!match) return null;
  const status = statusText[match[1]] || 'failed';
  const address = match[3] && net.isIP(match[3]) ? match[3] : null;
  return { status, ms: status === 'reply' ? Number(match[2]) : null, address };
}

// One line of Linux ping output: `64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=0.42 ms`, or an error line.
function parseRemotePing(line) {
  const text = line.trim();
  const time = /time[=<]([\d.]{1,10}) ?ms/.exec(text);
  if (time && /\bfrom\b/.test(text)) {
    const address = /\bfrom ([0-9a-f.:]{2,45})/i.exec(text)?.[1]?.replace(/:$/, '');
    return { status: 'reply', ms: Number(time[1]), address: address && net.isIP(address) ? address : null };
  }
  if (/unreachable/i.test(text)) return { status: 'unreachable', ms: null, address: null };
  return null;
}

// macOS ping: reply lines read like Linux ones; a lost reply prints `Request timeout for icmp_seq 0`.
function parseMacPing(line) {
  if (/^Request timeout for icmp_seq/.test(line.trim())) return { status: 'timeout', ms: null, address: null };
  return parseRemotePing(line);
}

module.exports = function registerNetwork({ handle, send, sshExec, sshKeyFor, spawn = spawnProcess, connect = net.connect, platform = process.platform }) {
  const mac = platform === 'darwin';
  const running = new Map();

  function finish(id, entry) {
    if (running.get(id) === entry) running.delete(id);
  }

  function localPing(id, host) {
    return new Promise((resolve, reject) => {
      const replies = [];
      let buffer = '';
      let child;
      let unresolved = false;
      try {
        child = mac
          // macOS: the system ping (ping6 for an IPv6 address), one second per reply; stderr carries name errors.
          ? spawn(net.isIPv6(host) ? '/sbin/ping6' : '/sbin/ping', net.isIPv6(host) ? ['-n', '-c', String(attempts), '-i', '1', '--', host]
            : ['-n', '-c', String(attempts), '-W', '1000', '--', host], {
            stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
          })
          : spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeScript(pingScript)], {
            windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JOVTERM_PING_HOST: host },
          });
      } catch (error) { reject(error); return; }
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', chunk => { if (/cannot resolve|unknown host/i.test(chunk)) unresolved = true; });
      const entry = { stop: () => { entry.cancelled = true; try { child.kill(); } catch {} } };
      running.set(id, entry);
      const timer = setTimeout(entry.stop, 20000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > replyLimit) { entry.stop(); return; }
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
          const reply = mac ? parseMacPing(buffer.slice(0, index)) : parseLocalPing(buffer.slice(0, index));
          buffer = buffer.slice(index + 1);
          if (reply && replies.length < attempts) { replies.push(reply); send('network:probe-reply', id, reply); }
        }
      });
      child.once('error', error => { clearTimeout(timer); finish(id, entry); reject(new Error('Ping could not start: ' + error.message)); });
      child.once('close', () => {
        clearTimeout(timer);
        finish(id, entry);
        if (mac && !entry.cancelled) {
          if (!replies.length && unresolved) replies.push({ status: 'unresolved', ms: null, address: null });
          else while (replies.length < attempts) replies.push({ status: 'timeout', ms: null, address: null });
        }
        resolve({ cancelled: Boolean(entry.cancelled), replies });
      });
    });
  }

  function localTcp(id, host, port) {
    return new Promise(resolve => {
      const started = performance.now();
      const socket = connect({ host, port });
      const entry = {};
      const done = result => {
        if (entry.done) return;
        entry.done = true;
        clearTimeout(timer);
        socket.destroy();
        finish(id, entry);
        resolve(result);
      };
      entry.stop = () => done({ cancelled: true });
      running.set(id, entry);
      const timer = setTimeout(() => done({ open: false, reason: 'timeout' }), 3000);
      socket.once('connect', () => done({ open: true, ms: Math.round(performance.now() - started), address: net.isIP(socket.remoteAddress || '') ? socket.remoteAddress : null }));
      socket.once('error', error => done({
        open: false,
        reason: { ECONNREFUSED: 'refused', ENOTFOUND: 'unresolved', EAI_AGAIN: 'unresolved', ETIMEDOUT: 'timeout', EHOSTUNREACH: 'unreachable', ENETUNREACH: 'unreachable' }[error.code] || 'failed',
      }));
    });
  }

  function remote(id, key, command, onLine) {
    return new Promise(resolve => {
      let buffer = '';
      let output = '';
      const entry = {};
      let stream;
      const timer = setTimeout(() => entry.stop(), 20000);
      entry.stop = () => { entry.cancelled = true; stream?.stop(); };
      running.set(id, entry);
      try {
        stream = sshExec.stream(key, command, {
          onData: chunk => {
            buffer += String(chunk);
            output += String(chunk);
            if (output.length > replyLimit) { entry.stop(); return; }
            let index;
            while ((index = buffer.indexOf('\n')) !== -1) {
              onLine(buffer.slice(0, index));
              buffer = buffer.slice(index + 1);
            }
          },
          onExit: (code, stderr) => {
            clearTimeout(timer);
            if (buffer) onLine(buffer);
            finish(id, entry);
            resolve({ cancelled: Boolean(entry.cancelled), code, output, stderr: String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300) });
          },
        });
      } catch (error) {
        clearTimeout(timer);
        finish(id, entry);
        resolve({ code: null, output: '', stderr: String(error?.message || error) });
      }
    });
  }

  async function remotePing(id, key, host) {
    const replies = [];
    const result = await remote(id, key, 'command -v ping >/dev/null 2>&1 || { echo jovterm-noping; exit 0; }; exec ping -n -c ' + attempts + ' -W 1 -- ' + posixQuote(host) + ' 2>&1', line => {
      const reply = parseRemotePing(line);
      if (reply && replies.length < attempts) { replies.push(reply); send('network:probe-reply', id, reply); }
    });
    if (result.cancelled) return { cancelled: true, replies };
    if (result.output.includes('jovterm-noping')) throw new Error('ping is not installed on this host.');
    if (!replies.length && /unknown host|not known|bad address|Name or service/i.test(result.output)) return { replies: [{ status: 'unresolved', ms: null, address: null }] };
    if (!replies.length && result.code !== 0 && result.code !== 1) throw new Error(result.stderr || result.output.trim().split('\n').pop()?.slice(0, 300) || 'ping failed on this host.');
    while (replies.length < attempts) replies.push({ status: 'timeout', ms: null, address: null });
    return { replies };
  }

  async function remoteTcp(id, key, host, port) {
    const target = posixQuote(host);
    const command = [
      'if command -v nc >/dev/null 2>&1; then if nc -z -w 3 ' + target + ' ' + port + ' >/dev/null 2>&1; then echo jovterm-open; else echo jovterm-closed; fi;',
      'elif command -v bash >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then',
      'if timeout 3 bash -c \'exec 3<>"/dev/tcp/$1/$2"\' jovterm ' + target + ' ' + port + ' 2>/dev/null; then echo jovterm-open; else echo jovterm-closed; fi;',
      'else echo jovterm-notool; fi',
    ].join(' ');
    const result = await remote(id, key, command, () => {});
    if (result.cancelled) return { cancelled: true };
    if (result.output.includes('jovterm-notool')) throw new Error('Testing a port needs nc, or bash with timeout, on this host.');
    if (result.output.includes('jovterm-open')) return { open: true, ms: null, address: null };
    if (result.output.includes('jovterm-closed')) return { open: false, reason: 'closed' };
    throw new Error(result.stderr || 'The port test failed on this host.');
  }

  // `target` is null for this PC, or the block's monitoring lease on an SSH host.
  handle('network:probe', async (id, target, kind, host, port) => {
    if (!isId(id) || (kind !== 'ping' && kind !== 'tcp') || !validHost(host) || (kind === 'tcp' && !validPort(port))) {
      throw new Error('Enter a host name or IP address, and a port from 1 to 65535 for a port test.');
    }
    running.get(id)?.stop();
    if (running.size >= maxRunning) throw new Error('Wait for another reachability check to finish.');
    let key = null;
    if (target != null) {
      key = sshKeyFor(target);
      if (!key || !sshExec?.hasHost(key)) throw new Error('Not connected to this SSH host. Reopen the block to connect again.');
    }
    if (kind === 'ping') return key ? remotePing(id, key, host) : localPing(id, host);
    return key ? remoteTcp(id, key, host, port) : localTcp(id, host, port);
  });
  handle('network:cancel', id => { if (isId(id)) running.get(id)?.stop(); });

  return {
    stopAll() {
      for (const entry of [...running.values()]) entry.stop();
      running.clear();
    },
    stats: () => ({ running: running.size }),
  };
};

module.exports.validHost = validHost;
module.exports.parseLocalPing = parseLocalPing;
module.exports.parseRemotePing = parseRemotePing;
module.exports.parseMacPing = parseMacPing;
