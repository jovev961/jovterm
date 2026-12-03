'use strict';
const path = require('node:path');
const os = require('node:os');
const { isIP } = require('node:net');
const pty = require('node-pty');
const { system, isId, which } = require('./util');

const outputIntervalMs = 4;
const outputBatchLimit = 16 * 1024;
const profiles = {
  powershell: [path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoLogo', '-NoExit', '-Command',
    '$global:JovTermOriginalPrompt = $function:prompt; function global:prompt { ' +
    '$text = & $global:JovTermOriginalPrompt; ' +
    'if ($PWD.Provider.Name -eq "FileSystem") { ' +
    '[Console]::Write(([string][char]27 + "]9;9;" + $PWD.ProviderPath + [char]7)) }; $text }',
  ]],
  cmd: [path.join(system, 'System32/cmd.exe'), []],
  wsl: [path.join(system, 'System32/wsl.exe'), []],
};
const containerShells = ['sh', 'bash', 'ash', 'zsh'];

function sshArgs(profile) {
  const { host, user, port } = profile || {};
  if (typeof host !== 'string' || (!/^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(host) && isIP(host) !== 6) ||
      (user != null && typeof user !== 'string') || (user && !/^[a-z0-9_.\\-]{1,128}$/i.test(user)) ||
      (port != null && port !== '' && (!Number.isInteger(port) || port < 1 || port > 65535))) {
    throw new Error('Enter a valid SSH host, username, and port.');
  }
  return [...(port ? ['-p', String(port)] : []), ...(user ? ['-l', user] : []), '--', host];
}

function validContainer(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(value);
}

// Finds the most recent working-directory report in a chunk of shell output.
// PowerShell and cmd report OSC 9;9, and many Unix shells report OSC 7.
function scanDirectory(data) {
  if (data.indexOf('\x1b]') === -1) return undefined;
  let found;
  const pattern = /\x1b\](?:9;9;([^\x07\x1b]{1,4096})|7;file:\/\/([^/\x07\x1b]*)(\/[^\x07\x1b]{0,4096}))(?:\x07|\x1b\\)/g;
  for (const match of data.matchAll(pattern)) {
    if (match[1]) found = match[1];
    else if (!match[2] || match[2] === 'localhost') {
      try {
        const decoded = decodeURIComponent(match[3]);
        if (/^\/[a-z]:\//i.test(decoded)) found = decoded.slice(1).replaceAll('/', '\\');
      } catch {}
    }
  }
  return found && /^[a-z]:[\\/]/i.test(found) ? found : undefined;
}

function terminalOutput(send) {
  let chunks = [];
  let length = 0;
  let timer;
  let lastSend = -Infinity;

  function deliver(text) {
    lastSend = performance.now();
    send(text);
  }

  function dispose() {
    clearTimeout(timer);
    timer = undefined;
    chunks = [];
    length = 0;
  }

  function flush() {
    const text = chunks.join('');
    dispose();
    if (text) deliver(text);
  }

  function write(data) {
    if (!data.length) return;
    const remaining = outputIntervalMs - (performance.now() - lastSend);
    if (remaining <= 0 || length + data.length >= outputBatchLimit) {
      flush();
      deliver(data);
      return;
    }
    chunks.push(data);
    length += data.length;
    timer ??= setTimeout(flush, Math.ceil(remaining));
  }

  return { write, flush, dispose };
}

module.exports = function registerTerminals({ handle, send, grants }) {
  const sessions = new Map();

  function stop(id) {
    const entry = sessions.get(id);
    if (!entry) return;
    sessions.delete(id);
    grants.removeSession(id);
    entry.output.dispose();
    entry.session.kill();
  }

  async function definition(options) {
    if (options.ssh) return [path.join(system, 'System32/OpenSSH/ssh.exe'), sshArgs(options.ssh)];
    if (options.container) {
      const { id, shell } = options.container;
      if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
      const docker = await which('docker');
      if (!docker) throw new Error('Docker CLI was not found on PATH.');
      return [docker, ['exec', '-it', id, shell]];
    }
    if (!Object.hasOwn(profiles, options.profile)) throw new Error('Unknown shell profile.');
    return profiles[options.profile];
  }

  handle('term:start', async (id, options) => {
    if (!isId(id) || sessions.has(id) || !options || typeof options !== 'object') return;
    const cols = Math.max(2, Math.min(1000, Number(options.cols) || 80));
    const rows = Math.max(1, Math.min(500, Number(options.rows) || 24));
    const [exe, args] = await definition(options);
    if (sessions.has(id)) return;
    const local = !options.ssh && !options.container;
    const { directory } = options;
    const linuxDirectory = local && options.profile === 'wsl' && typeof directory === 'string' && directory.startsWith('/');
    const cwd = !linuxDirectory && typeof directory === 'string' && path.isAbsolute(directory) ? directory : os.homedir();
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
    if (options.profile === 'cmd' && local) env.PROMPT = '$e]9;9;$P$e\\' + (env.PROMPT || '$P$G');
    const session = pty.spawn(exe, linuxDirectory ? [...args, '--cd', directory] : args, {
      name: 'xterm-256color', cols, rows, cwd, env,
    });
    const entry = {
      session,
      output: terminalOutput(data => {
        if (sessions.get(id) === entry) send('term:data', id, data);
      }),
    };
    sessions.set(id, entry);
    if (local && !linuxDirectory) grants.setSession(id, cwd);
    session.onData(data => {
      if (sessions.get(id) !== entry) return;
      if (local) {
        const reported = scanDirectory(data);
        if (reported) grants.setSession(id, reported);
      }
      entry.output.write(data);
    });
    session.onExit(({ exitCode }) => {
      if (sessions.get(id) !== entry) return;
      entry.output.flush();
      sessions.delete(id);
      grants.removeSession(id);
      send('term:exit', id, exitCode);
    });
    return linuxDirectory ? directory : cwd;
  });
  handle('term:input', (id, value) => {
    if (isId(id) && typeof value === 'string') sessions.get(id)?.session.write(value);
  });
  handle('term:resize', (id, cols, rows) => {
    if (!isId(id) || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 500) return;
    sessions.get(id)?.session.resize(cols, rows);
  });
  handle('term:close', id => {
    if (isId(id)) stop(id);
  });

  return {
    stopAll() {
      for (const id of [...sessions.keys()]) {
        try { stop(id); } catch (error) { console.error('Could not stop a terminal session', error); }
      }
    },
  };
};
module.exports.scanDirectory = scanDirectory;
module.exports.sshArgs = sshArgs;
