'use strict';

// Jira block presentation shared by the list, the board and the work item view: work type and priority
// icons, initials avatars, status lozenges, project tiles, Jira rich text (drawn from the sanitised tree
// src/main/jira.js builds, with text nodes only), attachment cards, previews and the image viewer.
const jiraPriorityNames = { 1: 'Highest', 2: 'High', 3: 'Medium', 4: 'Low', 5: 'Lowest' };
const jiraKinds = { bug: 'workBug', story: 'workStory', epic: 'workEpic', task: 'workTask', subtask: 'workSubtask' };
const jiraCategoryNames = { new: 'To do', indeterminate: 'In progress', done: 'Done' };

// A stable hue (0–7) for a name, so a person or project keeps its color everywhere.
function jiraHue(value) {
  let hash = 0;
  for (const char of String(value || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return String(hash % 8);
}

function jiraInitials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return ((words[0][0] || '') + (words.length > 1 ? words[words.length - 1][0] : words[0][1] || '')).toUpperCase();
}

function jiraTypeIcon(kind, type) {
  const node = uiElement('span', 'jira-type');
  node.dataset.kind = jiraKinds[kind] ? kind : 'task';
  node.append(icon(jiraKinds[kind] || 'workTask'));
  node.title = type || 'Task';
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', node.title);
  return node;
}

function jiraPriorityIcon(rank, name) {
  const node = uiElement('span', 'jira-priority');
  const value = rank >= 1 && rank <= 5 ? rank : 3;
  node.dataset.rank = value;
  node.append(icon('priority' + value));
  node.title = (name || jiraPriorityNames[value]) + ' priority';
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', node.title);
  if (!rank && !name) node.hidden = true;
  return node;
}

function jiraAvatar(name, size) {
  const node = uiElement('span', 'jira-avatar');
  if (size) node.dataset.size = size;
  if (name) {
    node.dataset.hue = jiraHue(name);
    node.textContent = jiraInitials(name);
    node.title = name;
  } else {
    node.dataset.empty = 'true';
    node.append(icon('person'));
    node.title = 'Unassigned';
  }
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', node.title);
  return node;
}

function jiraLozenge(status, category, tag = 'span') {
  const node = uiElement(tag, 'jira-lozenge');
  node.dataset.category = jiraCategoryNames[category] ? category : 'new';
  node.append(uiElement('span', 'jira-lozenge-text', status || jiraCategoryNames[category] || 'To do'));
  return node;
}

function jiraProjectTile(key, name) {
  const node = uiElement('span', 'jira-tile', String(key || '?').slice(0, 2));
  node.dataset.hue = jiraHue(key);
  node.setAttribute('aria-hidden', 'true');
  if (name) node.title = name;
  return node;
}

function jiraSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function jiraDate(time, withTime) {
  if (!Number.isFinite(time)) return '';
  const options = { day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) };
  return new Date(time).toLocaleString(undefined, options);
}

function jiraWhen(time) {
  const node = uiElement('time', 'jira-when', githubAge(time));
  if (Number.isFinite(time)) {
    node.dateTime = new Date(time).toISOString();
    node.title = jiraDate(time, true);
  }
  return node;
}

// A link that opens in the system browser; never a navigation of the app window.
function jiraLink(text, url, className = 'jira-link') {
  const node = uiElement('a', className, text);
  node.tabIndex = 0;
  node.setAttribute('role', 'link');
  node.title = url;
  const go = event => {
    event.preventDefault();
    window.jov.openLink(url).catch(report);
  };
  node.addEventListener('click', go);
  node.addEventListener('keydown', event => { if (event.key === 'Enter') go(event); });
  return node;
}

function jiraFileLabel(name) {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name || '')?.[1];
  return extension ? extension.toUpperCase() : 'FILE';
}

// ---- Previews ----

// Thumbnails and full images of a block's attachments, read through main on demand: thumbnails when their
// card scrolls into view, full images when the viewer opens. Bounded caches; `onSession(false)` reports a
// missing Atlassian sign-in once, so the block can offer one.
function jiraPreviews({ root, onSession }) {
  const thumbs = new Map();
  const fulls = new Map();
  const pending = new WeakMap();
  let session = 'unknown';
  let observer;

  function remember(cache, key, value, limit) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) cache.delete(cache.keys().next().value);
  }

  function read(cache, limit, item, entry, size) {
    const key = item + ':' + entry.id;
    if (cache.has(key)) {
      const value = cache.get(key);
      remember(cache, key, value, limit);
      return value;
    }
    const promise = window.jov.jiraAttachmentPreview(item, entry.id, size).then(result => result.url, error => {
      cache.delete(key);
      const problem = jiraProblem(error);
      if (problem.code === 'NOSESSION' && session !== 'none') {
        session = 'none';
        onSession(false);
      }
      throw error;
    });
    remember(cache, key, promise, limit);
    promise.then(() => {
      if (session !== 'ok') {
        session = 'ok';
        onSession(true);
      }
    }, () => {});
    return promise;
  }

  function fill(image) {
    const job = pending.get(image);
    if (!job) return;
    pending.delete(image);
    const frame = image.closest('.jira-thumb');
    frame?.setAttribute('data-state', 'loading');
    read(thumbs, 60, job.item, job.entry, 'thumb').then(url => {
      if (!image.isConnected) return;
      image.src = url;
      frame?.setAttribute('data-state', 'ready');
    }, () => frame?.setAttribute('data-state', 'failed'));
  }

  return {
    get session() { return session; },
    // Reads the thumbnail once `image` scrolls into view; without the sign-in it stays an icon.
    observe(image, item, entry) {
      if (session === 'none') return;
      pending.set(image, { item, entry });
      observer ||= new IntersectionObserver(entries => {
        for (const change of entries) {
          if (!change.isIntersecting) continue;
          observer.unobserve(change.target);
          fill(change.target);
        }
      }, { root, rootMargin: '200px' });
      observer.observe(image);
    },
    full: (item, entry) => read(fulls, 3, item, entry, 'full'),
    retry() {
      session = 'unknown';
      thumbs.clear();
    },
    disconnect() {
      observer?.disconnect();
      observer = undefined;
    },
  };
}

// ---- Rich text ----

// `context`: { item, attachments, previews, open(entry), view(entry) }.
function jiraRich(tree, context, empty) {
  const root = uiElement('div', 'jira-rich');
  const nodes = Array.isArray(tree) ? tree : [];
  if (!nodes.length) {
    if (empty) root.append(uiElement('p', 'jira-empty', empty));
    return root;
  }
  for (const node of nodes) appendJiraNode(root, node, context);
  return root;
}

function jiraText(node) {
  let element = document.createTextNode(node.text || '');
  const tags = { strong: 'strong', em: 'em', strike: 's', underline: 'u', code: 'code', sub: 'sub', sup: 'sup' };
  for (const mark of node.marks || []) {
    const wrap = document.createElement(tags[mark] || 'span');
    wrap.append(element);
    element = wrap;
  }
  if (node.href) {
    const link = jiraLink('', node.href);
    link.append(element);
    element = link;
  }
  return element;
}

function appendJiraNode(parent, node, context) {
  if (!node || typeof node !== 'object') return;
  const children = (target, list = node.content) => { for (const child of list || []) appendJiraNode(target, child, context); return target; };
  switch (node.type) {
    case 'text': parent.append(jiraText(node)); return;
    case 'br': parent.append(document.createElement('br')); return;
    case 'rule': parent.append(document.createElement('hr')); return;
    case 'mention': parent.append(uiElement('span', 'jira-mention', '@' + node.text)); return;
    case 'date': parent.append(uiElement('span', 'jira-date-chip', jiraDate(node.value))); return;
    case 'status': {
      const chip = uiElement('span', 'jira-status-chip', node.text);
      chip.dataset.color = node.color;
      parent.append(chip);
      return;
    }
    case 'card': case 'blockCard': {
      let label = node.url;
      try {
        const url = new URL(node.url);
        label = url.hostname + (url.pathname.length > 1 ? url.pathname : '');
      } catch {}
      const link = jiraLink(label.length > 80 ? label.slice(0, 77) + '…' : label, node.url, 'jira-link jira-linkcard');
      link.prepend(icon('link'));
      if (node.type === 'blockCard') {
        const block = uiElement('p');
        block.append(link);
        parent.append(block);
      } else parent.append(link);
      return;
    }
    case 'paragraph': parent.append(children(document.createElement('p'))); return;
    case 'heading': {
      const heading = uiElement('div', 'jira-heading');
      heading.dataset.level = node.level;
      heading.setAttribute('role', 'heading');
      heading.setAttribute('aria-level', String(Math.min(6, node.level + 3)));
      parent.append(children(heading));
      return;
    }
    case 'bulletList': parent.append(children(document.createElement('ul'))); return;
    case 'orderedList': {
      const list = document.createElement('ol');
      if (node.order > 1) list.start = node.order;
      parent.append(children(list));
      return;
    }
    case 'listItem': parent.append(children(document.createElement('li'))); return;
    case 'taskList': parent.append(children(uiElement('ul', 'jira-tasks'))); return;
    case 'taskItem': {
      const item = uiElement('li', 'jira-task');
      const mark = uiElement('span', 'jira-task-mark');
      mark.dataset.done = String(Boolean(node.done));
      mark.dataset.decision = String(Boolean(node.decision));
      if (node.done) mark.append(icon('check'));
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', node.decision ? 'Decision' : node.done ? 'Done' : 'To do');
      item.append(mark, children(uiElement('span', 'jira-task-text')));
      parent.append(item);
      return;
    }
    case 'blockquote': parent.append(children(document.createElement('blockquote'))); return;
    case 'codeBlock': {
      const pre = uiElement('pre', 'jira-code');
      if (node.language) pre.dataset.language = node.language;
      const code = document.createElement('code');
      code.textContent = (node.content || []).map(child => child.text || '').join('');
      pre.append(code);
      parent.append(pre);
      return;
    }
    case 'panel': {
      const panel = uiElement('div', 'jira-panel');
      panel.dataset.kind = node.kind;
      const symbol = { warning: 'warning', error: 'warning', success: 'check', note: 'edit', tip: 'star' }[node.kind] || 'bell';
      panel.append(icon(symbol), children(uiElement('div', 'jira-panel-body')));
      parent.append(panel);
      return;
    }
    case 'expand': {
      const details = uiElement('details', 'jira-expand');
      details.append(uiElement('summary', '', node.title || 'Details'), children(uiElement('div')));
      parent.append(details);
      return;
    }
    case 'table': {
      const scroll = uiElement('div', 'jira-table');
      const table = document.createElement('table');
      const body = document.createElement('tbody');
      for (const row of node.content || []) {
        const line = document.createElement('tr');
        for (const cell of row.content || []) line.append(children(document.createElement(cell.header ? 'th' : 'td'), cell.content));
        body.append(line);
      }
      table.append(body);
      scroll.append(table);
      parent.append(scroll);
      return;
    }
    case 'mediaGroup': parent.append(children(uiElement('div', 'jira-media-group'))); return;
    case 'media': {
      const entry = context?.attachments?.find(file => file.name === node.name);
      if (entry?.image && context.previews) {
        const card = jiraThumbButton(entry, context, 'jira-media');
        if (node.width && node.height) card.style.aspectRatio = node.width + ' / ' + node.height;
        if (node.width) card.style.maxWidth = Math.min(node.width, 640) + 'px';
        parent.append(card);
      } else if (entry || node.name) {
        // Files without a name in the text (Jira leaves some out) are listed under Attachments only.
        const chip = button('', () => entry && context.open(entry), entry ? 'Open ' + entry.name : 'Attachment');
        chip.className = 'jira-file-chip';
        chip.append(icon('paperclip'), uiElement('span', '', node.name || entry?.name || 'Attachment'));
        chip.disabled = !entry;
        parent.append(chip);
      }
      return;
    }
    default: if (Array.isArray(node.content)) children(parent);
  }
}

// An image attachment: a thumbnail when the preview loads, its file icon until then. Opens the viewer.
function jiraThumbButton(entry, context, className) {
  const card = button('', () => context.view(entry), 'View ' + entry.name);
  card.className = className + ' jira-thumb';
  card.dataset.state = 'idle';
  const image = uiElement('img');
  image.alt = '';
  image.decoding = 'async';
  card.append(icon('image'), image);
  context.previews.observe(image, context.item, entry);
  return card;
}

// The Attachments section: one card per file, newest first.
function jiraAttachments(list, context) {
  const section = uiElement('section', 'jira-section jira-attachments');
  const head = uiElement('h4', 'jira-section-title');
  head.append(icon('paperclip'), uiElement('span', '', 'Attachments'), uiElement('span', 'jira-count', String(list.length)));
  section.append(head);
  if (context.notice) section.append(context.notice);
  const grid = uiElement('div', 'jira-attachment-grid');
  for (const entry of list) {
    const card = uiElement('div', 'jira-attachment');
    const media = entry.image && context.previews ? jiraThumbButton(entry, context, 'jira-attachment-media')
      : Object.assign(button('', () => context.open(entry), 'Open ' + entry.name + ' in the browser'), { className: 'jira-attachment-media jira-file' });
    if (!entry.image || !context.previews) media.append(icon('file'), uiElement('span', 'jira-file-type', jiraFileLabel(entry.name)));
    const name = button(entry.name, () => (entry.image && context.previews ? context.view(entry) : context.open(entry)), entry.name);
    name.className = 'jira-attachment-name';
    const meta = uiElement('span', 'jira-attachment-meta', [jiraSize(entry.size), githubAge(entry.created)].filter(Boolean).join(' · '));
    if (entry.author) meta.title = 'Added by ' + entry.author + (entry.created ? ', ' + jiraDate(entry.created, true) : '');
    card.append(media, name, meta);
    grid.append(card);
  }
  section.append(grid);
  return section;
}

// The image viewer over the block: one image at a time, Fit or Actual size, ←/→ between the work item's
// images, Esc to close. The full image is read on demand and kept in the previews' small cache.
function jiraLightbox(host, { item, images, index, previews, open, onClose }) {
  const overlay = uiElement('div', 'jira-lightbox');
  overlay.tabIndex = -1;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  const bar = uiElement('div', 'jira-lightbox-bar');
  const title = uiElement('span', 'jira-lightbox-title');
  const counter = uiElement('span', 'jira-lightbox-count');
  const stage = uiElement('div', 'jira-lightbox-stage');
  const image = uiElement('img');
  image.alt = '';
  const note = uiElement('p', 'jira-lightbox-note');
  stage.append(image, note);
  let fit = true;
  let token = 0;
  const previous = toolButton('left', 'Previous image (←)', () => show(index - 1));
  const next = toolButton('right', 'Next image (→)', () => show(index + 1));
  const size = toolButton('magnify', 'Actual size (Space)', () => toggleFit(), false);
  const browser = toolButton('external', 'Open in Browser', () => open(images[index]));
  const close = toolButton('close', 'Close (Esc)', () => done());
  bar.append(title, counter, previous, next, size, browser, close);
  overlay.append(bar, stage);
  const returnFocus = document.activeElement;
  host.append(overlay);

  function toggleFit() {
    fit = !fit;
    stage.dataset.fit = String(fit);
    size.setAttribute('aria-pressed', String(!fit));
  }

  function show(at) {
    index = (at + images.length) % images.length;
    const entry = images[index];
    const ticket = ++token;
    title.textContent = entry.name;
    title.title = entry.name + (entry.size != null ? ' · ' + jiraSize(entry.size) : '');
    overlay.setAttribute('aria-label', 'Image ' + entry.name);
    counter.textContent = images.length > 1 ? index + 1 + ' / ' + images.length : '';
    previous.hidden = next.hidden = images.length < 2;
    image.removeAttribute('src');
    image.hidden = true;
    note.hidden = false;
    note.textContent = 'Loading ' + entry.name + '…';
    previews.full(item, entry).then(url => {
      if (ticket !== token || !overlay.isConnected) return;
      image.src = url;
      image.hidden = false;
      note.hidden = true;
    }, error => {
      if (ticket !== token || !overlay.isConnected) return;
      note.textContent = jiraProblem(error).text;
    });
  }

  function done() {
    token++;
    overlay.remove();
    onClose?.();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }

  overlay.addEventListener('keydown', event => {
    if (event.key === 'Escape') done();
    else if (event.key === 'ArrowLeft' && images.length > 1) show(index - 1);
    else if (event.key === 'ArrowRight' && images.length > 1) show(index + 1);
    else if (event.key === ' ' && event.target === overlay) toggleFit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  stage.addEventListener('click', event => { if (event.target === stage) done(); });
  stage.dataset.fit = 'true';
  show(index);
  overlay.focus();
  return { close: done };
}
