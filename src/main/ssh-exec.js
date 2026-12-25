'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sshProgram, isId, posixQuote } = require('./util');
const { sshArgs } = require('./terminal');
const { promptKind } = require('./ssh-prompt');

// Runs Git on an SSH host: one `ssh <host> <command>` per call through Windows OpenSSH, which keeps doing
// host-key checks, config aliases, agents and authentication. Prompts reach the window through SSH_ASKPASS.
// OpenSSH hands the command to the remote login shell as one string, so every word is single-quoted here
// and only this module builds that string: the renderer never supplies command text.
const maxHosts = 8;
const maxPerHost = 4;
const minimumGit = [2, 26];
const outputLimit = 8 * 1024 * 1024;
const errorLimit = 64 * 1024;
// Text a POSIX shell passes through unchanged inside single quotes; another shell changes it.
const probeMarker = "jovterm-probe ' $HOME `x` \"q\" \\ ;";

// The helper behind the few file checks Git itself cannot answer: whether paths exist, the start of a
// small file, and removing JovTerm's own temporary index. It is a constant; arguments follow it.
// One line, since the command OpenSSH sends cannot carry line breaks.
const helper = [
  'op=$1; shift;',
  'case $op in',
  'exists) for p do if [ -e "$p" ] || [ -L "$p" ]; then printf 1; else printf 0; fi; done ;;',
  'read) p=$1; cap=$2;',
  'if [ ! -e "$p" ] && [ ! -L "$p" ]; then printf "missing\\n"; exit 0; fi;',
  'if [ -L "$p" ] || [ ! -f "$p" ]; then printf "special\\n"; exit 0; fi;',
  'size=$(wc -c < "$p") || exit 1; size=$((size + 0));',
  'printf "file %s\\n" "$size";',
  'if [ "$size" -le "$cap" ]; then cat -- "$p"; fi ;;',
  'rm) rm -f -- "$1" "$1.lock" ;;',
  '*) exit 2 ;;',
  'esac',
].join(' ');

function contextKey(profile) {
  return (profile.user || '') + '@' + profile.host + ':' + (profile.port || 22);
}

// An absolute, normalized POSIX path: no `.` or `..` segments, no control characters.
function isRemotePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || /[\x00-\x1f]/.test(value)) return false;
  const trimmed = value.replace(/\/+$/, '') || '/';
  return path.posix.normalize(trimmed) === trimmed;
}

// A repository on an SSH host is named `ssh://<user@host:port><absolute path>`, the key File Explorer uses.
function isRemoteRoot(value) {
  return typeof value === 'string' && value.startsWith('ssh://');
}

function parseRemoteRoot(value) {
  if (!isRemoteRoot(value) || value.length > 4500) return null;
  const rest = value.slice(6);
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  const key = rest.slice(0, slash);
  const target = rest.slice(slash).replace(/(.)\/+$/, '$1');
  if (!/^[a-z0-9_.\\-]{0,128}@[^/\s@]{1,253}:\d{1,5}$/i.test(key) || !isRemotePath(target)) return null;
  return { key, path: target };
}

function remoteRoot(key, target) {
  return 'ssh://' + key + target;
}

// `exec env K=V… <tool> <args>`, every word quoted for the remote shell.
function toolCommand(tool, args, env = {}) {
  const pairs = Object.entries(env).map(([name, value]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error('Invalid environment for a remote command.');
    return name + '=' + value;
  });
  return 'exec ' + ['env', ...pairs, tool, ...args].map(posixQuote).join(' ');
}

function gitCommand(args, env = {}) {
  return toolCommand('git', args, env);
}

// Docker messages are read in English so failures can be told apart.
function dockerCommand(args) {
  return toolCommand('docker', args, { LC_ALL: 'C' });
}

// The GitHub CLI without prompts, pager, colors or update checks, and without GH_REPO and GH_HOST, so a
// repository is named only by --repo. `cwd`, an absolute path, is where it runs (Check Out, Create).
const ghEnv = {
  GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1',
  NO_COLOR: '1', CLICOLOR: '0', GH_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
};

function ghCommand(args, cwd) {
  const pairs = Object.entries(ghEnv).map(([name, value]) => name + '=' + value);
  const command = 'exec ' + ['env', '-u', 'GH_REPO', '-u', 'GH_HOST', ...pairs, 'gh', ...args].map(posixQuote).join(' ');
  if (cwd == null) return command;
  if (!isRemotePath(cwd)) throw new Error('Choose an absolute path on the server.');
  return 'cd ' + posixQuote(cwd) + ' && ' + command;
}

function helperCommand(op, args) {
  return 'exec sh -c ' + posixQuote(helper) + ' jovterm ' + [op, ...args].map(posixQuote).join(' ');
}

function probeCommand() {
  return 'printf ' + posixQuote('%s\\n') + ' ' + posixQuote(probeMarker) + ' "$HOME"; exec git --version';
}

// Reads the probe's output: the marker, the home folder and Git's version line.
function parseProbe(text, name) {
  const lines = String(text || '').split(/\r?\n/);
  if (lines[0] !== probeMarker) throw new Error(name + ' uses a login shell JovTerm cannot quote for. Git over SSH needs sh, bash, zsh, dash or ksh.');
  const home = isRemotePath(lines[1]) ? lines[1].replace(/(.)\/+$/, '$1') : '/';
  const match = /^git version (\d+)\.(\d+)/.exec(lines[2] || '');
  if (!match) throw new Error('Git was not found on ' + name + '. Install Git on the host to use the Git block there.');
  const version = [Number(match[1]), Number(match[2])];
  if (version[0] < minimumGit[0] || (version[0] === minimumGit[0] && version[1] < minimumGit[1])) {
    throw new Error('Git ' + minimumGit.join('.') + ' or later is needed on ' + name + '; it has ' + version.join('.') + '.');
  }
  return { home, version: lines[2].slice(12).trim().slice(0, 40) };
}

// The probe for blocks other than Git: the marker, the home folder, the user's id and whether a tool is there.
function toolProbeCommand(check) {
  return 'printf ' + posixQuote('%s\\n') + ' ' + posixQuote(probeMarker) + ' "$HOME" "$(id -u)"; ' + check;
}

function parseToolProbe(text, name, feature) {
  const lines = String(text || '').split(/\r?\n/);
  if (lines[0] !== probeMarker) throw new Error(name + ' uses a login shell JovTerm cannot quote for. ' + feature + ' over SSH needs sh, bash, zsh, dash or ksh.');
  const home = isRemotePath(lines[1]) ? lines[1].replace(/(.)\/+$/, '$1') : '/';
  const uid = /^\d{1,10}$/.test(lines[2] || '') ? Number(lines[2]) : null;
  return { home, uid, tool: String(lines[3] || '').trim() };
}

// Docker: the CLI must be on the login shell's PATH. Whether its engine answers shows in the block.
const dockerProbe = {
  command: toolProbeCommand('if command -v docker >/dev/null 2>&1; then echo docker; else echo none; fi'),
  parse(text, name) {
    const probe = parseToolProbe(text, name, 'Docker');
    if (probe.tool !== 'docker') throw new Error('NODOCKER: The Docker CLI was not found on ' + name + '.');
    return { home: probe.home, uid: probe.uid };
  },
};

const gitProbe = { command: probeCommand(), parse: parseProbe };

// GitHub: gh must be on the login shell's PATH; whether it is signed in shows in the block.
const ghProbe = {
  command: toolProbeCommand('if command -v gh >/dev/null 2>&1; then echo gh; else echo none; fi'),
  parse(text, name) {
    const probe = parseToolProbe(text, name, 'GitHub');
    if (probe.tool !== 'gh') throw new Error('NOGH: The GitHub CLI (gh) was not found on ' + name + '.');
    return { home: probe.home };
  },
};

function parseRead(buffer, cap) {
  const end = buffer.indexOf(10);
  const header = buffer.subarray(0, end < 0 ? buffer.length : end).toString('utf8');
  if (header === 'missing') return null;
  if (header === 'special') return { buffer: null, size: 0, special: true };
  const match = /^file (\d+)$/.exec(header);
  if (!match) throw new Error('The SSH host returned an unexpected reply.');
  const size = Number(match[1]);
  if (size > cap) return { buffer: null, size };
  const body = buffer.subarray(end + 1);
  if (body.length > cap) return { buffer: null, size: body.length };
  return { buffer: Buffer.from(body), size: body.length };
}

// `launch(args, env)` starts ssh; tests pass a double that runs the command against a local repository.
function createSshExec({ askpass, prompts, launch }) {
  const hosts = new Map();
  const leases = new Map();
  const start = launch || ((args, env) => spawn(sshProgram(), args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }));

  function sshCommandArgs(profile, command) {
    return [
      '-T', '-o', 'RequestTTY=no', '-o', 'ForwardX11=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-o', 'PermitLocalCommand=no', '-o', 'ConnectTimeout=20', '-o', 'LogLevel=ERROR',
      ...sshArgs(profile), command,
    ];
  }

  // At most four ssh processes per host; one while the host asks for a password, so prompts come one at a time.
  function slot(host) {
    const limit = host.askedSecret ? 1 : maxPerHost;
    if (host.active < limit) { host.active++; return Promise.resolve(); }
    return new Promise(resolve => host.waiting.push(resolve));
  }

  function free(host) {
    const next = host.waiting.shift();
    if (next) next();
    else host.active--;
  }

  function spawnSsh(host, args, env, options) {
    return new Promise((resolve, reject) => {
      let child;
      try { child = start(args, env); } catch (error) { reject(error); return; }
      host.children.add(child);
      const output = [];
      let size = 0;
      let stderr = '';
      let failure = null;
      const stop = error => {
        if (!failure) failure = error;
        try { child.kill(); } catch {}
      };
      const timer = setTimeout(() => stop(Object.assign(new Error('The SSH host did not answer in time.'), { killed: true })), options.timeout ?? 20000);
      child.stdout.on('data', chunk => {
        size += chunk.length;
        if (size > (options.maxBuffer ?? outputLimit)) return stop(Object.assign(new Error('Output limit exceeded.'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }));
        output.push(chunk);
      });
      child.stderr.on('data', chunk => {
        const text = String(chunk);
        stderr = (stderr + text).slice(-errorLimit);
        options.onStderr?.(text);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? undefined);
      child.once('error', error => stop(new Error('OpenSSH could not start: ' + error.message)));
      child.once('close', code => {
        clearTimeout(timer);
        host.children.delete(child);
        const stdout = Buffer.concat(output);
        const value = options.encoding === 'buffer' ? stdout : stdout.toString('utf8');
        if (!failure && code === 0) return resolve({ stdout: value, stderr });
        const error = failure || new Error(code === 255 ? 'The SSH connection failed.' : 'The remote command failed.');
        error.code ??= code;
        error.stdout = value;
        error.stderr = stderr;
        reject(error);
      });
      options.onSpawn?.(child);
    });
  }

  // The askpass owner of one ssh process: prompts name the host, and a password prompt marks it.
  function promptOwner(host) {
    const owner = {
      key: host.key, name: host.name, closed: false,
      ask: text => {
        if (promptKind(text) === 'secret') host.askedSecret = true;
        return prompts.ask(owner, text);
      },
    };
    return owner;
  }

  async function execute(key, command, options = {}) {
    const host = hosts.get(key);
    if (!host) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
    await slot(host);
    const owner = promptOwner(host);
    let release = () => {};
    try {
      const prepared = await askpass.environment(owner);
      release = prepared.release;
      return await spawnSsh(host, sshCommandArgs(host.profile, command), prepared.env, options);
    } finally {
      owner.closed = true;
      prompts.cancel(owner);
      release();
      free(host);
    }
  }

  function releaseLease(lease) {
    const key = leases.get(lease);
    if (!key) return;
    leases.delete(lease);
    const host = hosts.get(key);
    host?.leases.delete(lease);
    if (host && !host.leases.size) hosts.delete(key);
  }

  // A long-lived command whose output arrives as it comes (`docker events`, the metrics reader). It holds a
  // host slot only until its first output, so its prompts queue with the others; it has no time limit.
  // `stop()` ends it; `onExit(code, stderr)` runs once, also after stop.
  function stream(key, command, { onData, onExit, input } = {}) {
    const host = hosts.get(key);
    if (!host) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
    let child;
    let stopped = false;
    let paused = false;
    let holding = true;
    let release = () => {};
    let stderr = '';
    const owner = promptOwner(host);
    const letGo = () => { if (holding) { holding = false; free(host); } };
    const finish = code => {
      if (owner.closed) return;
      owner.closed = true;
      prompts.cancel(owner);
      release();
      letGo();
      if (child) host.children.delete(child);
      onExit?.(code, stderr);
    };
    (async () => {
      await slot(host);
      if (stopped) { finish(null); return; }
      try {
        const prepared = await askpass.environment(owner);
        release = prepared.release;
        if (stopped) { finish(null); return; }
        child = start(sshCommandArgs(host.profile, command), prepared.env);
      } catch (error) {
        stderr = String(error?.message || error);
        finish(null);
        return;
      }
      host.children.add(child);
      // A reader that stays quiet (`docker events` until something happens) gives its slot back after a few seconds.
      const quiet = setTimeout(letGo, 5000);
      child.once('close', () => clearTimeout(quiet));
      child.stdout.on('data', chunk => { letGo(); if (!stopped) onData?.(chunk); });
      if (paused) child.stdout.pause();
      child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-errorLimit); });
      child.stdin.on('error', () => {});
      if (input !== undefined) child.stdin.write(input);
      child.once('error', error => { stderr ||= 'OpenSSH could not start: ' + error.message; });
      child.once('close', code => finish(code));
    })();
    return {
      write(text) { if (child && !stopped) child.stdin.write(text); },
      // For a consumer slower than the network: a paused stream holds the remote command back.
      pause() { paused = true; child?.stdout.pause(); },
      resume() { paused = false; child?.stdout.resume(); },
      stop() {
        if (stopped) return;
        stopped = true;
        // A paused stream would keep the ended process from closing.
        if (child) { try { child.kill(); } catch {} if (paused) child.stdout.resume(); }
      },
    };
  }

  // Leases a host for one block and checks it can run the block's tool. The default probe is Git's:
  // a POSIX login shell and Git 2.26 or later.
  async function connect(lease, profile, probe = gitProbe) {
    if (!isId(lease) || !profile || typeof profile !== 'object') throw new Error('Invalid connection request.');
    const clean = { host: profile.host, user: profile.user || '', port: profile.port || null };
    sshArgs(clean);
    const key = contextKey(clean);
    if (leases.get(lease) !== key) releaseLease(lease);
    let host = hosts.get(key);
    if (!host) {
      if (hosts.size >= maxHosts) throw new Error('Close blocks on other SSH hosts first; at most ' + maxHosts + ' hosts stay connected.');
      host = { key, profile: clean, name: String(profile.name || profile.host).slice(0, 120), leases: new Set(), active: 0, waiting: [], children: new Set(), askedSecret: false };
      hosts.set(key, host);
    }
    host.leases.add(lease);
    leases.set(lease, key);
    try {
      let reply;
      try {
        reply = await execute(key, probe.command, { timeout: 300000 });
      } catch (error) {
        // A missing git exits 127 after printing the marker and home folder.
        if (error.code === 255 || !error.stdout) throw new Error(failureText(error));
        reply = { stdout: error.stdout };
      }
      return { key, ...probe.parse(reply.stdout, host.name), askedSecret: host.askedSecret };
    } catch (error) {
      releaseLease(lease);
      throw error;
    }
  }

  function failureText(error) {
    const lines = String(error.stderr || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    return (lines.slice(-3).join(' ') || error.message || 'The SSH connection failed.').slice(0, 600);
  }

  return {
    connect,
    release: lease => { if (isId(lease)) releaseLease(lease); },
    hasHost: key => hosts.has(key),
    askedSecret: key => Boolean(hosts.get(key)?.askedSecret),
    keyOf: lease => leases.get(lease),
    nameOf: key => hosts.get(key)?.name,
    git: (key, args, options = {}) => execute(key, gitCommand(args, options.env), options),
    docker: (key, args, options = {}) => execute(key, dockerCommand(args), options),
    gh: (key, args, options = {}) => execute(key, ghCommand(args, options.cwd), options),
    run: (key, command, options = {}) => execute(key, command, options),
    stream,
    async exists(key, paths) {
      if (!paths.length) return [];
      for (const item of paths) if (!isRemotePath(item)) throw new Error('Choose an absolute path on the server.');
      const { stdout } = await execute(key, helperCommand('exists', paths));
      return paths.map((_, index) => stdout[index] === '1');
    },
    async read(key, target, cap) {
      if (!isRemotePath(target)) throw new Error('Choose an absolute path on the server.');
      const { stdout } = await execute(key, helperCommand('read', [target, String(cap)]), { encoding: 'buffer', maxBuffer: cap + 4096 });
      return parseRead(stdout, cap);
    },
    async remove(key, target) {
      if (!isRemotePath(target)) throw new Error('Choose an absolute path on the server.');
      await execute(key, helperCommand('rm', [target]));
    },
    stopAll() {
      for (const host of hosts.values()) for (const child of host.children) { try { child.kill(); } catch {} }
      hosts.clear();
      leases.clear();
    },
    stats: () => ({ hosts: hosts.size, leases: leases.size, running: [...hosts.values()].reduce((sum, host) => sum + host.children.size, 0) }),
  };
}

module.exports = {
  createSshExec, posixQuote, gitCommand, dockerCommand, toolCommand, helperCommand, probeCommand, parseProbe, parseRead,
  parseRemoteRoot, remoteRoot, isRemoteRoot, isRemotePath, contextKey, helper, probeMarker, maxPerHost,
  toolProbeCommand, parseToolProbe, dockerProbe, gitProbe, ghProbe, ghCommand,
};
