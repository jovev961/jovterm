'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');

const system = process.env.SystemRoot || 'C:\\Windows';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const localPathPattern = /^[a-z]:[\\/][^\x00-\x1f<>"|?*:]*$/i;

function isId(value) {
  return typeof value === 'string' && uuidPattern.test(value);
}

function isLocalPath(value) {
  return typeof value === 'string' && value.length <= 4096 && localPathPattern.test(value) && !/[\\/]\.\.(?:[\\/]|$)/.test(value.slice(3));
}

// Runs a program with an argument array and bounded output. Never uses a shell.
function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: options.timeout ?? 15000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

const located = new Map();
// Resolves an executable on PATH once. Returns null when it is not installed.
function which(name) {
  if (!located.has(name)) {
    located.set(name, run(path.join(system, 'System32', 'where.exe'), [name], { timeout: 5000 })
      .then(({ stdout }) => stdout.split(/\r?\n/).map(line => line.trim()).find(line => /\.(exe|cmd|bat)$/i.test(line)) || null)
      .catch(() => null));
  }
  return located.get(name);
}

function errorText(error, fallback) {
  const text = String(error?.stderr || error?.message || fallback || 'The operation failed.').trim();
  return text.split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 600);
}

function powershellPath() {
  return path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function encodeScript(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

module.exports = { system, isId, isLocalPath, run, which, errorText, powershellPath, encodeScript };
