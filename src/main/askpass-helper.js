'use strict';
// SSH_ASKPASS helper.
//
// Windows: OpenSSH starts the app executable as `<exe> "<prompt>"` with ELECTRON_RUN_AS_NODE=1 and
// NODE_OPTIONS=--require <this file>, so this runs before Node loads a main module. Node turns that argument into
// an absolute path, so the exact prompt is read back from the process command line. The prompt goes to JovTerm
// over a per-launch named pipe with a token; the answer is printed for ssh and never written anywhere else.
//
// Elsewhere: OpenSSH runs askpass.sh (askpass.js), which runs the app executable as Node with this file as the
// main module and the prompt in JOVTERM_ASKPASS_PROMPT. The prompt goes over JovTerm's Unix socket with the token.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Splits a Windows command line the way CommandLineToArgvW does.
function splitCommandLine(line) {
  const args = [];
  let index = 0;
  // The program name ends at the next space, or at the closing quote; it has no escapes.
  if (line[0] === '"') {
    const end = line.indexOf('"', 1);
    args.push(line.slice(1, end < 0 ? line.length : end));
    index = end < 0 ? line.length : end + 1;
  } else {
    const match = /^[^ \t]*/.exec(line)[0];
    args.push(match);
    index = match.length;
  }
  let current = null;
  let quoted = false;
  while (index < line.length) {
    const char = line[index];
    if (!quoted && (char === ' ' || char === '\t')) {
      if (current !== null) { args.push(current); current = null; }
      index++;
      continue;
    }
    if (current === null) current = '';
    if (char === '\\') {
      let count = 0;
      while (line[index] === '\\') { count++; index++; }
      if (line[index] === '"') {
        current += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) { current += '"'; index++; }
      } else current += '\\'.repeat(count);
      continue;
    }
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { current += '"'; index += 2; continue; }
      quoted = !quoted;
      index++;
      continue;
    }
    current += char;
    index++;
  }
  if (current !== null) args.push(current);
  return args;
}

function commandLine() {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=' + process.pid + '").CommandLine'],
  { encoding: 'utf8', windowsHide: true, timeout: 15000 }).replace(/\r?\n$/, '');
}

function ask(pipe, token, prompt) {
  const handle = fs.openSync(pipe, 'r+');
  try {
    fs.writeSync(handle, JSON.stringify({ token, prompt }) + '\n');
    const chunks = [];
    const buffer = Buffer.alloc(4096);
    let total = 0;
    while (true) {
      const count = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (!count) break;
      chunks.push(Buffer.from(buffer.subarray(0, count)));
      total += count;
      if (buffer.subarray(0, count).includes(10) || total > 65536) break;
    }
    const reply = JSON.parse(Buffer.concat(chunks).toString('utf8').split('\n')[0]);
    return typeof reply.answer === 'string' ? reply.answer : null;
  } finally {
    fs.closeSync(handle);
  }
}

function main() {
  const { JOVTERM_ASKPASS_PIPE: pipe, JOVTERM_ASKPASS_TOKEN: token } = process.env;
  if (!pipe || !token || !/^\\\\\.\\pipe\\jovterm-askpass-[0-9a-f-]{36}$/.test(pipe)) process.exit(1);
  let answer = null;
  try {
    const args = splitCommandLine(commandLine());
    if (args.length === 2) answer = ask(pipe, token, args[1].slice(0, 4096));
  } catch {
    answer = null;
  }
  if (answer === null) process.exit(1);
  fs.writeSync(1, answer + '\n');
  process.exit(0);
}

// The socket askpass.js made: `<temporary>/jovterm-askpass-XXXXXX/socket`.
function validSocket(value) {
  return typeof value === 'string' && path.isAbsolute(value) && value.length < 1024 && path.basename(value) === 'socket' &&
    /^jovterm-askpass-[A-Za-z0-9]{6}$/.test(path.basename(path.dirname(value)));
}

function askSocket(socketPath, token, prompt) {
  return new Promise(resolve => {
    let data = '';
    const socket = net.connect(socketPath);
    const finish = answer => { socket.destroy(); resolve(answer); };
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ token, prompt }) + '\n'));
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > 65536) return finish(null);
      if (!data.includes('\n')) return;
      try {
        const reply = JSON.parse(data.slice(0, data.indexOf('\n')));
        finish(typeof reply.answer === 'string' ? reply.answer : null);
      } catch {
        finish(null);
      }
    });
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
  });
}

async function mainPosix() {
  const { JOVTERM_ASKPASS_SOCKET: socketPath, JOVTERM_ASKPASS_TOKEN: token, JOVTERM_ASKPASS_PROMPT: prompt } = process.env;
  if (!validSocket(socketPath) || !token) process.exit(1);
  const answer = await askSocket(socketPath, token, String(prompt).slice(0, 4096));
  if (answer === null) process.exit(1);
  fs.writeSync(1, answer + '\n');
  process.exit(0);
}

// Acts only when started as the askpass program itself: the app executable with exactly one argument.
// Anything else that inherits the environment (a ProxyCommand, a test double) is left alone.
if (process.platform === 'win32') {
  if (require.main === undefined && process.env.SSH_ASKPASS === process.execPath && process.argv.length === 2) main();
} else if (require.main === module && typeof process.env.JOVTERM_ASKPASS_PROMPT === 'string') {
  mainPosix();
}

module.exports = { splitCommandLine, validSocket };
