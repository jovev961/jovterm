'use strict';
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const util = require('./util');
const { webUrl } = require('./browser');
const { branchName, remoteName, redact } = require('./git');
const { isRemoteRoot, parseRemoteRoot, ghCommand, ghProbe } = require('./ssh-exec');

// The GitHub block talks to GitHub through the GitHub CLI (`gh`), which owns sign-in and tokens; JovTerm
// stores none. The repository comes from the Git service (a granted folder, `rev-parse`) and its GitHub
// remote from the Git config. Reads run from the home folder with `--repo=HOST/OWNER/NAME`, so gh never
// reads the repository's own configuration; only Check Out and Create Pull Request run in the repository.
// A repository on an SSH host (`ssh://<key><path>`, while a block holds the host's lease) runs gh on that
// host, one ssh process per call, with the same arguments; the host's gh keeps its own sign-in.
// Nothing runs until a block asks. Mutations accept only items from the latest listing, and merge, close,
// rerun and cancel confirm in a native dialog worded here from those listings.
const readTimeout = 30000;
const writeTimeout = 60000;
const checkoutTimeout = 120000;
const outputLimit = 8 * 1024 * 1024;
const logTail = 512 * 1024;
const logReadLimit = 64 * 1024 * 1024;
const logTimeout = 60000;
const repoLimit = 32;
const knownLimit = 4000;
const statusAge = 60000;
const titleLimit = 256;
const bodyLimit = 65536;
// Pull request files: GitHub lists at most 3,000 files; the block reads 300 and keeps patches up to 512 KiB.
const fileLimit = 300;
const filePage = 100;
const patchLimit = 512 * 1024;
const reviewLimit = 20;
const threadsQuery = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){headRefOid ' +
  'reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine diffSide viewerCanResolve viewerCanUnresolve ' +
  'comments(first:50){nodes{databaseId author{login} body createdAt url}}}}}}}';
const resolveQuery = 'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}';
const unresolveQuery = 'mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}';
const reviewEvents = { comment: '--comment', approve: '--approve', 'request-changes': '--request-changes' };
const permissions = ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE', 'READ'];
const writers = new Set(['ADMIN', 'MAINTAIN', 'WRITE']);
const pullFields = 'number,title,author,isDraft,state,headRefName,baseRefName,updatedAt,url,reviewDecision,labels,statusCheckRollup,headRefOid,isCrossRepository';
const pullDetailFields = pullFields + ',body,assignees,reviewRequests,reviews,comments,mergeable,mergeStateStatus,additions,deletions,changedFiles,createdAt';
const issueFields = 'number,title,author,state,labels,assignees,updatedAt,url';
const issueDetailFields = issueFields + ',body,comments,milestone,stateReason,createdAt';
const runFields = 'databaseId,number,displayTitle,workflowName,status,conclusion,event,headBranch,attempt,createdAt,updatedAt,url';
const runDetailFields = runFields + ',jobs';
const pullFilters = {
  open: ['--state=open'], mine: ['--state=open', '--author=@me'], review: ['--state=open', '--search=review-requested:@me'], closed: ['--state=closed'],
};
const issueFilters = {
  open: ['--state=open'], assigned: ['--state=open', '--assignee=@me'], mine: ['--state=open', '--author=@me'], closed: ['--state=closed'],
};
const runFilters = { all: true, branch: true };
const mergeMethods = { merge: 'Merge commit', squash: 'Squash and merge', rebase: 'Rebase and merge' };
const kinds = { pr: 'pr', issue: 'issue' };

// ---- Pure helpers (exported for tests) ----

const text = (value, limit = 1000) => (typeof value === 'string' ? value.slice(0, limit) : '');
const login = person => text(person?.login, 100) || text(person?.name, 100);
const link = value => webUrl(value) || '';
const time = value => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const lower = value => (typeof value === 'string' ? value.toLowerCase().slice(0, 40) : '');

function isGithubHost(host) {
  return host === 'github.com' || /\.ghe\.com$/.test(host);
}

// A remote URL → { host, owner, name }, or null. Credentials and ports are dropped; the URL never leaves main.
function parseGithubUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  const url = value.trim();
  let match = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/\s:@]+)(?::\d{1,5})?\/([^\s]+)$/i.exec(url);
  if (!match) match = /^(?:[^@/\s:]+@)?([^/\s:@]{2,}):(?!\/)([^\s]+)$/.exec(url);
  if (!match) return null;
  let host = match[1].toLowerCase();
  if (host === 'ssh.github.com' || host === 'www.github.com') host = 'github.com';
  if (host.length > 253 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) return null;
  const parts = match[2].replace(/\/+$/, '').replace(/\.git$/i, '').split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(name) || name === '.' || name === '..') return null;
  return { host, owner, name };
}

// `git config --get-regexp ^remote\..*\.(url|gh-resolved)$` → [{ name, url, resolved }].
function parseRemoteConfig(output) {
  const remotes = new Map();
  for (const line of String(output).split(/\r?\n/)) {
    const match = /^remote\.(.+)\.(url|gh-resolved) (.*)$/.exec(line);
    if (!match || !remoteName(match[1])) continue;
    const entry = remotes.get(match[1]) || { name: match[1], url: '', resolved: false };
    if (match[2] === 'url' && !entry.url) entry.url = match[3];
    if (match[2] === 'gh-resolved' && match[3].trim() === 'base') entry.resolved = true;
    remotes.set(match[1], entry);
  }
  return [...remotes.values()].slice(0, 100);
}

// The remote chosen in the block, the one `gh repo set-default` marked, the branch's remote, origin or the only one.
function chooseRemote(remotes, { preferred, tracked } = {}) {
  const named = name => (name ? remotes.find(remote => remote.name === name) : undefined);
  return named(preferred) || remotes.find(remote => remote.resolved) || named(tracked) || named('origin') || (remotes.length === 1 ? remotes[0] : remotes[0] || null);
}

// gh failures → coded messages the block shows as states. URLs with credentials are masked.
function ghError(error, fallback) {
  const message = redact(util.errorText(error, fallback || 'The GitHub CLI could not complete the operation.'));
  if (/^(NOGH|NOAUTH|NOTGITHUB|NOTFOUND|RATELIMIT|OFFLINE|PENDINGLOG|NOPUSH|NOTREPO): /.test(message)) return new Error(message);
  if (/\bgh: (?:command )?not found|env: .?gh.?: No such file or directory/i.test(message)) return new Error('NOGH: The GitHub CLI (gh) was not found on the SSH host.');
  if (/not logged in|gh auth login|authentication required|HTTP 401|bad credentials|to get started with github cli|no oauth token|token .* (?:invalid|expired)/i.test(message)) {
    return new Error('NOAUTH: ' + message);
  }
  if (/api rate limit exceeded|secondary rate limit/i.test(message)) return new Error('RATELIMIT: ' + message);
  if (/could not resolve to a repository|repository not found/i.test(message)) return new Error('NOTFOUND: ' + message);
  if (/error connecting to|dial tcp|could not resolve host|no such host|i\/o timeout|connection (?:refused|reset)|network is unreachable/i.test(message)) return new Error('OFFLINE: ' + message);
  if (/still in progress; logs will be available|logs will be available when it is complete/i.test(message)) return new Error('PENDINGLOG: ' + message);
  if (/none of the git remotes .* known github host|no git remotes found/i.test(message)) return new Error('NOTGITHUB: ' + message);
  return new Error(message);
}

function itemNumber(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 1e9 ? value : null;
}

function runId(value) {
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)) return value;
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

function title(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= titleLimit && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : null;
}

// Bodies go to gh on standard input. GitHub accepts at most 65,536 characters.
function bodyText(value, required) {
  if (typeof value !== 'string' || value.length > bodyLimit || value.includes('\0')) return null;
  const normal = value.replace(/\r\n?/g, '\n');
  return required && !normal.trim() ? null : normal;
}

function labels(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20).map(label => ({
    name: text(label?.name, 100), color: /^[0-9a-f]{6}$/i.test(label?.color) ? label.color.toLowerCase() : null,
  })).filter(label => label.name);
}

const people = list => (Array.isArray(list) ? list : []).slice(0, 20).map(person => login(person) || text(person?.slug, 100)).filter(Boolean);

// One check from a status rollup: pass, fail, pending or skip.
function checkState(item) {
  if (item?.__typename === 'StatusContext' || (item && 'state' in item && !('status' in item))) {
    const state = String(item.state || '').toUpperCase();
    return state === 'SUCCESS' ? 'pass' : state === 'FAILURE' || state === 'ERROR' ? 'fail' : 'pending';
  }
  const status = String(item?.status || '').toUpperCase();
  if (status && status !== 'COMPLETED') return 'pending';
  const conclusion = String(item?.conclusion || '').toUpperCase();
  if (conclusion === 'SUCCESS') return 'pass';
  if (conclusion === 'NEUTRAL' || conclusion === 'SKIPPED') return 'skip';
  if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(conclusion)) return 'fail';
  return 'pending';
}

function checksSummary(rollup) {
  const items = (Array.isArray(rollup) ? rollup : []).slice(0, 100).map(item => ({
    name: text(item?.name || item?.context, 200) || 'Check', workflow: text(item?.workflowName, 200), state: checkState(item), url: link(item?.detailsUrl || item?.targetUrl),
  }));
  const count = state => items.filter(item => item.state === state).length;
  const summary = { passing: count('pass'), failing: count('fail'), pending: count('pending'), skipped: count('skip'), items };
  summary.state = !items.length ? 'none' : summary.failing ? 'fail' : summary.pending ? 'pending' : 'pass';
  return summary;
}

function pullRequest(row) {
  const number = itemNumber(row?.number);
  if (!number) return null;
  const { items, ...checks } = checksSummary(row.statusCheckRollup);
  return {
    number, title: text(row.title, 300), author: login(row.author), state: ['open', 'closed', 'merged'].includes(lower(row.state)) ? lower(row.state) : 'open',
    draft: row.isDraft === true, head: text(row.headRefName, 255), base: text(row.baseRefName, 255),
    headOid: /^[0-9a-f]{40}$/.test(row.headRefOid) ? row.headRefOid : '', updated: time(row.updatedAt), url: link(row.url),
    review: ['approved', 'changes_requested', 'review_required'].includes(lower(row.reviewDecision)) ? lower(row.reviewDecision) : '',
    labels: labels(row.labels), checks, fork: row.isCrossRepository === true,
  };
}

function issue(row) {
  const number = itemNumber(row?.number);
  if (!number) return null;
  return {
    number, title: text(row.title, 300), author: login(row.author), state: lower(row.state) === 'closed' ? 'closed' : 'open',
    labels: labels(row.labels), assignees: people(row.assignees), updated: time(row.updatedAt), url: link(row.url),
  };
}

// A workflow run's overall state: pending while not completed, then pass, fail, cancelled or skip.
function runState(status, conclusion) {
  if (status !== 'completed') return 'pending';
  if (conclusion === 'success') return 'pass';
  if (conclusion === 'cancelled') return 'cancelled';
  if (conclusion === 'skipped' || conclusion === 'neutral') return 'skip';
  return 'fail';
}

function workflowRun(row) {
  const id = runId(row?.databaseId);
  if (!id) return null;
  const status = lower(row.status);
  const conclusion = lower(row.conclusion);
  return {
    id, number: Number.isSafeInteger(row.number) ? row.number : null, title: text(row.displayTitle, 300), workflow: text(row.workflowName, 200),
    status, conclusion, state: runState(status, conclusion), event: text(row.event, 60), branch: text(row.headBranch, 255),
    attempt: Number.isSafeInteger(row.attempt) ? row.attempt : 1, created: time(row.createdAt), updated: time(row.updatedAt), url: link(row.url),
  };
}

function comments(list) {
  return (Array.isArray(list) ? list : []).slice(-50).map(comment => ({
    author: login(comment?.author), body: text(comment?.body, 16384), created: time(comment?.createdAt || comment?.submittedAt), url: link(comment?.url),
  }));
}

function pullDetail(row) {
  const base = pullRequest(row);
  if (!base) return null;
  return {
    ...base, checks: checksSummary(row.statusCheckRollup), body: text(row.body, 65536), created: time(row.createdAt),
    assignees: people(row.assignees), requested: people(row.reviewRequests),
    reviews: (Array.isArray(row.reviews) ? row.reviews : []).slice(-30).map(review => ({ author: login(review?.author), state: lower(review?.state), submitted: time(review?.submittedAt) })),
    comments: comments(row.comments), mergeable: lower(row.mergeable), mergeState: lower(row.mergeStateStatus),
    additions: Number.isSafeInteger(row.additions) ? row.additions : null, deletions: Number.isSafeInteger(row.deletions) ? row.deletions : null,
    changedFiles: Number.isSafeInteger(row.changedFiles) ? row.changedFiles : null,
  };
}

function issueDetail(row) {
  const base = issue(row);
  if (!base) return null;
  return { ...base, body: text(row.body, 65536), created: time(row.createdAt), comments: comments(row.comments), milestone: text(row.milestone?.title, 200), reason: lower(row.stateReason) };
}

function runDetail(row) {
  const base = workflowRun(row);
  if (!base) return null;
  const jobs = (Array.isArray(row.jobs) ? row.jobs : []).slice(0, 100).map(job => {
    const status = lower(job?.status);
    const conclusion = lower(job?.conclusion);
    return {
      id: runId(job?.databaseId), name: text(job?.name, 200), status, conclusion, state: runState(status, conclusion),
      started: time(job?.startedAt), completed: time(job?.completedAt), url: link(job?.url),
      steps: (Array.isArray(job?.steps) ? job.steps : []).slice(0, 100).map(step => ({
        name: text(step?.name, 200), number: Number.isSafeInteger(step?.number) ? step.number : null, state: runState(lower(step?.status), lower(step?.conclusion)),
      })),
    };
  });
  return { ...base, jobs };
}

// A pull request file's unified patch (GitHub sends it without file headers) → rows with old and new line
// numbers. GitHub anchors review comments to a line number on a side: LEFT for the old file, RIGHT for the new.
function patchLines(patch) {
  const rows = [];
  if (typeof patch !== 'string') return rows;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of patch.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: 'hunk', old: null, new: null, text: raw });
    } else if (!rows.length) {
      continue;
    } else if (raw.startsWith('+')) {
      rows.push({ kind: 'add', old: null, new: newLine++, text: raw.slice(1) });
    } else if (raw.startsWith('-')) {
      rows.push({ kind: 'del', old: oldLine++, new: null, text: raw.slice(1) });
    } else if (raw.startsWith('\\')) {
      rows.push({ kind: 'note', old: null, new: null, text: raw.slice(1).trim() });
    } else if (raw.startsWith(' ') || raw === '') {
      rows.push({ kind: 'context', old: oldLine++, new: newLine++, text: raw.slice(1) });
    }
  }
  return rows;
}

// The lines a review comment may target on each side of one patch.
function commentableLines(patch) {
  const left = new Set();
  const right = new Set();
  for (const row of patchLines(patch)) {
    if (row.old != null) left.add(row.old);
    if (row.new != null) right.add(row.new);
  }
  return { LEFT: left, RIGHT: right };
}

const fileStates = new Set(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']);

function pullFile(row) {
  const file = text(row?.filename, 4096);
  if (!file || file.includes('\0')) return null;
  const patch = typeof row.patch === 'string' && row.patch.length <= patchLimit ? row.patch : null;
  return {
    path: file, previous: text(row.previous_filename, 4096), status: fileStates.has(row.status) ? row.status : 'modified',
    additions: Number.isSafeInteger(row.additions) ? row.additions : 0, deletions: Number.isSafeInteger(row.deletions) ? row.deletions : 0,
    // No patch: a binary file, a rename without changes, or a diff GitHub or JovTerm found too large.
    patch, large: typeof row.patch === 'string' && row.patch.length > patchLimit,
  };
}

const notificationReasons = new Set(['approval_requested', 'assign', 'author', 'ci_activity', 'comment', 'invitation', 'manual', 'member_feature_requested', 'mention',
  'review_requested', 'security_advisory_credit', 'security_alert', 'state_change', 'subscribed', 'team_mention']);
const notificationTypes = new Set(['PullRequest', 'Issue', 'Release', 'Discussion', 'CheckSuite', 'Commit', 'RepositoryVulnerabilityAlert', 'RepositoryInvitation', 'RepositoryDependabotAlertsThread']);

// A notification thread → a row with an https link on its host. PullRequest and Issue subjects link to the
// item (their API URL ends in /pulls/N or /issues/N); others link to the repository.
function notification(row, host) {
  const id = typeof row?.id === 'string' && /^\d{1,20}$/.test(row.id) ? row.id : null;
  const repo = text(row?.repository?.full_name, 200);
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const type = notificationTypes.has(row.subject?.type) ? row.subject.type : 'Other';
  const number = Number(/\/(?:pulls|issues)\/(\d{1,9})$/.exec(text(row.subject?.url, 2048))?.[1]) || null;
  const base = 'https://' + host + '/' + repo;
  const url = number && type === 'PullRequest' ? base + '/pull/' + number : number && type === 'Issue' ? base + '/issues/' + number : base;
  return {
    id, unread: row.unread === true, reason: notificationReasons.has(row.reason) ? row.reason : 'subscribed', updated: time(row.updated_at),
    repo, type, title: text(row.subject?.title, 300), number, url: link(url),
  };
}

const threadId = value => (typeof value === 'string' && /^[A-Za-z0-9_=-]{1,200}$/.test(value) ? value : null);

function reviewThread(node) {
  const id = threadId(node?.id);
  if (!id) return null;
  const side = node.diffSide === 'LEFT' ? 'LEFT' : 'RIGHT';
  return {
    id, resolved: node.isResolved === true, outdated: node.isOutdated === true, path: text(node.path, 4096), side,
    line: Number.isSafeInteger(node.line) ? node.line : null, originalLine: Number.isSafeInteger(node.originalLine) ? node.originalLine : null,
    canResolve: node.viewerCanResolve !== false, canUnresolve: node.viewerCanUnresolve !== false,
    comments: (Array.isArray(node.comments?.nodes) ? node.comments.nodes : []).slice(0, 50).map(comment => ({
      id: Number.isSafeInteger(comment?.databaseId) ? comment.databaseId : null, author: login(comment?.author), body: text(comment?.body, 16384),
      created: time(comment?.createdAt), url: link(comment?.url),
    })).filter(comment => comment.id),
  };
}

// Keeps the last `limit` bytes of a stream, then decodes them from the first whole line.
class TailBuffer {
  constructor(limit) {
    this.limit = limit;
    this.chunks = [];
    this.size = 0;
    this.dropped = false;
  }
  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0].length >= this.limit) {
      this.size -= this.chunks.shift().length;
      this.dropped = true;
    }
  }
  result() {
    let buffer = Buffer.concat(this.chunks);
    let truncated = this.dropped;
    if (buffer.length > this.limit) {
      buffer = buffer.subarray(buffer.length - this.limit);
      truncated = true;
    }
    if (truncated) {
      const newline = buffer.indexOf(10);
      buffer = newline >= 0 && newline < buffer.length - 1 ? buffer.subarray(newline + 1) : buffer;
      let start = 0;
      while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
      buffer = buffer.subarray(start);
    }
    return { text: buffer.toString('utf8'), truncated };
  }
}

// Workflow logs as text: escape sequences and byte-order marks removed.
function cleanLog(value) {
  return String(value).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/﻿/g, '').replace(/\r\n?/g, '\n');
}

function parseJson(stdout) {
  try { return JSON.parse(stdout); } catch { throw new Error('The GitHub CLI returned an unexpected answer.'); }
}

function listOf(stdout) {
  const value = parseJson(stdout);
  return Array.isArray(value) ? value : [];
}

// Where gh is usually installed, for a gh installed after JovTerm started (PATH is read at start): winget, the MSI
// and scoop on Windows; Homebrew and user folders elsewhere.
function installPaths(env, platform = process.platform) {
  const list = [];
  if (platform === 'win32') {
    const join = path.win32.join;
    for (const base of [env.ProgramFiles, env.ProgramW6432]) if (base) list.push(join(base, 'GitHub CLI', 'gh.exe'));
    if (env.LOCALAPPDATA) list.push(join(env.LOCALAPPDATA, 'Programs', 'GitHub CLI', 'gh.exe'), join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'gh.exe'));
    if (env.USERPROFILE) list.push(join(env.USERPROFILE, 'scoop', 'shims', 'gh.exe'));
  } else {
    for (const directory of util.posixToolDirectories(env)) list.push(path.posix.join(directory, 'gh'));
  }
  return [...new Set(list)];
}

function ghEnvironment(env) {
  const result = {
    ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1',
    NO_COLOR: '1', CLICOLOR: '0', GH_PAGER: '', PAGER: '', GIT_TERMINAL_PROMPT: '0',
  };
  for (const key of Object.keys(result)) if (/^GH_(REPO|HOST)$/i.test(key)) delete result[key];
  return result;
}

const refuse = () => new Error('Refresh the list, then choose the item again.');

module.exports = function registerGithub({ handle, confirm, git, sshExec, tools = {} }) {
  const which = tools.which || util.which;
  const run = tools.run || util.run;
  const spawn = tools.spawn || childProcess.spawn;
  const exists = tools.exists || (file => fs.stat(file).then(info => info.isFile(), () => false));
  const home = tools.home || os.homedir();
  const env = tools.env || process.env;
  const now = tools.now || Date.now;
  // Repositories by lower-case root: remote, slug, sign-in status and the items of the latest listings.
  const repos = new Map();
  const inflight = new Map();
  const operations = new Map();
  const queues = new Map();
  let lookup;
  let confirming = false;

  async function locate(fresh) {
    if (fresh || !lookup) {
      lookup = (async () => {
        const found = await which('gh', fresh);
        if (found) return found;
        for (const file of installPaths(env)) if (await exists(file)) return file;
        return null;
      })();
    }
    const file = await lookup;
    if (!file) throw new Error('NOGH: The GitHub CLI (gh) was not found.');
    return file;
  }

  // Runs gh for a repository entry or an Inbox target: on this PC, or on the SSH host the target names.
  async function gh(target, args, options = {}) {
    if (target?.ssh) {
      if (!sshExec?.hasHost(target.ssh)) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
      const cwd = options.cwd == null ? undefined : parseRemoteRoot(options.cwd)?.path;
      if (options.cwd != null && !cwd) throw new Error('Choose a folder on the SSH host.');
      try {
        return await sshExec.gh(target.ssh, args, { cwd, input: options.input, timeout: options.timeout ?? readTimeout, maxBuffer: options.maxBuffer ?? outputLimit });
      } catch (error) {
        throw ghError(error, options.fallback);
      }
    }
    const file = await locate();
    try {
      return await run(file, args, {
        cwd: options.cwd || home, env: ghEnvironment(env), input: options.input,
        timeout: options.timeout ?? readTimeout, maxBuffer: options.maxBuffer ?? outputLimit,
      });
    } catch (error) {
      throw ghError(error, options.fallback);
    }
  }

  // A log read on an SSH host as a child-like emitter: the stream's output, its exit, and kill to stop it.
  function remoteChild(key, args) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const reader = sshExec.stream(key, ghCommand(args), {
      onData: chunk => child.stdout.emit('data', chunk),
      onExit: (code, stderr) => {
        if (stderr) child.stderr.emit('data', stderr);
        child.emit('close', code);
      },
    });
    child.kill = () => reader.stop();
    return child;
  }

  // Identical reads in flight share one gh process.
  function shared(key, action) {
    if (!inflight.has(key)) inflight.set(key, action().finally(() => inflight.delete(key)));
    return inflight.get(key);
  }

  const readGit = (root, args) => git.read(root, args).then(({ stdout }) => String(stdout), () => '');

  async function branchOf(root) {
    const branch = (await readGit(root, ['branch', '--show-current'])).trim();
    return branchName(branch) ? branch : '';
  }

  // A granted local folder → its repository entry. Remotes are read again on a refresh or a new choice.
  async function resolve(directory, { refresh = false, remote } = {}) {
    if (!util.isLocalPath(directory) && !isRemoteRoot(directory)) throw new Error('Choose a folder.');
    const root = await git.repository(directory);
    // Local paths compare without case, as Windows does; paths on an SSH host keep theirs.
    const key = isRemoteRoot(root) ? root : root.toLowerCase();
    let entry = repos.get(key);
    if (entry && !refresh && remote === undefined) {
      entry.used = now();
      return entry;
    }
    const preferred = remote !== undefined ? remote : entry?.preferred || '';
    const branch = await branchOf(root);
    const [config, tracked] = await Promise.all([
      readGit(root, ['config', '--get-regexp', '^remote\\..*\\.(url|gh-resolved)$']),
      branch ? readGit(root, ['config', '--get', 'branch.' + branch + '.remote']).then(value => value.trim()) : '',
    ]);
    const all = parseRemoteConfig(config);
    const parsed = all.map(item => ({ name: item.name, resolved: item.resolved, repo: parseGithubUrl(item.url) })).filter(item => item.repo);
    if (!parsed.length) {
      throw new Error('NOTGITHUB: ' + (all.length ? 'No remote of this repository points to a GitHub repository.' : 'This repository has no remotes.'));
    }
    const github = parsed.filter(item => isGithubHost(item.repo.host));
    const chosen = (preferred && parsed.find(item => item.name === preferred)) || chooseRemote(github.length ? github : parsed, { tracked });
    const { host, owner, name } = chosen.repo;
    const slug = host + '/' + owner + '/' + name;
    const known = entry?.slug === slug ? entry.known : { pulls: new Map(), issues: new Map(), runs: new Map(), reviews: new Map() };
    entry = {
      root, key, ssh: isRemoteRoot(root) ? parseRemoteRoot(root)?.key || null : null, preferred, remote: chosen.name, remotes: parsed.map(item => item.name), host, owner, name, slug, branch,
      known, status: entry?.slug === slug ? entry.status : null, statusAt: entry?.slug === slug ? entry.statusAt : 0, used: now(),
      // Remote branches and the branch's upstream, for New Pull Request.
      parsed,
    };
    repos.set(key, entry);
    if (repos.size > repoLimit) {
      const oldest = [...repos.values()].sort((a, b) => a.used - b.used)[0];
      repos.delete(oldest.key);
    }
    return entry;
  }

  function remember(map, key, value) {
    if (map.size >= knownLimit && !map.has(key)) map.delete(map.keys().next().value);
    map.set(key, value);
  }

  // One write at a time per repository. Check Out and Create also wait for Git's own queue.
  function queued(entry, action, local) {
    const previous = queues.get(entry.key) || Promise.resolve();
    const result = previous.catch(() => {}).then(() => (local ? git.exclusive(entry.root, action) : action()));
    const tail = result.catch(() => {});
    queues.set(entry.key, tail);
    tail.then(() => { if (queues.get(entry.key) === tail) queues.delete(entry.key); });
    return result;
  }

  async function ask(kind, name) {
    if (confirming) return false;
    confirming = true;
    try {
      return await confirm(kind, name);
    } finally {
      confirming = false;
    }
  }

  function view(entry) {
    const status = entry.status || {};
    return {
      root: entry.root, host: entry.host, owner: entry.owner, name: entry.name, remote: entry.remote, remotes: entry.remotes, branch: entry.branch,
      login: status.login || '', version: status.version || '', defaultBranch: status.defaultBranch || '', permission: status.permission || 'READ',
      canWrite: writers.has(status.permission), methods: status.methods || Object.keys(mergeMethods), url: status.url || '', fork: status.fork === true,
    };
  }

  handle('github:status', async (directory, options) => {
    const refresh = options?.refresh === true;
    const remote = typeof options?.remote === 'string' && (options.remote === '' || remoteName(options.remote)) ? options.remote : undefined;
    // The branch can change between loads; remotes and sign-in are kept for a minute.
    const entry = await resolve(directory, { refresh: true, remote });
    if (!entry.ssh) await locate(refresh);
    if (!refresh && entry.status && now() - entry.statusAt < statusAge) return view(entry);
    return shared(entry.key + '\0status', async () => {
      const version = /gh version (\S+)/.exec((await gh(entry, ['--version'], { timeout: 10000 })).stdout)?.[1] || '';
      let user;
      try {
        user = (await gh(entry, ['api', 'user', '--hostname=' + entry.host, '--jq=.login'], { timeout: 15000 })).stdout.trim();
      } catch (error) {
        if (!isGithubHost(entry.host) && !/^(OFFLINE|RATELIMIT): /.test(error.message)) {
          throw new Error('NOTGITHUB: ' + entry.remote + ' points to ' + entry.host + ', which is not a GitHub host gh is signed in to.');
        }
        throw error;
      }
      const repo = parseJson((await gh(entry, ['repo', 'view', entry.slug, '--json=nameWithOwner,url,defaultBranchRef,viewerPermission,isFork,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed'])).stdout);
      const methods = [['merge', repo.mergeCommitAllowed], ['squash', repo.squashMergeAllowed], ['rebase', repo.rebaseMergeAllowed]].filter(([, allowed]) => allowed !== false).map(([method]) => method);
      entry.status = {
        version: text(version, 40), login: text(user, 100), defaultBranch: branchName(repo.defaultBranchRef?.name) ? repo.defaultBranchRef.name : '',
        permission: permissions.includes(repo.viewerPermission) ? repo.viewerPermission : 'READ', methods: methods.length ? methods : ['merge'],
        url: link(repo.url), fork: repo.isFork === true,
      };
      entry.statusAt = now();
      return view(entry);
    });
  });

  async function list(directory, filters, filter, build) {
    if (typeof filter !== 'string' || !Object.hasOwn(filters, filter)) throw new Error('Choose a valid filter.');
    const entry = await resolve(directory);
    const args = build(entry);
    return { entry, stdout: (await shared(entry.key + '\0' + args.join('\0'), () => gh(entry, args))).stdout };
  }

  handle('github:pulls', async (directory, filter) => {
    const { entry, stdout } = await list(directory, pullFilters, filter, item => ['pr', 'list', '--repo=' + item.slug, '--limit=100', '--json=' + pullFields, ...pullFilters[filter]]);
    const rows = listOf(stdout).map(pullRequest).filter(Boolean);
    for (const row of rows) remember(entry.known.pulls, row.number, row);
    return rows;
  });

  handle('github:issues', async (directory, filter) => {
    const { entry, stdout } = await list(directory, issueFilters, filter, item => ['issue', 'list', '--repo=' + item.slug, '--limit=100', '--json=' + issueFields, ...issueFilters[filter]]);
    const rows = listOf(stdout).map(issue).filter(Boolean);
    for (const row of rows) remember(entry.known.issues, row.number, row);
    return rows;
  });

  handle('github:runs', async (directory, filter) => {
    const { entry, stdout } = await list(directory, runFilters, filter, item => {
      if (filter === 'branch' && !item.branch) throw new Error('Check out a branch to see its runs.');
      return ['run', 'list', '--repo=' + item.slug, '--limit=50', '--json=' + runFields, ...(filter === 'branch' ? ['--branch=' + item.branch] : [])];
    });
    const rows = listOf(stdout).map(workflowRun).filter(Boolean);
    for (const row of rows) remember(entry.known.runs, row.id, row);
    return rows;
  });

  handle('github:pull', async (directory, number) => {
    const value = itemNumber(number);
    if (!value) throw new Error('Choose a pull request.');
    const entry = await resolve(directory);
    const row = pullDetail(parseJson((await gh(entry, ['pr', 'view', String(value), '--repo=' + entry.slug, '--json=' + pullDetailFields])).stdout));
    if (!row) throw new Error('The GitHub CLI returned an unexpected answer.');
    remember(entry.known.pulls, row.number, row);
    return row;
  });

  handle('github:issue', async (directory, number) => {
    const value = itemNumber(number);
    if (!value) throw new Error('Choose an issue.');
    const entry = await resolve(directory);
    const row = issueDetail(parseJson((await gh(entry, ['issue', 'view', String(value), '--repo=' + entry.slug, '--json=' + issueDetailFields])).stdout));
    if (!row) throw new Error('The GitHub CLI returned an unexpected answer.');
    remember(entry.known.issues, row.number, row);
    return row;
  });

  handle('github:run', async (directory, id) => {
    const value = runId(id);
    if (!value) throw new Error('Choose a workflow run.');
    const entry = await resolve(directory);
    const row = runDetail(parseJson((await gh(entry, ['run', 'view', value, '--repo=' + entry.slug, '--json=' + runDetailFields])).stdout));
    if (!row) throw new Error('The GitHub CLI returned an unexpected answer.');
    remember(entry.known.runs, row.id, row);
    return row;
  });

  // A run's log: failed steps or the whole log, or one job's. Only the last 512 KiB is kept; reading stops
  // after a minute or 64 MiB, and Cancel ends it.
  handle('github:run-log', async (requestId, directory, id, options) => {
    if (!util.isId(requestId) || operations.has(requestId)) throw new Error('Choose a valid request.');
    const value = runId(id);
    const job = options?.job == null ? null : runId(options.job);
    if (!value || (options?.job != null && !job)) throw new Error('Choose a workflow run.');
    const entry = await resolve(directory);
    if (!entry.known.runs.has(value)) throw refuse();
    if (entry.ssh && !sshExec?.hasHost(entry.ssh)) throw new Error('Not connected to this SSH host. Choose Connect to open it again.');
    const file = entry.ssh ? null : await locate();
    const args = ['run', 'view', value, '--repo=' + entry.slug, ...(job ? ['--log', '--job=' + job] : [options?.mode === 'full' ? '--log' : '--log-failed'])];
    return new Promise((resolvePromise, reject) => {
      let child;
      try {
        child = entry.ssh ? remoteChild(entry.ssh, args) : spawn(file, args, { cwd: home, env: ghEnvironment(env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        reject(ghError(error));
        return;
      }
      const tail = new TailBuffer(logTail);
      let stderr = '';
      let total = 0;
      let stopped = null;
      let cancelled = false;
      let done = false;
      const timer = setTimeout(() => { stopped = 'time'; child.kill(); }, logTimeout);
      operations.set(requestId, { cancel() { cancelled = true; child.kill(); } });
      const finish = (error, code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        operations.delete(requestId);
        if (cancelled) return reject(new Error('Cancelled.'));
        if (error) return reject(ghError(error));
        const result = tail.result();
        if (code !== 0 && !stopped && !result.text) {
          const failure = ghError({ stderr, message: 'gh exited with code ' + code });
          if (/^PENDINGLOG: /.test(failure.message)) return resolvePromise({ text: '', truncated: false, pending: true, stopped: null });
          return reject(failure);
        }
        resolvePromise({ text: cleanLog(result.text), truncated: result.truncated || Boolean(stopped), pending: false, stopped });
      };
      child.stdout.on('data', chunk => {
        total += chunk.length;
        tail.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        if (total > logReadLimit && !stopped) { stopped = 'size'; child.kill(); }
      });
      child.stderr?.on('data', chunk => { if (stderr.length < 65536) stderr += String(chunk); });
      child.on('error', error => finish(error));
      child.on('close', code => finish(null, code));
    });
  });

  handle('github:cancel', requestId => {
    if (!util.isId(requestId)) return false;
    const operation = operations.get(requestId);
    operation?.cancel();
    return Boolean(operation);
  });

  handle('github:checkout', async (directory, number) => {
    const value = itemNumber(number);
    const entry = await resolve(directory);
    const pull = value && entry.known.pulls.get(value);
    if (!pull) throw refuse();
    await queued(entry, () => gh(entry, ['pr', 'checkout', String(value), '--repo=' + entry.slug], { cwd: entry.root, timeout: checkoutTimeout, fallback: 'Check Out did not complete.' }), true);
    entry.branch = await branchOf(entry.root);
    return { branch: entry.branch };
  });

  handle('github:run-action', async (directory, id, action) => {
    const value = runId(id);
    if (!['rerun', 'rerun-failed', 'cancel'].includes(action) || !value) throw new Error('Choose a valid action.');
    const entry = await resolve(directory);
    const item = entry.known.runs.get(value);
    if (!item) throw refuse();
    const name = (item.title || item.workflow || 'the run') + (item.number ? ' (#' + item.number + ')' : '');
    if (!(await ask({ rerun: 'github-rerun', 'rerun-failed': 'github-rerun-failed', cancel: 'github-cancel-run' }[action], name))) return false;
    const args = action === 'cancel' ? ['run', 'cancel', value, '--repo=' + entry.slug] : ['run', 'rerun', value, '--repo=' + entry.slug, ...(action === 'rerun-failed' ? ['--failed'] : [])];
    await queued(entry, () => gh(entry, args, { timeout: writeTimeout }));
    return true;
  });

  // The branch's upstream on GitHub: `head` for gh pr create, or null when it has not been pushed.
  async function upstream(entry) {
    const branch = await branchOf(entry.root);
    if (!branch) return { branch: '', head: null };
    const [remote, merge] = await Promise.all([
      readGit(entry.root, ['config', '--get', 'branch.' + branch + '.remote']).then(value => value.trim()),
      readGit(entry.root, ['config', '--get', 'branch.' + branch + '.merge']).then(value => value.trim()),
    ]);
    const remoteBranch = /^refs\/heads\/(.+)$/.exec(merge)?.[1];
    const target = entry.parsed.find(item => item.name === remote)?.repo;
    if (!remoteBranch || !branchName(remoteBranch) || !target || target.host !== entry.host) return { branch, head: null };
    const same = target.owner.toLowerCase() === entry.owner.toLowerCase() && target.name.toLowerCase() === entry.name.toLowerCase();
    return { branch, head: same ? remoteBranch : target.owner + ':' + remoteBranch };
  }

  async function baseBranches(entry) {
    const prefix = entry.remote + '/';
    const output = await readGit(entry.root, ['for-each-ref', '--count=500', '--format=%(refname:short)', 'refs/remotes/' + entry.remote + '/']);
    return output.split(/\r?\n/).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length)).filter(name => name !== 'HEAD' && branchName(name)).slice(0, 300);
  }

  handle('github:pr-defaults', async directory => {
    const entry = await resolve(directory, { refresh: true });
    const [{ branch, head }, bases, subject] = await Promise.all([
      upstream(entry), baseBranches(entry), readGit(entry.root, ['log', '-1', '--format=%s']).then(value => value.trim().slice(0, titleLimit)),
    ]);
    const base = entry.status?.defaultBranch || (bases.includes('main') ? 'main' : bases.includes('master') ? 'master' : bases[0] || '');
    return { branch, head, pushed: Boolean(head), title: subject, base, bases: [...new Set([base, ...bases].filter(Boolean))] };
  });

  handle('github:create-pull', async (directory, request) => {
    const heading = title(request?.title);
    const body = bodyText(request?.body ?? '', false);
    if (!heading) throw new Error('Enter a title of up to 256 characters.');
    if (body == null) throw new Error('The description can have at most 65,536 characters.');
    if (!branchName(request?.base)) throw new Error('Choose a base branch.');
    const entry = await resolve(directory, { refresh: true });
    const { branch, head } = await upstream(entry);
    if (!branch) throw new Error('Check out a branch first.');
    if (!head) throw new Error('NOPUSH: Push ' + branch + ' first: it has no branch on GitHub yet.');
    const bases = await baseBranches(entry);
    if (!bases.includes(request.base) && request.base !== entry.status?.defaultBranch) throw new Error('Choose a base branch of ' + entry.remote + '.');
    const args = ['pr', 'create', '--repo=' + entry.slug, '--title=' + heading, '--body-file=-', '--base=' + request.base, '--head=' + head, ...(request.draft === true ? ['--draft'] : [])];
    const { stdout } = await queued(entry, () => gh(entry, args, { cwd: entry.root, input: body, timeout: writeTimeout }), true);
    const url = link(String(stdout).trim().split(/\s+/).pop());
    return { number: Number(/\/pull\/(\d+)/.exec(url)?.[1]) || null, url };
  });

  handle('github:comment', async (directory, kind, number, body) => {
    const value = itemNumber(number);
    const message = bodyText(body, true);
    if (!Object.hasOwn(kinds, kind) || !value) throw new Error('Choose a pull request or issue.');
    if (message == null) throw new Error('Write a comment of up to 65,536 characters.');
    const entry = await resolve(directory);
    if (!(kind === 'pr' ? entry.known.pulls : entry.known.issues).has(value)) throw refuse();
    await queued(entry, () => gh(entry, [kinds[kind], 'comment', String(value), '--repo=' + entry.slug, '--body-file=-'], { input: message, timeout: writeTimeout }));
    return true;
  });

  handle('github:merge', async (directory, number, request) => {
    const value = itemNumber(number);
    const method = request?.method;
    if (!value || typeof method !== 'string' || !Object.hasOwn(mergeMethods, method)) throw new Error('Choose a merge method.');
    const entry = await resolve(directory);
    const pull = entry.known.pulls.get(value);
    if (!pull || pull.state !== 'open' || !pull.headOid) throw refuse();
    if (entry.status && !entry.status.methods.includes(method)) throw new Error('This repository does not allow ' + mergeMethods[method].toLowerCase() + '.');
    const name = '#' + value + ' ' + pull.title + ' into ' + (pull.base || 'its base branch') + ' (' + mergeMethods[method].toLowerCase() + ')';
    if (!(await ask('github-merge', name))) return false;
    const args = ['pr', 'merge', String(value), '--repo=' + entry.slug, '--' + method, '--match-head-commit=' + pull.headOid, ...(request.deleteBranch === true ? ['--delete-branch'] : [])];
    await queued(entry, () => gh(entry, args, { timeout: writeTimeout }));
    pull.state = 'merged';
    return true;
  });

  handle('github:set-state', async (directory, kind, number, action) => {
    const value = itemNumber(number);
    if (!Object.hasOwn(kinds, kind) || !value || !['close', 'reopen'].includes(action)) throw new Error('Choose a valid action.');
    const entry = await resolve(directory);
    const item = (kind === 'pr' ? entry.known.pulls : entry.known.issues).get(value);
    if (!item || (action === 'close') !== (item.state === 'open')) throw refuse();
    if (action === 'close' && !(await ask(kind === 'pr' ? 'github-close-pr' : 'github-close-issue', '#' + value + ' ' + item.title))) return false;
    await queued(entry, () => gh(entry, [kinds[kind], action, String(value), '--repo=' + entry.slug], { timeout: writeTimeout }));
    item.state = action === 'close' ? 'closed' : 'open';
    return true;
  });

  // ---- Review: changed files, review threads and comments on diff lines ----

  const api = entry => ['api', '--hostname=' + entry.host];
  const pullPath = (entry, number) => 'repos/' + entry.owner + '/' + entry.name + '/pulls/' + number;

  async function reviewFiles(entry, number) {
    const files = [];
    let more = false;
    for (let page = 1; ; page++) {
      const rows = listOf((await gh(entry, [...api(entry), pullPath(entry, number) + '/files?per_page=' + filePage + '&page=' + page], { maxBuffer: 4 * outputLimit })).stdout);
      files.push(...rows.map(pullFile).filter(Boolean));
      if (rows.length < filePage) break;
      if (files.length >= fileLimit) { more = true; break; }
    }
    return { files: files.slice(0, fileLimit), more };
  }

  async function reviewThreads(entry, number) {
    const args = [...api(entry), 'graphql', '--raw-field=query=' + threadsQuery, '--raw-field=owner=' + entry.owner, '--raw-field=name=' + entry.name, '--field=number=' + number];
    const pull = parseJson((await gh(entry, args)).stdout)?.data?.repository?.pullRequest;
    if (!pull) throw new Error('NOTFOUND: GitHub did not return pull request #' + number + '.');
    const threads = (Array.isArray(pull.reviewThreads?.nodes) ? pull.reviewThreads.nodes : []).slice(0, 100).map(reviewThread).filter(Boolean);
    return { headOid: /^[0-9a-f]{40}$/.test(pull.headRefOid) ? pull.headRefOid : '', threads };
  }

  // Files and threads, or threads alone after a comment. The latest reading bounds what can be commented on.
  handle('github:pull-review', async (directory, number, options) => {
    const value = itemNumber(number);
    if (!value) throw new Error('Choose a pull request.');
    const entry = await resolve(directory);
    if (!entry.known.pulls.has(value)) throw refuse();
    const previous = entry.known.reviews.get(value);
    const withFiles = options?.files !== false || !previous;
    const [listing, { headOid, threads }] = await Promise.all([withFiles ? reviewFiles(entry, value) : null, reviewThreads(entry, value)]);
    const review = {
      headOid,
      files: listing ? new Map(listing.files.map(file => [file.path, commentableLines(file.patch)])) : previous.files,
      comments: new Set(threads.flatMap(thread => thread.comments.map(comment => comment.id))),
      threads: new Map(threads.map(thread => [thread.id, thread])),
    };
    entry.known.reviews.delete(value);
    entry.known.reviews.set(value, review);
    if (entry.known.reviews.size > reviewLimit) entry.known.reviews.delete(entry.known.reviews.keys().next().value);
    return { headOid, threads, ...(listing ? { files: listing.files, more: listing.more } : {}) };
  });

  function reviewOf(entry, value) {
    const review = value && entry.known.reviews.get(value);
    if (!review || !/^[0-9a-f]{40}$/.test(review.headOid)) throw refuse();
    return review;
  }

  handle('github:review-comment', async (directory, number, request) => {
    const value = itemNumber(number);
    const message = bodyText(request?.body, true);
    const side = request?.side === 'LEFT' ? 'LEFT' : request?.side === 'RIGHT' ? 'RIGHT' : null;
    const line = Number.isSafeInteger(request?.line) && request.line >= 1 ? request.line : null;
    if (!value || !side || !line || typeof request?.path !== 'string') throw new Error('Choose a line of the diff.');
    if (message == null) throw new Error('Write a comment of up to 65,536 characters.');
    const entry = await resolve(directory);
    const review = reviewOf(entry, value);
    if (!review.files.get(request.path)?.[side].has(line)) throw refuse();
    const payload = JSON.stringify({ body: message, commit_id: review.headOid, path: request.path, line, side });
    await queued(entry, () => gh(entry, [...api(entry), '--method=POST', pullPath(entry, value) + '/comments', '--input=-'], { input: payload, timeout: writeTimeout }));
    return true;
  });

  handle('github:review-reply', async (directory, number, commentId, body) => {
    const value = itemNumber(number);
    const message = bodyText(body, true);
    if (!value || !Number.isSafeInteger(commentId) || commentId < 1) throw new Error('Choose a comment.');
    if (message == null) throw new Error('Write a reply of up to 65,536 characters.');
    const entry = await resolve(directory);
    if (!reviewOf(entry, value).comments.has(commentId)) throw refuse();
    await queued(entry, () => gh(entry, [...api(entry), '--method=POST', pullPath(entry, value) + '/comments/' + commentId + '/replies', '--input=-'], {
      input: JSON.stringify({ body: message }), timeout: writeTimeout,
    }));
    return true;
  });

  handle('github:review-resolve', async (directory, number, id, resolved) => {
    const value = itemNumber(number);
    if (!value || !threadId(id) || typeof resolved !== 'boolean') throw new Error('Choose a review thread.');
    const entry = await resolve(directory);
    const thread = reviewOf(entry, value).threads.get(id);
    if (!thread || thread.resolved === resolved) throw refuse();
    await queued(entry, () => gh(entry, [...api(entry), 'graphql', '--raw-field=query=' + (resolved ? resolveQuery : unresolveQuery), '--raw-field=id=' + id], { timeout: writeTimeout }));
    thread.resolved = resolved;
    return true;
  });

  // Submits a review: a comment, an approval or a request for changes. Approve and Request Changes confirm.
  handle('github:review-submit', async (directory, number, request) => {
    const value = itemNumber(number);
    const event = request?.event;
    if (!value || typeof event !== 'string' || !Object.hasOwn(reviewEvents, event)) throw new Error('Choose a review action.');
    const message = bodyText(request?.body ?? '', event !== 'approve');
    if (message == null) throw new Error(event === 'approve' ? 'The review can have at most 65,536 characters.' : 'Write a review summary of up to 65,536 characters.');
    const entry = await resolve(directory);
    const pull = entry.known.pulls.get(value);
    if (!pull || pull.state !== 'open') throw refuse();
    if (event !== 'comment' && !(await ask(event === 'approve' ? 'github-approve' : 'github-request-changes', '#' + value + ' ' + pull.title))) return false;
    await queued(entry, () => gh(entry, ['pr', 'review', String(value), '--repo=' + entry.slug, reviewEvents[event], '--body-file=-'], { input: message, timeout: writeTimeout }));
    return true;
  });

  // ---- Notifications: the signed-in account's inbox on the repository's host, or github.com ----

  const inbox = new Map();
  const inboxFilters = { unread: false, all: true };

  // The host and the machine gh runs on: the repository's, or github.com on this PC without a folder. A folder
  // on an SSH host that is not a GitHub repository still reads github.com there, with that host's gh.
  async function inboxTarget(directory) {
    if (directory == null) return { host: 'github.com', ssh: null, key: '\0github.com' };
    try {
      const entry = await resolve(directory);
      return { host: entry.host, ssh: entry.ssh, key: (entry.ssh || '') + '\0' + entry.host };
    } catch (error) {
      const remote = isRemoteRoot(directory) ? parseRemoteRoot(directory) : null;
      if (remote && /^(NOTREPO|NOTGITHUB): /.test(error.message)) return { host: 'github.com', ssh: remote.key, key: remote.key + '\0github.com' };
      throw error;
    }
  }

  handle('github:notifications', async (directory, filter) => {
    if (typeof filter !== 'string' || !Object.hasOwn(inboxFilters, filter)) throw new Error('Choose a valid filter.');
    const target = await inboxTarget(directory);
    const path = 'notifications?per_page=50&all=' + inboxFilters[filter];
    const { stdout } = await shared(target.key + '\0' + path, () => gh(target, ['api', '--hostname=' + target.host, path]));
    const rows = listOf(stdout).slice(0, 50).map(row => notification(row, target.host)).filter(Boolean);
    if (!inbox.has(target.key)) inbox.set(target.key, new Map());
    for (const row of rows) remember(inbox.get(target.key), row.id, row);
    return rows;
  });

  handle('github:notification-read', async (directory, id) => {
    const target = await inboxTarget(directory);
    const row = typeof id === 'string' && inbox.get(target.key)?.get(id);
    if (!row) throw refuse();
    await gh(target, ['api', '--hostname=' + target.host, '--method=PATCH', 'notifications/threads/' + id], { timeout: writeTimeout });
    row.unread = false;
    return true;
  });

  // Marks everything read up to now on the host; confirms first.
  handle('github:notifications-read-all', async directory => {
    const target = await inboxTarget(directory);
    if (!inbox.has(target.key)) throw refuse();
    if (!(await ask('github-read-all', target.host))) return false;
    await gh(target, ['api', '--hostname=' + target.host, '--method=PUT', 'notifications', '--input=-'], {
      input: JSON.stringify({ last_read_at: new Date(now()).toISOString(), read: true }), timeout: writeTimeout,
    });
    for (const row of inbox.get(target.key).values()) row.unread = false;
    return true;
  });

  // ---- SSH hosts: a block leases its host; the probe checks for a POSIX shell and gh ----

  handle('github:ssh-connect', async (lease, profile) => {
    if (!sshExec) throw new Error('GitHub over SSH is unavailable.');
    return sshExec.connect(lease, profile, ghProbe);
  });
  handle('github:ssh-release', lease => sshExec?.release(lease));

  return {
    stopAll() {
      for (const operation of operations.values()) operation.cancel();
      operations.clear();
      repos.clear();
      inflight.clear();
      inbox.clear();
    },
    stats: () => ({ repos: repos.size, operations: operations.size, inflight: inflight.size }),
  };
};

Object.assign(module.exports, {
  parseGithubUrl, parseRemoteConfig, chooseRemote, isGithubHost, ghError, itemNumber, runId, title, bodyText, labels, checksSummary,
  pullRequest, issue, workflowRun, pullDetail, issueDetail, runDetail, TailBuffer, cleanLog, installPaths, ghEnvironment,
  pullFilters, issueFilters, mergeMethods, patchLines, commentableLines, pullFile, reviewThread, threadId, fileLimit, patchLimit, notification,
});
