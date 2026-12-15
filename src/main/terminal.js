'use strict';
const path = require('node:path');
const os = require('node:os');
const { isIP } = require('node:net');
const pty = require('node-pty');
const { system, isId, which, encodeScript, posixQuote } = require('./util');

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

// Reports the command's own exit code. Windows PowerShell otherwise reduces failures to 1.
// An exit statement would discard tables that PowerShell still holds back to size their columns, such as
// the output of pwd. Setting the code on the host lets the script end normally and print them.
const powershellExit = '\n$jovOk = $?; $Host.SetShouldExit($(if ($jovOk) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }))';

// Runs one saved command in a visible terminal. Encoding or a raw command line keeps its quotes intact.
function commandLaunch(profile, command) {
  if (!Object.hasOwn(profiles, profile) || typeof command !== 'string' || !command.trim() ||
      command.length > 2000 || /[\x00-\x1f\x7f]/.test(command)) {
    throw new Error('Enter a valid one-line command.');
  }
  const [exe] = profiles[profile];
  if (profile === 'cmd') return [exe, '/s /c "' + command + '"'];
  // The leading space stops node-pty from splitting a command that starts and ends with a quote.
  if (profile === 'wsl') return [exe, ['-e', 'sh', '-c', 'exec "${SHELL:-sh}" -lic "$1"', 'sh', ' ' + command]];
  return [exe, ['-NoLogo', '-EncodedCommand', encodeScript(command + powershellExit)]];
}

// Runs one saved command on an SSH host through Windows OpenSSH. ssh joins the words after the host into one
// command line for the user's login shell there, so the command goes as one argument, as typed. -t gives it a
// terminal, so prompts and colors work, and ssh exits with the command's exit code.
function remoteCommandLaunch(profile, command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2000 || /[\x00-\x1f\x7f]/.test(command)) {
    throw new Error('Enter a valid one-line command.');
  }
  return [path.join(system, 'System32/OpenSSH/ssh.exe'), ['-t', ...sshArgs(profile), command]];
}

// A shell in a container on an SSH host: `docker exec -it` there, in a terminal (-t). Only main builds the
// command line, from a checked container id and a listed shell, every word quoted for the remote shell.
function remoteContainerLaunch(profile, id, shell) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  return [path.join(system, 'System32/OpenSSH/ssh.exe'), ['-t', ...sshArgs(profile), 'exec ' + ['docker', 'exec', '-it', id, shell].map(posixQuote).join(' ')]];
}

// A saved command in a container: `docker exec -it <container> <shell> -c <command>`. On this PC the words go
// to docker as an argument array; on an SSH host every word is quoted for the remote shell.
function oneLine(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2000 || /[\x00-\x1f\x7f]/.test(command)) {
    throw new Error('Enter a valid one-line command.');
  }
  return command;
}

function containerCommandLaunch(docker, id, shell, command) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  return [docker, ['exec', '-it', id, shell, '-c', oneLine(command)]];
}

function remoteContainerCommandLaunch(profile, id, shell, command) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  const words = ['docker', 'exec', '-it', id, shell, '-c', oneLine(command)];
  return [path.join(system, 'System32/OpenSSH/ssh.exe'), ['-t', ...sshArgs(profile), 'exec ' + words.map(posixQuote).join(' ')]];
}

function validContext(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,127}$/.test(value);
}

function validContainer(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(value);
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

// node-pty frees its console host and worker thread only in kill(), about 15 MB for every shell that
// exits by itself. Its kill() also looks up processes through the exited shell and, when that fails, ends
// that PID five seconds later, which Windows may have given to another program. Skip the lookup here.
// The console host itself ends once its input pipe closes.
function releaseExited(session) {
  const agent = session._agent;
  if (agent) agent._getConsoleProcessList = async () => [];
  agent?._inSocket?.destroy();
  try { session.kill(); } catch (error) { console.error('Could not release an exited terminal', error); }
}

module.exports = function registerTerminals({ handle, send }) {
  const sessions = new Map();
  const starting = new Map();
  const closing = new Set();

  // A short command can exit before its size is applied. There is nothing left to resize then.
  function resize(entry, cols, rows) {
    try {
      entry.session.resize(cols, rows);
    } catch (error) {
      if (!/already exited/.test(error.message)) throw error;
    }
  }

  // node-pty queues a resize until the first output, and a queued call throws where nothing can catch it.
  // The latest size waits here instead and is applied once node-pty has handled that output.
  function applyPendingSize(entry) {
    entry.ready = true;
    const { size } = entry;
    if (size) process.nextTick(() => resize(entry, ...size));
  }

  function stop(id) {
    starting.delete(id);
    const entry = sessions.get(id);
    if (!entry) return;
    sessions.delete(id);
    entry.output.dispose();
    closing.add(entry.session);
    entry.session.kill();
  }

  async function definition(options) {
    if (options.command !== undefined) {
      if (options.container) {
        const { id, shell } = options.container;
        if (options.ssh) return remoteContainerCommandLaunch(options.ssh, id, shell, options.command);
        const docker = await which('docker');
        if (!docker) throw new Error('Docker CLI was not found on PATH.');
        return containerCommandLaunch(docker, id, shell, options.command);
      }
      if (options.ssh) return remoteCommandLaunch(options.ssh, options.command);
      return commandLaunch(options.profile, options.command);
    }
    if (options.container) {
      const { id, shell, context } = options.container;
      if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
      // A container on another engine of this PC's CLI: its Docker context goes first.
      if (context !== undefined && (options.ssh || !validContext(context))) throw new Error('Choose a valid Docker context.');
      if (options.ssh) return remoteContainerLaunch(options.ssh, id, shell);
      const docker = await which('docker');
      if (!docker) throw new Error('Docker CLI was not found on PATH.');
      return [docker, [...(context ? ['--context', context] : []), 'exec', '-it', id, shell]];
    }
    if (options.ssh) return [path.join(system, 'System32/OpenSSH/ssh.exe'), sshArgs(options.ssh)];
    if (!Object.hasOwn(profiles, options.profile)) throw new Error('Unknown shell profile.');
    return profiles[options.profile];
  }

  handle('term:start', async (id, options) => {
    if (!isId(id) || sessions.has(id) || starting.has(id) || !options || typeof options !== 'object') return;
    const cols = Math.max(2, Math.min(1000, Number(options.cols) || 80));
    const rows = Math.max(1, Math.min(500, Number(options.rows) || 24));
    // The lookup can outlive the pane, so a close during it cancels this start.
    const token = {};
    starting.set(id, token);
    let exe, args;
    try {
      [exe, args] = await definition(options);
      if (starting.get(id) !== token) return;
    } finally {
      if (starting.get(id) === token) starting.delete(id);
    }
    const local = !options.ssh && !options.container;
    const { directory } = options;
    const linuxDirectory = local && options.profile === 'wsl' && typeof directory === 'string' && directory.startsWith('/');
    const cwd = !linuxDirectory && typeof directory === 'string' && path.isAbsolute(directory) ? directory : os.homedir();
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
    if (options.profile === 'cmd' && local) env.PROMPT = '$e]9;9;$P$e\\' + (env.PROMPT || '$P$G');
    const session = pty.spawn(exe, linuxDirectory ? ['--cd', directory, ...args] : args, {
      name: 'xterm-256color', cols, rows, cwd, env,
    });
    const entry = {
      session,
      output: terminalOutput(data => {
        if (sessions.get(id) === entry) send('term:data', id, data);
      }),
    };
    sessions.set(id, entry);
    session.onData(data => {
      if (sessions.get(id) !== entry) return;
      if (!entry.ready) applyPendingSize(entry);
      entry.output.write(data);
    });
    session.onExit(({ exitCode }) => {
      closing.delete(session);
      if (sessions.get(id) !== entry) return;
      entry.output.flush();
      sessions.delete(id);
      send('term:exit', id, exitCode);
      releaseExited(session);
    });
    return linuxDirectory ? directory : cwd;
  });
  handle('term:input', (id, value) => {
    if (isId(id) && typeof value === 'string') sessions.get(id)?.session.write(value);
  });
  handle('term:resize', (id, cols, rows) => {
    if (!isId(id) || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 500) return;
    const entry = sessions.get(id);
    if (entry?.ready) resize(entry, cols, rows);
    else if (entry) entry.size = [cols, rows];
  });
  handle('term:close', id => {
    if (isId(id)) stop(id);
  });

  return {
    // Quitting while node-pty still reports closed shells aborts the process, so the app waits for them briefly.
    async settled(limit = 3000) {
      const end = performance.now() + limit;
      while (closing.size && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
    },
    pids: () => [...sessions.values()].map(entry => entry.session.pid),
    stopAll() {
      starting.clear();
      for (const id of [...sessions.keys()]) {
        try { stop(id); } catch (error) { console.error('Could not stop a terminal session', error); }
      }
    },
  };
};
module.exports.sshArgs = sshArgs;
module.exports.commandLaunch = commandLaunch;
module.exports.remoteCommandLaunch = remoteCommandLaunch;
module.exports.remoteContainerLaunch = remoteContainerLaunch;
module.exports.containerCommandLaunch = containerCommandLaunch;
module.exports.remoteContainerCommandLaunch = remoteContainerCommandLaunch;
