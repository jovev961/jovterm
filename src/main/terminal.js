'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isIP } = require('node:net');
const pty = require('node-pty');
const { isId, pathKey, which, encodeScript, posixQuote, searchEnv, sshProgram: sshProgramFor } = require('./util');
const shells = require('./shells');
const { claudeSpec, claudeLaunch, claudeTranscriptExists } = require('./claude-launch');

const outputIntervalMs = 4;
const outputBatchLimit = 16 * 1024;
const containerShells = ['sh', 'bash', 'ash', 'zsh'];
const sshProgram = sshProgramFor();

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
// Windows profiles are fixed; on other systems `exe` is the installed shell the profile resolved to.
function commandLaunch(profile, command, exe) {
  const windowsProfile = Object.hasOwn(shells.windowsProfiles, profile);
  if ((!windowsProfile && !Object.hasOwn(shells.catalogs.posix, profile)) || typeof command !== 'string' || !command.trim() ||
      command.length > 2000 || /[\x00-\x1f\x7f]/.test(command)) {
    throw new Error('Enter a valid one-line command.');
  }
  if (!windowsProfile) {
    if (typeof exe !== 'string' || !path.isAbsolute(exe)) throw new Error('Choose an installed shell.');
    // An interactive login shell loads the user's aliases and PATH; it exits with the command's status.
    const kind = shells.family(exe);
    if (kind === 'pwsh') return [exe, ['-NoLogo', '-EncodedCommand', encodeScript(command + powershellExit)]];
    if (kind === 'fish' || kind === 'nu') return [exe, ['-l', '-c', command]];
    return [exe, ['-l', '-i', '-c', command]];
  }
  exe = shells.windowsProfiles[profile][0];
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
  return [sshProgram, ['-t', ...sshArgs(profile), command]];
}

// A shell in a container on an SSH host: `docker exec -it` there, in a terminal (-t). Only main builds the
// command line, from a checked container id and a listed shell, every word quoted for the remote shell.
function remoteContainerLaunch(profile, id, shell) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  return [sshProgram, ['-t', ...sshArgs(profile), 'exec ' + ['docker', 'exec', '-it', id, shell].map(posixQuote).join(' ')]];
}

// A saved command in a container: `docker exec -it <container> <shell> -c <command>`. On this PC the words go
// to docker as an argument array; on an SSH host every word is quoted for the remote shell.
function oneLine(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2000 || /[\x00-\x1f\x7f]/.test(command)) {
    throw new Error('Enter a valid one-line command.');
  }
  return command;
}

function containerCommandLaunch(docker, id, shell, command, context) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  return [docker, [...contextWords(context), 'exec', '-it', id, shell, '-c', oneLine(command)]];
}

// A container on another engine of this PC's CLI: its Docker context goes first.
function contextWords(context) {
  if (context === undefined) return [];
  if (!validContext(context)) throw new Error('Choose a valid Docker context.');
  return ['--context', context];
}

function remoteContainerCommandLaunch(profile, id, shell, command) {
  if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
  const words = ['docker', 'exec', '-it', id, shell, '-c', oneLine(command)];
  return [sshProgram, ['-t', ...sshArgs(profile), 'exec ' + words.map(posixQuote).join(' ')]];
}

// The environment with a project's variables, and its tools first on PATH. Windows names ignore case.
function projectEnv(env, { variables, folders }, platform = process.platform) {
  const next = { ...env };
  const key = name => platform === 'win32' ? Object.keys(next).find(item => item.toLowerCase() === name.toLowerCase()) || name : name;
  for (const { name, value } of variables) next[key(name)] = value;
  const search = key('PATH');
  if (folders.length) next[search] = [...folders, ...(next[search] ? [next[search]] : [])].join(platform === 'win32' ? ';' : ':');
  return next;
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

// On Windows, node-pty frees its console host and worker thread only in kill(), about 15 MB for every shell that
// exits by itself. Its kill() also looks up processes through the exited shell and, when that fails, ends
// that PID five seconds later, which Windows may have given to another program. Skip the lookup here.
// The console host itself ends once its input pipe closes.
function releaseExited(session) {
  if (process.platform !== 'win32') return;
  const agent = session._agent;
  if (agent) agent._getConsoleProcessList = async () => [];
  agent?._inSocket?.destroy();
  try { session.kill(); } catch (error) { console.error('Could not release an exited terminal', error); }
}

// `tap` (phone sharing, src/main/share.js) sees each delivered output batch in the order the renderer gets it,
// each resize, and the end of each session. It is set once the share service exists.
// `projectFor` (toolchains.js) finds the versions and variables of the project a local terminal opens in.
module.exports = function registerTerminals({ handle, send, projectFor }) {
  let tap;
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
    tap?.end(id);
    entry.output.dispose();
    closing.add(entry.session);
    entry.session.kill();
  }

  async function definition(options) {
    // A Claude block on this PC: resumes its conversation once Claude Code has written it, else starts it.
    if (options.claude !== undefined) {
      if (options.ssh || options.container) throw new Error('Claude blocks run on this PC.');
      const spec = claudeSpec(options.claude);
      const resume = await claudeTranscriptExists(spec.sessionId);
      return claudeLaunch(await which('claude') || await which('claude', true), { ...spec, resume });
    }
    if (options.container?.context !== undefined && options.ssh) throw new Error('Choose a valid Docker context.');
    if (options.command !== undefined) {
      if (options.container) {
        const { id, shell, context } = options.container;
        if (options.ssh) return remoteContainerCommandLaunch(options.ssh, id, shell, options.command);
        const docker = await which('docker');
        if (!docker) throw new Error('Docker CLI was not found on PATH.');
        return containerCommandLaunch(docker, id, shell, options.command, context);
      }
      if (options.ssh) return remoteCommandLaunch(options.ssh, options.command);
      const [exe] = process.platform === 'win32' || !Object.hasOwn(shells.catalogs.posix, options.profile) ? [] : shells.resolve(options.profile);
      return commandLaunch(options.profile, options.command, exe);
    }
    if (options.container) {
      const { id, shell, context } = options.container;
      if (!validContainer(id) || !containerShells.includes(shell)) throw new Error('Choose a valid container and shell.');
      const words = contextWords(context);
      if (options.ssh) return remoteContainerLaunch(options.ssh, id, shell);
      const docker = await which('docker');
      if (!docker) throw new Error('Docker CLI was not found on PATH.');
      return [docker, [...words, 'exec', '-it', id, shell]];
    }
    if (options.ssh) return [sshProgram, sshArgs(options.ssh)];
    return shells.resolve(options.profile);
  }

  // A folder that no longer exists would stop the shell from starting, so it starts in the home folder.
  function startDirectory(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) return os.homedir();
    try {
      return fs.statSync(directory).isDirectory() ? directory : os.homedir();
    } catch {
      return os.homedir();
    }
  }

  function environment(local, profile, extra, project) {
    const env = { ...(project ? projectEnv(searchEnv(), project) : searchEnv()), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'JovTerm', ...extra };
    // cmd reports its folder (OSC 9;9) and marks its prompt (OSC 133 D, A, then B where input begins).
    // It cannot put %ERRORLEVEL% in a prompt, so its marks carry no exit code.
    if (profile === 'cmd' && local) env.PROMPT = shells.cmdPrompt(env.PROMPT);
    // Apps opened from the Finder get no locale, and shells then show UTF-8 text as escapes.
    if (process.platform === 'darwin' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
    return env;
  }

  handle('shell:profiles', () => ({
    platform: process.platform,
    default: shells.defaultProfile(),
    profiles: Object.entries(shells.detect()).map(([id, { label }]) => ({ id, label })),
  }));

  handle('term:start', async (id, options) => {
    if (!isId(id) || sessions.has(id) || starting.has(id) || !options || typeof options !== 'object') return;
    const cols = Math.max(2, Math.min(1000, Number(options.cols) || 80));
    const rows = Math.max(1, Math.min(500, Number(options.rows) || 24));
    // The lookup can outlive the pane, so a close during it cancels this start.
    const token = {};
    starting.set(id, token);
    // Only shells and programs on this PC take a project's versions; WSL has its own system.
    const native = !options.ssh && !options.container && (options.claude !== undefined || options.profile !== 'wsl');
    let exe, args, extra, project;
    try {
      [exe, args, extra] = await definition(options);
      if (native && options.project) project = await projectFor?.(options.project).catch(error => { console.error('Could not read the project environment', error); });
      if (starting.get(id) !== token) return;
    } finally {
      if (starting.get(id) === token) starting.delete(id);
    }
    const local = !options.ssh && !options.container;
    const { directory } = options;
    const linuxDirectory = local && options.profile === 'wsl' && typeof directory === 'string' && directory.startsWith('/');
    const cwd = linuxDirectory ? os.homedir() : startDirectory(directory);
    // Claude Code starts directly, without a shell whose startup files could change what it was given.
    if (project && options.claude === undefined) [exe, args, extra] = shells.withProject(exe, args, extra, project, { command: options.command !== undefined, env: searchEnv() });
    const env = environment(local, options.profile, local ? extra : undefined, project);
    // Before the first output, so the header names the versions as the shell appears.
    if (options.project) send('term:project', id, project ? project.tools : null);
    const session = pty.spawn(exe, linuxDirectory ? ['--cd', directory, ...args] : args, {
      name: 'xterm-256color', cols, rows, cwd, env,
    });
    const entry = {
      session,
      // The project's version folders on its PATH, which must not be removed under it.
      folders: project?.folders || [],
      output: terminalOutput(data => {
        if (sessions.get(id) !== entry) return;
        send('term:data', id, data);
        tap?.output(id, data);
      }),
      cols, rows,
      // Where its files are: this PC, inside WSL, or on another machine (SSH or a container).
      kind: !local ? 'remote' : options.profile === 'wsl' ? 'wsl' : 'local',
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
      tap?.end(id);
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
    if (entry && (entry.cols !== cols || entry.rows !== rows)) {
      Object.assign(entry, { cols, rows });
      tap?.resize(id, cols, rows);
    }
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
    // The process a session runs, for the Dockly link to match Claude Code sessions to their terminal.
    pidOf: id => sessions.get(id)?.session.pid ?? null,
    kind: id => sessions.get(id)?.kind,
    // Whether a running terminal got a version from this folder.
    usesFolder: folder => [...sessions.values()].some(entry => entry.folders.some(item => pathKey(item + path.sep).startsWith(pathKey(folder + path.sep)))),
    setTap(value) { tap = value; },
    // For phone sharing: the size of a running session, and input typed on a phone into a shared one.
    size: id => (sessions.has(id) ? [sessions.get(id).cols, sessions.get(id).rows] : null),
    write(id, data) {
      const entry = sessions.get(id);
      if (!entry) return false;
      entry.session.write(data);
      return true;
    },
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
module.exports.projectEnv = projectEnv;
module.exports.remoteCommandLaunch = remoteCommandLaunch;
module.exports.remoteContainerLaunch = remoteContainerLaunch;
module.exports.containerCommandLaunch = containerCommandLaunch;
module.exports.remoteContainerCommandLaunch = remoteContainerCommandLaunch;
