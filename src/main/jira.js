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
const detailFields = 'key,issuetype,summary,status,assignee,reporter,priority,created,updated,labels,project,parent,description,comment,attachment';
const boardLimit = 200;
const boardItemLimit = 500;
const attachmentLimit = 100;
const treeNodes = 5000;
// Attachment previews: the Browser block's partition carries the Atlassian sign-in (acli's token is not
// reachable). Thumbnails and full images only, bounded, image types checked by their first bytes.
const previewTimeout = 15000;
const previewLimits = { thumb: 512 * 1024, full: 15 * 1024 * 1024 };
const previewParallel = 4;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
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

// http(s) addresses only, for links and cards in rich text.
function webAddress(value) {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.href : '';
  } catch {
    return '';
  }
}

const panelKinds = new Set(['info', 'note', 'warning', 'success', 'error', 'tip']);
const statusColors = new Set(['neutral', 'purple', 'blue', 'red', 'yellow', 'green']);
const markKinds = new Set(['strong', 'em', 'strike', 'underline', 'code', 'subsup']);

// Atlassian Document Format → a small tree of known node kinds the block draws with text nodes only.
// Unknown nodes keep their children; links and cards keep http(s) addresses only; media keep a file name
// (matched to the work item's attachments by the block). Depth, node count and text are bounded.
function adfTree(root, textBudget = textLimit) {
  let nodes = 0;
  let size = 0;
  const kids = (item, depth) => {
    const list = [];
    for (const child of Array.isArray(item?.content) ? item.content : []) {
      const value = walk(child, depth + 1);
      if (Array.isArray(value)) list.push(...value);
      else if (value) list.push(value);
    }
    return list;
  };
  function words(value, limit) {
    if (typeof value !== 'string' || size >= textBudget) return '';
    const part = value.slice(0, Math.min(limit, textBudget - size));
    size += part.length;
    return part;
  }
  function walk(item, depth) {
    if (!item || typeof item !== 'object' || depth > 40 || nodes >= treeNodes || size >= textBudget) return null;
    nodes++;
    const attrs = item.attrs && typeof item.attrs === 'object' ? item.attrs : {};
    switch (item.type) {
      case 'doc': return kids(item, depth);
      case 'text': {
        const value = words(item.text, textBudget);
        if (!value) return null;
        const node = { type: 'text', text: value };
        const marks = [];
        for (const mark of Array.isArray(item.marks) ? item.marks : []) {
          if (mark?.type === 'link') {
            const href = webAddress(mark.attrs?.href);
            if (href) node.href = href;
          } else if (markKinds.has(mark?.type) && !marks.includes(mark.type)) marks.push(mark.type === 'subsup' ? (mark.attrs?.type === 'sup' ? 'sup' : 'sub') : mark.type);
        }
        if (marks.length) node.marks = marks;
        return node;
      }
      case 'hardBreak': return { type: 'br' };
      case 'rule': return { type: 'rule' };
      case 'mention': return { type: 'mention', text: words(text(attrs.text, 200).replace(/^@/, ''), 200) || 'someone' };
      case 'emoji': return { type: 'text', text: words(text(attrs.text, 20) || text(attrs.shortName, 60), 60) };
      case 'date': {
        const when = Number(attrs.timestamp);
        return Number.isFinite(when) ? { type: 'date', value: when } : null;
      }
      case 'status': return { type: 'status', text: words(text(attrs.text, 100), 100), color: statusColors.has(attrs.color) ? attrs.color : 'neutral' };
      case 'inlineCard': case 'blockCard': case 'embedCard': {
        const url = webAddress(attrs.url);
        return url ? { type: item.type === 'inlineCard' ? 'card' : 'blockCard', url: words(url, 2000) } : null;
      }
      case 'paragraph': return { type: 'paragraph', content: kids(item, depth) };
      case 'heading': return { type: 'heading', level: Math.min(6, Math.max(1, Number(attrs.level) || 1)), content: kids(item, depth) };
      case 'bulletList': return { type: 'bulletList', content: kids(item, depth) };
      case 'orderedList': return { type: 'orderedList', order: Number.isSafeInteger(attrs.order) && attrs.order > 0 ? attrs.order : 1, content: kids(item, depth) };
      case 'listItem': return { type: 'listItem', content: kids(item, depth) };
      case 'taskList': case 'decisionList': return { type: 'taskList', content: kids(item, depth) };
      case 'taskItem': return { type: 'taskItem', done: attrs.state === 'DONE', content: kids(item, depth) };
      case 'decisionItem': return { type: 'taskItem', decision: true, content: kids(item, depth) };
      case 'blockquote': return { type: 'blockquote', content: kids(item, depth) };
      case 'codeBlock': return { type: 'codeBlock', language: text(attrs.language, 40).replace(/[^\w+#.-]/g, ''), content: kids(item, depth).filter(child => child.type === 'text').map(child => ({ type: 'text', text: child.text })) };
      case 'panel': return { type: 'panel', kind: panelKinds.has(attrs.panelType) ? attrs.panelType : 'info', content: kids(item, depth) };
      case 'expand': case 'nestedExpand': return { type: 'expand', title: words(text(attrs.title, 200), 200), content: kids(item, depth) };
      case 'table': return { type: 'table', content: kids(item, depth).filter(child => child.type === 'tableRow') };
      case 'tableRow': return { type: 'tableRow', content: kids(item, depth).filter(child => child.type === 'tableCell') };
      case 'tableCell': case 'tableHeader': return { type: 'tableCell', header: item.type === 'tableHeader', content: kids(item, depth) };
      case 'mediaSingle': case 'mediaGroup': return { type: 'mediaGroup', content: kids(item, depth).filter(child => child.type === 'media') };
      case 'media': case 'mediaInline': {
        const width = Number(attrs.width);
        const height = Number(attrs.height);
        return { type: 'media', name: words(text(attrs.alt, 255), 255), ...(width > 0 && height > 0 && width < 1e5 && height < 1e5 ? { width, height } : {}) };
      }
      default: return kids(item, depth);
    }
  }
  const result = walk(root, 0);
  return Array.isArray(result) ? result : result ? [result] : [];
}

// A work item's attachment: id, name, type, size, date and author. Previews are offered for raster images.
function attachment(raw) {
  const id = typeof raw?.id === 'string' && /^\d{1,20}$/.test(raw.id) ? raw.id : typeof raw?.id === 'number' && Number.isSafeInteger(raw.id) ? String(raw.id) : null;
  if (!id) return null;
  const mime = text(raw.mimeType, 100).toLowerCase();
  const size = Number(raw.size);
  return {
    id, name: text(raw.filename, 255) || 'attachment', mime, size: Number.isSafeInteger(size) && size >= 0 ? size : null,
    created: time(raw.created), author: name(raw.author), image: imageTypes.has(mime),
  };
}

// Boards from `board search`: the location reads "Project name (KEY)".
function board(raw) {
  const id = Number(raw?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const location = text(raw.location, 300);
  const key = projectKey(/\(([A-Z][A-Z0-9_]{0,49})\)\s*$/.exec(location)?.[1]);
  return {
    id: String(id), name: text(raw.name, 200) || 'Board ' + id, type: ['scrum', 'kanban', 'simple'].includes(raw.type) ? raw.type : 'kanban',
    project: key || '', projectName: key ? location.replace(/\s*\([A-Z][A-Z0-9_]{0,49}\)\s*$/, '') : location,
  };
}

function sprint(raw) {
  const id = Number(raw?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return {
    id: String(id), name: text(raw.name, 200) || 'Sprint ' + id, state: ['active', 'future', 'closed'].includes(raw.state) ? raw.state : 'future',
    start: time(raw.startDate), end: time(raw.endDate), goal: text(raw.goal, 2000),
  };
}

// acli prints one JSON value, or one per page with --paginate. Reads every top-level value in order.
function jsonValues(stdout) {
  const source = String(stdout).replace(/^﻿/, '').trim();
  if (!source) return [];
  try { return [JSON.parse(source)]; } catch {}
  const values = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '\\') i++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') { if (!depth++) start = i; }
    else if (char === '}' || char === ']') {
      if (!--depth && start >= 0) {
        try { values.push(JSON.parse(source.slice(start, i + 1))); } catch { throw new Error('The Atlassian CLI returned an unexpected answer.'); }
        start = -1;
      }
    }
  }
  if (!values.length) throw new Error('The Atlassian CLI returned an unexpected answer.');
  return values;
}

// Work items from search, sprint and page outputs: arrays, or objects holding `issues`.
function issueList(values) {
  const list = [];
  for (const value of values) {
    if (Array.isArray(value)) list.push(...value);
    else if (Array.isArray(value?.issues)) list.push(...value.issues);
  }
  return list;
}

// The kind of icon a work type gets, and a sortable priority rank (1 highest, 5 lowest, 0 unknown).
function typeKind(type) {
  if (type?.subtask === true) return 'subtask';
  const value = text(type?.name, 60).toLowerCase();
  if (/bug|defect|incident/.test(value)) return 'bug';
  if (/epic/.test(value) || type?.hierarchyLevel === 1) return 'epic';
  if (/story/.test(value)) return 'story';
  if (/sub-?task/.test(value)) return 'subtask';
  return 'task';
}

function priorityRank(value) {
  const label = text(value?.name, 40).toLowerCase();
  if (/blocker|highest|critical|urgent/.test(label)) return 1;
  if (/high|major/.test(label)) return 2;
  if (/medium|normal/.test(label)) return 3;
  if (/lowest|trivial/.test(label)) return 5;
  if (/low|minor/.test(label)) return 4;
  return 0;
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
    subtask: fields.issuetype?.subtask === true, kind: typeKind(fields.issuetype), status: state.name, category: state.category,
    priority: text(fields.priority?.name, 40), rank: priorityRank(fields.priority),
    assignee: name(fields.assignee), assigneeId: text(fields.assignee?.accountId, 128), reporter: name(fields.reporter), labels: labels(fields.labels),
    url: site ? 'https://' + site + '/browse/' + key : '',
  };
}

function comment(raw) {
  const id = typeof raw?.id === 'string' && /^\d{1,20}$/.test(raw.id) ? raw.id : null;
  if (!id) return null;
  return {
    id, author: name(raw.author) || text(raw.author, 100), created: time(raw.created), updated: time(raw.updated),
    body: adfText(raw.body, textLimit), tree: adfTree(raw.body, 16 * 1024),
  };
}

function workItemDetail(raw, site) {
  const row = workItem(raw, site);
  if (!row) return null;
  const fields = raw.fields || {};
  const comments = (Array.isArray(fields.comment?.comments) ? fields.comment.comments : []).map(comment).filter(Boolean);
  const total = Number.isSafeInteger(fields.comment?.total) ? fields.comment.total : comments.length;
  return {
    ...row, project: projectKey(fields.project?.key) || row.project, projectName: text(fields.project?.name, 200), parent: issueKey(fields.parent?.key) || '',
    parentSummary: text(fields.parent?.fields?.summary, 300),
    created: time(fields.created), updated: time(fields.updated), description: adfText(fields.description, textLimit),
    descriptionTree: adfTree(fields.description), comments: comments.slice(-commentLimit), commentTotal: Math.max(total, comments.length),
    attachments: (Array.isArray(fields.attachment) ? fields.attachment : []).map(attachment).filter(Boolean)
      .sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, attachmentLimit),
  };
}

function project(raw) {
  const key = projectKey(raw?.key);
  if (!key || raw.archived === true) return null;
  const kind = text(raw.projectTypeKey, 40);
  return { key, name: text(raw.name, 200) || key, type: ['software', 'business', 'service_desk', 'product_discovery'].includes(kind) ? kind : '' };
}

// The first bytes of a PNG, JPEG, GIF or WebP image, or null.
function imageType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

// Hosts a preview request may reach: the signed-in site and Atlassian's own (media and sign-in) hosts.
function previewHost(host, site) {
  const value = String(host || '').toLowerCase();
  return value === site || /\.(?:atlassian\.net|atlassian\.com|atl-paas\.net|atlassian-us-gov-mod\.com)$/.test(value);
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
// Errors the preview reader raises itself pass through as they are; anything else becomes OFFLINE.
const fail = message => Object.assign(new Error(message), { preview: true });

module.exports = function registerJira({ handle, confirm, previewSession, tools = {} }) {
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
  // Boards from the latest board search, sprints per board, and attachments per work item detail.
  const boards = new Map();
  const sprints = new Map();
  const attachments = new Map();
  const previews = new Set();
  const waiting = [];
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
      // acli prints some reasons on standard output ("✗ The board does not support sprints") and only a
      // generic line on standard error; keep both.
      if (error && typeof error.stdout === 'string' && /^[✗×]/m.test(error.stdout)) {
        error.stderr = error.stdout.trim().slice(-2000) + '\n' + (error.stderr || '');
      }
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
    attachments.delete(value);
    attachments.set(value, new Map(detail.attachments.map(entry => [entry.id, entry])));
    if (attachments.size > commentLimit) attachments.delete(attachments.keys().next().value);
    return detail;
  });

  handle('jira:boards', async () => {
    await signedIn(false);
    const args = ['jira', 'board', 'search', '--limit=' + boardLimit, '--json'];
    const values = jsonValues((await shared(args.join('\0'), () => acli(args))).stdout);
    const rows = [];
    for (const value of values) for (const raw of Array.isArray(value?.values) ? value.values : Array.isArray(value) ? value : []) {
      const row = board(raw);
      if (row && !rows.some(entry => entry.id === row.id)) rows.push(row);
    }
    boards.clear();
    for (const row of rows.slice(0, boardLimit)) boards.set(row.id, row);
    return rows.slice(0, boardLimit);
  });

  // Active and future sprints of a board, or null for a board without sprints.
  handle('jira:sprints', async id => {
    const entry = typeof id === 'string' && boards.get(id);
    if (!entry) throw new Error('Choose a board from the list.');
    const args = ['jira', 'board', 'list-sprints', '--id=' + entry.id, '--state=active,future', '--limit=50', '--json'];
    let values;
    try {
      values = jsonValues((await shared(args.join('\0'), () => acli(args))).stdout);
    } catch (error) {
      if (/does not support sprints/i.test(error.message)) {
        sprints.set(entry.id, null);
        return null;
      }
      throw error;
    }
    const list = [];
    for (const value of values) for (const raw of Array.isArray(value?.sprints) ? value.sprints : Array.isArray(value?.values) ? value.values : []) {
      const row = sprint(raw);
      if (row && row.state !== 'closed' && !list.some(item => item.id === row.id)) list.push(row);
    }
    list.sort((a, b) => (a.state === b.state ? (a.start || Infinity) - (b.start || Infinity) : a.state === 'active' ? -1 : 1));
    sprints.set(entry.id, new Set(list.map(row => row.id)));
    return list.slice(0, 50);
  });

  // A board's work items: a sprint's for boards with sprints, otherwise the board project's open items and
  // those resolved in the last two weeks. `mine` keeps the ones assigned to the signed-in account.
  handle('jira:board-items', async request => {
    const entry = typeof request?.board === 'string' && boards.get(request.board);
    if (!entry) throw new Error('Choose a board from the list.');
    const mine = request.mine === true;
    const where = await site();
    let args;
    if (request.sprint != null) {
      if (typeof request.sprint !== 'string' || !sprints.get(entry.id)?.has(request.sprint)) throw new Error('Choose a sprint of the board.');
      args = ['jira', 'sprint', 'list-workitems', '--board=' + entry.id, '--sprint=' + request.sprint, '--fields=' + searchFields,
        '--limit=' + boardItemLimit, '--paginate', ...(mine ? ['--jql=assignee = currentUser()'] : []), '--json'];
    } else {
      if (!entry.project) throw new Error('NOTFOUND: The project of ' + entry.name + ' could not be read.');
      const jql = 'project = "' + entry.project + '" AND (statusCategory != Done OR resolved >= -14d)' + (mine ? ' AND assignee = currentUser()' : '') + ' ORDER BY updated DESC';
      args = ['jira', 'workitem', 'search', '--jql=' + jql, '--fields=' + searchFields, '--limit=' + boardItemLimit, '--paginate', '--json'];
    }
    const rows = [];
    for (const raw of issueList(jsonValues((await shared(args.join('\0'), () => acli(args))).stdout))) {
      const row = workItem(raw, where);
      if (row && !rows.some(item => item.key === row.key)) rows.push(row);
      if (rows.length >= boardItemLimit) break;
    }
    for (const row of rows) remember(row);
    return { items: rows, more: rows.length >= boardItemLimit };
  });

  // One request at a time per slot; at most `previewParallel` run at once.
  async function slot(action) {
    if (previews.size >= previewParallel) await new Promise(resolve => waiting.push(resolve));
    const token = {};
    previews.add(token);
    try {
      return await action();
    } finally {
      previews.delete(token);
      waiting.shift()?.();
    }
  }

  async function readBody(response, limit) {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) throw fail('The image is too large to preview.');
    const reader = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        reader.cancel().catch(() => {});
        throw fail('The image is too large to preview.');
      }
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts);
  }

  // An image attachment of a listed work item, as a data address, read with the Browser block's sign-in.
  handle('jira:attachment-preview', async (key, id, size) => {
    const value = issueKey(key);
    const entry = value && typeof id === 'string' && attachments.get(value)?.get(id);
    if (!entry) throw refuse();
    if (!entry.image) throw fail('Only images can be previewed.');
    if (size !== 'thumb' && size !== 'full') throw fail('Choose a preview size.');
    if (!previewSession) throw fail('NOSESSION: Previews are not available.');
    const where = (await signedIn(false)).site;
    const limit = previewLimits[size];
    return slot(async () => {
      const session = previewSession();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), previewTimeout);
      try {
        let address = 'https://' + where + '/rest/api/3/attachment/' + (size === 'thumb' ? 'thumbnail' : 'content') + '/' + entry.id;
        for (let hop = 0; hop < 6; hop++) {
          const url = new URL(address);
          if (url.protocol !== 'https:' || !previewHost(url.hostname, where)) throw fail('The preview was refused: it pointed away from Atlassian.');
          if (url.hostname === 'id.atlassian.com' || /\/login\b/i.test(url.pathname)) throw fail('NOSESSION: Sign in to Atlassian in a Browser block to preview images.');
          const response = await session.fetch(url.href, { redirect: 'manual', credentials: 'include', signal: controller.signal });
          if (response.status >= 300 && response.status < 400) {
            const next = response.headers.get('location');
            response.body?.cancel?.().catch(() => {});
            if (!next) throw fail('The preview could not be read.');
            address = new URL(next, url).href;
            continue;
          }
          // Signed out, Jira answers 401, 403, or 406 when it cannot send its JSON error as an image.
          if (response.status === 401 || response.status === 403 || response.status === 406) {
            response.body?.cancel?.().catch(() => {});
            throw fail('NOSESSION: Sign in to Atlassian in a Browser block to preview images.');
          }
          if (response.status === 404) throw fail('NOTFOUND: The attachment was not found.');
          if (!response.ok) throw fail('The preview could not be read (HTTP ' + response.status + ').');
          const declaredType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (/text\/html/.test(declaredType)) throw fail('NOSESSION: Sign in to Atlassian in a Browser block to preview images.');
          const bytes = await readBody(response, limit);
          const kind = imageType(bytes);
          if (!kind) throw fail('The attachment is not an image that can be previewed.');
          return { url: 'data:' + kind + ';base64,' + bytes.toString('base64'), bytes: bytes.length };
        }
        throw fail('The preview could not be read: too many redirects.');
      } catch (error) {
        if (controller.signal.aborted) throw fail('OFFLINE: The preview did not load in time.');
        if (error.preview) throw error;
        throw new Error('OFFLINE: ' + redactText(util.errorText(error, 'The preview could not be read.')));
      } finally {
        clearTimeout(timer);
      }
    });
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
      boards.clear();
      sprints.clear();
      attachments.clear();
      account = null;
    },
    stats: () => ({ known: known.size, inflight: inflight.size, statuses: statuses.size }),
  };
};

Object.assign(module.exports, {
  issueKey, projectKey, siteName, jqlText, summaryText, bodyText, choiceName, viewJql, adfText, adfTree, workItem, workItemDetail, project, workTypes,
  attachment, board, sprint, jsonValues, issueList, typeKind, priorityRank, imageType, previewHost, webAddress,
  parseAuthStatus, createdKey, jiraError, installPaths, acliEnvironment, redactText, searchFields, detailFields, bodyLimit, presets,
});
