'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { isId, isLocalPath, run, which, errorText } = require('./util');

const diffLimit = 512 * 1024;

function parseStatus(text) {
  const result = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = text.split('\0');
  for (let index = 0; index < parts.length; index++) {
    const line = parts[index];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (key === 'branch.head') result.branch = value === '(detached)' ? null : value;
      else if (key === 'branch.oid') result.oid = value === '(initial)' ? null : value;
      else if (key === 'branch.upstream') result.upstream = value;
      else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) { result.ahead = Number(match[1]); result.behind = Number(match[2]); }
      }
      continue;
    }
    const type = line[0];
    if (type === '1') {
      const fields = line.split(' ');
      result.files.push({ path: fields.slice(8).join(' '), index: fields[1][0], worktree: fields[1][1], kind: 'changed' });
    } else if (type === '2') {
      const fields = line.split(' ');
      result.files.push({ path: fields.slice(9).join(' '), orig: parts[++index], index: fields[1][0], worktree: fields[1][1], kind: 'renamed' });
    } else if (type === 'u') {
      const fields = line.split(' ');
      result.files.push({ path: fields.slice(10).join(' '), index: 'U', worktree: 'U', kind: 'conflict' });
    } else if (type === '?') {
      result.files.push({ path: line.slice(2), index: '.', worktree: '?', kind: 'untracked' });
    }
  }
  return result;
}

function parseLog(text) {
  return text.split('\x1e').map(record => record.replace(/^\s+/, '')).filter(Boolean).map(record => {
    const [hash, short, author, date, subject] = record.split('\x1f');
    return { hash, short, author, date: Number(date) * 1000, subject };
  }).filter(entry => /^[0-9a-f]{7,64}$/.test(entry.hash || ''));
}

function parseBranches(text) {
  return text.split('\n').map(line => line.split('\x1f')).filter(parts => parts[0])
    .map(([name, head, upstream]) => ({ name, current: head === '*', upstream: upstream || null }));
}

function validRelative(file) {
  return typeof file === 'string' && file.length > 0 && file.length < 4096 && !file.includes('\0') && !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');
}

module.exports = function registerGit({ handle, send, grants }) {
  const watchers = new Map();
  const leases = new Map();
  const inflight = new Map();

  async function git(directory, args, options = {}) {
    const executable = await which('git');
    if (!executable) throw new Error('Git was not found on PATH. Install Git for Windows to use the Git manager.');
    try {
      return await run(executable, ['-C', directory, '-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], {
        timeout: options.timeout ?? 20000,
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      });
    } catch (error) {
      throw new Error(errorText(error, 'Git could not complete the operation.'));
    }
  }

  async function repository(directory) {
    if (!isLocalPath(directory)) throw new Error('Choose a local folder.');
    const real = await grants.check(directory);
    const key = real.toLowerCase();
    if (!inflight.has(key)) {
      inflight.set(key, git(real, ['rev-parse', '--show-toplevel']).then(({ stdout }) => path.resolve(stdout.trim()))
        .finally(() => setTimeout(() => inflight.delete(key), 0)));
    }
    try {
      return await inflight.get(key);
    } catch (error) {
      if (/not a git repository/i.test(error.message)) {
        const notRepo = new Error('NOTREPO: This folder is not inside a Git repository.');
        throw notRepo;
      }
      throw error;
    }
  }

  handle('git:available', async () => Boolean(await which('git')));
  handle('git:status', async directory => {
    const root = await repository(directory);
    const [{ stdout }, branches] = await Promise.all([
      git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']),
      git(root, ['branch', '--format=%(refname:short)%1f%(HEAD)%1f%(upstream:short)']).then(({ stdout: text }) => parseBranches(text)),
    ]);
    return { root, ...parseStatus(stdout), branches };
  });
  handle('git:log', async (directory, count) => {
    const root = await repository(directory);
    const limit = Math.max(1, Math.min(500, Number(count) || 100));
    try {
      const { stdout } = await git(root, ['log', '-n', String(limit), '--format=%x1e%H%x1f%h%x1f%an%x1f%at%x1f%s']);
      return parseLog(stdout);
    } catch (error) {
      if (/does not have any commits/i.test(error.message)) return [];
      throw error;
    }
  });
  handle('git:diff', async (directory, file, staged, untracked) => {
    const root = await repository(directory);
    if (!validRelative(file)) throw new Error('Choose a changed file.');
    if (untracked) {
      const target = await grants.check(path.join(root, file));
      const handleFile = await fs.open(target);
      try {
        const buffer = Buffer.alloc(diffLimit + 1);
        const { bytesRead } = await handleFile.read(buffer, 0, buffer.length, 0);
        const data = buffer.subarray(0, Math.min(bytesRead, diffLimit));
        if (data.subarray(0, 8192).includes(0)) return { text: 'Binary file', truncated: false };
        const lines = data.toString('utf8').split(/\r?\n/);
        return { text: '+++ ' + file + '\n' + lines.map(line => '+' + line).join('\n'), truncated: bytesRead > diffLimit };
      } finally {
        await handleFile.close();
      }
    }
    const { stdout } = await git(root, ['diff', '--no-ext-diff', '--no-color', ...(staged ? ['--cached'] : []), '--', file], { maxBuffer: 16 * 1024 * 1024 });
    return { text: stdout.slice(0, diffLimit), truncated: stdout.length > diffLimit };
  });
  handle('git:stage', async (directory, files) => {
    const root = await repository(directory);
    if (files === true) return void await git(root, ['add', '-A']);
    if (!Array.isArray(files) || !files.length || files.length > 1000 || !files.every(validRelative)) throw new Error('Choose files to stage.');
    await git(root, ['add', '--', ...files]);
  });
  handle('git:unstage', async (directory, files) => {
    const root = await repository(directory);
    if (files === true) return void await git(root, ['reset', '-q']);
    if (!Array.isArray(files) || !files.length || files.length > 1000 || !files.every(validRelative)) throw new Error('Choose files to unstage.');
    await git(root, ['restore', '--staged', '--', ...files]);
  });
  handle('git:discard', async (directory, file, untracked) => {
    const root = await repository(directory);
    if (!validRelative(file)) throw new Error('Choose a changed file.');
    if (untracked) await git(root, ['clean', '-f', '-q', '--', file]);
    else await git(root, ['restore', '--worktree', '--', file]);
  });
  handle('git:commit', async (directory, message, amend) => {
    const root = await repository(directory);
    if (typeof message !== 'string' || !message.trim() || message.length > 20000) throw new Error('Enter a commit message.');
    const { stdout } = await git(root, ['commit', ...(amend ? ['--amend'] : []), '-m', message]);
    return stdout.split('\n')[0];
  });
  handle('git:switch', async (directory, branch, create) => {
    const root = await repository(directory);
    if (typeof branch !== 'string' || !branch || branch.length > 250 || branch.startsWith('-')) throw new Error('Enter a branch name.');
    await git(root, ['check-ref-format', '--branch', branch]);
    await git(root, ['switch', ...(create ? ['-c'] : []), branch]);
  });
  handle('git:remote', async (directory, action) => {
    const root = await repository(directory);
    const commands = { fetch: ['fetch', '--prune'], pull: ['pull', '--ff-only'], push: ['push'] };
    if (!Object.hasOwn(commands, action)) throw new Error('Choose fetch, pull, or push.');
    const { stdout, stderr } = await git(root, commands[action], { timeout: 120000 });
    return (stderr || stdout).trim().split('\n').slice(-2).join(' ');
  });
  handle('git:watch', async (lease, directory) => {
    if (!isId(lease)) return;
    const root = await repository(directory);
    release(lease);
    const key = root.toLowerCase();
    let entry = watchers.get(key);
    if (!entry) {
      let timer;
      const notify = () => {
        clearTimeout(timer);
        timer = setTimeout(() => send('git:changed', root), 400);
      };
      const handles = [];
      try {
        // One recursive watcher per repository. Object-store and lock churn is ignored.
        const watcher = fsSync.watch(root, { persistent: false, recursive: true }, (_, name) => {
          const file = String(name || '').replaceAll('\\', '/');
          if (/^\.git\/(objects|logs|lfs)\//.test(file) || file.endsWith('.lock') || /(^|\/)node_modules\//.test(file)) return;
          notify();
        });
        watcher.on('error', () => {});
        handles.push(watcher);
      } catch {}
      entry = { handles, leases: new Set(), clear: () => clearTimeout(timer) };
      watchers.set(key, entry);
    }
    entry.leases.add(lease);
    leases.set(lease, key);
    return root;
  });
  handle('git:unwatch', lease => {
    if (isId(lease)) release(lease);
  });

  function release(lease) {
    const key = leases.get(lease);
    if (!key) return;
    leases.delete(lease);
    const entry = watchers.get(key);
    entry?.leases.delete(lease);
    if (entry && !entry.leases.size) {
      entry.clear();
      for (const watcher of entry.handles) watcher.close();
      watchers.delete(key);
    }
  }

  return {
    stopAll() {
      for (const lease of [...leases.keys()]) release(lease);
    },
    stats: () => ({ watchers: watchers.size }),
  };
};
module.exports.parseStatus = parseStatus;
module.exports.parseLog = parseLog;
module.exports.parseBranches = parseBranches;
module.exports.validRelative = validRelative;
