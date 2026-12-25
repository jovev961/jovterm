'use strict';

// GitHub block: Files changed for one pull request. Shows each file's unified patch as GitHub sends it,
// review threads under the lines they belong to, and writes line comments, replies, resolutions and
// reviews through src/main/github.js, which accepts only files, lines, comments and threads it listed
// last. One file is drawn at a time, at most githubReviewChunk lines until Show More; text is DOM text.
const githubReviewChunk = 2000;
const githubReviewEvents = [['comment', 'Comment'], ['approve', 'Approve'], ['request-changes', 'Request changes']];
const githubFileStates = { added: 'A', removed: 'D', modified: 'M', renamed: 'R', copied: 'C', changed: 'M', unchanged: '·' };

// The renderer's copy of patchLines in src/main/github.js: hunk, context, add, del and note rows.
function githubPatchRows(patch) {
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
    } else if (!rows.length) continue;
    else if (raw.startsWith('+')) rows.push({ kind: 'add', old: null, new: newLine++, text: raw.slice(1) });
    else if (raw.startsWith('-')) rows.push({ kind: 'del', old: oldLine++, new: null, text: raw.slice(1) });
    else if (raw.startsWith('\\')) rows.push({ kind: 'note', old: null, new: null, text: raw.slice(1).trim() });
    else rows.push({ kind: 'context', old: oldLine++, new: newLine++, text: raw.slice(1) });
  }
  return rows;
}

function githubReview({ api, signal, status, openUrl, markdown, onClose }) {
  const element = uiElement('section', 'github-review');
  element.setAttribute('aria-label', 'Files changed');
  element.hidden = true;
  const bar = uiElement('div', 'github-review-bar');
  const back = iconButton('back', 'Back to the pull request (Esc)', () => close());
  const heading = uiElement('span', 'github-review-title');
  const fileSelect = uiSelect('Changed file', [], undefined, value => showFile(files.findIndex(file => file.path === value)));
  fileSelect.classList.add('github-review-select');
  const previous = keyed(iconButton('up', 'Previous file', () => step(-1)), 'github.previous-file');
  const next = keyed(iconButton('down', 'Next file', () => step(1)), 'github.next-file');
  const totals = uiElement('span', 'github-review-totals');
  const reload = iconButton('refresh', 'Read the files and comments again', () => load(true));
  const browser = iconButton('external', 'Open Files changed in Browser', () => openUrl(pull?.url ? pull.url + '/files' : ''));
  const reviewButton = Object.assign(keyed(button('Review…', () => openSheet(), 'Submit a review'), 'github.review'), { className: 'primary github-review-submit' });
  bar.append(back, heading, fileSelect, previous, next, totals, reload, browser, reviewButton);
  const nav = uiElement('nav', 'github-review-files');
  nav.setAttribute('aria-label', 'Changed files');
  const main = uiElement('div', 'github-review-main');
  const sheet = uiElement('form', 'github-review-sheet');
  sheet.setAttribute('aria-label', 'Submit review');
  sheet.hidden = true;
  const scroll = uiElement('div', 'github-review-scroll');
  scroll.tabIndex = 0;
  const state = widgetState();
  main.append(sheet, scroll, state.element);
  const layout = uiElement('div', 'github-review-layout');
  layout.append(nav, main);
  element.append(bar, layout);

  let info;
  let pull;
  let files = [];
  let threads = [];
  let more = false;
  let headOid = '';
  let current = 0;
  let limit = githubReviewChunk;
  let token = 0;
  let busy = false;
  let problem;
  let loading = false;
  // The open composer (a new comment on a line) and replies in progress, kept across re-renders.
  let composer;
  const drafts = new Map();
  const replying = new Set();
  const collapsed = new Map();
  let sheetEvent = 'comment';

  const live = () => !element.hidden && !signal.aborted;
  const file = () => files[current];
  const threadKey = (side, line) => side + ':' + line;

  function open(nextInfo, nextPull) {
    const same = pull?.number === nextPull.number && info?.root === nextInfo.root;
    info = nextInfo;
    pull = nextPull;
    element.hidden = false;
    heading.textContent = '#' + pull.number + ' ' + (pull.title || '');
    heading.title = heading.textContent;
    reviewButton.hidden = pull.state !== 'open';
    if (!same) {
      files = [];
      threads = [];
      current = 0;
      composer = undefined;
      drafts.clear();
      replying.clear();
      collapsed.clear();
      closeSheet();
    }
    render();
    load(!same);
    scroll.focus({ preventScroll: true });
  }

  function close() {
    if (element.hidden) return;
    token++;
    element.hidden = true;
    closeSheet();
    onClose();
  }

  async function load(withFiles) {
    if (!live() || !info || !pull) return;
    const request = ++token;
    loading = true;
    reload.disabled = true;
    if (!files.length) render();
    try {
      let result = await api.githubPullReview(info.root, pull.number, { files: withFiles || !files.length });
      if (request !== token || !live()) return;
      // A push since the files were read moves the lines: read them again.
      if (!result.files && result.headOid !== headOid) result = await api.githubPullReview(info.root, pull.number, { files: true });
      if (request !== token || !live()) return;
      if (result.files) {
        const path = file()?.path;
        files = result.files;
        more = result.more;
        const index = files.findIndex(item => item.path === path);
        current = index >= 0 ? index : 0;
      }
      headOid = result.headOid;
      threads = result.threads;
      problem = undefined;
    } catch (error) {
      if (request !== token || !live()) return;
      problem = githubProblem(error).text;
    } finally {
      if (request === token) {
        loading = false;
        reload.disabled = false;
      }
    }
    render();
  }

  // ---- Drawing ----

  // One main button: Review… steps back while a comment box or the review sheet shows its own.
  function markMain() {
    reviewButton.classList.toggle('primary', sheet.hidden && !composer && !replying.size);
  }

  function render() {
    renderNav();
    markMain();
    const scrollTop = scroll.scrollTop;
    const focused = element.contains(document.activeElement) ? document.activeElement.dataset.draft : undefined;
    const added = files.reduce((sum, item) => sum + item.additions, 0);
    const removed = files.reduce((sum, item) => sum + item.deletions, 0);
    totals.textContent = files.length ? '+' + added + ' −' + removed + ' · ' + files.length + (more ? '+' : '') + (files.length === 1 ? ' file' : ' files') : '';
    previous.disabled = current <= 0;
    next.disabled = current >= files.length - 1;
    if (problem && !files.length) {
      scroll.replaceChildren();
      state.show({ symbol: 'warning', tone: 'error', title: 'Files could not be read', detail: problem, actions: [Object.assign(button('Retry', () => load(true)), { className: 'primary' })] });
      return;
    }
    if (!files.length) {
      scroll.replaceChildren();
      state.show(loading ? { symbol: 'compare', tone: 'loading', title: 'Reading the changed files…' } : { symbol: 'compare', title: 'No changed files', detail: 'This pull request changes no files.' });
      return;
    }
    state.hide();
    const parts = [];
    if (problem) parts.push(uiElement('p', 'github-detail-error', problem));
    if (more) parts.push(uiElement('p', 'github-muted github-review-note', 'Only the first 300 files are listed. Open in Browser for the rest.'));
    parts.push(...fileView(file()));
    scroll.replaceChildren(...parts);
    scroll.scrollTop = scrollTop;
    if (focused) {
      const box = scroll.querySelector('[data-draft="' + CSS.escape(focused) + '"]');
      if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }

  function renderNav() {
    const counts = new Map();
    for (const thread of threads) if (!thread.resolved) counts.set(thread.path, (counts.get(thread.path) || 0) + 1);
    nav.replaceChildren(...files.map((item, index) => {
      const node = button('', () => showFile(index), item.path);
      node.className = 'github-review-file';
      node.setAttribute('aria-current', String(index === current));
      const mark = uiElement('span', 'github-review-state', githubFileStates[item.status] || 'M');
      mark.dataset.state = item.status;
      const slash = item.path.lastIndexOf('/');
      const name = uiElement('span', 'github-review-name', item.path.slice(slash + 1));
      if (slash > 0) name.append(uiElement('small', '', ' ' + item.path.slice(0, slash)));
      node.append(mark, name);
      if (counts.get(item.path)) node.append(uiElement('span', 'github-review-count', String(counts.get(item.path))));
      return node;
    }));
    const value = file()?.path;
    fileSelect.replaceChildren(...files.map(item => new Option((githubFileStates[item.status] || 'M') + '  ' + item.path, item.path)));
    if (value) fileSelect.value = value;
  }

  function fileView(item) {
    const parts = [];
    const head = uiElement('div', 'github-review-file-head');
    head.append(uiElement('span', 'github-review-path', item.previous && item.previous !== item.path ? item.previous + ' → ' + item.path : item.path),
      uiElement('span', 'github-review-totals', '+' + item.additions + ' −' + item.deletions));
    parts.push(head);
    const fileThreads = threads.filter(thread => thread.path === item.path);
    const anchored = new Map();
    const loose = [];
    for (const thread of fileThreads) {
      if (thread.line == null) loose.push(thread);
      else {
        const key = threadKey(thread.side, thread.line);
        if (!anchored.has(key)) anchored.set(key, []);
        anchored.get(key).push(thread);
      }
    }
    if (loose.length) {
      const outdated = uiElement('div', 'github-review-outdated');
      outdated.append(uiElement('h4', '', 'Comments on earlier versions · ' + loose.length), ...loose.map(threadView));
      parts.push(outdated);
    }
    if (!item.patch) {
      parts.push(uiElement('p', 'github-muted github-review-note', item.large ? 'This diff is too large to show here. Open in Browser to see it.'
        : item.status === 'renamed' ? 'Renamed without changes.' : 'No text diff: a binary file, or a diff GitHub does not show.'));
      return parts;
    }
    const rows = githubPatchRows(item.patch);
    const lines = uiElement('div', 'github-review-lines');
    const digits = String(rows.reduce((max, row) => Math.max(max, row.old || 0, row.new || 0), 0)).length;
    lines.style.setProperty('--digits', Math.max(2, digits) + 'ch');
    const writable = pull.state === 'open' && !busy;
    for (const row of rows.slice(0, limit)) {
      const line = uiElement('div', 'github-review-line');
      line.dataset.kind = row.kind;
      if (row.kind === 'hunk' || row.kind === 'note') {
        line.append(uiElement('span', 'github-review-code', row.text));
        lines.append(line);
        continue;
      }
      const side = row.kind === 'del' ? 'LEFT' : 'RIGHT';
      const number = side === 'LEFT' ? row.old : row.new;
      const add = button('+', () => openComposer(item.path, side, number), 'Comment on line ' + number);
      add.className = 'github-review-add';
      add.disabled = !writable;
      line.append(uiElement('span', 'github-review-num', row.old ?? ''), uiElement('span', 'github-review-num', row.new ?? ''), add,
        uiElement('span', 'github-review-code', (row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' ') + row.text));
      lines.append(line);
      // Threads on this line: the new side for added and unchanged lines, the old side for removed and unchanged.
      const keys = row.kind === 'context' ? [threadKey('RIGHT', row.new), threadKey('LEFT', row.old)] : [threadKey(side, number)];
      for (const key of keys) for (const thread of anchored.get(key) || []) lines.append(threadView(thread));
      if (composer && composer.path === item.path && composer.side === side && composer.line === number) lines.append(composerView());
    }
    parts.push(lines);
    if (rows.length > limit) {
      const rest = rows.length - limit;
      parts.push(uiActions(button('Show ' + Math.min(rest, githubReviewChunk) + ' More Lines', () => { limit += githubReviewChunk; render(); }, rest + ' lines are not shown')));
    }
    return parts;
  }

  function threadView(thread) {
    const node = uiElement('details', 'github-thread');
    node.open = collapsed.has(thread.id) ? !collapsed.get(thread.id) : !thread.resolved;
    node.addEventListener('toggle', () => collapsed.set(thread.id, !node.open));
    node.dataset.resolved = String(thread.resolved);
    const first = thread.comments[0];
    const summary = uiElement('summary');
    summary.append(uiElement('span', 'github-thread-where', thread.line == null ? 'Conversation' : (thread.side === 'LEFT' ? 'Old line ' : 'Line ') + thread.line),
      uiElement('span', 'github-thread-who', first?.author || 'ghost'));
    if (thread.resolved) summary.append(uiElement('span', 'github-thread-tag', 'Resolved'));
    if (thread.outdated) summary.append(uiElement('span', 'github-thread-tag', 'Outdated'));
    if (thread.line == null && thread.originalLine) summary.append(uiElement('span', 'github-thread-tag', 'line ' + thread.originalLine));
    summary.append(uiElement('span', 'github-thread-preview', (first?.body || '').split('\n')[0].slice(0, 200)));
    if (thread.comments.length > 1) summary.append(uiElement('span', 'github-thread-tag', thread.comments.length + ' comments'));
    node.append(summary);
    for (const comment of thread.comments) {
      const entry = uiElement('article', 'github-comment');
      const head = uiElement('header');
      head.append([comment.author || 'ghost', githubAge(comment.created)].filter(Boolean).join(' · '));
      if (comment.url) head.append(iconButton('external', 'Open the comment on GitHub', () => openUrl(comment.url)));
      entry.append(head, markdown(comment.body, ''));
      node.append(entry);
    }
    const actions = uiElement('div', 'github-actions');
    const last = thread.comments.at(-1);
    if (replying.has(thread.id) && last) {
      node.append(draftBox('reply:' + thread.id, 'Reply… (Markdown)', 'Reply to ' + (first?.author || 'the thread'), () => reply(thread, last.id), () => { replying.delete(thread.id); render(); }));
    } else if (last && pull.state === 'open') {
      actions.append(button('Reply', () => { replying.add(thread.id); render(); }, 'Reply to this thread'));
    }
    if (thread.resolved ? thread.canUnresolve : thread.canResolve) {
      actions.append(button(thread.resolved ? 'Unresolve' : 'Resolve', () => resolveThread(thread, !thread.resolved), thread.resolved ? 'Open this thread again' : 'Mark this thread as resolved'));
    }
    for (const node of actions.querySelectorAll('button')) node.disabled = busy;
    if (actions.childElementCount) node.append(actions);
    return node;
  }

  // A textarea with Comment and Cancel. Ctrl+Enter posts, Escape cancels; the draft survives re-renders.
  function draftBox(key, placeholder, label, post, cancel) {
    const wrap = uiElement('div', 'github-review-draft');
    const box = uiElement('textarea', 'github-comment-box');
    box.name = 'github-review-draft';
    box.rows = 3;
    box.maxLength = 65536;
    box.placeholder = placeholder;
    box.dataset.draft = key;
    box.setAttribute('aria-label', label);
    box.value = drafts.get(key) || '';
    const submit = Object.assign(button(key.startsWith('reply:') ? 'Reply' : 'Comment', () => post(box.value), 'Post (Ctrl+Enter)'), { className: 'primary' });
    submit.disabled = busy || !box.value.trim();
    box.addEventListener('input', () => {
      if (box.value) drafts.set(key, box.value); else drafts.delete(key);
      if (drafts.size > 50) drafts.delete(drafts.keys().next().value);
      submit.disabled = busy || !box.value.trim();
    });
    box.addEventListener('keydown', event => {
      if (event.key === 'Enter' && primaryKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!submit.disabled) submit.click();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    });
    const row = uiElement('div', 'github-actions');
    row.append(submit, Object.assign(button('Cancel', () => cancel()), { className: 'quiet' }));
    wrap.append(box, row);
    return wrap;
  }

  function composerView() {
    const { path, side, line } = composer;
    const key = 'new:' + path + ':' + side + ':' + line;
    const node = draftBox(key, 'Comment on line ' + line + '… (Markdown)', 'Comment on line ' + line + ' of ' + path, text => postComment(path, side, line, text, key), () => { composer = undefined; render(); });
    node.classList.add('github-review-composer');
    return node;
  }

  function openComposer(path, side, line) {
    composer = { path, side, line };
    render();
    const box = scroll.querySelector('.github-review-composer textarea');
    box?.focus();
    box?.scrollIntoView({ block: 'nearest' });
  }

  function showFile(index) {
    if (index < 0 || index >= files.length || index === current) return;
    current = index;
    limit = githubReviewChunk;
    scroll.scrollTop = 0;
    render();
  }

  function step(delta) {
    showFile(Math.min(files.length - 1, Math.max(0, current + delta)));
    scroll.focus({ preventScroll: true });
  }

  // ---- Changes ----

  async function change(work, done) {
    if (busy || !live()) return false;
    busy = true;
    render();
    let ok = false;
    try {
      const result = await work();
      if (signal.aborted) return false;
      ok = result !== false;
      status.set(ok ? done : '');
    } catch (error) {
      if (!signal.aborted) status.set(githubProblem(error).text, 'error');
    } finally {
      busy = false;
    }
    if (ok) await load(false);
    else if (live()) render();
    return ok;
  }

  async function postComment(path, side, line, text, key) {
    if (await change(() => api.githubReviewComment(info.root, pull.number, { path, side, line, body: text }), 'Commented on line ' + line + '.')) {
      drafts.delete(key);
      if (composer?.path === path && composer.line === line) composer = undefined;
      render();
    }
  }

  async function reply(thread, commentId) {
    const key = 'reply:' + thread.id;
    if (await change(() => api.githubReviewReply(info.root, pull.number, commentId, drafts.get(key) || ''), 'Replied.')) {
      drafts.delete(key);
      replying.delete(thread.id);
      render();
    }
  }

  function resolveThread(thread, resolved) {
    collapsed.delete(thread.id);
    change(() => api.githubReviewResolve(info.root, pull.number, thread.id, resolved), resolved ? 'Resolved the thread.' : 'Opened the thread again.');
  }

  // ---- Submit review ----

  function openSheet() {
    if (!pull || pull.state !== 'open') return;
    const choice = uiSegmented('Review action', githubReviewEvents, sheetEvent, value => { sheetEvent = value; update(); });
    const box = uiElement('textarea', 'github-comment-box');
    box.name = 'github-review-summary';
    box.rows = 4;
    box.maxLength = 65536;
    box.placeholder = 'Leave a summary… (Markdown)';
    box.setAttribute('aria-label', 'Review summary');
    box.value = drafts.get('summary') || '';
    const submit = Object.assign(button('Submit Review', () => {}), { className: 'primary', type: 'submit' });
    const cancel = Object.assign(button('Cancel', () => closeSheet()), { className: 'quiet' });
    const update = () => { submit.disabled = busy || (sheetEvent !== 'approve' && !box.value.trim()); };
    box.addEventListener('input', () => { if (box.value) drafts.set('summary', box.value); else drafts.delete('summary'); update(); });
    update();
    sheet.replaceChildren(uiElement('h3', 'github-detail-title', 'Review #' + pull.number), choice, box, uiActions(submit, cancel));
    sheet.hidden = false;
    markMain();
    box.focus();
  }

  function closeSheet() {
    sheet.hidden = true;
    sheet.replaceChildren();
    markMain();
  }

  sheet.addEventListener('submit', async event => {
    event.preventDefault();
    const box = sheet.querySelector('textarea');
    const done = { comment: 'Submitted the review.', approve: 'Approved #' + pull.number + '.', 'request-changes': 'Requested changes on #' + pull.number + '.' }[sheetEvent];
    if (await change(() => api.githubReviewSubmit(info.root, pull.number, { event: sheetEvent, body: box?.value || '' }), done)) {
      drafts.delete('summary');
      closeSheet();
    }
  });
  sheet.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
      scroll.focus({ preventScroll: true });
    } else if (event.key === 'Enter' && primaryKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      sheet.requestSubmit();
    }
  });

  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.target.matches('textarea, input, select')) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const action = blockShortcut(event, 'github');
    if (action === 'github.previous-file') step(-1);
    else if (action === 'github.next-file') step(1);
    else if (action === 'github.review') openSheet();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    element, open, close,
    isOpen: () => !element.hidden,
    // Hidden: forget the replies in flight. Shown again: read the threads once more.
    suspend() { token++; loading = false; reload.disabled = false; },
    resume() { if (!element.hidden) load(false); },
    focus: () => scroll.focus({ preventScroll: true }),
  };
}
