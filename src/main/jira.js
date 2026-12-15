'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const util = require('./util');

// The Jira block talks to Jira Cloud through the Atlassian CLI (`acli`), which owns sign-in and tokens;
// JovTerm stores none. The site is the one acli is signed in to. Nothing runs until a block asks: reads
// happen when a block is shown, on Refresh and after the block's own changes. Mutations accept only work
// items from the latest listing or detail, and unassigning confirms in a native dialog worded here.
// acli's JSON is Jira's REST v3 shape (issues, projects, Atlassian Document Format for rich text); the
// parsers below tolerate missing fields. All acli-specific code stays in this file, so another backend
// (Atlassian plans a successor CLI) can replace it.
const readTimeout = 30000;
const writeTimeout = 60000;
const outputLimit = 8 * 1024 * 1024;
const statusAge = 60000;
const statusesAge = 5 * 60000;
const knownLimit = 4000;
const searchLimit = 100;
const statusSample = 200;
const jqlLimit = 2000;
const summaryLimit = 255;
// Bodies travel as one command-line argument; Windows allows 32,767 characters for the whole line.
const bodyLimit = 16000;
const textLimit = 64 * 1024;
const commentLimit = 100;
const searchFields = 'key,summary,status,assignee,issuetype,priority,reporter,labels';
const detailFields = 'key,issuetype,summary,status,assignee,reporter,priority,created,updated,labels,project,parent,description,comment';
// Preset views. `done` keeps finished work items; JQL views are used as written.
const presets = {
  assigned: 'assignee = currentUser()',
  reported: 'reporter = currentUser()',
  project: null,
  jql: null,
};
const categories = new Set(['new', 'indeterminate', 'done']);

// ---- Pure helpers (exported for tests) ----

const text = (value, limit = 1000) => (typeof value === 'string' ? value.slice(0, limit) : '');
const name = person => text(person?.displayName, 100);
const time = value => {
  const parsed = Date.parse(typeof value === 'string' ? value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2') : value);
  return Number.isFinite(parsed) ? parsed : null;
};

function issueKey(value) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(value) ? value : null;
}

function projectKey(value) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(value) ? value : null;
}

function siteName(value) {
  if (typeof value !== 'string') return null;
  const host = value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return host.length <= 253 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : null;
}

function jqlText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= jqlLimit && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : null;
}

function summaryText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= summaryLimit && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : null;
}

// Plain text for a comment or description. Line breaks are kept; NUL and other control characters are not.
function bodyText(value, required) {
  if (typeof value !== 'string' || value.length > bodyLimit) return null;
  const normal = value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  return required && !normal.trim() ? null : normal;
}

// A status or work type name from a listing: printable, bounded.
function choiceName(value, limit = 100) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= limit && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : null;
}

// The JQL a view reads. Project keys are validated, so quoting them is safe.
function viewJql({ view, project, jql, done } = {}) {
  if (typeof view !== 'string' || !Object.hasOwn(presets, view)) throw new Error('Choose a valid view.');
  if (view === 'jql') {
    const query = jqlText(jql);
    if (!query) throw new Error('Enter a JQL query of up to 2,000 characters.');
    return query;
  }
  let clause = presets[view];
  if (view === 'project') {
    const key = projectKey(project);
    if (!key) throw new Error('Choose a project.');
    clause = 'project = "' + key + '"';
  }
  return clause + (done === true ? '' : ' AND statusCategory != Done') + ' ORDER BY updated DESC';
}

// Atlassian Document Format → plain text with line breaks, list bullets and table cells separated by " | ".
function adfText(node, limit = textLimit, start = 0) {
  if (typeof node === 'string') return node.slice(0, limit);
  const out = [];
  let size = 0;
  const push = value => {
    if (size >= limit || !value) return;
    const part = value.slice(0, limit - size);
    out.push(part);
    size += part.length;
  };
  const block = () => { if (out.length && !out[out.length - 1].endsWith('\n')) push('\n'); };
  function walk(item, depth, list) {
    if (!item || typeof item !== 'object' || depth > 40 || size >= limit) return;
    const children = Array.isArray(item.content) ? item.content : [];
    const attrs = item.attrs && typeof item.attrs === 'object' ? item.attrs : {};
    switch (item.type) {
      case 'text': push(text(item.text, limit)); return;
      case 'hardBreak': push('\n'); return;
      case 'mention': push(text(attrs.text, 200) || '@someone'); return;
      case 'emoji': push(text(attrs.text, 20) || text(attrs.shortName, 60)); return;
      case 'date': { const when = Number(attrs.timestamp); push(Number.isFinite(when) ? new Date(when).toISOString().slice(0, 10) : ''); return; }
      case 'status': push('[' + text(attrs.text, 100) + ']'); return;
      case 'inlineCard': case 'blockCard': case 'embedCard': push(text(attrs.url, 2000)); if (item.type !== 'inlineCard') block(); return;
      case 'rule': block(); push('---\n'); return;
      case 'media': case 'mediaSingle': case 'mediaGroup': case 'mediaInline':
        if (item.type === 'media' || item.type === 'mediaInline') push('[attachment]');
        else { block(); for (const child of children) walk(child, depth + 1); block(); }
        return;
      case 'bulletList': case 'orderedList': {
        block();
        let number = Number.isSafeInteger(attrs.order) ? attrs.order : 1;
        for (const child of children) {
          push('  '.repeat(list || 0) + (item.type === 'orderedList' ? number++ + '. ' : '• '));
          walk(child, depth + 1, (list || 0) + 1);
          block();
        }
        return;
      }
      case 'listItem':
        children.forEach((child, index) => {
          if (index && child.type !== 'bulletList' && child.type !== 'orderedList') { block(); push('  '.repeat(list || 0)); }
          walk(child, depth + 1, list);
        });
        return;
      case 'tableRow':
        block();
        // Cells stay on one line, separated by " | ".
        push(children.map(cell => adfText(cell, Math.max(0, limit - size), depth + 1).replace(/\s+/g, ' ').trim()).join(' | '));
        push('\n');
        return;
      case 'tableCell': case 'tableHeader':
        for (const child of children) walk(child, depth + 1);
        return;
      case 'paragraph': case 'heading': case 'blockquote': case 'codeBlock': case 'panel': case 'expand': case 'nestedExpand': case 'decisionItem': case 'taskItem':
        if (!list) block();
        if (item.type === 'taskItem') push(attrs.state === 'DONE' ? '[x] ' : '[ ] ');
        if (item.type === 'expand' || item.type === 'nestedExpand') { push(text(attrs.title, 200)); block(); }
        for (const child of children) walk(child, depth + 1, item.type === 'paragraph' ? list : undefined);
        if (!list) block();
        return;
      default:
        for (const child of children) walk(child, depth + 1, list);
    }
  }
  walk(node, start);
  return out.join('').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
}

function status(value) {
  const category = text(value?.statusCategory?.key, 20);
  return { name: text(value?.name, 100), category: categories.has(category) ? category : 'new' };
}

function labels(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20).map(label => text(label, 100)).filter(Boolean);
}

// One search row → a plain object of safe values, or null.
function workItem(raw, site) {
  const key = issueKey(raw?.key);
  if (!key) return null;
  const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : {};
  const state = status(fields.status);
  return {
    key, project: key.slice(0, key.lastIndexOf('-')), summary: text(fields.summary, 500), type: text(fields.issuetype?.name, 60),
    subtask: fields.issuetype?.subtask === true, status: state.name, category: state.category, priority: text(fields.priority?.name, 40),
    assignee: name(fields.assignee), assigneeId: text(fields.assignee?.accountId, 128), reporter: name(fields.reporter), labels: labels(fields.labels),
    url: site ? 'https://' + site + '/browse/' + key : '',
  };
}

function comment(raw) {
  const id = typeof raw?.id === 'string' && /^\d{1,20}$/.test(raw.id) ? raw.id : null;
  if (!id) return null;
  return { id, author: name(raw.author) || text(raw.author, 100), created: time(raw.created), updated: time(raw.updated), body: adfText(raw.body, textLimit) };
}

function workItemDetail(raw, site) {
  const row = workItem(raw, site);
  if (!row) return null;
  const fields = raw.fields || {};
  const comments = (Array.isArray(fields.comment?.comments) ? fields.comment.comments : []).map(comment).filter(Boolean);
  const total = Number.isSafeInteger(fields.comment?.total) ? fields.comment.total : comments.length;
  return {
    ...row, project: projectKey(fields.project?.key) || row.project, projectName: text(fields.project?.name, 200), parent: issueKey(fields.parent?.key) || '',
    created: time(fields.created), updated: time(fields.updated), description: adfText(fields.description, textLimit),
    comments: comments.slice(-commentLimit), commentTotal: Math.max(total, comments.length),
  };
}

function project(raw) {
  const key = projectKey(raw?.key);
  if (!key || raw.archived === true) return null;
  return { key, name: text(raw.name, 200) || key };
}

// Work types a project offers for New Work Item: not sub-tasks, which need a parent.
function workTypes(raw) {
  return (Array.isArray(raw?.issueTypes) ? raw.issueTypes : []).filter(type => type?.subtask !== true)
    .map(type => choiceName(type?.name, 60)).filter(Boolean).slice(0, 50);
}

// `acli jira auth status` → { site, email, method }, or null when it does not say it is signed in.
function parseAuthStatus(output) {
  const value = String(output);
  if (!/authenticated/i.test(value) || /unauthorized|not authenticated/i.test(value)) return null;
  const field = label => new RegExp('^\\s*' + label + ':\\s*(.+)$', 'mi').exec(value)?.[1].trim() || '';
  const site = siteName(field('Site'));
  return site ? { site, email: text(field('Email'), 200), method: text(field('Authentication Type'), 40) } : null;
}

// Created work item keys appear in acli's output as JSON (`key`) or in its message.
function createdKey(output) {
  const value = String(output);
  try {
    const parsed = JSON.parse(value);
    const key = issueKey(parsed?.key) || issueKey(Array.isArray(parsed) ? parsed[0]?.key : undefined);
    if (key) return key;
  } catch {}
  return /\b([A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9})\b/.exec(value)?.[1] || null;
}

const redactText = value => String(value).replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]').replace(/\b(?:ATATT|ATCTT)[\w=-]{8,}/g, '[token]');

// acli failures → coded messages the block shows as states. Emails and tokens are masked.
function jiraError(error, fallback) {
  const raw = util.errorText(error, fallback || 'The Atlassian CLI could not complete the operation.').replace(/^[✗×x]\s*Error:\s*/i, '');
  const message = redactText(raw).replace(/\s*[✗×]\s*Error:\s*/g, ' ').trim();
  if (/^(NOACLI|NOAUTH|NOTFOUND|RATELIMIT|OFFLINE|BADJQL): /.test(message)) return new Error(message);
  if (/unauthori[sz]ed|acli jira auth login|not authenticated|not logged in|token (?:has )?expired|HTTP 401/i.test(message)) return new Error('NOAUTH: ' + message);
  if (/rate limit|too many requests|HTTP 429/i.test(message)) return new Error('RATELIMIT: ' + message);
  if (/does not exist or you do not have permission|project .* (?:not found|does not exist)|HTTP 404/i.test(message)) return new Error('NOTFOUND: ' + message);
  if (/failed to parse JQL|error in (?:the )?jql|jql query/i.test(message)) return new Error('BADJQL: ' + message);
  if (/dial tcp|no such host|could not resolve|i\/o timeout|connection (?:refused|reset)|network is unreachable|tls handshake timeout|ETIMEDOUT|ENOTFOUND/i.test(message)) return new Error('OFFLINE: ' + message);
  if (error?.killed && error?.signal) return new Error('OFFLINE: The Atlassian CLI did not answer in time.');
  return new Error(message);
}

function parseJson(stdout) {
  try { return JSON.parse(String(stdout).replace(/^﻿/, '')); } catch { throw new Error('The Atlassian CLI returned an unexpected answer.'); }
}

// Where acli is commonly put, for one installed after JovTerm started (PATH is read at start): the Store, winget
// and scoop on Windows; Homebrew and user folders elsewhere.
function installPaths(env, platform = process.platform) {
  const list = [];
  if (platform === 'win32') {
    const join = path.win32.join;
    if (env.LOCALAPPDATA) {
      list.push(join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'acli.exe'), join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'acli.exe'), join(env.LOCALAPPDATA, 'Programs', 'acli', 'acli.exe'));
    }
    if (env.USERPROFILE) list.push(join(env.USERPROFILE, 'scoop', 'shims', 'acli.exe'), join(env.USERPROFILE, 'bin', 'acli.exe'));
  } else {
    for (const directory of util.posixToolDirectories(env)) list.push(path.posix.join(directory, 'acli'));
  }
  return [...new Set(list)];
}

function acliEnvironment(env) {
  return { ...env, NO_COLOR: '1', CLICOLOR: '0', TERM: 'dumb', PAGER: '', ACLI_NO_UPDATE_NOTIFIER: '1' };
}

const refuse = () => new Error('Refresh the list, then choose the work item again.');

module.exports = function registerJira({ handle, confirm, tools = {} }) {
  const which = tools.which || util.which;
  const run = tools.run || util.run;
  const exists = tools.exists || (file => fs.stat(file).then(info => info.isFile(), () => false));
  const home = tools.home || os.homedir();
  const env = tools.env || process.env;
  const now = tools.now || Date.now;
  // Work items from the latest listings and details (key → { project, status, assigneeId }).
  const known = new Map();
  const projects = new Set();
  const statuses = new Map();
  const types = new Map();
  const inflight = new Map();
  let account = null;
  let accountAt = 0;
  let lookup;
  let queue = Promise.resolve();
  let confirming = false;

  async function locate(fresh) {
    if (fresh || !lookup) {
      lookup = (async () => {
        const found = await which('acli', fresh);
        if (found) return found;
        for (const file of installPaths(env)) if (await exists(file)) return file;
        return null;
      })();
    }
    const file = await lookup;
    if (!file) throw new Error('NOACLI: The Atlassian CLI (acli) was not found.');
    return file;
  }

  async function acli(args, options = {}) {
    const file = await locate();
    try {
      return await run(file, args, { cwd: home, env: acliEnvironment(env), timeout: options.timeout ?? readTimeout, maxBuffer: options.maxBuffer ?? outputLimit });
    } catch (error) {
      throw jiraError(error, options.fallback);
    }
  }

  // Identical reads in flight share one acli process.
  function shared(key, action) {
    if (!inflight.has(key)) inflight.set(key, action().finally(() => inflight.delete(key)));
    return inflight.get(key);
  }

  // One write at a time.
  function queued(action) {
    const result = queue.catch(() => {}).then(action);
    queue = result.catch(() => {});
    return result;
  }

  async function ask(kind, label) {
    if (confirming) return false;
    confirming = true;
    try {
      return await confirm(kind, label);
    } finally {
      confirming = false;
    }
  }

  function remember(row) {
    if (known.size >= knownLimit && !known.has(row.key)) known.delete(known.keys().next().value);
    known.set(row.key, { project: row.project, status: row.status, assigneeId: row.assigneeId });
    if (row.status) {
      const seen = statuses.get(row.project);
      if (seen && !seen.list.some(item => item.name === row.status)) seen.list.push({ name: row.status, category: row.category });
    }
  }

  async function signedIn(refresh) {
    await locate(refresh);
    if (!refresh && account && now() - accountAt < statusAge) return account;
    return shared('status', async () => {
      const [versionOutput, auth] = await Promise.all([
        acli(['--version'], { timeout: 10000 }).then(result => result.stdout, () => ''),
        acli(['jira', 'auth', 'status'], { timeout: 15000 }),
      ]);
      const parsed = parseAuthStatus(auth.stdout + '\n' + auth.stderr);
      if (!parsed) throw new Error('NOAUTH: The Atlassian CLI is not signed in to Jira.');
      account = { ...parsed, version: text(/version\s+(\S+)/i.exec(versionOutput)?.[1], 40) };
      accountAt = now();
      return account;
    });
  }

  const site = async () => (await signedIn(false)).site;

  handle('jira:status', async options => {
    const info = await signedIn(options?.refresh === true);
    return { site: info.site, email: info.email, version: info.version, url: 'https://' + info.site + '/' };
  });

  handle('jira:projects', async options => {
    await signedIn(false);
    const args = ['jira', 'project', 'list', options?.all === true ? '--paginate' : '--recent', '--json'];
    const value = parseJson((await shared(args.join('\0'), () => acli(args))).stdout);
    const rows = (Array.isArray(value) ? value : []).map(project).filter(Boolean).slice(0, 500);
    for (const row of rows) projects.add(row.key);
    return rows;
  });

  handle('jira:search', async request => {
    const jql = viewJql(request || {});
    const where = await site();
    const args = ['jira', 'workitem', 'search', '--jql=' + jql, '--fields=' + searchFields, '--limit=' + searchLimit, '--json'];
    const value = parseJson((await shared(args.join('\0'), () => acli(args))).stdout);
    const rows = (Array.isArray(value) ? value : []).map(raw => workItem(raw, where)).filter(Boolean);
    for (const row of rows) remember(row);
    return { items: rows, more: rows.length >= searchLimit };
  });

  handle('jira:item', async key => {
    const value = issueKey(key);
    if (!value) throw new Error('Choose a work item.');
    const where = await site();
    const args = ['jira', 'workitem', 'view', value, '--fields=' + detailFields, '--json'];
    const detail = workItemDetail(parseJson((await shared(args.join('\0'), () => acli(args))).stdout), where);
    if (!detail || detail.key !== value) throw new Error('NOTFOUND: Jira did not return ' + value + '.');
    remember(detail);
    return detail;
  });

  // Statuses used in a work item's project, for Transition: acli has no list of a work item's transitions,
  // so the block offers the statuses seen across the project and Jira refuses moves its workflow does not allow.
  handle('jira:statuses', async key => {
    const value = issueKey(key);
    const item = value && known.get(value);
    if (!item) throw refuse();
    const cached = statuses.get(item.project);
    if (cached && now() - cached.at < statusesAge) return cached.list.slice();
    const args = ['jira', 'workitem', 'search', '--jql=project = "' + item.project + '" ORDER BY updated DESC', '--fields=status', '--limit=' + statusSample, '--json'];
    const rows = parseJson((await shared(args.join('\0'), () => acli(args))).stdout);
    const list = [];
    for (const raw of Array.isArray(rows) ? rows : []) {
      const state = status(raw?.fields?.status);
      if (state.name && !list.some(entry => entry.name === state.name)) list.push(state);
    }
    const order = { new: 0, indeterminate: 1, done: 2 };
    list.sort((a, b) => order[a.category] - order[b.category] || a.name.localeCompare(b.name));
    statuses.set(item.project, { at: now(), list: list.slice(0, 50) });
    return list.slice(0, 50);
  });

  handle('jira:types', async key => {
    const value = projectKey(key);
    if (!value || !projects.has(value)) throw new Error('Choose a project from the list.');
    const cached = types.get(value);
    if (cached && now() - cached.at < statusesAge) return cached.list.slice();
    const args = ['jira', 'project', 'view', '--key=' + value, '--json'];
    const list = workTypes(parseJson((await shared(args.join('\0'), () => acli(args))).stdout));
    types.set(value, { at: now(), list });
    return list.slice();
  });

  handle('jira:transition', async (key, target) => {
    const value = issueKey(key);
    const state = choiceName(target);
    if (!value || !state) throw new Error('Choose a status.');
    const item = known.get(value);
    if (!item) throw refuse();
    if (item.status === state) return false;
    await queued(() => acli(['jira', 'workitem', 'transition', '--key=' + value, '--status=' + state, '--yes'], { timeout: writeTimeout }));
    item.status = state;
    return true;
  });

  handle('jira:assign', async (key, assignee) => {
    const value = issueKey(key);
    if (!value || !['@me', 'none'].includes(assignee)) throw new Error('Choose who to assign.');
    const item = known.get(value);
    if (!item) throw refuse();
    if (assignee === 'none' && !(await ask('jira-unassign', value))) return false;
    const args = ['jira', 'workitem', 'assign', '--key=' + value, ...(assignee === 'none' ? ['--remove-assignee'] : ['--assignee=@me']), '--yes'];
    await queued(() => acli(args, { timeout: writeTimeout }));
    return true;
  });

  handle('jira:comment', async (key, body) => {
    const value = issueKey(key);
    const message = bodyText(body, true);
    if (!value) throw new Error('Choose a work item.');
    if (message == null) throw new Error('Write a comment of up to 16,000 characters.');
    if (!known.has(value)) throw refuse();
    await queued(() => acli(['jira', 'workitem', 'comment', 'create', '--key=' + value, '--body=' + message], { timeout: writeTimeout }));
    return true;
  });

  handle('jira:create', async request => {
    const key = projectKey(request?.project);
    const summary = summaryText(request?.summary);
    const description = bodyText(request?.description ?? '', false);
    const type = choiceName(request?.type, 60);
    if (!key || !projects.has(key)) throw new Error('Choose a project from the list.');
    if (!type || !(types.get(key)?.list || []).includes(type)) throw new Error('Choose a work type of the project.');
    if (!summary) throw new Error('Enter a summary of up to 255 characters.');
    if (description == null) throw new Error('Write a description of up to 16,000 characters.');
    const args = ['jira', 'workitem', 'create', '--project=' + key, '--type=' + type, '--summary=' + summary,
      ...(description.trim() ? ['--description=' + description] : []), ...(request.assignToMe === true ? ['--assignee=@me'] : []), '--json'];
    const { stdout } = await queued(() => acli(args, { timeout: writeTimeout }));
    const created = createdKey(stdout);
    const where = account?.site;
    return { key: created, url: created && where ? 'https://' + where + '/browse/' + created : '' };
  });

  return {
    stopAll() {
      known.clear();
      statuses.clear();
      types.clear();
      inflight.clear();
      account = null;
    },
    stats: () => ({ known: known.size, inflight: inflight.size, statuses: statuses.size }),
  };
};

Object.assign(module.exports, {
  issueKey, projectKey, siteName, jqlText, summaryText, bodyText, choiceName, viewJql, adfText, workItem, workItemDetail, project, workTypes,
  parseAuthStatus, createdKey, jiraError, installPaths, acliEnvironment, redactText, searchFields, detailFields, bodyLimit, presets,
});
