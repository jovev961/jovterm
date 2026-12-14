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
// `input` is written to standard input; `encoding: 'buffer'` returns stdout as a Buffer.
// `onSpawn(child)` and `onStderr(text)` let callers track the process and stream its progress.
function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      windowsHide: true,
      timeout: options.timeout ?? 15000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding: options.encoding ?? 'utf8',
    }, (error, stdout, stderr) => {
      if (Buffer.isBuffer(stderr)) stderr = stderr.toString('utf8');
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? undefined);
    }
    // Progress readers see standard error as it arrives; the buffered copy above is unchanged.
    if (options.onStderr && child.stderr) child.stderr.on('data', chunk => options.onStderr(String(chunk)));
    options.onSpawn?.(child);
  });
}

const located = new Map();
// Resolves an executable on PATH once. Returns null when it is not installed. `fresh` looks again, for a
// Retry after the program was installed.
function which(name, fresh = false) {
  if (fresh) located.delete(name);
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

// One word for a POSIX shell: single-quoted, so nothing in it expands. Commands sent to an SSH host are one
// line, so line breaks and NUL are refused.
function posixQuote(value) {
  const text = String(value);
  if (/[\0\r\n]/.test(text)) throw new Error('Text sent to an SSH host cannot contain line breaks.');
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

function powershellPath() {
  return path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function encodeScript(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

// A new item's path in a local folder. Windows refuses reserved device names and names ending in a dot or space.
function localChildPath(directory, name) {
  if (!isLocalPath(directory) || typeof name !== 'string' || !name || name.length > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    throw new Error('Enter a valid file or folder name.');
  }
  return path.join(directory, name);
}

module.exports = { system, isId, isLocalPath, localChildPath, run, which, errorText, powershellPath, encodeScript, posixQuote };
