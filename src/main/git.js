'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { randomUUID } = require('node:crypto');
const { system, isId, isLocalPath, run, which, errorText } = require('./util');

const versionLimit = 2 * 1024 * 1024;
const commitContentLimit = 32 * 1024 * 1024;
const pathLimit = 5000;
const commandBudget = 24000;
const remoteTimeout = 120000;
// Fetch, update and push can be cancelled, so they may run longer.
const networkTimeout = 10 * 60 * 1000;
const consoleLimit = 100;
const inProgressFiles = [['rebase-merge', 'rebase'], ['rebase-apply/applying', 'am'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
// A hooks folder that never exists, used when the user turns Git hooks off.
const noHooks = path.join(os.tmpdir(), 'jovterm-no-hooks-' + randomUUID());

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
  return text.split('\x1e').map(record => record.trim()).filter(Boolean).map(record => {
    const [hash, short, author, date, subject] = record.split('\x1f');
    return { hash, short, author, date: Number(date) * 1000, subject };
  }).filter(entry => /^[0-9a-f]{7,64}$/.test(entry.hash || ''));
}

function parseBranches(text) {
  return text.split('\n').map(line => line.split('\x1f')).filter(parts => parts[0])
    .map(([name, head, upstream]) => ({ name, current: head === '*', upstream: upstream || null }));
}

// Credentials embedded in remote URLs never reach the console or progress text.
function redact(text) {
  return String(text).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');
}

// Output as a person saw it: carriage-return progress keeps only its last state per line.
function consoleText(output) {
  return redact(output).split('\n').map(line => line.split('\r').map(part => part.trimEnd()).filter(Boolean).pop() || '')
    .filter(Boolean).slice(-40).join('\n').slice(-4000);
}

// Ref updates in `git fetch` output: new, updated, forced, deleted and tag lines.
function parseFetch(stderr) {
  return String(stderr).split(/\r?\n/).filter(line => /^ [ +*t!-] (\[|[0-9a-f]{4,}\.\.)/.test(line)).length;
}

// Branch names as the UI accepts them before `git check-ref-format --branch` decides.
function branchName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 && !value.startsWith('-') && !/[\x00-\x20~^:?*[\\\x7f]/.test(value);
}

// `for-each-ref` output for the branch popup. Fields are separated by \x1f.
function parseRefs({ heads = '', remotes = '', tags = '', reflog = '', root = '' }) {
  const local = heads.split('\n').filter(Boolean).slice(0, 2000).map(line => {
    const [name, upstream, track, date, head, worktree] = line.split('\x1f');
    const ahead = Number(/ahead (\d+)/.exec(track || '')?.[1] || 0);
    const behind = Number(/behind (\d+)/.exec(track || '')?.[1] || 0);
    const elsewhere = worktree && path.resolve(worktree).toLowerCase() !== path.resolve(root).toLowerCase() ? path.resolve(worktree) : null;
    return { name, upstream: upstream || null, gone: track === 'gone', ahead, behind, date: Number(date) * 1000 || 0, current: head === '*', worktree: elsewhere };
  }).filter(branch => branch.name);
  const remote = remotes.split('\n').filter(Boolean).map(line => line.split('\x1f')).filter(([name, symref]) => name && !symref && name.includes('/'))
    .slice(0, 2000).map(([name]) => ({ name, remote: name.slice(0, name.indexOf('/')) }));
  const names = new Set(local.map(branch => branch.name));
  const current = local.find(branch => branch.current)?.name;
  const recent = [];
  for (const line of reflog.split('\n')) {
    const match = /^checkout: moving from (.+) to (.+)$/.exec(line.trim());
    if (!match) continue;
    for (const name of [match[2], match[1]]) {
      if (names.has(name) && name !== current && !recent.includes(name)) recent.push(name);
    }
    if (recent.length >= 5) break;
  }
  return { local, remote, tags: tags.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 500), recent: recent.slice(0, 5) };
}

function updateRequest(value) {
  const { mode = 'merge', stash = true, hooks = true } = value || {};
  if (mode !== 'merge' && mode !== 'rebase') throw new Error('Choose merge or rebase.');
  if (typeof stash !== 'boolean' || typeof hooks !== 'boolean') throw new Error('Choose valid update options.');
  return { mode, stash, hooks };
}

function validRelative(file) {
  return typeof file === 'string' && file.length > 0 && file.length < 4096 && !/[\0\r\n]/.test(file) && !path.isAbsolute(file)
    && !/^[a-z]:/i.test(file) && !file.split(/[\\/]/).includes('..');
}

// Global options for every Git call. Repository configuration must not start programs on reads:
// fsmonitor, external diff and the pager are switched off here, textconv and filters per command.
function baseArgs(root, { hooks = true, filters = [] } = {}) {
  const args = ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '-c', 'color.ui=false',
    '-c', 'diff.external=', '-c', 'core.pager=cat', '-c', 'core.editor=false', '-c', 'sequence.editor=false'];
  if (!hooks) args.push('-c', 'core.hooksPath=' + noHooks);
  for (const name of filters) args.push('-c', 'filter.' + name + '.clean=', '-c', 'filter.' + name + '.smudge=', '-c', 'filter.' + name + '.process=', '-c', 'filter.' + name + '.required=false');
  return args;
}

function gitEnv(extra) {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C', ...extra };
}

// Splits paths into groups whose command line stays under the Windows length limit.
function chunkPaths(paths, budget = commandBudget) {
  const groups = [];
  let group = [];
  let size = 0;
  for (const item of paths) {
    if (group.length && size + item.length + 3 > budget) { groups.push(group); group = []; size = 0; }
    group.push(item);
    size += item.length + 3;
  }
  if (group.length) groups.push(group);
  return groups;
}

function validPaths(files, message) {
  if (!Array.isArray(files) || !files.length || files.length > pathLimit || !files.every(validRelative)) throw new Error(message);
  return [...new Set(files)];
}

// Checks the renderer's commit request and returns a normalized copy.
function commitRequest(value) {
  if (!value || typeof value !== 'object') throw new Error('Choose what to commit.');
  const { message, amend = false, push = false, hooks = true, signoff = false, entries = [] } = value;
  if (typeof message !== 'string' || !message.trim() || message.length > 20000) throw new Error('Enter a commit message.');
  for (const flag of [amend, push, hooks, signoff]) if (typeof flag !== 'boolean') throw new Error('Choose valid commit options.');
  if (!Array.isArray(entries) || entries.length > pathLimit || (!entries.length && !amend)) throw new Error('Choose files to commit.');
  let total = 0;
  const seen = new Set();
  const normalized = entries.map(entry => {
    if (!entry || typeof entry !== 'object' || !validRelative(entry.path)) throw new Error('Choose valid files to commit.');
    if (entry.orig !== undefined && !validRelative(entry.orig)) throw new Error('Choose valid files to commit.');
    if (entry.mode !== 'whole' && entry.mode !== 'content') throw new Error('Choose valid files to commit.');
    if (entry.mode === 'content') {
      if (typeof entry.content !== 'string') throw new Error('Choose valid files to commit.');
      total += entry.content.length;
      if (total > commitContentLimit) throw new Error('The selected changes are too large to commit here.');
    }
    const key = entry.path.toLowerCase();
    if (seen.has(key)) throw new Error('Each file can be committed once.');
    seen.add(key);
    return { path: entry.path, orig: entry.orig, mode: entry.mode, content: entry.mode === 'content' ? entry.content : undefined };
  });
  return { message: message.replace(/\r\n/g, '\n'), amend, push, hooks, signoff, entries: normalized };
}

// Splits `git cat-file --batch` output into objects keyed by request order.
function parseBatch(buffer, count) {
  const result = [];
  let offset = 0;
  for (let index = 0; index < count && offset < buffer.length; index++) {
    const end = buffer.indexOf(10, offset);
    if (end < 0) break;
    const header = buffer.subarray(offset, end).toString('utf8');
    offset = end + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!match) { result.push(null); continue; }
    const size = Number(match[2]);
    result.push(match[1] === 'blob' ? buffer.subarray(offset, offset + size) : null);
    offset += size + 1;
  }
  while (result.length < count) result.push(null);
  return result;
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

module.exports = function registerGit({ handle, send, grants, confirm, trash, chooseFolder }) {
  const watchers = new Map();
  const leases = new Map();
  const inflight = new Map();
  const jobs = new Map();
  const filterCache = new Map();
  const operations = new Map();
  const consoles = new Map();
  const gitDirectories = new Map();

  // `op` tracks a cancellable, progress-reporting operation; `log` records the command in the console.
  async function git(root, args, options = {}) {
    const executable = await which('git');
    if (!executable) throw new Error('Git was not found on PATH. Install Git for Windows to use the Git manager.');
    const entry = options.op;
    if (entry?.cancelled) throw new Error('Cancelled.');
    try {
      const result = await run(executable, [...baseArgs(root, options), ...args], {
        timeout: options.timeout ?? 20000,
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        encoding: options.encoding,
        input: options.input,
        env: gitEnv(options.env),
        onSpawn: entry ? child => entry.spawned(child) : undefined,
        onStderr: entry ? text => entry.progress(text) : undefined,
      });
      if (options.log) record(root, args, String(result.stderr || '') + String(result.stdout || ''), true);
      return result;
    } catch (error) {
      if (entry?.cancelled) {
        if (options.log) record(root, args, 'Cancelled.', false);
        throw new Error('Cancelled.');
      }
      if (options.log) record(root, args, String(error.stderr || '') + String(error.stdout || '') || error.message, false);
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Object.assign(new Error('Git returned more output than JovTerm reads.'), { tooLarge: true });
      throw Object.assign(new Error(redact(errorText(error, 'Git could not complete the operation.'))), { stderr: String(error.stderr || '') });
    }
  }

  function record(root, args, output, ok) {
    const key = root.toLowerCase();
    const list = consoles.get(key) || [];
    const command = 'git ' + args.map(arg => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');
    list.push({ time: Date.now(), command: redact(command).slice(0, 600), output: consoleText(output), ok });
    while (list.length > consoleLimit) list.shift();
    consoles.set(key, list);
    send('git:console', root);
  }

  // Stops a process and the helpers it started (remote helpers, ssh).
  function killTree(pid) {
    run(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { timeout: 5000 }).catch(() => {});
  }

  function operation(op) {
    if (op == null) return undefined;
    if (!isId(op)) throw new Error('Invalid operation.');
    let timer;
    const entry = {
      id: op, cancelled: false, cancellable: true, pids: new Set(), line: '',
      spawned(child) {
        entry.pids.add(child.pid);
        child.once('exit', () => entry.pids.delete(child.pid));
        if (entry.cancelled) killTree(child.pid);
      },
      progress(text) {
        const line = text.split(/[\r\n]+/).map(part => part.trim()).filter(Boolean).pop();
        if (!line) return;
        entry.line = redact(line).slice(0, 200);
        if (!timer) timer = setTimeout(() => { timer = undefined; entry.report(); }, 120);
      },
      stage(text, cancellable) {
        entry.cancellable = cancellable;
        entry.line = text;
        entry.report();
      },
      report() { if (operations.has(op)) send('git:progress', op, { line: entry.line, cancellable: entry.cancellable }); },
      finish() { clearTimeout(timer); operations.delete(op); },
    };
    operations.set(op, entry);
    return entry;
  }

  function cancel(entry) {
    if (!entry || !entry.cancellable) return false;
    entry.cancelled = true;
    for (const pid of entry.pids) killTree(pid);
    return true;
  }

  // A merge, rebase, cherry-pick, revert or am that stopped part way, from the repository's state files.
  async function inProgress(root) {
    const key = root.toLowerCase();
    if (!gitDirectories.has(key)) {
      gitDirectories.set(key, git(root, ['rev-parse', '--absolute-git-dir']).then(({ stdout }) => path.resolve(stdout.trim())).catch(error => { gitDirectories.delete(key); throw error; }));
    }
    const directory = await gitDirectories.get(key);
    for (const [name, state] of inProgressFiles) {
      try { await fs.lstat(path.join(directory, ...name.split('/'))); return state; } catch {}
    }
    return null;
  }

  // Filter drivers named in repository configuration. Reads disable them so that status and file
  // versions never start configured programs.
  async function filterDrivers(root) {
    const cached = filterCache.get(root);
    if (cached && Date.now() - cached.time < 5000) return cached.names;
    let names = [];
    try {
      const { stdout } = await git(root, ['config', '-z', '--name-only', '--get-regexp', '^filter\\.']);
      names = [...new Set(stdout.split('\0').map(key => /^filter\.(.+)\.[^.]+$/.exec(key)?.[1]).filter(name => name && !/[\0=]/.test(name)))].slice(0, 32);
    } catch {}
    filterCache.set(root, { time: Date.now(), names });
    return names;
  }

  async function read(root, args, options = {}) {
    return git(root, args, { ...options, filters: await filterDrivers(root) });
  }

  // Operations that change a repository run one at a time per repository.
  function exclusive(root, action) {
    const key = root.toLowerCase();
    const previous = jobs.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(action);
    const tail = result.catch(() => {});
    jobs.set(key, tail);
    tail.then(() => { if (jobs.get(key) === tail) jobs.delete(key); });
    return result;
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
      if (/not a git repository/i.test(error.message)) throw new Error('NOTREPO: This folder is not inside a Git repository.');
      throw error;
    }
  }

  async function validBranch(root, name) {
    if (!branchName(name)) throw new Error('Enter a valid branch name.');
    try {
      await git(root, ['check-ref-format', '--branch', name]);
    } catch {
      throw new Error('"' + name + '" is not a valid branch name.');
    }
  }

  async function refExists(root, ref) {
    try { await git(root, ['show-ref', '--verify', '--quiet', ref]); return true; } catch { return false; }
  }

  // A branch, tag or commit, resolved to a commit id. Options-looking input is refused.
  async function commitish(root, ref) {
    if (typeof ref !== 'string' || !ref || ref.length > 255 || ref.startsWith('-') || /[\x00-\x20\x7f]/.test(ref)) throw new Error('Enter a branch, tag or commit.');
    try {
      return (await git(root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'])).stdout.trim();
    } catch {
      throw new Error('"' + ref + '" is not a branch, tag or commit in this repository.');
    }
  }

  async function currentBranch(root) {
    return (await git(root, ['branch', '--show-current'])).stdout.trim();
  }

  async function settled(root) {
    if (await inProgress(root)) throw new Error('Finish or abort the operation in progress first.');
  }

  // Merge, rebase and similar commands: a stop on conflicts is a result, not an error.
  async function integrate(root, args, hooks) {
    const before = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    try {
      await git(root, args, { timeout: networkTimeout, hooks, log: true });
    } catch (error) {
      const stopped = await inProgress(root);
      if (stopped) return { result: 'conflicts', operation: stopped };
      throw error;
    }
    const after = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    return { result: after === before ? 'current' : 'updated' };
  }

  async function hasHead(root) {
    try {
      await git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  async function inChunks(root, prefix, paths, options) {
    for (const group of chunkPaths(paths)) await git(root, [...prefix, '--', ...group], options);
  }

  async function exists(root, file) {
    try {
      await fs.lstat(path.join(root, file));
      return true;
    } catch {
      return false;
    }
  }

  async function readWorktree(root, file) {
    const target = path.join(root, file);
    let info;
    try {
      info = await fs.lstat(target);
    } catch {
      return null;
    }
    if (!info.isFile()) return { buffer: null, size: 0, special: true };
    const real = await grants.check(target);
    if (real.toLowerCase() !== path.resolve(target).toLowerCase()) return { buffer: null, size: 0, special: true };
    if (info.size > versionLimit) return { buffer: null, size: info.size };
    return { buffer: await fs.readFile(real), size: info.size };
  }

  async function blobs(root, specs) {
    const { stdout: sizes } = await read(root, ['cat-file', '--batch-check'], { input: specs.join('\n') + '\n' });
    const info = sizes.split('\n').slice(0, specs.length).map(line => {
      const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(line);
      return match ? { type: match[1], size: Number(match[2]) } : null;
    });
    const wanted = specs.filter((_, index) => info[index]?.type === 'blob' && info[index].size <= versionLimit);
    let loaded = [];
    if (wanted.length) {
      const { stdout } = await read(root, ['cat-file', '--batch'], { input: wanted.join('\n') + '\n', encoding: 'buffer', maxBuffer: versionLimit * wanted.length + 4096 });
      loaded = parseBatch(stdout, wanted.length);
    }
    return specs.map((spec, index) => {
      if (!info[index]) return null;
      if (info[index].type !== 'blob') return { buffer: null, size: 0, special: true };
      if (info[index].size > versionLimit) return { buffer: null, size: info[index].size };
      return { buffer: loaded[wanted.indexOf(spec)] || Buffer.alloc(0), size: info[index].size };
    });
  }

  async function push(root, { op, hooks = true } = {}) {
    let upstream = null;
    try {
      upstream = (await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).stdout.trim();
    } catch {}
    let args = ['push'];
    if (!upstream) {
      const branch = (await git(root, ['branch', '--show-current'])).stdout.trim();
      const remotes = (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim());
      if (!branch) throw new Error('Check out a branch before pushing.');
      if (!remotes.includes('origin')) throw new Error('This branch has no upstream and the repository has no origin remote.');
      args = ['push', '--set-upstream', 'origin', 'HEAD'];
      upstream = 'origin/' + branch;
    }
    op?.stage('Pushing to ' + upstream + '…', true);
    await git(root, [args[0], '--progress', ...args.slice(1)], { timeout: op ? networkTimeout : remoteTimeout, op, hooks, log: true });
    return upstream;
  }

  async function commit(root, request) {
    const index = path.join(os.tmpdir(), 'jovterm-index-' + randomUUID());
    const env = { GIT_INDEX_FILE: index };
    const committed = [];
    try {
      await git(root, (await hasHead(root)) ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], { env });
      const additions = [];
      const removals = [];
      for (const entry of request.entries) {
        committed.push(entry.path);
        if (entry.orig) { committed.push(entry.orig); removals.push(entry.orig); }
        if (entry.mode === 'whole') (await exists(root, entry.path) ? additions : removals).push(entry.path);
      }
      if (removals.length) await inChunks(root, ['rm', '--cached', '-q', '-r', '--ignore-unmatch'], removals, { env });
      if (additions.length) await inChunks(root, ['add'], additions, { env });
      for (const entry of request.entries.filter(item => item.mode === 'content')) {
        const { stdout: blob } = await git(root, ['hash-object', '-w', '--stdin', '--path=' + entry.path], { input: entry.content });
        const { stdout: staged } = await git(root, ['ls-files', '-s', '--', entry.path], { env });
        const mode = /^(100644|100755)\s/.exec(staged)?.[1] || '100644';
        await git(root, ['update-index', '--add', '--cacheinfo', mode + ',' + blob.trim() + ',' + entry.path], { env });
      }
      await git(root, ['commit', '-q', '-F', '-', ...(request.amend ? ['--amend'] : []), ...(request.signoff ? ['--signoff'] : []), ...(request.hooks ? [] : ['--no-verify'])],
        { env, input: request.message, hooks: request.hooks, timeout: remoteTimeout, log: true });
    } finally {
      await fs.rm(index, { force: true }).catch(() => {});
      await fs.rm(index + '.lock', { force: true }).catch(() => {});
    }
    // The real index follows the new commit for the committed paths only; other staged work stays.
    if (committed.length) await inChunks(root, ['reset', '-q', 'HEAD'], [...new Set(committed)]).catch(() => {});
    const { stdout } = await git(root, ['log', '-1', '--format=%h%x1f%s']);
    const [hash, subject] = stdout.trim().split('\x1f');
    return { hash, subject };
  }

  handle('git:available', async () => Boolean(await which('git')));

  handle('git:status', async directory => {
    const root = await repository(directory);
    const [{ stdout }, branches] = await Promise.all([
      read(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']),
      git(root, ['branch', '--format=%(refname:short)%1f%(HEAD)%1f%(upstream:short)']).then(({ stdout: text }) => parseBranches(text)),
    ]);
    return { root, ...parseStatus(stdout), branches, operation: await inProgress(root).catch(() => null) };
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

  // The HEAD, index and working-tree text of one file, for the diff viewer.
  handle('git:versions', async (directory, file, orig) => {
    const root = await repository(directory);
    if (!validRelative(file) || (orig != null && !validRelative(orig))) throw new Error('Choose a changed file.');
    const base = (orig || file).replaceAll('\\', '/');
    const [[head, index], work] = await Promise.all([
      blobs(root, ['HEAD:' + base, ':0:' + file.replaceAll('\\', '/')]),
      readWorktree(root, file),
    ]);
    const sides = [head, index, work];
    const tooLarge = sides.some(side => side && !side.special && !side.buffer && side.size > versionLimit);
    const special = sides.some(side => side?.special);
    const binary = !tooLarge && (special || sides.some(side => side?.buffer && isBinary(side.buffer)));
    const text = side => (side?.buffer && !binary && !tooLarge ? side.buffer.toString('utf8') : null);
    // Partial commits send text back, so they need both sides to survive a UTF-8 round trip.
    const lossless = side => !side?.buffer || Buffer.from(side.buffer.toString('utf8'), 'utf8').equals(side.buffer);
    return {
      head: text(head), index: text(index), work: text(work), exists: { head: Boolean(head), index: Boolean(index), work: Boolean(work) }, binary, tooLarge,
      utf8: !binary && !tooLarge && lossless(head) && lossless(work),
    };
  });

  handle('git:head-message', async directory => {
    const root = await repository(directory);
    if (!await hasHead(root)) return '';
    return (await git(root, ['log', '-1', '--format=%B'])).stdout.replace(/\s+$/, '');
  });

  handle('git:commit', async (directory, value) => {
    const request = commitRequest(value);
    const root = await repository(directory);
    return exclusive(root, async () => {
      const result = await commit(root, request);
      if (!request.push) return result;
      try {
        return { ...result, pushed: await push(root, { hooks: request.hooks }) };
      } catch (error) {
        return { ...result, pushError: error.message };
      }
    });
  });

  handle('git:push', async (directory, op, hooks = true) => {
    if (typeof hooks !== 'boolean') throw new Error('Choose valid push options.');
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, () => push(root, { op: entry, hooks }));
    } finally {
      entry?.finish();
    }
  });

  // Fetches every remote and reports how many references changed.
  handle('git:fetch', async (directory, op) => {
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        entry?.stage('Fetching…', true);
        const { stderr } = await git(root, ['fetch', '--all', '--prune', '--progress'], { timeout: networkTimeout, op: entry, log: true });
        return { updated: parseFetch(stderr) };
      });
    } finally {
      entry?.finish();
    }
  });

  // Update Project: fetch the upstream's remote (cancellable), then merge or rebase onto the upstream.
  // `stash` uses Git's autostash, so local changes are set aside and put back by Git itself.
  handle('git:update', async (directory, op, value) => {
    const { mode, stash, hooks } = updateRequest(value);
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        if (await inProgress(root)) throw new Error('Finish or abort the operation in progress first.');
        const branch = (await git(root, ['branch', '--show-current'])).stdout.trim();
        if (!branch) throw new Error('Check out a branch before updating.');
        let upstream;
        try {
          upstream = (await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).stdout.trim();
        } catch {
          throw new Error(branch + ' has no upstream branch. Push it first or set an upstream.');
        }
        const remote = (await git(root, ['config', '--get', 'branch.' + branch + '.remote']).catch(() => ({ stdout: '' }))).stdout.trim();
        if (remote && remote !== '.') {
          entry?.stage('Fetching ' + remote + '…', true);
          await git(root, ['fetch', '--prune', '--progress', remote], { timeout: networkTimeout, op: entry, log: true });
        }
        const [ahead, behind] = (await git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).stdout.trim().split(/\s+/).map(Number);
        if (!behind) return { result: 'current', upstream, ahead };
        entry?.stage((mode === 'rebase' ? 'Rebasing onto ' : 'Merging ') + upstream + '…', false);
        const args = mode === 'rebase'
          ? ['rebase', ...(stash ? ['--autostash'] : []), '@{u}']
          : ['merge', '--no-edit', ...(stash ? ['--autostash'] : []), '@{u}'];
        try {
          await git(root, args, { timeout: networkTimeout, hooks, log: true });
        } catch (error) {
          const stopped = await inProgress(root);
          if (stopped) return { result: 'conflicts', upstream, operation: stopped, behind };
          throw error;
        }
        return { result: 'updated', upstream, mode, behind };
      });
    } finally {
      entry?.finish();
    }
  });

  // Continues or aborts a merge, rebase, cherry-pick, revert or am that stopped. Abort asks first.
  handle('git:operation', async (directory, action) => {
    if (action !== 'abort' && action !== 'continue') throw new Error('Choose continue or abort.');
    const root = await repository(directory);
    const state = await inProgress(root);
    if (!state) throw new Error('No merge or rebase is in progress.');
    if (action === 'abort' && !await confirm('git-abort', state)) return false;
    // The prepared message is kept: ':' is Git's no-op editor.
    await exclusive(root, () => git(root, ['-c', 'core.editor=:', state, '--' + action], { timeout: networkTimeout, log: true }));
    return true;
  });

  handle('git:branches', async directory => {
    const root = await repository(directory);
    const [heads, remotes, tags, reflog] = await Promise.all([
      git(root, ['for-each-ref', '--format=%(refname:short)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(committerdate:unix)%1f%(HEAD)%1f%(worktreepath)', 'refs/heads']),
      git(root, ['for-each-ref', '--format=%(refname:short)%1f%(symref)', 'refs/remotes']),
      git(root, ['for-each-ref', '--sort=-creatordate', '--count=500', '--format=%(refname:short)', 'refs/tags']),
      git(root, ['reflog', 'show', '-n', '400', '--format=%gs', 'HEAD']).catch(() => ({ stdout: '' })),
    ]);
    const refs = parseRefs({ heads: heads.stdout, remotes: remotes.stdout, tags: tags.stdout, reflog: reflog.stdout, root });
    const current = refs.local.find(branch => branch.current)?.name || null;
    const head = await git(root, ['rev-parse', '--short', 'HEAD']).then(({ stdout }) => stdout.trim()).catch(() => null);
    return { ...refs, current, head, operation: await inProgress(root).catch(() => null) };
  });

  // Checks out a local branch, a remote branch (as a new tracking branch) or a revision (detached).
  // When local changes block it, Smart Checkout (after confirmation) stashes, switches and restores.
  handle('git:checkout', async (directory, target) => {
    const { kind, name, hooks = true } = target || {};
    if (typeof hooks !== 'boolean') throw new Error('Choose valid checkout options.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      let args;
      let branch = name;
      if (kind === 'local') {
        await validBranch(root, name);
        args = ['switch', name];
      } else if (kind === 'remote') {
        if (!branchName(name) || !await refExists(root, 'refs/remotes/' + name)) throw new Error('Choose a remote branch.');
        const remotes = (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const owner = remotes.filter(remote => name.startsWith(remote + '/')).sort((a, b) => b.length - a.length)[0];
        if (!owner) throw new Error('Choose a remote branch.');
        branch = name.slice(owner.length + 1);
        await validBranch(root, branch);
        if (await refExists(root, 'refs/heads/' + branch)) {
          const upstream = (await git(root, ['rev-parse', '--abbrev-ref', branch + '@{u}']).catch(() => ({ stdout: '' }))).stdout.trim();
          if (upstream !== name) throw new Error('A local branch named ' + branch + ' already exists and does not track ' + name + '.');
          args = ['switch', branch];
        } else args = ['switch', '-c', branch, '--track', name];
      } else if (kind === 'revision') {
        args = ['switch', '--detach', await commitish(root, name)];
        branch = null;
      } else throw new Error('Choose what to check out.');
      try {
        await git(root, args, { hooks, log: true });
        return { result: 'switched', branch };
      } catch (error) {
        if (!/would be overwritten by checkout|commit your changes or stash them/i.test(error.stderr || error.message)) throw error;
        if (!await confirm('git-smart-checkout', branch || name)) return { result: 'cancelled' };
        await git(root, ['stash', 'push', '-m', 'JovTerm smart checkout'], { log: true });
        try {
          await git(root, args, { hooks, log: true });
        } catch (switchError) {
          await git(root, ['stash', 'pop', '--index'], { log: true }).catch(() => {});
          throw switchError;
        }
        try {
          await git(root, ['stash', 'pop'], { log: true });
          return { result: 'switched', branch, smart: true };
        } catch {
          return { result: 'switched', branch, smart: true, stashConflicts: true };
        }
      }
    });
  });

  handle('git:branch-create', async (directory, request) => {
    const { name, from, checkout = true, hooks = true } = request || {};
    if (typeof checkout !== 'boolean' || typeof hooks !== 'boolean') throw new Error('Choose valid branch options.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await validBranch(root, name);
      if (await refExists(root, 'refs/heads/' + name)) throw new Error('A branch named ' + name + ' already exists.');
      const base = from == null ? 'HEAD' : await commitish(root, from);
      const track = typeof from === 'string' && await refExists(root, 'refs/remotes/' + from) ? ['--track', from] : [];
      if (checkout) {
        await settled(root);
        await git(root, ['switch', '-c', name, ...(track.length ? track : [base])], { hooks, log: true });
      } else await git(root, ['branch', ...(track.length ? ['--track', name, from] : [name, base])], { log: true });
      return { name, checkout };
    });
  });

  handle('git:branch-rename', async (directory, from, to) => {
    const root = await repository(directory);
    return exclusive(root, async () => {
      await validBranch(root, from);
      await validBranch(root, to);
      if (!await refExists(root, 'refs/heads/' + from)) throw new Error('Choose a local branch.');
      if (await refExists(root, 'refs/heads/' + to)) throw new Error('A branch named ' + to + ' already exists.');
      await git(root, ['branch', '-m', from, to], { log: true });
      return { name: to };
    });
  });

  // Deletes a local branch (confirmed; unmerged work asks again) or a remote branch (confirmed, cancellable).
  handle('git:branch-delete', async (directory, op, target) => {
    const { kind, name } = target || {};
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        if (kind === 'local') {
          await validBranch(root, name);
          if (name === await currentBranch(root)) throw new Error('Check out another branch before deleting ' + name + '.');
          if (!await confirm('git-delete-branch', name)) return false;
          try {
            await git(root, ['branch', '-d', name], { log: true });
          } catch (error) {
            if (!/not fully merged/i.test(error.stderr || error.message)) throw error;
            if (!await confirm('git-delete-unmerged', name)) return false;
            await git(root, ['branch', '-D', name], { log: true });
          }
          return true;
        }
        if (kind !== 'remote' || !branchName(name) || !await refExists(root, 'refs/remotes/' + name)) throw new Error('Choose a branch to delete.');
        const remotes = (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const owner = remotes.filter(remote => name.startsWith(remote + '/')).sort((a, b) => b.length - a.length)[0];
        if (!owner) throw new Error('Choose a branch to delete.');
        if (!await confirm('git-delete-remote-branch', name)) return false;
        entry?.stage('Deleting ' + name + '…', true);
        await git(root, ['push', '--progress', owner, '--delete', name.slice(owner.length + 1)], { timeout: networkTimeout, op: entry, log: true });
        return true;
      });
    } finally {
      entry?.finish();
    }
  });

  // Merge a branch into the current one, rebase the current one onto a branch, or (with `branch`)
  // check that branch out and rebase it onto `onto`.
  handle('git:integrate', async (directory, request) => {
    const { action, ref, branch, hooks = true } = request || {};
    if (typeof hooks !== 'boolean') throw new Error('Choose valid options.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      await commitish(root, ref);
      if (action === 'merge') return integrate(root, ['merge', '--no-edit', ref], hooks);
      if (action !== 'rebase') throw new Error('Choose merge or rebase.');
      if (branch == null) return integrate(root, ['rebase', ref], hooks);
      await validBranch(root, branch);
      if (!await refExists(root, 'refs/heads/' + branch)) throw new Error('Choose a local branch.');
      return { ...await integrate(root, ['rebase', ref, branch], hooks), branch };
    });
  });

  // Fast-forwards a branch that is not checked out from its upstream, without switching to it.
  handle('git:branch-update', async (directory, op, name) => {
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        await validBranch(root, name);
        if (name === await currentBranch(root)) throw new Error('Use Update Project for the current branch.');
        const config = key => git(root, ['config', '--get', 'branch.' + name + '.' + key]).then(({ stdout }) => stdout.trim()).catch(() => '');
        const [remote, merge] = await Promise.all([config('remote'), config('merge')]);
        if (!remote || !merge) throw new Error(name + ' has no upstream branch.');
        if (!merge.startsWith('refs/') || /[\x00-\x20]/.test(merge)) throw new Error(name + ' has an unusual upstream setting.');
        entry?.stage('Updating ' + name + '…', true);
        try {
          await git(root, ['fetch', '--progress', remote, merge + ':refs/heads/' + name], { timeout: networkTimeout, op: entry, log: true });
        } catch (error) {
          if (/non-fast-forward|rejected/i.test(error.stderr || error.message)) throw new Error(name + ' has diverged from its upstream. Check it out and update it instead.');
          throw error;
        }
        return { name };
      });
    } finally {
      entry?.finish();
    }
  });

  // Pushes a branch to its upstream, or to origin with an upstream set when it has none.
  handle('git:branch-push', async (directory, op, name, hooks = true) => {
    if (typeof hooks !== 'boolean') throw new Error('Choose valid push options.');
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        await validBranch(root, name);
        if (!await refExists(root, 'refs/heads/' + name)) throw new Error('Choose a local branch.');
        if (name === await currentBranch(root)) return push(root, { op: entry, hooks });
        const config = key => git(root, ['config', '--get', 'branch.' + name + '.' + key]).then(({ stdout }) => stdout.trim()).catch(() => '');
        const [remote, merge] = await Promise.all([config('remote'), config('merge')]);
        let args;
        let upstream;
        if (remote && remote !== '.' && merge.startsWith('refs/heads/')) {
          args = ['push', '--progress', remote, 'refs/heads/' + name + ':' + merge];
          upstream = remote + '/' + merge.slice('refs/heads/'.length);
        } else {
          const remotes = (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim());
          if (!remotes.includes('origin')) throw new Error(name + ' has no upstream and the repository has no origin remote.');
          args = ['push', '--progress', '--set-upstream', 'origin', 'refs/heads/' + name + ':refs/heads/' + name];
          upstream = 'origin/' + name;
        }
        entry?.stage('Pushing ' + name + '…', true);
        await git(root, args, { timeout: networkTimeout, op: entry, hooks, log: true });
        return upstream;
      });
    } finally {
      entry?.finish();
    }
  });

  // A new worktree in an empty folder chosen in a native picker, on an existing or a new branch.
  handle('git:worktree-add', async (directory, request) => {
    const { branch, create = false } = request || {};
    if (typeof create !== 'boolean') throw new Error('Choose valid worktree options.');
    const root = await repository(directory);
    await validBranch(root, branch);
    if (create && await refExists(root, 'refs/heads/' + branch)) throw new Error('A branch named ' + branch + ' already exists.');
    if (!create && !await refExists(root, 'refs/heads/' + branch)) throw new Error('Choose a local branch.');
    if (!chooseFolder) throw new Error('Worktrees need a folder picker.');
    const target = await chooseFolder('Choose an empty folder for the ' + branch + ' worktree');
    if (!target) return null;
    if (!isLocalPath(target)) throw new Error('Choose a local folder.');
    const entries = await fs.readdir(target).catch(error => (error.code === 'ENOENT' ? [] : Promise.reject(error)));
    if (entries.length) throw new Error('Choose an empty folder for the worktree.');
    await exclusive(root, () => git(root, ['worktree', 'add', ...(create ? ['-b', branch, target, 'HEAD'] : [target, branch])], { timeout: networkTimeout, log: true }));
    const real = await fs.realpath(target);
    grants.addRoot?.(real);
    return { path: real, branch };
  });

  // Commits on each side of HEAD...ref, newest first, 200 per side.
  handle('git:compare', async (directory, ref) => {
    const root = await repository(directory);
    await commitish(root, ref);
    const list = async range => (await git(root, ['log', '--max-count=201', '--format=%h%x1f%an%x1f%ct%x1f%s', range])).stdout
      .split('\n').filter(Boolean).map(line => {
        const [hash, author, date, subject] = line.split('\x1f');
        return { hash, author, date: Number(date) * 1000, subject };
      });
    const [incoming, outgoing] = await Promise.all([list('HEAD..' + ref), list(ref + '..HEAD')]);
    return { incoming: incoming.slice(0, 200), outgoing: outgoing.slice(0, 200), more: incoming.length > 200 || outgoing.length > 200 };
  });

  handle('git:cancel', async op => cancel(operations.get(op)));

  handle('git:console', async directory => {
    const root = await repository(directory);
    return (consoles.get(root.toLowerCase()) || []).map(entry => ({ ...entry }));
  });

  handle('git:add', async (directory, files) => {
    const root = await repository(directory);
    const paths = validPaths(files, 'Choose files to add.');
    await exclusive(root, () => inChunks(root, ['add'], paths, { log: true }));
  });

  // Rolls tracked files back to HEAD. Files added since HEAD leave the index and stay on disk.
  handle('git:rollback', async (directory, files) => {
    const root = await repository(directory);
    const paths = validPaths(files, 'Choose files to roll back.');
    if (!await confirm('git-rollback', path.basename(paths[0].replace(/[\\/]+$/, '')), paths.length)) return false;
    await exclusive(root, async () => {
      const tracked = new Set();
      if (await hasHead(root)) {
        for (const group of chunkPaths(paths)) {
          const { stdout } = await git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...group]);
          for (const name of stdout.split('\0')) if (name) tracked.add(name.toLowerCase());
        }
      }
      const restore = paths.filter(item => tracked.has(item.replaceAll('\\', '/').toLowerCase()));
      const added = paths.filter(item => !tracked.has(item.replaceAll('\\', '/').toLowerCase()));
      if (added.length) await inChunks(root, ['rm', '--cached', '-q', '-r', '--ignore-unmatch'], added, { log: true });
      if (restore.length) await inChunks(root, ['restore', '--source=HEAD', '--staged', '--worktree'], restore, { log: true });
    });
    return true;
  });

  // Moves unversioned files to the Recycle Bin.
  handle('git:delete', async (directory, files) => {
    const root = await repository(directory);
    const paths = validPaths(files, 'Choose files to delete.');
    if (!await confirm('git-delete', path.basename(paths[0].replace(/[\\/]+$/, '')), paths.length)) return false;
    await exclusive(root, async () => {
      for (const file of paths) {
        const target = path.resolve(root, file);
        const real = await grants.check(target);
        if (real.toLowerCase() !== target.toLowerCase()) throw new Error('Operations through links are unavailable.');
        await trash(real);
      }
    });
    return true;
  });

  handle('git:switch', async (directory, branch, create) => {
    const root = await repository(directory);
    if (typeof branch !== 'string' || !branch || branch.length > 250 || branch.startsWith('-')) throw new Error('Enter a branch name.');
    await git(root, ['check-ref-format', '--branch', branch]);
    await exclusive(root, () => git(root, ['switch', ...(create ? ['-c'] : []), branch], { log: true }));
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
      entry = { handles: [], leases: new Set(), clear: () => clearTimeout(timer) };
      try {
        // One recursive watcher per repository. Object-store and lock churn is ignored.
        const watcher = fsSync.watch(root, { persistent: false, recursive: true }, (_, name) => {
          const file = String(name || '').replaceAll('\\', '/');
          if (/^\.git\/(objects|logs|lfs)\//.test(file) || file.endsWith('.lock') || /(^|\/)node_modules\//.test(file)) return;
          notify();
        });
        // A failed watcher releases its leases; the widgets refresh and watch again when they resume.
        watcher.on('error', () => {
          const current = watchers.get(key);
          if (current !== entry) return;
          for (const id of [...entry.leases]) release(id);
          send('git:changed', root);
        });
        entry.handles.push(watcher);
      } catch {}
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
      for (const entry of operations.values()) cancel(Object.assign(entry, { cancellable: true }));
      filterCache.clear();
      gitDirectories.clear();
    },
    stats: () => ({ watchers: watchers.size, leases: leases.size, jobs: jobs.size, operations: operations.size }),
  };
};
module.exports.parseStatus = parseStatus;
module.exports.parseLog = parseLog;
module.exports.parseBranches = parseBranches;
module.exports.validRelative = validRelative;
module.exports.baseArgs = baseArgs;
module.exports.chunkPaths = chunkPaths;
module.exports.commitRequest = commitRequest;
module.exports.parseBatch = parseBatch;
module.exports.parseFetch = parseFetch;
module.exports.redact = redact;
module.exports.consoleText = consoleText;
module.exports.updateRequest = updateRequest;
module.exports.branchName = branchName;
module.exports.parseRefs = parseRefs;
