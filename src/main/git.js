'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { randomUUID } = require('node:crypto');
const { isId, isLocalPath, pathKey, run, stopTree, which, searchEnv, errorText } = require('./util');
const { isRemoteRoot, parseRemoteRoot, remoteRoot, isRemotePath } = require('./ssh-exec');

const windows = process.platform === 'win32';
// Git reports paths with forward slashes; Windows accepts either separator.
const gitSlashes = value => (windows ? value.replaceAll('\\', '/') : value);

const versionLimit = 2 * 1024 * 1024;
const commitContentLimit = 32 * 1024 * 1024;
const pathLimit = 5000;
const untrackedLimit = 5000;
const nestedLimit = 32;
const blameLimit = 1024 * 1024;
const commandBudget = 24000;
const remoteTimeout = 120000;
// Fetch, update and push can be cancelled, so they may run longer.
const networkTimeout = 10 * 60 * 1000;
// A clone can be large; it can be cancelled like any network step.
const cloneTimeout = 60 * 60 * 1000;
const consoleLimit = 100;
const inProgressFiles = [['rebase-merge', 'rebase'], ['rebase-apply/applying', 'am'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
// A hooks folder that never exists, used when the user turns Git hooks off.
const noHooks = path.join(os.tmpdir(), 'jovterm-no-hooks-' + randomUUID());
// The same on an SSH host: a path below a device file can never be a folder.
const remoteNoHooks = '/dev/null/jovterm-no-hooks';
// Git over SSH gets only these variables; the local environment is never forwarded.
const remoteEnv = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' };
const remoteRootLife = 30000;

// Porcelain v2 unmerged codes, named from the user's side of a merge.
const conflictKinds = {
  UU: 'both-modified', AA: 'both-added', DU: 'deleted-by-us', UD: 'deleted-by-them', AU: 'added-by-us', UA: 'added-by-them', DD: 'both-deleted',
};

// Porcelain v2 `<sub>` field: "N..." for a file, "S<c><m><u>" for a submodule (commit changed,
// tracked changes inside, untracked files inside).
function submoduleState(field) {
  if (!field || field[0] !== 'S') return undefined;
  return { commit: field[1] === 'C', modified: field[2] === 'M', untracked: field[3] === 'U' };
}

function withSubmodule(file, field) {
  const submodule = submoduleState(field);
  if (submodule) file.submodule = submodule;
  return file;
}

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
      result.files.push(withSubmodule({ path: fields.slice(8).join(' '), index: fields[1][0], worktree: fields[1][1], kind: 'changed' }, fields[2]));
    } else if (type === '2') {
      const fields = line.split(' ');
      result.files.push(withSubmodule({ path: fields.slice(9).join(' '), orig: parts[++index], index: fields[1][0], worktree: fields[1][1], kind: 'renamed' }, fields[2]));
    } else if (type === 'u') {
      const fields = line.split(' ');
      result.files.push(withSubmodule({ path: fields.slice(10).join(' '), index: 'U', worktree: 'U', kind: 'conflict', conflict: fields[1], conflictKind: conflictKinds[fields[1]] || 'both-modified' }, fields[2]));
    } else if (type === '?') {
      result.files.push({ path: line.slice(2), index: '.', worktree: '?', kind: 'untracked' });
    }
  }
  return result;
}

// Log records: hash, short hash, parents, author, email, author date, decorations, subject.
const logFormat = '%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s';
const hashPattern = /^[0-9a-f]{7,64}$/;

// `%D` with `--decorate=full`: "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main".
function parseDecorations(text) {
  const refs = [];
  for (let item of String(text || '').split(', ')) {
    item = item.trim();
    if (!item) continue;
    if (item === 'HEAD') { refs.push({ kind: 'head', name: 'HEAD' }); continue; }
    let current = false;
    if (item.startsWith('HEAD -> ')) {
      current = true;
      item = item.slice(8);
    }
    if (item.startsWith('tag: refs/tags/')) refs.push({ kind: 'tag', name: item.slice(15) });
    else if (item.startsWith('refs/heads/')) refs.push({ kind: 'local', name: item.slice(11), current });
    else if (item.startsWith('refs/remotes/') && !item.endsWith('/HEAD')) refs.push({ kind: 'remote', name: item.slice(13) });
  }
  return refs.slice(0, 50);
}

function parseLog(text) {
  return text.split('\x1e').map(record => record.replace(/^\n+|\n+$/g, '')).filter(Boolean).map(record => {
    const [hash, short, parents, author, email, date, refs, subject] = record.split('\x1f');
    return {
      hash, short, parents: String(parents || '').split(' ').filter(value => hashPattern.test(value)), author, email: email || '',
      date: Number(date) * 1000, refs: parseDecorations(refs), subject: subject || '',
    };
  }).filter(entry => hashPattern.test(entry.hash || ''));
}

function cleanFilter(value, message) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(message);
  return value.trim();
}

// The Log view's request: a page of commits with optional filters. A number alone is a count.
function logRequest(value) {
  if (value == null || typeof value === 'number') value = { count: value };
  if (typeof value !== 'object') throw new Error('Choose valid log options.');
  const count = Math.max(1, Math.min(500, Math.floor(Number(value.count)) || 100));
  const skip = value.skip == null ? 0 : Number(value.skip);
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000) throw new Error('Choose valid log options.');
  const scope = value.scope == null || value.scope === '' ? 'HEAD' : value.scope;
  if (typeof scope !== 'string' || scope.length > 255) throw new Error('Choose a branch.');
  const author = cleanFilter(value.author, 'Enter a valid author.');
  const text = cleanFilter(value.text, 'Enter valid search text.');
  const date = name => {
    const item = value[name];
    if (item == null || item === '') return '';
    if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item)) throw new Error('Enter a valid date.');
    return item;
  };
  const file = value.path == null || value.path === '' ? '' : value.path;
  if (file && !validRelative(file)) throw new Error('Enter a path inside the repository.');
  if (value.follow != null && typeof value.follow !== 'boolean') throw new Error('Choose valid log options.');
  // Following renames needs exactly one file and one line of history.
  const follow = value.follow === true;
  if (follow && (!file || scope === 'all')) throw new Error('Show the history of one file on one branch to follow renames.');
  return { count, skip, scope, author, text, since: date('since'), until: date('until'), path: file.replaceAll('\\', '/'), follow };
}

// `git log --follow --name-status -z` output: each record is the log header, a NUL, then the file's
// status and path at that commit (old and new path for a rename). A merge lists no file and keeps
// the name of the newer commit. Each commit gets `file: {path, orig?}`.
function parseFollowLog(text, start) {
  let name = start;
  const commits = [];
  for (const record of String(text).split('\x1e')) {
    const cut = record.indexOf('\0');
    const [commit] = parseLog('\x1e' + (cut < 0 ? record : record.slice(0, cut)));
    if (!commit) continue;
    const [entry] = cut < 0 ? [] : parseNameStatus(record.slice(cut + 1).replace(/^\n/, ''), 1).files;
    commit.file = entry ? { path: entry.path, ...(entry.orig ? { orig: entry.orig } : {}) } : { path: name };
    if (entry) name = entry.orig || entry.path;
    commits.push(commit);
  }
  return commits;
}

// `git blame --incremental` output: groups of lines, with a commit's details the first time it
// appears. Returns each commit once and, for every line, the index of its commit (-1 if unknown).
function parseBlame(text, lineCount) {
  const commits = [];
  const indexes = new Map();
  const lines = new Array(lineCount).fill(-1);
  let group = null;
  for (const line of String(text).split('\n')) {
    const head = /^([0-9a-f]{40,64}) \d+ (\d+) (\d+)$/.exec(line);
    if (head) {
      let index = indexes.get(head[1]);
      if (index === undefined) {
        index = commits.length;
        indexes.set(head[1], index);
        const uncommitted = /^0+$/.test(head[1]);
        commits.push({ hash: head[1], author: uncommitted ? 'Not committed yet' : '', time: 0, summary: '', boundary: false, uncommitted });
      }
      group = { index, from: Number(head[2]) - 1, count: Number(head[3]) };
      for (let offset = 0; offset < group.count; offset++) {
        const at = group.from + offset;
        if (at >= 0 && at < lineCount) lines[at] = index;
      }
      continue;
    }
    if (!group) continue;
    const commit = commits[group.index];
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1);
    if (key === 'filename') { group = null; continue; }
    if (commit.uncommitted) continue;
    if (key === 'author') commit.author = value.slice(0, 200);
    else if (key === 'author-time') commit.time = Number(value) * 1000 || 0;
    else if (key === 'summary') commit.summary = value.slice(0, 500);
    else if (key === 'boundary') commit.boundary = true;
  }
  return { commits, lines };
}

// `--name-status -z` output: status, then one path (two for renames and copies).
function parseNameStatus(text, limit = pathLimit) {
  const parts = String(text).split('\0');
  const files = [];
  let truncated = false;
  for (let index = 0; index < parts.length;) {
    const status = parts[index++];
    if (!status) continue;
    const letter = status[0];
    let orig;
    if (letter === 'R' || letter === 'C') orig = parts[index++];
    const file = parts[index++];
    if (!file) break;
    if (files.length >= limit) { truncated = true; break; }
    files.push({ status: letter, path: file, ...(orig && letter === 'R' ? { orig } : {}) });
  }
  return { files, truncated };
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

// Remote names follow the branch rules; `check-ref-format` decides the rest.
function remoteName(value) {
  return branchName(value) && value.length <= 100 && !value.endsWith('/') && !value.includes('//');
}

// Remote URLs: http(s), ssh, git and file URLs, scp-style `user@host:path`, and absolute local paths.
// Remote helpers (`ext::`, `fd::`, any `<transport>::`) and option-looking text are refused.
function remoteUrl(value) {
  if (typeof value !== 'string') return false;
  if (!value || value.length > 2048 || value !== value.trim() || value.startsWith('-') || /[\x00-\x1f\x7f]/.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*::/i.test(value)) return false;
  if (/^(https?|ssh|git|file):\/\/[^\s]+$/i.test(value)) return true;
  if (/^([^\s@/\\:]+@)?[^\s@/\\:]{2,}:[^\s\\]+$/.test(value)) return true;
  // A local repository: a drive path, or a rooted path on systems that have them.
  return /^[a-z]:[\\/][^\x00-\x1f<>"|?*:]*$/i.test(value) || (!windows && isLocalPath(value));
}

// A remote URL as the UI shows it: any user information in an http(s) URL may be a token.
function displayUrl(url) {
  return String(url).replace(/^(https?:\/\/)[^\s/@]+@/i, '$1***@');
}

// `git remote -v`: one fetch and one push line per remote.
function parseRemotes(text) {
  const remotes = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line);
    if (!match) continue;
    const entry = remotes.get(match[1]) || { name: match[1], fetch: '', push: '' };
    entry[match[3]] = match[2];
    remotes.set(match[1], entry);
  }
  return [...remotes.values()].slice(0, 100).map(({ name, fetch, push }) => ({
    name, url: displayUrl(fetch), push: push && push !== fetch ? displayUrl(push) : null,
    credentials: displayUrl(fetch) !== fetch || displayUrl(push) !== push,
  }));
}

// `for-each-ref refs/tags` with name, object type, peeled and own short ids, date and subject.
function parseTags(text) {
  return String(text).split('\n').filter(Boolean).slice(0, 500).map(line => {
    const [ref, type, peeled, own, date, subject] = line.split('\x1f');
    const annotated = type === 'tag';
    return { name: String(ref || '').replace(/^refs\/tags\//, ''), annotated, short: annotated ? peeled || own : own, date: Number(date) * 1000 || 0, subject: annotated ? (subject || '').slice(0, 300) : '' };
  }).filter(tag => tag.name);
}

// A folder name for a clone: one path segment Windows accepts.
function folderName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\x00-\x1f<>:"/\\|?*]/.test(value)
    && value !== '.' && value !== '..' && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(value);
}

// The folder `git clone` would create for a URL: its last segment without `.git`.
function cloneName(url) {
  const last = String(url).replace(/[\\/]+$/, '').split(/[\\/:]/).pop() || '';
  const name = last.replace(/\.git$/i, '').replace(/[\x00-\x1f<>:"/\\|?*]/g, '').replace(/[. ]+$/, '');
  return folderName(name) ? name : 'repository';
}

// A `.gitignore` line that matches exactly one path from the repository root. The leading slash
// anchors it (and keeps a leading `#` or `!` literal); glob characters and trailing spaces are escaped.
function ignorePattern(file) {
  const directory = /[\\/]$/.test(file);
  const clean = file.replaceAll('\\', '/').replace(/\/+$/, '');
  const escaped = clean.replace(/[*?[\\]/g, '\\$&').replace(/ +$/, spaces => '\\ '.repeat(spaces.length));
  return '/' + escaped + (directory ? '/' : '');
}

// `*.ext` for a file name with a plain extension, or null.
function extensionPattern(file) {
  const ext = path.posix.extname(file.replaceAll('\\', '/').replace(/\/+$/, ''));
  return /^\.[A-Za-z0-9_+-]{1,32}$/.test(ext) ? '*' + ext : null;
}

// `for-each-ref` output for the branch popup. Fields are separated by \x1f.
function parseRefs({ heads = '', remotes = '', tags = '', reflog = '', root = '' }) {
  const local = heads.split('\n').filter(Boolean).slice(0, 2000).map(line => {
    const [name, upstream, track, date, head, worktree] = line.split('\x1f');
    const ahead = Number(/ahead (\d+)/.exec(track || '')?.[1] || 0);
    const behind = Number(/behind (\d+)/.exec(track || '')?.[1] || 0);
    const elsewhere = worktree && pathKey(path.resolve(worktree)) !== pathKey(path.resolve(root)) ? path.resolve(worktree) : null;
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

// Watcher events that never change what the Git block shows: object stores, logs and LFS of the
// repository and of nested repositories or submodules (`.git/modules/<name>/…`), locks and dependencies.
function ignoredChange(file) {
  return /(^|\/)\.git\/(modules\/.+\/)?(objects|logs|lfs)\//.test(file) || file.endsWith('.lock') || /(^|\/)node_modules\//.test(file);
}

function validRelative(file) {
  return typeof file === 'string' && file.length > 0 && file.length < 4096 && !/[\0\r\n]/.test(file) && !path.isAbsolute(file)
    && !/^[a-z]:/i.test(file) && !file.split(/[\\/]/).includes('..');
}

// Global options for every Git call. Repository configuration must not start programs on reads:
// fsmonitor, external diff and the pager are switched off here, textconv and filters per command.
function baseArgs(root, { hooks = true, filters = [], hooksPath = noHooks } = {}) {
  const args = ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '-c', 'color.ui=false',
    '-c', 'diff.external=', '-c', 'core.pager=cat', '-c', 'core.editor=false', '-c', 'sequence.editor=false',
    // A remote URL configured as `ext::<command>` would start that command on fetch, push or clone.
    '-c', 'protocol.ext.allow=never'];
  if (!hooks) args.push('-c', 'core.hooksPath=' + hooksPath);
  for (const name of filters) args.push('-c', 'filter.' + name + '.clean=', '-c', 'filter.' + name + '.smudge=', '-c', 'filter.' + name + '.process=', '-c', 'filter.' + name + '.required=false');
  return args;
}

function gitEnv(extra) {
  return { ...searchEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C', ...extra };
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
    const key = pathKey(entry.path);
    if (seen.has(key)) throw new Error('Each file can be committed once.');
    seen.add(key);
    return { path: entry.path, orig: entry.orig, mode: entry.mode, content: entry.mode === 'content' ? entry.content : undefined };
  });
  return { message: message.replace(/\r\n/g, '\n'), amend, push, hooks, signoff, entries: normalized };
}

const rebaseActions = ['pick', 'reword', 'squash', 'fixup', 'drop'];
const rebaseLimit = 200;

// Checks an interactive rebase plan against the commits it was built from. Steps list every
// planned commit once, in the new order. A squash or fixup joins the kept step before it; the
// message of a group's first step is used when that step is reworded or the group has a squash.
function rebaseRequest(value, planned) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.steps)) throw new Error('Choose the commits to rebase.');
  const { steps, autostash = false, hooks = true } = value;
  if (typeof autostash !== 'boolean' || typeof hooks !== 'boolean') throw new Error('Choose valid rebase options.');
  const expected = new Set(planned);
  if (steps.length !== expected.size) throw new Error('The rebase plan does not match the history. Reload it.');
  const seen = new Set();
  const normalized = steps.map(step => {
    if (!step || typeof step !== 'object' || !expected.has(step.hash) || seen.has(step.hash)) throw new Error('The rebase plan does not match the history. Reload it.');
    if (!rebaseActions.includes(step.action)) throw new Error('Choose pick, reword, squash, fixup or drop.');
    if (step.message !== undefined && (typeof step.message !== 'string' || step.message.length > 20000)) throw new Error('Commit messages are limited to 20000 characters.');
    seen.add(step.hash);
    return { hash: step.hash, action: step.action, message: step.message === undefined ? undefined : step.message.replace(/\r\n/g, '\n') };
  });
  const kept = normalized.filter(step => step.action !== 'drop');
  if (!kept.length) throw new Error('Keep at least one commit.');
  if (kept[0].action === 'squash' || kept[0].action === 'fixup') throw new Error('The first kept commit cannot be squashed or fixed up: there is nothing before it to join.');
  for (const group of rebaseGroups(normalized)) {
    if (group.needsMessage && !group.head.message?.trim()) throw new Error('Enter a message for ' + group.head.hash.slice(0, 7) + '.');
  }
  return { steps: normalized, autostash, hooks };
}

// Kept steps grouped from a pick or reword through the squashes and fixups that join it.
function rebaseGroups(steps) {
  const groups = [];
  for (const step of steps) {
    if (step.action === 'drop') continue;
    if (step.action === 'squash' || step.action === 'fixup') {
      const group = groups.at(-1);
      group.members.push(step);
      if (step.action === 'squash') group.needsMessage = true;
    } else groups.push({ head: step, members: [], needsMessage: step.action === 'reword' });
  }
  return groups;
}

// A path quoted for the POSIX shell that Git for Windows runs editors and exec lines with.
function shellQuote(file) {
  return "'" + String(file).replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
}

// The todo list Git runs. Squashes become fixups and reworded or squashed groups end with an amend
// that reads the message prepared in the block, so Git never needs an editor. `messageFile(index)`
// names the file holding group `index`'s message.
function rebaseTodo(steps, messageFile, hooks = true) {
  const lines = [];
  const groups = rebaseGroups(steps);
  const tail = new Map(groups.map((group, index) => [(group.members.at(-1) || group.head).hash, index]));
  for (const step of steps) {
    lines.push((step.action === 'drop' ? 'drop ' : step.action === 'squash' || step.action === 'fixup' ? 'fixup ' : 'pick ') + step.hash);
    const index = tail.get(step.hash);
    if (index !== undefined && groups[index].needsMessage) {
      lines.push('exec git commit --amend --allow-empty -q' + (hooks ? '' : ' --no-verify') + ' -F ' + shellQuote(messageFile(index)));
    }
  }
  return lines.join('\n') + '\n';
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

// `stash list` records: selector, hash, parents, unix time and reflog subject, separated by \x1f.
// Subjects read "On main: message" or "WIP on main: abc1234 last commit subject".
const stashFormat = '%x1e%gd%x1f%H%x1f%P%x1f%ct%x1f%gs';
const stashLimit = 500;

function parseStashList(text) {
  const list = [];
  for (const record of String(text).split('\x1e')) {
    const [selector, hash, parents, time, subject = ''] = record.replace(/^\n+|\n+$/g, '').split('\x1f');
    const index = Number(/^stash@\{(\d+)\}$/.exec(selector || '')?.[1]);
    if (!Number.isSafeInteger(index) || !hashPattern.test(hash || '')) continue;
    const match = /^(WIP on|On) ([^:]*): (.*)$/s.exec(subject);
    const branch = match && match[2] !== '(no branch)' ? match[2] : null;
    const message = match ? (match[1] === 'WIP on' ? match[3].replace(/^[0-9a-f]{4,64} /, '') : match[3]) : subject;
    const parentList = String(parents || '').split(' ').filter(value => hashPattern.test(value));
    list.push({ index, hash, parents: parentList, time: Number(time) * 1000 || 0, message: message.slice(0, 1000), branch, wip: match?.[1] === 'WIP on', untracked: parentList.length >= 3 });
    if (list.length >= stashLimit) break;
  }
  return list;
}

// A stash entry as the list showed it: its position and the commit it had then. The position alone
// is not enough, because every pop or drop renumbers the entries after it.
function stashEntry(value) {
  const { index, hash } = value || {};
  if (!Number.isSafeInteger(index) || index < 0 || index > 99999 || typeof hash !== 'string' || !/^[0-9a-f]{40,64}$/.test(hash)) throw new Error('Choose a stash.');
  return { index, hash, ref: 'stash@{' + index + '}' };
}

// Stash Changes: everything, or the chosen entries shaped like a commit request. Content entries
// also carry the text left on disk (`remain`) and the working file's revision when it was read.
function stashRequest(value) {
  if (!value || typeof value !== 'object') throw new Error('Choose what to stash.');
  const { message = '', untracked = false, entries } = value;
  if (typeof message !== 'string' || message.length > 1000 || message.includes('\0')) throw new Error('Enter a shorter stash message.');
  if (typeof untracked !== 'boolean') throw new Error('Choose valid stash options.');
  // A stash message is one line in the reflog.
  const text = message.replace(/[\x00-\x20\x7f]+/g, ' ').trim();
  if (entries == null) return { message: text, untracked, entries: null };
  const { entries: normalized } = commitRequest({ message: 'stash', entries });
  if (!normalized.length) throw new Error('Choose changes to stash.');
  let total = 0;
  for (const [index, entry] of normalized.entries()) {
    if (entry.mode !== 'content') continue;
    const { remain, revision } = entries[index];
    if (typeof remain !== 'string' || typeof revision !== 'string' || !revision || revision.length > 160) throw new Error('Choose valid changes to stash.');
    total += remain.length;
    if (total > commitContentLimit) throw new Error('The selected changes are too large to stash here.');
    Object.assign(entry, { remain, revision });
  }
  return { message: text, untracked, entries: normalized };
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

const textEncodings = ['utf8', 'utf8bom', 'utf16le', 'utf16be', 'windows-1252'];
// Windows-1252 bytes 0x80-0x9F; the five it leaves undefined decode to the C1 code points and back.
const cp1252High = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f'
  + '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

function bomEncoding(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf16le';
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf16be';
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf8bom';
  return null;
}

function encodeText(text, encoding) {
  if (encoding === 'utf8') return Buffer.from(text, 'utf8');
  if (encoding === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const body = Buffer.from(text, 'utf16le');
    if (encoding === 'utf16be') body.swap16();
    return Buffer.concat([Buffer.from(encoding === 'utf16le' ? [0xff, 0xfe] : [0xfe, 0xff]), body]);
  }
  const bytes = Buffer.alloc(text.length);
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    const high = cp1252High.indexOf(text[index]);
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) bytes[index] = code;
    else if (high >= 0) bytes[index] = 0x80 + high;
    else throw new Error('The result has characters that Windows-1252 cannot store.');
  }
  return bytes;
}

// Text of a file version in its own encoding: a byte order mark picks UTF-8 or UTF-16, otherwise
// UTF-8 when the bytes are valid UTF-8, else Windows-1252. `lossless` says encoding it back gives the
// same bytes, so a merge result can be written without changing anything it did not touch.
function decodeText(buffer) {
  const bom = bomEncoding(buffer);
  let encoding = bom || 'utf8';
  let text;
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    if (buffer.length % 2) return { text: null, encoding, lossless: false };
    const body = Buffer.from(buffer.subarray(2));
    if (encoding === 'utf16be') body.swap16();
    text = body.toString('utf16le');
  } else {
    text = buffer.subarray(bom ? 3 : 0).toString('utf8');
    if (!bom && !Buffer.from(text, 'utf8').equals(buffer)) {
      encoding = 'windows-1252';
      text = '';
      for (const byte of buffer) text += byte >= 0x80 && byte < 0xa0 ? cp1252High[byte - 0x80] : String.fromCharCode(byte);
    }
  }
  let lossless = false;
  try { lossless = encodeText(text, encoding).equals(buffer); } catch {}
  return { text, encoding, lossless };
}

// Shapes file versions read by `blobs` or `readWorktree` for the diff viewer: text when every side
// is a small text file, plus whether each side survives a UTF-8 round trip.
function versionText(sides) {
  const tooLarge = sides.some(side => side && !side.special && !side.buffer && side.size > versionLimit);
  const special = sides.some(side => side?.special);
  const binary = !tooLarge && (special || sides.some(side => side?.buffer && isBinary(side.buffer)));
  return {
    binary, tooLarge,
    text: side => (side?.buffer && !binary && !tooLarge ? side.buffer.toString('utf8') : null),
    lossless: side => !side?.buffer || Buffer.from(side.buffer.toString('utf8'), 'utf8').equals(side.buffer),
  };
}

function fileRevision(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
}

const resetModes = ['soft', 'mixed', 'keep', 'hard'];
// What a commit's files are shown against: its first parent, the working tree, or (for a stash) the
// untracked files in its third parent.
const compareModes = ['parent', 'local', 'untracked'];
// Log reads never start signature checks or follow renames behind the graph's back.
const logConfig = ['-c', 'log.showSignature=false', '-c', 'log.follow=false'];

// Calls on a repository named `ssh://<user@host:port><path>` run through `sshExec` (ssh-exec.js).
module.exports = function registerGit({ handle, send, grants, confirm, trash, chooseFolder, sshExec }) {
  const watchers = new Map();
  const leases = new Map();
  const pendingLeases = new Set();
  const inflight = new Map();
  const jobs = new Map();
  const filterCache = new Map();
  const operations = new Map();
  const consoles = new Map();
  const gitDirectories = new Map();
  const remoteRoots = new Map();

  function remoteOf(root) {
    return isRemoteRoot(root) ? parseRemoteRoot(root) : null;
  }

  // Local paths compare as this system does (without case on Windows); paths on an SSH host keep their case.
  function rootKey(root) {
    return isRemoteRoot(root) ? root : pathKey(root);
  }

  function localOnly(root) {
    if (isRemoteRoot(root)) throw new Error('This is not available over SSH yet.');
  }

  function remoteFile(remote, file) {
    return path.posix.join(remote.path, String(file).replaceAll('\\', '/'));
  }

  // `op` tracks a cancellable, progress-reporting operation; `log` records the command in the console.
  async function git(root, args, options = {}) {
    const remote = remoteOf(root);
    const executable = remote ? null : await which('git');
    if (!remote && !executable) throw new Error('Git was not found on PATH. Install Git to use the Git manager.');
    if (remote && !sshExec?.hasHost(remote.key)) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
    const entry = options.op;
    if (entry?.cancelled) throw new Error('Cancelled.');
    try {
      const settings = {
        timeout: options.timeout ?? 20000,
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        encoding: options.encoding,
        input: options.input,
        onSpawn: entry ? child => entry.spawned(child) : undefined,
        onStderr: entry ? text => entry.progress(text) : undefined,
      };
      const result = remote
        ? await sshExec.git(remote.key, [...baseArgs(remote.path, { ...options, hooksPath: remoteNoHooks }), ...args], { ...settings, env: { ...remoteEnv, ...options.env } })
        // Its own process group lets a cancel stop the helpers it starts too.
        : await run(executable, [...baseArgs(root, options), ...args], { ...settings, env: gitEnv(options.env), detached: Boolean(entry) });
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
    const key = rootKey(root);
    const list = consoles.get(key) || [];
    const command = 'git ' + args.map(arg => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');
    list.push({ time: Date.now(), command: redact(command).slice(0, 600), output: consoleText(output), ok });
    while (list.length > consoleLimit) list.shift();
    consoles.set(key, list);
    send('git:console', root);
  }

  // Stops a process and the helpers it started (remote helpers, ssh).
  const killTree = stopTree;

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

  function gitDirectory(root) {
    const key = rootKey(root);
    if (!gitDirectories.has(key)) {
      const resolve = remoteOf(root)
        ? text => { if (!isRemotePath(text)) throw new Error('The SSH host returned an unexpected Git folder.'); return text; }
        : text => path.resolve(text);
      gitDirectories.set(key, git(root, ['rev-parse', '--absolute-git-dir']).then(({ stdout }) => resolve(stdout.trim())).catch(error => { gitDirectories.delete(key); throw error; }));
    }
    return gitDirectories.get(key);
  }

  // A merge, rebase, cherry-pick, revert or am that stopped part way, from the repository's state files.
  async function inProgress(root) {
    const directory = await gitDirectory(root);
    const remote = remoteOf(root);
    if (remote) {
      const found = await sshExec.exists(remote.key, inProgressFiles.map(([name]) => path.posix.join(directory, name)));
      const index = found.indexOf(true);
      return index < 0 ? null : inProgressFiles[index][1];
    }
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
    const key = rootKey(root);
    const previous = jobs.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(action);
    const tail = result.catch(() => {});
    jobs.set(key, tail);
    tail.then(() => { if (jobs.get(key) === tail) jobs.delete(key); });
    return result;
  }

  async function repository(directory) {
    if (isRemoteRoot(directory)) return remoteRepository(directory);
    if (!isLocalPath(directory)) throw new Error('Choose a local folder.');
    const real = await grants.check(directory);
    const key = pathKey(real);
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

  // A folder on an SSH host, resolved to its repository's top level. Answers are kept for 30 seconds,
  // since each Git call over SSH is a new connection.
  async function remoteRepository(directory) {
    const remote = parseRemoteRoot(directory);
    if (!remote) throw new Error('Choose an absolute folder on the server.');
    if (!sshExec?.hasHost(remote.key)) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
    const id = remoteRoot(remote.key, remote.path);
    const cached = remoteRoots.get(id);
    if (cached && Date.now() - cached.time < remoteRootLife) return cached.root;
    try {
      const { stdout } = await git(id, ['rev-parse', '--show-toplevel']);
      const top = stdout.trim();
      if (!isRemotePath(top)) throw new Error('The SSH host returned an unexpected repository folder.');
      const root = remoteRoot(remote.key, top);
      if (remoteRoots.size >= 200) remoteRoots.clear();
      remoteRoots.set(id, { root, time: Date.now() });
      return root;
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

  async function validTag(root, name) {
    if (!branchName(name)) throw new Error('Enter a valid tag name.');
    try {
      await git(root, ['check-ref-format', 'refs/tags/' + name]);
    } catch {
      throw new Error('"' + name + '" is not a valid tag name.');
    }
  }

  async function remoteList(root) {
    return (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  }

  // A remote the repository has, or (when none is named) the current branch's remote, origin or the only one.
  async function chooseRemote(root, name) {
    const remotes = await remoteList(root);
    if (name != null) {
      if (!remotes.includes(name)) throw new Error('Choose a remote of this repository.');
      return name;
    }
    const branch = await currentBranch(root).catch(() => '');
    const tracked = branch ? (await git(root, ['config', '--get', 'branch.' + branch + '.remote']).catch(() => ({ stdout: '' }))).stdout.trim() : '';
    if (remotes.includes(tracked)) return tracked;
    if (remotes.includes('origin')) return 'origin';
    if (remotes.length === 1) return remotes[0];
    throw new Error(remotes.length ? 'Choose a remote.' : 'This repository has no remotes. Add one in Manage Remotes.');
  }

  async function validRemote(root, name) {
    if (!remoteName(name)) throw new Error('Enter a valid remote name.');
    try {
      await git(root, ['check-ref-format', 'refs/remotes/' + name + '/HEAD']);
    } catch {
      throw new Error('"' + name + '" is not a valid remote name.');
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

  // The start of a small state file in the Git directory, or '' when it is missing.
  async function stateText(root, directory, name, limit = 4096) {
    const remote = remoteOf(root);
    if (remote) {
      const side = await sshExec.read(remote.key, path.posix.join(directory, name), 65536).catch(() => null);
      return side?.buffer ? side.buffer.subarray(0, limit).toString('utf8') : '';
    }
    let file;
    try {
      file = await fs.open(path.join(directory, ...name.split('/')), 'r');
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await file.read(buffer, 0, limit, 0);
      return buffer.subarray(0, bytesRead).toString('utf8');
    } catch {
      return '';
    } finally {
      await file?.close().catch(() => {});
    }
  }

  // Which index stage is the user's side, and names for both sides. During a rebase Git's "ours" is
  // the upstream being rebased onto, so "yours" is stage 3, the commit being replayed.
  async function conflictSides(root) {
    const [operation, directory] = await Promise.all([inProgress(root), gitDirectory(root)]);
    const short = text => (/^[0-9a-f]{7,64}/.exec(text.trim())?.[0] || '').slice(0, 7);
    const clean = text => text.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80);
    const head = short((await git(root, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => ({ stdout: '' }))).stdout);
    if (operation === 'rebase') {
      const name = ((await stateText(root, directory, 'rebase-merge/head-name')) || (await stateText(root, directory, 'rebase-apply/head-name'))).trim().replace(/^refs\/heads\//, '');
      const commit = short(await stateText(root, directory, 'REBASE_HEAD'));
      const yours = (name && name !== 'detached HEAD' ? name : 'Your commit') + (commit ? ' (' + commit + ')' : '');
      return { operation, swap: true, yours: clean(yours), theirs: clean('Upstream' + (head ? ' (' + head + ')' : '')) };
    }
    const branch = await currentBranch(root).catch(() => '');
    const yours = clean(branch || (head ? 'HEAD (' + head + ')' : 'HEAD'));
    // Conflicts with no operation in progress come from applying a stash.
    let theirs = 'Stashed changes';
    if (operation === 'merge') {
      const from = /^Merge (?:remote-tracking )?branch(?:es)? '([^']+)'/.exec(await stateText(root, directory, 'MERGE_MSG'))?.[1];
      const commit = short(await stateText(root, directory, 'MERGE_HEAD'));
      theirs = (from || 'Merged commit') + (commit ? ' (' + commit + ')' : '');
    } else if (operation === 'cherry-pick') {
      theirs = 'Cherry-pick ' + short(await stateText(root, directory, 'CHERRY_PICK_HEAD'));
    } else if (operation === 'revert') {
      theirs = 'Revert of ' + short(await stateText(root, directory, 'REVERT_HEAD'));
    } else if (operation === 'am') {
      theirs = 'Patch';
    }
    return { operation, swap: false, yours, theirs: clean(theirs) };
  }

  // The stages each conflicted path has in the index, keyed by lower-case forward-slash path.
  async function conflictStages(root, paths) {
    const stages = new Map();
    for (const group of chunkPaths(paths)) {
      const { stdout } = await git(root, ['ls-files', '-u', '-z', '--', ...group]);
      for (const entry of stdout.split('\0')) {
        const match = /^\d+ [0-9a-f]+ ([123])\t([^]+)$/.exec(entry);
        if (!match) continue;
        const key = pathKey(match[2]);
        if (!stages.has(key)) stages.set(key, new Set());
        stages.get(key).add(match[1]);
      }
    }
    return stages;
  }

  // Merge, rebase and similar commands: a stop on conflicts is a result, not an error.
  async function integrate(root, args, hooks, env) {
    const before = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    try {
      await git(root, args, { timeout: networkTimeout, hooks, env, log: true });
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
    return (await existsMany(root, [file]))[0];
  }

  // Whether each path (relative to the working tree) exists; one call for a whole list over SSH.
  async function existsMany(root, files) {
    const remote = remoteOf(root);
    if (remote) return sshExec.exists(remote.key, files.map(file => remoteFile(remote, file)));
    return Promise.all(files.map(file => fs.lstat(path.join(root, file)).then(() => true, () => false)));
  }

  async function readWorktree(root, file) {
    const remote = remoteOf(root);
    if (remote) return sshExec.read(remote.key, remoteFile(remote, file), versionLimit);
    const target = path.join(root, file);
    let info;
    try {
      info = await fs.lstat(target);
    } catch {
      return null;
    }
    if (!info.isFile()) return { buffer: null, size: 0, special: true };
    const real = await grants.check(target);
    if (pathKey(real) !== pathKey(path.resolve(target))) return { buffer: null, size: 0, special: true };
    if (info.size > versionLimit) return { buffer: null, size: info.size, revision: fileRevision(info) };
    return { buffer: await fs.readFile(real), size: info.size, revision: fileRevision(info) };
  }

  // The working file's identity for a checked write: 'missing' when it does not exist.
  async function worktreeRevision(root, file) {
    if (isRemoteRoot(root)) return null;
    try { return fileRevision(await fs.lstat(path.join(root, file))); } catch { return 'missing'; }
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
    const remote = remoteOf(root);
    // Over SSH the temporary index lives in the repository's Git folder on the host.
    const index = remote ? path.posix.join(await gitDirectory(root), 'jovterm-index-' + randomUUID()) : path.join(os.tmpdir(), 'jovterm-index-' + randomUUID());
    const env = { GIT_INDEX_FILE: index };
    const committed = [];
    try {
      await git(root, (await hasHead(root)) ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], { env });
      const additions = [];
      const removals = [];
      const whole = request.entries.filter(entry => entry.mode === 'whole');
      const present = await existsMany(root, whole.map(entry => entry.path));
      for (const entry of request.entries) {
        committed.push(entry.path);
        if (entry.orig) { committed.push(entry.orig); removals.push(entry.orig); }
      }
      whole.forEach((entry, position) => (present[position] ? additions : removals).push(entry.path));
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
      if (remote) await sshExec.remove(remote.key, index).catch(() => {});
      else {
        await fs.rm(index, { force: true }).catch(() => {});
        await fs.rm(index + '.lock', { force: true }).catch(() => {});
      }
    }
    // The real index follows the new commit for the committed paths only; other staged work stays.
    if (committed.length) await inChunks(root, ['reset', '-q', 'HEAD'], [...new Set(committed)]).catch(() => {});
    const { stdout } = await git(root, ['log', '-1', '--format=%h%x1f%s']);
    const [hash, subject] = stdout.trim().split('\x1f');
    return { hash, subject };
  }

  // Lists every untracked file, so a new folder shows its files in the tree. A folder holding thousands of
  // unignored files (build output, dependencies) would flood the list, so past `untrackedLimit` files or the
  // output cap the status falls back to Git's one entry per new folder and says so.
  async function untrackedStatus(root) {
    try {
      const { stdout } = await read(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
      const status = parseStatus(stdout);
      if (status.files.filter(file => file.kind === 'untracked').length <= untrackedLimit) return status;
    } catch (error) {
      if (!/maxBuffer/i.test(String(error?.code) + ' ' + error?.message)) throw error;
    }
    const { stdout } = await read(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']);
    return { ...parseStatus(stdout), untrackedFolders: true };
  }

  handle('git:available', async () => Boolean(await which('git')));

  handle('git:status', async directory => {
    const root = await repository(directory);
    const [status, branches] = await Promise.all([
      untrackedStatus(root),
      git(root, ['branch', '--format=%(refname:short)%1f%(HEAD)%1f%(upstream:short)']).then(({ stdout: text }) => parseBranches(text)),
    ]);
    const nested = await nestedRepositories(root, status).catch(() => []);
    return { root, ...status, branches, nested, operation: await inProgress(root).catch(() => null) };
  });

  // Repositories inside this one: untracked folders holding a `.git` (Git lists them as one `dir/` entry
  // and never looks inside) and initialized submodules from `.gitmodules`. Such folders leave `files`.
  // Repositories in ignored folders are not found.
  async function nestedRepositories(root, status) {
    const found = new Map();
    const add = folder => {
      const relative = folder.replace(/\/+$/, '');
      if (found.size < nestedLimit && validRelative(relative) && !found.has(pathKey(relative))) found.set(pathKey(relative), relative);
    };
    const folders = status.files.filter(file => file.kind === 'untracked' && file.path.endsWith('/')).slice(0, 200);
    const repositories = new Set();
    const marked = await existsMany(root, folders.map(file => file.path.replace(/\/+$/, '') + '/.git'));
    folders.forEach((file, index) => { if (marked[index]) repositories.add(file.path); });
    if (repositories.size) status.files = status.files.filter(file => !repositories.has(file.path));
    for (const folder of [...repositories].sort()) add(folder);
    if (await exists(root, '.gitmodules')) {
      const { stdout } = await read(root, ['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']).catch(() => ({ stdout: '' }));
      const submodules = stdout.split('\n').filter(line => line.includes(' ')).map(line => line.slice(line.indexOf(' ') + 1).trim()).filter(validRelative).slice(0, 200);
      const initialized = await existsMany(root, submodules.map(folder => folder.replaceAll('\\', '/') + '/.git'));
      submodules.forEach((folder, index) => { if (initialized[index]) add(folder.replaceAll('\\', '/')); });
    }
    return [...found.values()];
  }

  // One page of history for the Log view, newest first, with parents for the graph and refs.
  // A search that looks like a hash also finds that commit, listed first.
  handle('git:log', async (directory, options) => {
    const request = logRequest(options);
    const root = await repository(directory);
    if (!await hasHead(root)) return { commits: [], more: false };
    // Following renames reads the file's name at each commit too; the graph is not drawn then.
    const args = [...(request.follow ? ['-c', 'log.showSignature=false'] : logConfig), 'log', '--parents', '--date-order', '--decorate=full', '--no-color', '--format=' + logFormat,
      ...(request.follow ? ['--follow', '--name-status', '-z', '--no-ext-diff'] : []),
      '-n', String(request.count + 1), '--skip=' + request.skip];
    if (request.author) args.push('--author=' + request.author);
    if (request.text) args.push('--grep=' + request.text);
    if (request.author || request.text) args.push('-i', '--fixed-strings');
    if (request.since) args.push('--since=' + request.since + ' 00:00:00');
    if (request.until) args.push('--until=' + request.until + ' 23:59:59');
    if (request.scope === 'all') args.push('--branches', '--remotes', '--tags', 'HEAD');
    else args.push(await commitish(root, request.scope));
    args.push('--', ...(request.path ? [request.path] : []));
    const { stdout } = await git(root, args, { maxBuffer: 16 * 1024 * 1024 });
    let commits = request.follow ? parseFollowLog(stdout, request.path) : parseLog(stdout);
    const more = commits.length > request.count;
    commits = commits.slice(0, request.count);
    if (!request.skip && !request.follow && /^[0-9a-f]{4,64}$/i.test(request.text)) {
      const found = await commitish(root, request.text.toLowerCase()).catch(() => null);
      if (found && !commits.some(entry => entry.hash === found)) {
        const { stdout: single } = await git(root, [...logConfig, 'log', '-n', '1', '--parents', '--decorate=full', '--no-color', '--format=' + logFormat, found, '--']);
        commits = [...parseLog(single), ...commits];
      }
    }
    return { commits, more };
  });

  // A commit's message, people, parents and changed files: against its first parent, or (Compare
  // with Local) against the working tree.
  handle('git:commit-details', async (directory, request) => {
    const { hash, against = 'parent' } = request || {};
    if (!compareModes.includes(against)) throw new Error('Choose what to compare.');
    const root = await repository(directory);
    const id = await commitish(root, hash);
    const { stdout } = await git(root, [...logConfig, 'show', '-s', '--decorate=full', '--no-color',
      '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%D%x1f%B', id]);
    const [full, short, parents, author, email, date, committer, committerEmail, committerDate, refs, ...message] = stdout.split('\x1f');
    const parentList = parents.split(' ').filter(value => hashPattern.test(value));
    let listing;
    if (against === 'local') listing = await read(root, ['diff', '-z', '-M', '--name-status', '--no-ext-diff', id, '--']);
    else if (against === 'untracked') {
      // A stash's untracked files: its third parent is a root commit holding only them.
      listing = parentList[2] ? await read(root, ['diff-tree', '-r', '-z', '--name-status', '--no-ext-diff', '--root', '--no-commit-id', parentList[2], '--']) : { stdout: '' };
    } else if (parentList.length) listing = await read(root, ['diff-tree', '-r', '-z', '-M', '--name-status', '--no-ext-diff', parentList[0], id, '--']);
    else listing = await read(root, ['diff-tree', '-r', '-z', '-M', '--name-status', '--no-ext-diff', '--root', '--no-commit-id', id, '--']);
    const { files, truncated } = parseNameStatus(listing.stdout);
    return {
      hash: full, short, parents: parentList, author, email, date: Number(date) * 1000, committer, committerEmail, committerDate: Number(committerDate) * 1000,
      refs: parseDecorations(refs), message: message.join('\x1f').replace(/\s+$/, '').slice(0, 100000), against, files, truncated,
    };
  });

  // One file of a commit beside its first parent's version, or beside the working tree.
  handle('git:revision-versions', async (directory, request) => {
    const { hash, path: file, orig, against = 'parent' } = request || {};
    if (!compareModes.includes(against)) throw new Error('Choose what to compare.');
    if (!validRelative(file) || (orig != null && !validRelative(orig))) throw new Error('Choose a changed file.');
    const root = await repository(directory);
    const id = await commitish(root, hash);
    const name = file.replaceAll('\\', '/');
    const before = (orig || file).replaceAll('\\', '/');
    let base;
    let work;
    if (against === 'local') {
      [[base], work] = await Promise.all([blobs(root, [id + ':' + before]), readWorktree(root, file)]);
    } else if (against === 'untracked') {
      const third = (await git(root, ['rev-parse', '--verify', '--quiet', id + '^3']).catch(() => ({ stdout: '' }))).stdout.trim();
      if (!third) throw new Error('This commit has no untracked files.');
      base = null;
      [work] = await blobs(root, [third + ':' + name]);
    } else {
      const parent = (await git(root, ['rev-parse', '--verify', '--quiet', id + '^1']).catch(() => ({ stdout: '' }))).stdout.trim();
      [base, work] = parent ? await blobs(root, [parent + ':' + before, id + ':' + name]) : [null, ...await blobs(root, [id + ':' + name])];
    }
    const shape = versionText([base, work]);
    return { base: shape.text(base), work: shape.text(work), exists: { base: Boolean(base), work: Boolean(work) }, binary: shape.binary, tooLarge: shape.tooLarge };
  });

  // Annotate: who last changed each line of a working file. Text files up to 1 MiB; lines you
  // changed but have not committed belong to "Not committed yet". The path is relative to
  // `directory`, any folder inside the repository (File Viewer passes the file's own folder).
  handle('git:blame', async (directory, request) => {
    const { path: file } = request || {};
    if (!validRelative(file)) throw new Error('Choose a file inside the repository.');
    const root = await repository(directory);
    localOnly(root);
    if (!await hasHead(root)) throw new Error('This repository has no commits yet.');
    const folder = await grants.check(directory);
    const name = file.replaceAll('\\', '/');
    const side = await readWorktree(folder, name);
    if (!side) throw new Error('This file does not exist.');
    if (side.special) throw new Error('Only regular files can be annotated.');
    if (side.size > blameLimit) throw new Error('Files over 1 MiB are not annotated.');
    if (isBinary(side.buffer)) throw new Error('Binary files cannot be annotated.');
    const tracked = (await git(folder, ['ls-files', '-z', '--', name])).stdout;
    if (!tracked) throw new Error('This file is not under version control.');
    const text = side.buffer.toString('utf8');
    const lineCount = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
    const { stdout } = await read(folder, ['blame', '--incremental', '--', name], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
    return { ...parseBlame(stdout, lineCount), root, revision: side.revision };
  });

  async function single(root, hash, verb) {
    const id = await commitish(root, hash);
    const parents = (await git(root, ['rev-list', '--parents', '-n', '1', id])).stdout.trim().split(' ').length - 1;
    if (parents > 1) throw new Error('Merge commits cannot be ' + verb + ' here.');
    return id;
  }

  // Cherry-pick and revert: a stop on conflicts leaves the banner's Continue and Abort.
  for (const [channel, verb, args] of [['git:cherry-pick', 'cherry-picked', ['cherry-pick']], ['git:revert', 'reverted', ['revert', '--no-edit']]]) {
    handle(channel, async (directory, request) => {
      const { hash, hooks = true } = request || {};
      if (typeof hooks !== 'boolean') throw new Error('Choose valid options.');
      const root = await repository(directory);
      return exclusive(root, async () => {
        await settled(root);
        return integrate(root, [...args, await single(root, hash, verb)], hooks);
      });
    });
  }

  // Moves the current branch (or detached HEAD) to a commit. Hard asks first.
  handle('git:reset', async (directory, request) => {
    const { hash, mode } = request || {};
    if (!resetModes.includes(mode)) throw new Error('Choose soft, mixed, keep or hard.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      const id = await commitish(root, hash);
      const branch = await currentBranch(root);
      if (mode === 'hard' && !await confirm('git-reset-hard', (branch || 'HEAD') + ' to ' + id.slice(0, 7))) return { result: 'cancelled' };
      await git(root, ['reset', '--' + mode, id], { log: true });
      return { result: 'reset', mode, branch: branch || null, short: id.slice(0, 7) };
    });
  });

  // The commits an interactive rebase would replay, oldest first: from a commit (included) to HEAD,
  // after a base commit, or the commits not yet on the upstream.
  async function rebasePlan(root, request) {
    const { from, base: after, upstream = false } = request || {};
    if ([from, after].filter(value => value != null).length + (upstream ? 1 : 0) !== 1) throw new Error('Choose where the rebase starts.');
    const branch = await currentBranch(root);
    if (!branch) throw new Error('Check out a branch first: a detached HEAD cannot be rebased here.');
    const head = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    const ancestor = async id => git(root, ['merge-base', '--is-ancestor', id, 'HEAD']).then(() => true, () => false);
    let base;
    if (from != null) {
      const id = await commitish(root, from);
      if (!await ancestor(id)) throw new Error('That commit is not on the current branch.');
      const parents = (await git(root, ['rev-list', '--parents', '-n', '1', id])).stdout.trim().split(' ').slice(1);
      if (parents.length > 1) throw new Error('Merge commits cannot be rebased here.');
      base = parents[0] || null;
    } else if (after != null) {
      base = await commitish(root, after);
      if (!await ancestor(base)) throw new Error('That commit is not on the current branch.');
    } else {
      const tracked = await commitish(root, '@{u}').catch(() => { throw new Error('This branch has no upstream. Choose a commit in the Log.'); });
      base = (await git(root, ['merge-base', 'HEAD', tracked])).stdout.trim();
    }
    const range = base ? [base + '..HEAD'] : ['HEAD'];
    const count = Number((await git(root, ['rev-list', '--count', ...range, '--'])).stdout.trim());
    if (!count) throw new Error('There are no commits to rebase after ' + (base || 'HEAD').slice(0, 7) + '.');
    if (count > rebaseLimit) throw new Error('Interactive rebase takes ' + rebaseLimit + ' commits at most; this range has ' + count + '.');
    if ((await git(root, ['rev-list', '--min-parents=2', '-n', '1', ...range, '--'])).stdout.trim()) throw new Error('The range contains a merge commit. Merge commits cannot be rebased here.');
    const { stdout } = await git(root, [...logConfig, 'log', '--reverse', '--no-color', '--format=%H%x1f%h%x1f%P%x1f%an%x1f%at%x1f%B%x1e', ...range, '--'], { maxBuffer: 16 * 1024 * 1024 });
    let unpushed = null;
    const tracked = await commitish(root, '@{u}').catch(() => null);
    if (tracked) unpushed = new Set((await git(root, ['rev-list', ...range, '--not', tracked, '--'])).stdout.split('\n').filter(Boolean));
    const commits = stdout.split('\x1e').map(entry => entry.replace(/^\n/, '')).filter(Boolean).map(entry => {
      const [hash, short, parents, author, date, ...message] = entry.split('\x1f');
      const text = message.join('\x1f').replace(/\s+$/, '');
      return { hash, short, parents: parents.split(' ').filter(Boolean), author, date: Number(date) * 1000, subject: text.split('\n')[0], message: text, pushed: unpushed ? !unpushed.has(hash) : false };
    });
    const dirty = Boolean((await read(root, ['status', '--porcelain', '-z', '--untracked-files=no'])).stdout);
    return { head, base, root: !base, branch, commits, dirty };
  }

  async function rebaseFolder(root) {
    return path.join(await gitDirectory(root), 'jovterm-rebase');
  }

  // The todo and message files live in the Git directory until the rebase they belong to ends.
  async function clearRebaseFiles(root) {
    if (isRemoteRoot(root) || (await inProgress(root).catch(() => null)) === 'rebase') return;
    await fs.rm(await rebaseFolder(root), { recursive: true, force: true }).catch(() => {});
  }

  handle('git:rebase-plan', async (directory, request) => {
    const root = await repository(directory);
    localOnly(root);
    await settled(root);
    return rebasePlan(root, request);
  });

  // Runs the plan built in the block. A stop on conflicts (or a failed amend) leaves the banner's
  // Continue and Abort.
  handle('git:rebase', async (directory, request) => {
    const { head, ...start } = request || {};
    if (typeof head !== 'string' || !hashPattern.test(head)) throw new Error('Reload the rebase plan.');
    const root = await repository(directory);
    localOnly(root);
    return exclusive(root, async () => {
      await settled(root);
      const plan = await rebasePlan(root, { from: start.from, base: start.base, upstream: start.upstream });
      if (plan.head !== head) throw new Error('The branch changed since the plan was made. Reload it.');
      const { steps, autostash, hooks } = rebaseRequest(request, plan.commits.map(commit => commit.hash));
      if (plan.dirty && !autostash) throw new Error('Commit or stash your local changes first, or turn on Stash local changes.');
      const folder = await rebaseFolder(root);
      await fs.rm(folder, { recursive: true, force: true });
      await fs.mkdir(folder, { recursive: true });
      const groups = rebaseGroups(steps);
      const messageFile = index => path.join(folder, 'message-' + index + '.txt');
      for (const [index, group] of groups.entries()) if (group.needsMessage) await fs.writeFile(messageFile(index), group.head.message);
      const todo = path.join(folder, 'todo');
      await fs.writeFile(todo, rebaseTodo(steps, messageFile, hooks));
      // The environment variable wins over any editor the user configured; the setting is kept too.
      const editor = 'cp ' + shellQuote(todo);
      const args = ['-c', 'sequence.editor=' + editor, '-c', 'rebase.autoSquash=false', '-c', 'rebase.missingCommitsCheck=ignore', '-c', 'rebase.updateRefs=false',
        'rebase', '-i', '--no-autosquash', autostash ? '--autostash' : '--no-autostash', plan.base || '--root'];
      const result = await integrate(root, args, hooks, { GIT_SEQUENCE_EDITOR: editor });
      if (result.result === 'conflicts') return { result: await unmerged(root) ? 'conflicts' : 'stopped', operation: result.operation };
      await clearRebaseFiles(root);
      return { result: 'rebased', count: steps.filter(step => step.action !== 'drop').length, dropped: steps.filter(step => step.action === 'drop').length };
    });
  });

  // Undo Commit: moves the branch back one commit and keeps its changes staged. The message returns
  // to the block, so committing again is one step.
  handle('git:undo-commit', async (directory, request) => {
    const { hash } = request || {};
    if (typeof hash !== 'string' || !hashPattern.test(hash)) throw new Error('Choose the last commit.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      const head = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
      if (!head.startsWith(hash)) throw new Error('Only the last commit can be undone, and the branch has changed. Reload the Log.');
      const { stdout } = await git(root, [...logConfig, 'log', '-n', '1', '--no-color', '--format=%P%x1f%B', head]);
      const [parents, ...message] = stdout.split('\x1f');
      const list = parents.split(' ').filter(Boolean);
      if (!list.length) throw new Error('The first commit in a repository cannot be undone.');
      if (list.length > 1) throw new Error('Merge commits cannot be undone here.');
      const tracked = await commitish(root, '@{u}').catch(() => null);
      if (tracked && await git(root, ['merge-base', '--is-ancestor', head, tracked]).then(() => true, () => false)
        && !await confirm('git-undo-pushed', head.slice(0, 7))) return { result: 'cancelled' };
      await git(root, ['reset', '--soft', list[0]], { log: true });
      return { result: 'undone', short: head.slice(0, 7), message: message.join('\x1f').replace(/\s+$/, '') };
    });
  });

  // A lightweight tag, or an annotated one when a message is given.
  handle('git:tag-create', async (directory, request) => {
    const { name, hash, message = '' } = request || {};
    if (!branchName(name)) throw new Error('Enter a valid tag name.');
    if (typeof message !== 'string' || message.length > 20000) throw new Error('Enter a shorter tag message.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await validTag(root, name);
      if (await refExists(root, 'refs/tags/' + name)) throw new Error('A tag named ' + name + ' already exists.');
      const id = await commitish(root, hash);
      const annotated = message.trim();
      await git(root, ['-c', 'tag.gpgSign=false', 'tag', ...(annotated ? ['-a', '-F', '-'] : []), name, id],
        { log: true, input: annotated ? message.replace(/\r\n/g, '\n') : undefined });
      return { name, short: id.slice(0, 7) };
    });
  });

  async function stashTop(root) {
    return (await git(root, ['rev-parse', '--verify', '-q', 'refs/stash']).catch(() => ({ stdout: '' }))).stdout.trim();
  }

  // Resolves a stash entry and refuses when the list changed since it was read.
  async function stashCommit(root, value) {
    const entry = stashEntry(value);
    const found = (await git(root, ['rev-parse', '--verify', '-q', entry.ref]).catch(() => ({ stdout: '' }))).stdout.trim();
    if (found !== entry.hash) throw new Error('The stash list changed. Refresh it and try again.');
    return entry;
  }

  // Git names the files whose local changes stop a stash from applying; say it in one sentence.
  function blockedByChanges(error) {
    const text = String(error.stderr || '');
    if (!/would be overwritten|already exists, no checkout/.test(text)) return error;
    const files = text.split(/\r?\n/).map(line => (line.startsWith('\t') ? line : /^(.+) already exists, no checkout$/.exec(line)?.[1] || '').trim()).filter(Boolean);
    const named = files.slice(0, 3).join(', ') + (files.length > 3 ? ' and ' + (files.length - 3) + ' more' : '');
    return new Error('Local changes to ' + (named || 'some files') + ' would be overwritten. Commit, roll back or stash them first.');
  }

  async function unmerged(root) {
    return Boolean((await git(root, ['ls-files', '-u', '-z'])).stdout);
  }

  // The chosen paths that Git does not track, so that stashing them needs the untracked commit.
  async function untrackedPaths(root, paths) {
    const found = new Set();
    for (const group of chunkPaths(paths)) {
      const { stdout } = await git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...group]);
      for (const name of stdout.split('\0')) if (name) found.add(pathKey(name));
    }
    return paths.filter(item => {
      const key = pathKey(gitSlashes(item)).replace(/\/+$/, '');
      return found.has(key) || [...found].some(name => name.startsWith(key + '/'));
    });
  }

  async function trackedInHead(root, paths) {
    const tracked = new Set();
    for (const group of chunkPaths(paths)) {
      const { stdout } = await git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...group]);
      for (const name of stdout.split('\0')) if (name) tracked.add(pathKey(name));
    }
    return item => tracked.has(pathKey(gitSlashes(item)));
  }

  // Removes a file or folder inside the repository, never through a link.
  async function removeInside(root, file) {
    const target = path.resolve(root, file);
    let real;
    try { real = await grants.check(target); } catch { return; }
    if (pathKey(real) !== pathKey(target.replace(/[\\/]+$/, ''))) throw new Error('Stashing through links is unavailable.');
    await fs.rm(real, { recursive: true, force: true });
  }

  // A stash built from chosen changes, where some files are stashed only in part. It has Git's own
  // shape (worktree commit with HEAD, index and untracked parents), so Git can apply, pop and show it.
  // The index commit is HEAD's tree: a partial stash never stores staged-only state.
  async function stashSelected(root, request) {
    const branch = (await currentBranch(root)) || '(no branch)';
    const [head, subject] = (await git(root, ['log', '-1', '--format=%H%x1f%s'])).stdout.trim().split('\x1f');
    const short = head.slice(0, 7);
    for (const entry of request.entries) {
      if (entry.mode === 'content' && await worktreeRevision(root, entry.path) !== entry.revision) {
        throw new Error(path.basename(entry.path) + ' changed on disk. Stash again to include the new version.');
      }
    }
    const whole = request.entries.filter(entry => entry.mode === 'whole').map(entry => entry.path);
    const untracked = whole.length ? await untrackedPaths(root, whole) : [];
    const loose = new Set(untracked);
    const temporary = [];
    const withIndex = async (initial, action) => {
      const index = path.join(os.tmpdir(), 'jovterm-index-' + randomUUID());
      temporary.push(index);
      const env = { GIT_INDEX_FILE: index };
      await git(root, ['read-tree', ...initial], { env });
      await action(env);
      return (await git(root, ['write-tree'], { env })).stdout.trim();
    };
    const commitTree = async (tree, parents, message) => (await git(root, ['commit-tree', '--no-gpg-sign', tree, ...parents.flatMap(id => ['-p', id]), '-m', message])).stdout.trim();
    let stash;
    try {
      const worktree = await withIndex(['HEAD'], async env => {
        const additions = [];
        const removals = [];
        for (const entry of request.entries) {
          if (entry.orig) removals.push(entry.orig);
          if (entry.mode === 'whole' && !loose.has(entry.path)) (await exists(root, entry.path) ? additions : removals).push(entry.path);
        }
        if (removals.length) await inChunks(root, ['rm', '--cached', '-q', '-r', '--ignore-unmatch'], removals, { env });
        if (additions.length) await inChunks(root, ['add'], additions, { env });
        for (const entry of request.entries.filter(item => item.mode === 'content')) {
          const { stdout: blob } = await git(root, ['hash-object', '-w', '--stdin', '--path=' + entry.path], { input: entry.content });
          const { stdout: staged } = await git(root, ['ls-files', '-s', '--', entry.path], { env });
          const mode = /^(100644|100755)\s/.exec(staged)?.[1] || '100644';
          await git(root, ['update-index', '--add', '--cacheinfo', mode + ',' + blob.trim() + ',' + entry.path], { env });
        }
      });
      const parents = [head, await commitTree(head + '^{tree}', [head], 'index on ' + branch + ': ' + short + ' ' + subject)];
      if (untracked.length) {
        const tree = await withIndex(['--empty'], env => inChunks(root, ['add'], untracked, { env }));
        parents.push(await commitTree(tree, [], 'untracked files on ' + branch + ': ' + short + ' ' + subject));
      }
      const message = request.message ? 'On ' + branch + ': ' + request.message : 'WIP on ' + branch + ': ' + short + ' ' + subject;
      stash = await commitTree(worktree, parents, message);
      await git(root, ['stash', 'store', '-m', message, stash], { log: true });
    } finally {
      for (const index of temporary) {
        await fs.rm(index, { force: true }).catch(() => {});
        await fs.rm(index + '.lock', { force: true }).catch(() => {});
      }
    }
    // The stash is stored, so nothing is lost if taking the changes off the working tree stops part way.
    const tracked = whole.filter(item => !loose.has(item));
    const paths = [...new Set([...tracked, ...request.entries.map(entry => entry.orig).filter(Boolean)])];
    if (paths.length) {
      const inHead = await trackedInHead(root, paths);
      const restore = paths.filter(inHead);
      const added = paths.filter(item => !inHead(item));
      if (added.length) {
        await inChunks(root, ['rm', '--cached', '-q', '-r', '--ignore-unmatch'], added, { log: true });
        for (const item of added) await removeInside(root, item);
      }
      if (restore.length) await inChunks(root, ['restore', '--source=HEAD', '--staged', '--worktree'], restore, { log: true });
    }
    for (const item of untracked) await removeInside(root, item);
    const content = request.entries.filter(entry => entry.mode === 'content');
    for (const entry of content) {
      const target = path.join(root, entry.path);
      const scratch = path.join(path.dirname(target), '.jovterm-' + randomUUID() + '.tmp');
      try {
        await fs.writeFile(scratch, entry.remain, { flag: 'wx' });
        await fs.rename(scratch, target);
      } finally {
        await fs.rm(scratch, { force: true });
      }
    }
    if (content.length) await inChunks(root, ['reset', '-q', 'HEAD'], content.map(entry => entry.path)).catch(() => {});
    return stash;
  }

  handle('git:stash-list', async directory => {
    const root = await repository(directory);
    if (!await stashTop(root)) return [];
    const { stdout } = await git(root, ['stash', 'list', '-n', String(stashLimit), '--format=' + stashFormat]);
    return parseStashList(stdout);
  });

  // Stash Changes: all local changes, or the chosen ones. Whole files go through `git stash push`;
  // a selection with part of a file builds the stash itself (`stashSelected`).
  handle('git:stash-push', async (directory, value) => {
    const request = stashRequest(value);
    const root = await repository(directory);
    if (request.entries?.some(entry => entry.mode === 'content')) localOnly(root);
    return exclusive(root, async () => {
      await settled(root);
      if (await unmerged(root)) throw new Error('Resolve the conflicts before stashing.');
      if (!await hasHead(root)) throw new Error('Commit once before stashing changes.');
      const before = await stashTop(root);
      if (request.entries?.some(entry => entry.mode === 'content')) {
        await stashSelected(root, request);
      } else {
        const paths = request.entries?.flatMap(entry => (entry.orig ? [entry.path, entry.orig] : [entry.path])) || [];
        const untracked = request.untracked || (paths.length > 0 && (await untrackedPaths(root, paths)).length > 0);
        const args = ['stash', 'push', ...(untracked ? ['--include-untracked'] : []), ...(request.message ? ['-m', request.message] : [])];
        // Paths go on stdin, so a long selection never meets the command-line limit.
        // Without paths, Git's own `:/` pathspec for removing untracked files must keep its meaning,
        // so literal pathspecs are off for that call (Git 2.42 otherwise leaves the files on disk).
        await git(root, [...args, ...(paths.length ? ['--pathspec-from-file=-', '--pathspec-file-nul'] : [])],
          { log: true, timeout: remoteTimeout, input: paths.length ? paths.join('\0') + '\0' : undefined, env: paths.length ? undefined : { GIT_LITERAL_PATHSPECS: '0' } });
      }
      const after = await stashTop(root);
      if (!after || after === before) return { result: 'none' };
      return { result: 'stashed', hash: after };
    });
  });

  // Apply or Pop. Conflicts are a result: the files show as conflicts, and a popped stash stays listed.
  handle('git:stash-apply', async (directory, value) => {
    const { pop = false, restoreIndex = false } = value || {};
    if (typeof pop !== 'boolean' || typeof restoreIndex !== 'boolean') throw new Error('Choose valid unstash options.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      const entry = await stashCommit(root, value);
      try {
        await git(root, ['stash', pop ? 'pop' : 'apply', ...(restoreIndex ? ['--index'] : []), entry.ref], { log: true, timeout: remoteTimeout });
      } catch (error) {
        if (await unmerged(root)) return { result: 'conflicts', kept: pop };
        throw blockedByChanges(error);
      }
      return { result: pop ? 'popped' : 'applied' };
    });
  });

  // Apply as New Branch: a branch at the commit the stash was made on, with the stash applied and dropped.
  handle('git:stash-branch', async (directory, value) => {
    const { name } = value || {};
    const root = await repository(directory);
    return exclusive(root, async () => {
      await settled(root);
      await validBranch(root, name);
      if (await refExists(root, 'refs/heads/' + name)) throw new Error('A branch named ' + name + ' already exists.');
      const entry = await stashCommit(root, value);
      try {
        await git(root, ['stash', 'branch', name, entry.ref], { log: true, timeout: remoteTimeout });
      } catch (error) {
        if (await refExists(root, 'refs/heads/' + name) && await unmerged(root)) return { result: 'conflicts', name, kept: true };
        throw blockedByChanges(error);
      }
      return { result: 'branched', name };
    });
  });

  handle('git:stash-drop', async (directory, value) => {
    const root = await repository(directory);
    const entry = await stashCommit(root, value);
    const subject = (await git(root, ['log', '-1', '--format=%s', entry.hash])).stdout.trim();
    if (!await confirm('git-stash-drop', entry.ref + ' (' + subject.replace(/^(WIP on|On) [^:]*: /, '') + ')')) return false;
    await exclusive(root, async () => {
      await stashCommit(root, value);
      await git(root, ['stash', 'drop', entry.ref], { log: true });
    });
    return true;
  });

  handle('git:stash-clear', async directory => {
    const root = await repository(directory);
    if (!await stashTop(root)) return false;
    const count = (await git(root, ['rev-list', '--walk-reflogs', '--count', 'refs/stash'])).stdout.trim();
    if (!await confirm('git-stash-clear', 'stashes', Math.max(1, Number(count) || 1))) return false;
    await exclusive(root, () => git(root, ['stash', 'clear'], { log: true }));
    return true;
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
    const { binary, tooLarge, text, lossless } = versionText([head, index, work]);
    // Partial commits send text back, so they need both sides to survive a UTF-8 round trip.
    return {
      head: text(head), index: text(index), work: text(work), exists: { head: Boolean(head), index: Boolean(index), work: Boolean(work) }, binary, tooLarge,
      utf8: !binary && !tooLarge && lossless(head) && lossless(work),
      // The working file's identity when read; a partial stash rewrites the file only if it still matches.
      revision: work?.revision || (work ? null : 'missing'),
    };
  });

  // The base, your and their versions of a conflicted file, plus the working file with its markers.
  // Each side is decoded in its own encoding; `mergeable` says every present side is text that encodes
  // back to the same bytes, and `encoding` is the one the merge result is written in.
  handle('git:conflict-versions', async (directory, file) => {
    const root = await repository(directory);
    if (!validRelative(file)) throw new Error('Choose a file in conflict.');
    const spec = file.replaceAll('\\', '/');
    const [[base, ours, theirs], work, sides] = await Promise.all([
      blobs(root, [':1:' + spec, ':2:' + spec, ':3:' + spec]),
      readWorktree(root, file),
      conflictSides(root),
    ]);
    if (!base && !ours && !theirs) throw new Error('This file is not in conflict.');
    const [yours, other] = sides.swap ? [theirs, ours] : [ours, theirs];
    const all = [base, yours, other, work];
    const tooLarge = all.some(side => side && !side.special && !side.buffer && side.size > versionLimit);
    const decoded = all.map(side => (side?.buffer ? decodeText(side.buffer) : null));
    // UTF-16 text is full of NUL bytes, so only files without a UTF-16 byte order mark are checked.
    const binary = !tooLarge && all.some((side, index) => side?.special || (side?.buffer && !decoded[index].encoding.startsWith('utf16') && isBinary(side.buffer)));
    const text = index => (binary || tooLarge ? null : decoded[index]?.text ?? null);
    const encoding = [1, 2, 3].map(index => decoded[index]?.encoding).find(Boolean) || 'utf8';
    return {
      base: text(0), yours: text(1), theirs: text(2), work: text(3),
      exists: { base: Boolean(base), yours: Boolean(yours), theirs: Boolean(other), work: Boolean(work) },
      labels: { yours: sides.yours, theirs: sides.theirs }, operation: sides.operation, binary, tooLarge, encoding,
      revision: work?.revision || await worktreeRevision(root, file),
      mergeable: !binary && !tooLarge && !work?.special && decoded.every(side => !side || side.lossless),
    };
  });

  // Writes a merge result to the working file and marks it resolved. The write is refused when the
  // file changed since `revision` was read; an empty result removes the file when `remove` is set.
  handle('git:merge-result', async (directory, file, request) => {
    const root = await repository(directory);
    localOnly(root);
    if (!validRelative(file)) throw new Error('Choose a file in conflict.');
    const { text, encoding, revision, remove = false } = request || {};
    if (typeof text !== 'string' || text.length > versionLimit || !textEncodings.includes(encoding)
      || typeof revision !== 'string' || revision.length > 160 || typeof remove !== 'boolean' || (remove && text)) {
      throw new Error('Choose a valid merge result.');
    }
    const bytes = encodeText(text, encoding);
    if (bytes.length > versionLimit) throw new Error('The merge result is larger than 2 MiB.');
    const stages = await conflictStages(root, [file]);
    if (!stages.has(pathKey(gitSlashes(file)))) throw new Error('This file is not in conflict.');
    await exclusive(root, async () => {
      const target = path.join(root, file);
      if (await worktreeRevision(root, file) !== revision) throw new Error('The file changed on disk. Open the merge again to see the new version.');
      if (revision !== 'missing') {
        const info = await fs.lstat(target);
        const real = await grants.check(target);
        if (!info.isFile() || pathKey(real) !== pathKey(path.resolve(target))) throw new Error('Merging through links is unavailable.');
      }
      if (remove) {
        await inChunks(root, ['rm', '-q', '--force', '--ignore-unmatch'], [file], { log: true });
        return;
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temporary = path.join(path.dirname(target), '.jovterm-' + randomUUID() + '.tmp');
      try {
        await fs.writeFile(temporary, bytes, { flag: 'wx' });
        if (await worktreeRevision(root, file) !== revision) throw new Error('The file changed on disk. Open the merge again to see the new version.');
        await fs.rename(temporary, target);
      } finally {
        await fs.rm(temporary, { force: true });
      }
      await inChunks(root, ['add'], [file], { log: true });
    });
    return true;
  });

  // Resolves conflicted files with one whole side and marks them resolved. Where that side deleted
  // the file, the file is removed. Asks first: edits made in the working file are replaced.
  handle('git:resolve', async (directory, files, side) => {
    if (side !== 'yours' && side !== 'theirs') throw new Error('Choose your or their version.');
    const root = await repository(directory);
    const paths = validPaths(files, 'Choose files in conflict.');
    const stages = await conflictStages(root, paths);
    for (const file of paths) {
      if (!stages.has(pathKey(gitSlashes(file)))) throw new Error(path.basename(file) + ' is not in conflict.');
    }
    if (!await confirm('git-accept-' + side, path.basename(paths[0]), paths.length)) return false;
    await exclusive(root, async () => {
      const { swap } = await conflictSides(root);
      const stage = (side === 'yours') !== swap ? '2' : '3';
      const current = await conflictStages(root, paths);
      const keep = [];
      const remove = [];
      for (const file of paths) {
        const found = current.get(pathKey(gitSlashes(file)));
        if (!found) continue;
        (found.has(stage) ? keep : remove).push(file);
      }
      if (keep.length) {
        await inChunks(root, ['restore', stage === '2' ? '--ours' : '--theirs'], keep, { log: true });
        await inChunks(root, ['add'], keep, { log: true });
      }
      if (remove.length) await inChunks(root, ['rm', '-q', '--force'], remove, { log: true });
    });
    return true;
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
    // The prepared message is kept: ':' is Git's no-op editor. Continuing a rebase may stop again on
    // the next commit's conflicts; that is a result, not an error.
    return exclusive(root, async () => {
      try {
        await git(root, ['-c', 'core.editor=:', state, '--' + action], { timeout: networkTimeout, log: true });
      } catch (error) {
        const stopped = action === 'continue' && await inProgress(root);
        if (!stopped || !await unmerged(root)) throw error;
        return { result: 'conflicts', operation: stopped };
      }
      await clearRebaseFiles(root);
      return true;
    });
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
    return { ...refs, current, head, remotes: await remoteList(root).catch(() => []), operation: await inProgress(root).catch(() => null) };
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

  // What a push would send, for the Push dialog: the branch, where it goes (its upstream, or origin/<branch>
  // when it has none) and the commits the remote does not have yet, newest first. A branch whose remote
  // branch does not exist yet lists the commits that are on no remote-tracking branch.
  handle('git:push-preview', async (directory, name) => {
    const root = await repository(directory);
    const branch = name == null ? await currentBranch(root) : name;
    if (!branch) throw new Error('Check out a branch before pushing.');
    await validBranch(root, branch);
    if (!await refExists(root, 'refs/heads/' + branch)) throw new Error('Choose a local branch.');
    const setting = key => git(root, ['config', '--get', 'branch.' + branch + '.' + key]).then(({ stdout }) => stdout.trim()).catch(() => '');
    const [remote, merge] = await Promise.all([setting('remote'), setting('merge')]);
    let target;
    if (remote && remote !== '.' && merge.startsWith('refs/heads/')) target = remote + '/' + merge.slice('refs/heads/'.length);
    else {
      const remotes = (await git(root, ['remote'])).stdout.split(/\r?\n/).map(line => line.trim());
      if (!remotes.includes('origin')) throw new Error(branch + ' has no upstream and the repository has no origin remote.');
      target = 'origin/' + branch;
    }
    const tracking = 'refs/remotes/' + target;
    const created = !await refExists(root, tracking);
    const range = created ? ['refs/heads/' + branch, '--not', '--remotes'] : [tracking + '..refs/heads/' + branch];
    const { stdout } = await git(root, ['log', '--max-count=201', '--no-color', '--format=%H%x1f%h%x1f%an%x1f%ct%x1f%s', ...range, '--']);
    const commits = stdout.split('\n').filter(Boolean).map(line => {
      const [hash, short, author, date, subject] = line.split('\x1f');
      return { hash, short, author, date: Number(date) * 1000, subject };
    });
    return { branch, target, created, commits: commits.slice(0, 200), more: commits.length > 200 };
  });

  // A new worktree in an empty folder chosen in a native picker, on an existing or a new branch.
  handle('git:worktree-add', async (directory, request) => {
    const { branch, create = false } = request || {};
    if (typeof create !== 'boolean') throw new Error('Choose valid worktree options.');
    const root = await repository(directory);
    localOnly(root);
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

  // Tags, newest first, with the commit each points at.
  handle('git:tags', async directory => {
    const root = await repository(directory);
    const { stdout } = await git(root, ['for-each-ref', '--sort=-creatordate', '--count=500',
      '--format=%(refname)%1f%(objecttype)%1f%(*objectname:short)%1f%(objectname:short)%1f%(creatordate:unix)%1f%(contents:subject)', 'refs/tags']);
    return { tags: parseTags(stdout), remotes: await remoteList(root) };
  });

  // Pushes one tag, or every tag, to a remote (the default remote when none is named). Cancellable.
  handle('git:tag-push', async (directory, op, request) => {
    const { name, all = false, remote, hooks = true } = request || {};
    if (typeof all !== 'boolean' || typeof hooks !== 'boolean') throw new Error('Choose valid push options.');
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        if (!all) {
          await validTag(root, name);
          if (!await refExists(root, 'refs/tags/' + name)) throw new Error('Choose a tag.');
        }
        const target = await chooseRemote(root, remote);
        entry?.stage('Pushing ' + (all ? 'tags' : name) + ' to ' + target + '…', true);
        await git(root, ['push', '--progress', ...(all ? ['--tags', target] : [target, 'refs/tags/' + name + ':refs/tags/' + name])],
          { timeout: networkTimeout, op: entry, hooks, log: true });
        return { remote: target, name: all ? null : name };
      });
    } finally {
      entry?.finish();
    }
  });

  // Deletes a local tag, or (with `remote`: a remote's name, or true for the default remote) the tag
  // on that remote. Both confirm first.
  handle('git:tag-delete', async (directory, op, request) => {
    const { name, remote = null } = request || {};
    if (remote !== null && remote !== true && typeof remote !== 'string') throw new Error('Choose a remote.');
    const root = await repository(directory);
    const entry = operation(op);
    try {
      return await exclusive(root, async () => {
        await validTag(root, name);
        if (remote == null) {
          if (!await refExists(root, 'refs/tags/' + name)) throw new Error('Choose a tag.');
          if (!await confirm('git-delete-tag', name)) return false;
          await git(root, ['tag', '-d', name], { log: true });
          return true;
        }
        const target = await chooseRemote(root, remote === true ? null : remote);
        if (!await confirm('git-delete-remote-tag', name + ' on ' + target)) return false;
        entry?.stage('Deleting ' + name + ' on ' + target + '…', true);
        await git(root, ['push', '--progress', target, '--delete', 'refs/tags/' + name], { timeout: networkTimeout, op: entry, log: true });
        return true;
      });
    } finally {
      entry?.finish();
    }
  });

  // Remotes with their URLs as the UI may show them; credentials never leave the main process.
  handle('git:remotes', async directory => {
    const root = await repository(directory);
    return parseRemotes((await git(root, ['remote', '-v'])).stdout);
  });

  handle('git:remote-add', async (directory, request) => {
    const { name, url } = request || {};
    if (!remoteUrl(url)) throw new Error('Enter a valid remote URL or a local path.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      await validRemote(root, name);
      if ((await remoteList(root)).includes(name)) throw new Error('A remote named ' + name + ' already exists.');
      await git(root, ['remote', 'add', '--', name, url], { log: true });
      return { name };
    });
  });

  // Renames a remote and, when a URL is given, sets its URL.
  handle('git:remote-edit', async (directory, request) => {
    const { name, rename, url } = request || {};
    if (url != null && !remoteUrl(url)) throw new Error('Enter a valid remote URL or a local path.');
    const root = await repository(directory);
    return exclusive(root, async () => {
      const remotes = await remoteList(root);
      if (!remotes.includes(name)) throw new Error('Choose a remote of this repository.');
      let current = name;
      if (rename != null && rename !== name) {
        await validRemote(root, rename);
        if (remotes.includes(rename)) throw new Error('A remote named ' + rename + ' already exists.');
        await git(root, ['remote', 'rename', '--', name, rename], { log: true });
        current = rename;
      }
      if (url != null) await git(root, ['remote', 'set-url', '--', current, url], { log: true });
      return { name: current };
    });
  });

  handle('git:remote-remove', async (directory, name) => {
    const root = await repository(directory);
    return exclusive(root, async () => {
      if (!(await remoteList(root)).includes(name)) throw new Error('Choose a remote of this repository.');
      if (!await confirm('git-remove-remote', name)) return false;
      await git(root, ['remote', 'remove', '--', name], { log: true });
      return true;
    });
  });

  // Creates a repository in a granted folder that is not inside one already.
  handle('git:init', async directory => {
    if (!isLocalPath(directory)) throw new Error('Choose a local folder.');
    const real = await grants.check(directory);
    const inside = await git(real, ['rev-parse', '--show-toplevel']).then(({ stdout }) => path.resolve(stdout.trim()), () => null);
    if (inside) throw new Error('This folder is already inside the repository ' + inside + '.');
    await exclusive(real, () => git(real, ['init'], { log: true }));
    return { root: real };
  });

  // The folder a clone goes into, from a native picker; it becomes a granted root.
  handle('git:clone-folder', async () => {
    if (!chooseFolder) throw new Error('Cloning needs a folder picker.');
    const target = await chooseFolder('Choose the folder to clone into');
    if (!target) return null;
    if (!isLocalPath(target)) throw new Error('Choose a local folder.');
    const real = await fs.realpath(target);
    grants.addRoot?.(real);
    return { path: real };
  });

  // Clones into `<parent>\<name>`, which must be new or empty. Hooks and submodules stay off, and a
  // cancelled or failed clone leaves the folder as it was.
  handle('git:clone', async (op, request) => {
    const { url, parent, name } = request || {};
    if (!remoteUrl(url)) throw new Error('Enter a valid repository URL or a local path.');
    if (!folderName(name)) throw new Error('Enter a valid folder name.');
    if (!isLocalPath(parent)) throw new Error('Choose a local folder.');
    const base = await grants.check(parent);
    const target = path.join(base, name);
    let created = false;
    try {
      if ((await fs.readdir(target)).length) throw new Error(name + ' already exists in this folder and is not empty.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error.code === 'ENOTDIR' ? new Error(name + ' already exists in this folder.') : error;
      await fs.mkdir(target);
      created = true;
    }
    const entry = operation(op);
    try {
      return await exclusive(target, async () => {
        entry?.stage('Cloning ' + displayUrl(url) + '…', true);
        await git(base, ['clone', '--progress', '--no-recurse-submodules', '--', url, target], { timeout: cloneTimeout, op: entry, hooks: false, log: true });
        return { path: await fs.realpath(target) };
      });
    } catch (error) {
      // A killed clone cannot clean up after itself.
      const retry = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
      if (created) await fs.rm(target, retry).catch(() => {});
      else for (const item of await fs.readdir(target).catch(() => [])) await fs.rm(path.join(target, item), retry).catch(() => {});
      throw error;
    } finally {
      entry?.finish();
    }
  });

  // Adds a pattern for one unversioned path (or its extension) to the repository's root .gitignore,
  // keeping its line endings. An existing line is not added twice.
  handle('git:ignore', async (directory, request) => {
    const { path: file, extension = false } = request || {};
    if (!validRelative(file) || typeof extension !== 'boolean') throw new Error('Choose a file to ignore.');
    const pattern = extension ? extensionPattern(file) : ignorePattern(file);
    if (!pattern) throw new Error('This file has no extension to ignore.');
    const root = await repository(directory);
    localOnly(root);
    return exclusive(root, async () => {
      const target = path.join(root, '.gitignore');
      let text = '';
      let info = null;
      try { info = await fs.lstat(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (info) {
        if (!info.isFile()) throw new Error('.gitignore is not a regular file.');
        if (info.size > blameLimit) throw new Error('.gitignore is too large to edit here.');
        text = await fs.readFile(target, 'utf8');
      }
      if (text.split(/\r?\n/).some(line => line.trimEnd() === pattern)) return { pattern, added: false };
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const next = text + (text && !text.endsWith('\n') ? eol : '') + pattern + eol;
      const temporary = target + '.jovterm-' + randomUUID();
      try {
        await fs.writeFile(temporary, next, { flag: 'wx' });
        await fs.rename(temporary, target);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      return { pattern, added: true };
    });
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
    return (consoles.get(rootKey(root)) || []).map(entry => ({ ...entry }));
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
          for (const name of stdout.split('\0')) if (name) tracked.add(pathKey(name));
        }
      }
      const restore = paths.filter(item => tracked.has(pathKey(gitSlashes(item))));
      const added = paths.filter(item => !tracked.has(pathKey(gitSlashes(item))));
      if (added.length) await inChunks(root, ['rm', '--cached', '-q', '-r', '--ignore-unmatch'], added, { log: true });
      if (restore.length) await inChunks(root, ['restore', '--source=HEAD', '--staged', '--worktree'], restore, { log: true });
    });
    return true;
  });

  // Moves unversioned files to the Recycle Bin.
  handle('git:delete', async (directory, files) => {
    const root = await repository(directory);
    localOnly(root);
    const paths = validPaths(files, 'Choose files to delete.');
    if (!await confirm('git-delete', path.basename(paths[0].replace(/[\\/]+$/, '')), paths.length)) return false;
    await exclusive(root, async () => {
      for (const file of paths) {
        const target = path.resolve(root, file);
        const real = await grants.check(target);
        if (pathKey(real) !== pathKey(target)) throw new Error('Operations through links are unavailable.');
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
    // An unwatch that arrives while the repository is still being found cancels the watch.
    pendingLeases.add(lease);
    let root;
    try {
      root = await repository(directory);
    } finally {
      if (!pendingLeases.delete(lease)) root = null;
    }
    if (!root) return null;
    release(lease);
    // Nothing on an SSH host is watched; the block refreshes when it is shown and after its own actions.
    if (isRemoteRoot(root)) return root;
    const key = pathKey(root);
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
          if (ignoredChange(file)) return;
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

  handle('git:ssh-connect', async (lease, profile) => {
    if (!sshExec) throw new Error('Git over SSH is unavailable.');
    return sshExec.connect(lease, profile);
  });
  handle('git:ssh-release', lease => sshExec?.release(lease));

  handle('git:unwatch', lease => {
    if (!isId(lease)) return;
    pendingLeases.delete(lease);
    release(lease);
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

  // For the GitHub service: a repository root for a granted local folder or a folder on a connected SSH host
  // (`ssh://<key><path>`), read-only Git commands in it (the hardened `git` with repository programs off),
  // and the repository's job queue for gh commands that change it.
  const forGithub = {
    repository(directory) {
      return repository(directory);
    },
    read(root, args, options = {}) {
      if (!isRemoteRoot(root) && !isLocalPath(root)) return Promise.reject(new Error('Choose a folder.'));
      return read(root, args, { timeout: options.timeout });
    },
    exclusive(root, action) {
      return exclusive(root, action);
    },
  };

  return {
    forGithub,
    stopAll() {
      for (const lease of [...leases.keys()]) release(lease);
      for (const entry of operations.values()) cancel(Object.assign(entry, { cancellable: true }));
      filterCache.clear();
      gitDirectories.clear();
      remoteRoots.clear();
    },
    stats: () => ({ watchers: watchers.size, leases: leases.size, jobs: jobs.size, operations: operations.size }),
  };
};
module.exports.parseStatus = parseStatus;
module.exports.decodeText = decodeText;
module.exports.encodeText = encodeText;
module.exports.parseLog = parseLog;
module.exports.parseBranches = parseBranches;
module.exports.validRelative = validRelative;
module.exports.ignoredChange = ignoredChange;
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
module.exports.logRequest = logRequest;
module.exports.parseNameStatus = parseNameStatus;
module.exports.parseDecorations = parseDecorations;
module.exports.parseStashList = parseStashList;
module.exports.stashEntry = stashEntry;
module.exports.stashRequest = stashRequest;
module.exports.parseFollowLog = parseFollowLog;
module.exports.parseBlame = parseBlame;
module.exports.rebaseRequest = rebaseRequest;
module.exports.rebaseTodo = rebaseTodo;
module.exports.shellQuote = shellQuote;
module.exports.remoteName = remoteName;
module.exports.remoteUrl = remoteUrl;
module.exports.displayUrl = displayUrl;
module.exports.parseRemotes = parseRemotes;
module.exports.parseTags = parseTags;
module.exports.folderName = folderName;
module.exports.cloneName = cloneName;
module.exports.ignorePattern = ignorePattern;
module.exports.extensionPattern = extensionPattern;
