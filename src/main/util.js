'use strict';
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const windows = process.platform === 'win32';
const system = process.env.SystemRoot || 'C:\\Windows';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const windowsPathPattern = /^[a-z]:[\\/][^\x00-\x1f<>"|?*:]*$/i;
const posixPathPattern = /^\/[^\x00-\x1f\x7f]*$/;

function isId(value) {
  return typeof value === 'string' && uuidPattern.test(value);
}

// A local absolute path for this platform: a drive path on Windows, a rooted path elsewhere.
// Parent segments and control characters are rejected on both.
function isLocalPath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.length > 4096) return false;
  if (platform === 'win32') return windowsPathPattern.test(value) && !/[\\/]\.\.(?:[\\/]|$)/.test(value.slice(3));
  return posixPathPattern.test(value) && !/\/\.\.(?:\/|$)/.test(value);
}

// The key two paths compare by. Windows paths are case-insensitive; elsewhere the file system decides,
// so paths compare exactly.
function pathKey(value, platform = process.platform) {
  return platform === 'win32' ? value.toLowerCase() : value;
}

// Runs a program with an argument array and bounded output. Never uses a shell.
// `input` is written to standard input; `encoding: 'buffer'` returns stdout as a Buffer.
// `onSpawn(child)` and `onStderr(text)` let callers track the process and stream its progress.
// `detached` starts the program in its own process group on POSIX, so it can be stopped with its children.
function run(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const settings = {
      windowsHide: true,
      timeout: options.timeout ?? 15000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      cwd: options.cwd,
      env: options.env ?? searchEnv(),
      encoding: options.encoding ?? 'utf8',
    };
    const done = (error, stdout, stderr) => {
      if (Buffer.isBuffer(stderr)) stderr = stderr.toString('utf8');
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    };
    // execFile does not pass `detached` on, so a program that needs its own process group is spawned here.
    const child = options.detached && !windows ? spawnGroup(file, args, settings, done) : execFile(file, args, settings, done);
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? undefined);
    }
    // Progress readers see standard error as it arrives; the buffered copy above is unchanged.
    if (options.onStderr && child.stderr) child.stderr.on('data', chunk => options.onStderr(String(chunk)));
    options.onSpawn?.(child);
  });
}

// The execFile contract (bounded output, timeout, error codes) for a program in its own process group.
function spawnGroup(file, args, settings, done) {
  const child = spawn(file, args, { cwd: settings.cwd, env: settings.env, detached: true, stdio: 'pipe' });
  const output = { stdout: [], stderr: [] };
  let size = 0;
  let failure;
  let finished = false;
  const stop = error => {
    failure ??= error;
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  };
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', chunk => {
      size += chunk.length;
      if (size > settings.maxBuffer) stop(Object.assign(new Error(name + ' maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }));
      else output[name].push(chunk);
    });
  }
  const timer = settings.timeout ? setTimeout(() => stop(Object.assign(new Error('Timed out.'), { killed: true, signal: 'SIGTERM' })), settings.timeout) : undefined;
  const text = name => {
    const buffer = Buffer.concat(output[name]);
    return settings.encoding === 'buffer' ? buffer : buffer.toString(settings.encoding);
  };
  const finish = (error, code, signal) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (!error && !failure && code !== 0) {
      error = Object.assign(new Error('Command failed: ' + file + ' ' + args.join(' ') + '\n' + text('stderr')), { code, signal, killed: Boolean(signal) });
    }
    done(failure || error || null, text('stdout'), text('stderr'));
  };
  child.on('error', error => finish(error));
  child.on('close', (code, signal) => finish(null, code, signal));
  return child;
}

// Stops a process and its children: the whole tree on Windows, the process group elsewhere
// (start it with `detached: true`).
function stopTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (windows) {
    run(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { timeout: 5000 }).catch(() => {});
    return;
  }
  const signal = name => { try { process.kill(-pid, name); return true; } catch { return false; } };
  if (signal('SIGTERM')) setTimeout(() => signal('SIGKILL'), 2000).unref();
}

// Apps started from the macOS Finder get a minimal PATH. Tools installed with Homebrew or similar are
// found through the PATH that the user's login shell sets up, read once and cached.
const extraDirectories = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
let resolvedPath;

function mergePath(...lists) {
  return [...new Set(lists.flatMap(list => String(list || '').split(':')).filter(entry => entry.startsWith('/')))].join(':');
}

function loginPath() {
  if (windows) return Promise.resolve(process.env.PATH || '');
  resolvedPath ??= new Promise(resolve => {
    const shell = process.env.SHELL && path.isAbsolute(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
    const marker = '__JOVTERM_PATH__';
    execFile(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], {
      timeout: 3000, maxBuffer: 256 * 1024, encoding: 'utf8', env: { ...process.env, TERM: 'dumb' },
    }, (error, stdout) => {
      const found = !error && new RegExp(marker + '(.*?)' + marker, 's').exec(stdout || '')?.[1];
      resolve(mergePath(found, process.env.PATH, extraDirectories.join(':')));
    });
  });
  return resolvedPath;
}

// The environment for helper programs: on POSIX, PATH includes the login shell's entries once known.
let searchPath;
// Windows: a tool installed while JovTerm runs adds its folder to the PATH in the registry, which a running
// process never sees. refreshWindowsPath reads the machine and user PATH again and appends the folders the
// PATH JovTerm started with lacks; new shells and tool lookups then use it. It runs when Windows announces
// an environment change (installers and setx do) and when a lookup is retried.
let windowsPath;
let pathRefresh;

// Joins semicolon lists in order, dropping empty and repeated folders (case and trailing slash ignored).
function joinWindowsPath(...lists) {
  const seen = new Set();
  const result = [];
  for (const entry of lists.flatMap(list => String(list || '').split(';'))) {
    const folder = entry.trim();
    const key = folder.toLowerCase().replace(/[\\/]+$/, '');
    if (!folder || seen.has(key)) continue;
    seen.add(key);
    result.push(folder);
  }
  return result.join(';');
}

// The Path value from `reg query` output, with %NAME% expanded from `env` (an unknown name stays as written).
function registryPath(output, env = process.env) {
  const value = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(String(output || ''))?.[1]?.trim() || '';
  return value.replace(/%([^%;]+)%/g, (text, name) => {
    const key = Object.keys(env).find(item => item.toLowerCase() === name.toLowerCase());
    return key ? env[key] : text;
  });
}

function refreshWindowsPath() {
  if (!windows) return Promise.resolve();
  const reg = path.join(system, 'System32', 'reg.exe');
  const read = key => run(reg, ['query', key, '/v', 'Path'], { timeout: 5000, env: process.env }).then(({ stdout }) => registryPath(stdout), () => '');
  pathRefresh ??= Promise.all([read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'), read('HKCU\\Environment')])
    .then(([machine, user]) => {
      const next = joinWindowsPath(process.env.PATH, machine, user);
      if (next === (windowsPath ?? joinWindowsPath(process.env.PATH))) return;
      windowsPath = next;
      located.clear();
    })
    .finally(() => { pathRefresh = undefined; });
  return pathRefresh;
}

// A copy of `env` with its PATH replaced, keeping the variable's own spelling (Windows writes it as Path).
function withWindowsPath(env, value) {
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path') || 'Path';
  return { ...env, [key]: value };
}

function searchEnv() {
  if (windows) return windowsPath ? withWindowsPath(process.env, windowsPath) : process.env;
  return { ...process.env, PATH: searchPath || mergePath(process.env.PATH, extraDirectories.join(':')) };
}

const located = new Map();
// Resolves an executable on PATH once. Returns null when it is not installed. `fresh` looks again, for a
// Retry after the program was installed.
function which(name, fresh = false) {
  if (fresh) {
    located.delete(name);
    if (windows) return refreshWindowsPath().then(() => which(name));
  }
  if (!located.has(name)) {
    located.set(name, windows
      ? run(path.join(system, 'System32', 'where.exe'), [name], { timeout: 5000 })
        .then(({ stdout }) => stdout.split(/\r?\n/).map(line => line.trim()).find(line => /\.(exe|cmd|bat)$/i.test(line)) || null)
        .catch(() => null)
      : loginPath().then(value => {
        searchPath = value;
        return findExecutable(name, value);
      }));
  }
  return located.get(name);
}

// Folders where command-line tools are installed outside Windows, for a tool installed after JovTerm started:
// Homebrew on Apple silicon and Intel, then the user's own bin folders.
function posixToolDirectories(env = process.env) {
  const home = typeof env.HOME === 'string' && env.HOME.startsWith('/') ? env.HOME : null;
  return ['/opt/homebrew/bin', '/usr/local/bin', ...(home ? [path.posix.join(home, '.local', 'bin'), path.posix.join(home, 'bin')] : [])];
}

function findExecutable(name, searchList) {
  if (!/^[a-z0-9_.+-]+$/i.test(name)) return null;
  for (const directory of String(searchList).split(':')) {
    if (!directory.startsWith('/')) continue;
    const candidate = path.join(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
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

// OpenSSH: the copy Windows ships in System32, and the system one elsewhere. Every ssh launch goes through this.
function sshProgram(platform = process.platform) {
  return platform === 'win32' ? path.win32.join(system, 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh';
}

function powershellPath() {
  return path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function encodeScript(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

// A file or folder name. Windows forbids reserved characters, device names and trailing dots or spaces;
// other systems forbid only the separator and NUL. Control characters and . or .. are rejected everywhere.
function validName(name, platform = process.platform) {
  if (typeof name !== 'string' || !name || name.length > 255 || /[\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..') return false;
  if (platform !== 'win32') return !name.includes('/');
  return !/[\\/:*?"<>|]/.test(name) && !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

// A new item's path in a local folder.
function localChildPath(directory, name) {
  if (!isLocalPath(directory) || !validName(name)) throw new Error('Enter a valid file or folder name.');
  return path.join(directory, name);
}

function homeDirectory() {
  return os.homedir();
}

module.exports = {
  system, isId, isLocalPath, pathKey, validName, localChildPath, run, stopTree, which, findExecutable, posixToolDirectories, loginPath, searchEnv, mergePath, refreshWindowsPath, joinWindowsPath, registryPath, withWindowsPath,
  errorText, sshProgram, powershellPath, encodeScript, posixQuote, homeDirectory,
};
