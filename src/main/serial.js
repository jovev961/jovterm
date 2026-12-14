'use strict';
const childProcess = require('node:child_process');
const { isId, powershellPath, encodeScript } = require('./util');

const maxPorts = 8;
const outputLimit = 64 * 1024;
// Opening a port normally takes well under a second; a bridge that never answers is stopped.
const openTimeout = 10000;

// Bridges one serial port over stdin/stdout using base64 lines. The loop waits on
// both the port read and stdin without polling, so an idle connection uses no CPU.
const bridge = String.raw`
param()
$ErrorActionPreference = 'Stop'
$config = [Environment]::GetEnvironmentVariable('JOVTERM_SERIAL') -split ','
$parity = [IO.Ports.Parity]$config[3]
$stop = [IO.Ports.StopBits]$config[4]
$port = New-Object IO.Ports.SerialPort $config[0], ([int]$config[1]), $parity, ([int]$config[2]), $stop
$port.Handshake = [IO.Ports.Handshake]$config[5]
$port.DtrEnable = $config[6] -eq '1'
$port.RtsEnable = $config[6] -eq '1'
# Failures go to stdout as one E line: PowerShell wraps stderr in CLIXML when it is redirected.
try { $port.Open() } catch { [Console]::Out.WriteLine('E' + $_.Exception.Message); [Console]::Out.Flush(); exit 3 }
$utf8 = New-Object Text.UTF8Encoding $false
$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$out.AutoFlush = $true
$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$out.WriteLine('OPEN')
$buffer = New-Object byte[] 8192
$stream = $port.BaseStream
$readTask = $stream.ReadAsync($buffer, 0, $buffer.Length)
$lineTask = $in.ReadLineAsync()
try {
  while ($true) {
    $index = [Threading.Tasks.Task]::WaitAny(@($readTask, $lineTask))
    if ($index -eq 0) {
      $count = $readTask.Result
      if ($count -gt 0) { $out.WriteLine('D' + [Convert]::ToBase64String($buffer, 0, $count)) }
      $readTask = $stream.ReadAsync($buffer, 0, $buffer.Length)
    } else {
      $line = $lineTask.Result
      if ($null -eq $line) { break }
      if ($line.Length -gt 0) {
        $bytes = [Convert]::FromBase64String($line)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
      }
      $lineTask = $in.ReadLineAsync()
    }
  }
} catch {
  $problem = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
  $out.WriteLine('E' + $problem)
  exit 4
} finally {
  $port.Close()
}
`;

const parities = ['None', 'Odd', 'Even', 'Mark', 'Space'];
const stopBits = { 1: 'One', 1.5: 'OnePointFive', 2: 'Two' };
const handshakes = ['None', 'XOnXOff', 'RequestToSend', 'RequestToSendXOnXOff'];

function settingsFor(options) {
  const port = String(options?.port || '');
  const baud = Number(options?.baud);
  const dataBits = Number(options?.dataBits ?? 8);
  if (!/^COM\d{1,3}$/i.test(port)) throw new Error('Choose a COM port.');
  if (!Number.isInteger(baud) || baud < 50 || baud > 4000000) throw new Error('Choose a supported baud rate.');
  if (![5, 6, 7, 8].includes(dataBits)) throw new Error('Choose 5 to 8 data bits.');
  const parity = parities.includes(options?.parity) ? options.parity : 'None';
  const stop = stopBits[options?.stopBits] || 'One';
  const handshake = handshakes.includes(options?.flow) ? options.flow : 'None';
  return [port.toUpperCase(), baud, dataBits, parity, stop, handshake, options?.dtr === false ? '0' : '1'].join(',');
}

module.exports = function registerSerial({ handle, send, helper, spawn = childProcess.spawn, timeout = openTimeout }) {
  const connections = new Map();

  function close(id) {
    const entry = connections.get(id);
    if (!entry) return;
    connections.delete(id);
    clearTimeout(entry.timer);
    clearTimeout(entry.opening);
    try { entry.child.stdin.end(); } catch {}
    setTimeout(() => { if (entry.child.exitCode === null) entry.child.kill(); }, 1500).unref();
  }

  handle('serial:list', async () => {
    helper.acquire();
    try {
      const text = await helper.request('serial', 15000);
      return text.split('\x1e').map(record => record.split('\t')).filter(([port]) => /^COM\d+$/i.test(port || ''))
        .map(([port, name]) => ({ port, name: name || port }))
        .sort((a, b) => Number(a.port.slice(3)) - Number(b.port.slice(3)));
    } finally {
      helper.release();
    }
  });
  handle('serial:open', (id, options) => {
    if (!isId(id) || connections.has(id)) return;
    if (connections.size >= maxPorts) throw new Error('Close another serial connection first.');
    const config = settingsFor(options);
    const port = config.split(',')[0];
    for (const entry of connections.values()) {
      if (entry.port === port) throw new Error(port + ' is already open in another serial monitor.');
    }
    return new Promise((resolve, reject) => {
      const child = spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeScript(bridge)], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, JOVTERM_SERIAL: config },
      });
      const entry = { child, port, chunks: [], length: 0, timer: undefined, opening: undefined, opened: false, stderr: '' };
      connections.set(id, entry);
      entry.opening = setTimeout(() => {
        if (entry.opened) return;
        entry.problem = port + ' did not respond.';
        child.kill();
      }, timeout);
      let buffer = '';
      const flush = () => {
        entry.timer = undefined;
        if (!entry.length) return;
        const data = Buffer.concat(entry.chunks);
        entry.chunks = [];
        entry.length = 0;
        if (connections.get(id) === entry) send('serial:data', id, data.toString('base64'));
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, index).replace(/\r$/, '');
          buffer = buffer.slice(index + 1);
          if (line === 'OPEN') {
            entry.opened = true;
            clearTimeout(entry.opening);
            resolve(port);
          } else if (line[0] === 'E') {
            entry.problem = line.slice(1, 500).replace(/[\x00-\x1f]/g, ' ').trim()
              .replace(/^Exception calling "\w+" with "\d+" argument\(s\): "(.*)"$/, '$1');
          } else if (line[0] === 'D') {
            const bytes = Buffer.from(line.slice(1), 'base64');
            entry.chunks.push(bytes);
            entry.length += bytes.length;
            if (entry.length >= outputLimit) flush();
            else entry.timer ??= setTimeout(flush, 16);
          }
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => { entry.stderr = (entry.stderr + chunk).slice(-2000); });
      child.stdin.on('error', () => {});
      child.on('error', error => {
        clearTimeout(entry.opening);
        if (connections.get(id) === entry && !entry.opened) connections.delete(id);
        reject(error);
      });
      child.on('exit', code => {
        clearTimeout(entry.timer);
        clearTimeout(entry.opening);
        // stderr is a fallback; CLIXML progress records from PowerShell are not a message.
        const fallback = entry.stderr.includes('CLIXML') || entry.stderr.includes('<Objs') ? '' : entry.stderr.trim().split(/\r?\n/).pop();
        const message = entry.problem || fallback || '';
        if (!entry.opened) {
          if (connections.get(id) === entry) connections.delete(id);
          reject(new Error(message ? 'Could not open ' + port + '. ' + message : 'Could not open ' + port + '.'));
          return;
        }
        if (connections.get(id) === entry) {
          flush();
          connections.delete(id);
          send('serial:closed', id, code ? message || 'The connection ended.' : null);
        }
      });
    });
  });
  handle('serial:write', (id, base64) => {
    if (!isId(id) || typeof base64 !== 'string' || base64.length > 1024 * 1024 || !/^[a-z0-9+/]*={0,2}$/i.test(base64)) return;
    const entry = connections.get(id);
    if (entry?.opened) entry.child.stdin.write(base64 + '\n');
  });
  handle('serial:close', id => {
    if (isId(id)) close(id);
  });

  return {
    stopAll() {
      for (const id of [...connections.keys()]) close(id);
    },
    stats: () => ({ connections: connections.size }),
  };
};
module.exports.settingsFor = settingsFor;
