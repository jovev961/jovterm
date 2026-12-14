'use strict';

// Jira block: work items on the Jira Cloud site the Atlassian CLI (acli) is signed in to, through the
// service in src/main/jira.js. acli keeps the sign-in; the block stores only its view choices. It reads
// when shown, on Refresh and after its own changes; it has no timers. The list and details reuse the
// GitHub block's layout classes (github-*), so both developer services look and behave alike.
const jiraRowHeight = 40;
const jiraViews = [['assigned', 'Assigned', 'Assigned to me (Alt+1)'], ['reported', 'Reported', 'Reported by me (Alt+2)'], ['project', 'Project', 'A project (Alt+3)'], ['jql', 'JQL', 'Search with JQL (Alt+4)']];
const jiraStates = { new: 'To do', indeterminate: 'In progress', done: 'Done' };
// GitHub's state colors: grey for to do, yellow for in progress, green for done.
const jiraTone = { new: 'draft', indeterminate: 'pending', done: 'pass' };
const jiraInstall = 'https://developer.atlassian.com/cloud/acli/guides/install-windows/';

function registerJiraWidget() {
  registerWidget('jira', {
    label: 'Jira', short: 'jira', icon: 'ticket', contexts: ['local'], settings: true,
    heading: () => ['Jira', 'ticket'],
    validate: jiraConfig,
    create: initializeJira,
    launch: () => openJiraWidget(active),
  });
}

function jiraConfig(config) {
  const jql = typeof config?.jql === 'string' && config.jql.length <= 2000 && !/[\x00-\x1f\x7f]/.test(config.jql) ? config.jql : '';
  return {
    view: jiraViews.some(([view]) => view === config?.view) ? config.view : 'assigned',
    project: typeof config?.project === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(config.project) ? config.project : '',
    jql,
    done: config?.done === true,
  };
}

// Reuses a Jira block in the tab, or opens one.
function openJiraWidget(tab = active, view) {
  const existing = tab.page.querySelector('.pane.jira-block');
  if (existing) {
    focusPane(tab, existing);
    return existing;
  }
  return addWidget(tab, widgetRecord('jira', jiraConfig(view ? { view } : {}), executionContext('local')));
}

// Palette entries reuse the block in view, or open one.
function jiraCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.jira-block')];
  const pane = panes.includes(active.current) ? active.current : panes[0] || openJiraWidget(active);
  focusPane(active, pane);
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('jira-command', { detail: action })));
}

// main prefixes the failures the block shows as states.
function jiraProblem(error) {
  const text = errorText(error);
  const code = /^(NOACLI|NOAUTH|NOTFOUND|RATELIMIT|OFFLINE|BADJQL): /.exec(text)?.[1];
  return { code, text: code ? text.slice(code.length + 2) : text };
}

function initializeJira({ tab, pane, record, signal }) {
  const config = record.config;
  const api = window.jov;
  pane.classList.add('jira-block');
  const host = uiElement('div', 'github-widget jira-widget');
  const panel = widgetPanel(pane, 'Jira settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');

  const switcher = uiSegmented('Jira view', jiraViews, config.view, value => setView(value));
  const projectSelect = uiSelect('Project', [], undefined, value => {
    if (value === '*more') return loadProjects(true);
    config.project = value;
    layoutChanged();
    reload();
  });
  projectSelect.classList.add('github-filter', 'jira-project');
  const filter = uiSelect('Work items to show', [['open', 'Open'], ['all', 'Including done']], config.done ? 'all' : 'open', value => {
    config.done = value === 'all';
    layoutChanged();
    reload();
  });
  filter.classList.add('github-filter');
  const search = uiElement('input');
  search.type = 'search';
  search.name = 'jira-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = 'Key, summary, status or person…';
  search.setAttribute('aria-label', 'Filter work items');
  const searchField = uiElement('label', 'pane-search');
  searchField.append(icon('search'), search);
  pane.querySelector('.pane-title').after(switcher, projectSelect, filter, searchField);
  const newItem = toolButton('plus', 'New Work Item (Ctrl+Alt+N)', () => openForm());
  const openSite = toolButton('external', 'Open Jira in Browser', () => openUrl(info?.url));
  const refresh = toolButton('refresh', 'Refresh', () => load(true));
  paneTools(pane).append(newItem, openSite, refresh, panel.button);

  const about = uiElement('p', 'github-about');
  panel.element.append(uiActions(button('Sign In Again in Terminal', () => signIn(), 'Run acli jira auth login in a new terminal block')), about);

  // JQL view: one query line above the list.
  const jqlBar = uiElement('form', 'jira-jql');
  const jqlInput = uiElement('input');
  jqlInput.name = 'jira-jql';
  jqlInput.autocomplete = 'off';
  jqlInput.spellcheck = false;
  jqlInput.maxLength = 2000;
  jqlInput.placeholder = 'project = ABC AND status = "In Progress" ORDER BY updated DESC';
  jqlInput.setAttribute('aria-label', 'JQL query');
  jqlInput.value = config.jql;
  const jqlRun = Object.assign(button('Search', () => {}, 'Run the query (Enter)'), { type: 'submit', className: 'primary' });
  jqlBar.append(jqlInput, jqlRun);
  jqlBar.addEventListener('submit', event => {
    event.preventDefault();
    const query = jqlInput.value.trim();
    if (!query) return jqlInput.focus();
    config.jql = query;
    layoutChanged();
    reload();
  });

  const body = uiElement('div', 'github-body');
  const list = uiElement('div', 'github-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Work items');
  list.tabIndex = 0;
  const viewport = uiElement('div', 'github-viewport');
  const spacer = uiElement('div', 'github-spacer');
  const windowRows = uiElement('div', 'github-window');
  spacer.setAttribute('role', 'presentation');
  windowRows.setAttribute('role', 'presentation');
  const state = widgetState();
  viewport.append(spacer, windowRows, state.element);
  list.append(viewport);
  const details = uiElement('section', 'github-details');
  details.setAttribute('aria-label', 'Selected work item');
  details.hidden = true;
  const form = uiElement('form', 'github-form');
  form.setAttribute('aria-label', 'New work item');
  form.hidden = true;
  body.append(list, details, form);
  host.append(panel.element, jqlBar, body, status.element);
  pane.append(host);

  let visible = false;
  let disposed = false;
  let loadToken = 0;
  let detailToken = 0;
  let info;
  let problem;
  let data = [];
  let more = false;
  let noticeShown = false;
  let loaded = null;
  let items = [];
  let selected;
  let projects = null;
  let allProjects = false;
  const cache = new Map();
  const drafts = new Map();
  const busy = new Set();
  let detailProblem;
  let viewportHeight = 0;
  let focusIndex = -1;
  let frame;
  const pool = [];

  const live = () => visible && !signal.aborted && !disposed;
  const selectedItem = () => items.find(row => row.key === selected);
  const loadKey = () => JSON.stringify([config.view, config.view === 'project' ? config.project : '', config.view === 'jql' ? config.jql : '', config.view === 'jql' ? false : config.done]);

  function setView(view) {
    if (!jiraViews.some(([value]) => value === view)) return;
    if (config.view !== view) {
      config.view = view;
      switcher.set(view);
      search.value = '';
      status.set('');
      layoutChanged();
      closeForm();
    }
    arrange();
    if (view === 'project' && !projects) loadProjects(false);
    if (view === 'jql' && !config.jql) {
      data = [];
      loaded = loadKey();
      rebuild(true);
      return jqlInput.focus();
    }
    if (loaded !== loadKey()) load(false);
    else rebuild(false);
  }

  function arrange() {
    projectSelect.hidden = config.view !== 'project';
    filter.hidden = config.view === 'jql';
    jqlBar.hidden = config.view !== 'jql';
  }

  function reload() {
    data = [];
    loaded = null;
    rebuild(true);
    load(false);
  }

  // ---- Listing ----

  function matches(row, query) {
    if (!query) return true;
    return [row.key, row.summary, row.status, row.type, row.assignee, row.reporter, row.priority, ...row.labels].some(value => value && value.toLowerCase().includes(query));
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    items = data.filter(row => matches(row, query));
    if (resetScroll) viewport.scrollTop = 0;
    focusIndex = items.findIndex(row => row.key === selected);
    spacer.style.height = items.length * jiraRowHeight + 'px';
    newItem.disabled = !info;
    openSite.disabled = !info?.url;
    describe(query);
    renderDetails();
    schedule();
  }

  function describe(query) {
    const text = info && !problem ? info.site : '';
    if (summary.textContent !== text) summary.textContent = text;
    summary.title = info ? 'Signed in' + (info.email ? ' as ' + info.email : '') : '';
    if (problem) {
      const retry = Object.assign(button('Retry', () => load(true)), { className: 'primary' });
      const { code, text: detail } = problem;
      if (code === 'NOACLI') {
        state.show({ symbol: 'ticket', tone: 'error', title: 'Atlassian CLI not found', detail: 'Install acli and make sure it is on PATH, then choose Retry.',
          actions: [retry, button('Open Install Guide', () => openUrl(jiraInstall))] });
      } else if (code === 'NOAUTH') {
        state.show({ symbol: 'ticket', tone: 'error', title: 'Sign in to Jira', detail: 'acli is not signed in. Sign in in a terminal, choose your site, then choose Retry.',
          actions: [Object.assign(button('Sign In in Terminal', () => signIn(), 'Run acli jira auth login in a new terminal block'), { className: 'primary' }), button('Retry', () => load(true))] });
      } else if (code === 'BADJQL') {
        state.show({ symbol: 'warning', tone: 'error', title: 'The query has an error', detail, actions: [button('Edit Query', () => jqlInput.focus())] });
      } else if (code === 'NOTFOUND') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Not found', detail, actions: [retry] });
      } else if (code === 'RATELIMIT') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Jira rate limit reached', detail: 'Wait a few minutes, then choose Retry.', actions: [retry] });
      } else if (code === 'OFFLINE') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Could not reach Jira', detail, actions: [retry] });
      } else {
        state.show({ symbol: 'warning', tone: 'error', title: 'Jira could not be read', detail, actions: [retry] });
      }
    } else if (config.view === 'project' && !config.project) {
      state.show({ symbol: 'ticket', title: 'Choose a project', detail: projects ? 'Pick a project above to list its work items.' : 'Reading projects…' });
    } else if (config.view === 'jql' && !config.jql) {
      state.show({ symbol: 'search', title: 'Search with JQL', detail: 'Write a query above and press Enter.', actions: [button('Assigned to Me', () => { jqlInput.value = 'assignee = currentUser() ORDER BY updated DESC'; jqlBar.requestSubmit(); })] });
    } else if (loaded !== loadKey()) {
      state.show({ symbol: 'ticket', tone: 'loading', title: info ? 'Reading work items…' : 'Reading the Jira sign-in…' });
    } else if (items.length) {
      state.hide();
    } else if (query) {
      state.show({ symbol: 'search', title: 'No matches', detail: 'Nothing matches “' + query + '”.', actions: [button('Clear Filter', () => { search.value = ''; rebuild(true); search.focus(); })] });
    } else {
      const open = config.done ? '' : 'open ';
      const title = { assigned: 'No ' + open + 'work items assigned to you', reported: 'No ' + open + 'work items reported by you', project: 'No ' + open + 'work items in ' + config.project, jql: 'No work items match the query' }[config.view];
      state.show({ symbol: 'ticket', title, detail: config.view === 'jql' ? 'Change the query or Refresh.' : 'Show done work items or Refresh.', actions: info ? [button('New Work Item…', () => openForm())] : [] });
    }
    if (more && !problem && items.length) {
      status.set('Showing the first 100 work items. Narrow the view or the query to see the rest.', 'notice');
      noticeShown = true;
    } else if (noticeShown) {
      status.set('');
      noticeShown = false;
    }
  }

  function rowParts(row) {
    const glyph = uiElement('span', 'github-glyph');
    glyph.dataset.state = jiraTone[row.category];
    glyph.append(icon(row.category === 'done' ? 'check' : 'ticket'));
    glyph.title = row.status || jiraStates[row.category];
    glyph.setAttribute('role', 'img');
    glyph.setAttribute('aria-label', glyph.title);
    const main = uiElement('span', 'github-row-main');
    const line = uiElement('span', 'github-row-title');
    line.append(uiElement('span', 'jira-key', row.key), uiElement('span', 'github-title-text', row.summary || '(no summary)'));
    for (const label of row.labels.slice(0, 3)) line.append(uiElement('span', 'github-label', label));
    main.append(line, uiElement('span', 'github-row-meta', [row.type, row.status, row.priority, row.assignee ? '→ ' + row.assignee : 'Unassigned'].filter(Boolean).join(' · ')));
    return [glyph, main];
  }

  function draw() {
    frame = undefined;
    if (!visible) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / jiraRowHeight) - 3);
    const count = Math.max(0, Math.min(items.length - first, Math.ceil(viewportHeight / jiraRowHeight) + 7));
    windowRows.style.transform = 'translateY(' + first * jiraRowHeight + 'px)';
    list.removeAttribute('aria-activedescendant');
    for (let i = 0; i < count; i++) {
      if (!pool[i]) {
        const node = uiElement('div', 'github-row');
        node.setAttribute('role', 'option');
        node.addEventListener('click', () => { choose(Number(node.dataset.index)); list.focus({ preventScroll: true }); });
        node.addEventListener('dblclick', () => openUrl(items[Number(node.dataset.index)]?.url));
        node.addEventListener('contextmenu', event => {
          event.preventDefault();
          choose(Number(node.dataset.index));
          rowMenu(event.clientX, event.clientY);
        });
        windowRows.append(node);
        pool.push(node);
      }
      const index = first + i;
      const row = items[index];
      const node = pool[i];
      node.hidden = false;
      node.dataset.index = index;
      node.id = pane.dataset.id + '-jira-row-' + index;
      node.setAttribute('aria-posinset', index + 1);
      node.setAttribute('aria-setsize', items.length);
      const isSelected = row.key === selected;
      node.setAttribute('aria-selected', String(isSelected));
      node.classList.toggle('focused', index === focusIndex && !isSelected);
      if (isSelected) list.setAttribute('aria-activedescendant', node.id);
      node.replaceChildren(...rowParts(row));
    }
    for (let i = count; i < pool.length; i++) pool[i].hidden = true;
  }

  function schedule() {
    if (visible && frame == null) frame = requestAnimationFrame(draw);
  }

  function choose(index, scroll) {
    const row = items[index];
    if (!row) return;
    const changed = selected !== row.key;
    selected = row.key;
    focusIndex = index;
    if (scroll) {
      const top = index * jiraRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + jiraRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + jiraRowHeight - viewportHeight;
    }
    if (changed) {
      closeForm();
      detailProblem = undefined;
    }
    renderDetails();
    schedule();
    if (changed || !cache.has(row.key)) loadDetail();
  }

  // ---- Reading ----

  async function load(manual) {
    if (!live()) return;
    const token = ++loadToken;
    const key = loadKey();
    refresh.disabled = true;
    try {
      const next = await api.jiraStatus({ refresh: manual === true });
      if (token !== loadToken || !live()) return;
      info = next;
      about.textContent = ['acli ' + (info.version || ''), 'signed in' + (info.email ? ' as ' + info.email : '') + ' on ' + info.site].join(' · ');
      problem = undefined;
      if ((config.view === 'project' && !config.project) || (config.view === 'jql' && !config.jql)) {
        if (config.view === 'project' && !projects) loadProjects(false);
        data = [];
        more = false;
        loaded = null;
      } else {
        const result = await api.jiraSearch({ view: config.view, project: config.project, jql: config.jql, done: config.done });
        if (token !== loadToken || !live()) return;
        data = result.items;
        more = result.more;
        loaded = key;
      }
      if (manual) {
        status.set('');
        cache.clear();
      }
    } catch (error) {
      if (token !== loadToken || !live()) return;
      problem = jiraProblem(error);
      if (problem.code === 'NOACLI' || problem.code === 'NOAUTH') info = undefined;
      data = [];
      loaded = null;
      status.set('');
    } finally {
      if (token === loadToken) refresh.disabled = false;
    }
    rebuild(false);
    if (!problem && selectedItem()) loadDetail();
  }

  async function loadProjects(all) {
    if (!live() && projects) return;
    projectSelect.disabled = true;
    try {
      const rows = await api.jiraProjects({ all });
      if (disposed) return;
      projects = rows;
      allProjects = all;
    } catch (error) {
      if (!disposed) status.set(jiraProblem(error).text, 'error');
    } finally {
      projectSelect.disabled = false;
    }
    fillProjects();
    if (live() && config.view === 'project' && !config.project && projects?.length === 1) {
      config.project = projects[0].key;
      layoutChanged();
      reload();
    } else if (live()) rebuild(false);
  }

  function fillProjects() {
    const rows = projects || [];
    const options = rows.map(row => new Option(row.key + ' · ' + row.name, row.key));
    if (config.project && !rows.some(row => row.key === config.project)) options.unshift(new Option(config.project, config.project));
    projectSelect.replaceChildren(new Option('Choose a project…', ''), ...options, ...(allProjects ? [] : [new Option('More projects…', '*more')]));
    projectSelect.value = config.project;
  }

  async function loadDetail() {
    const row = selectedItem();
    const token = ++detailToken;
    if (!row || !live()) return;
    try {
      const detail = await api.jiraItem(row.key);
      if (token !== detailToken || !live()) return;
      cache.delete(row.key);
      cache.set(row.key, detail);
      if (cache.size > 100) cache.delete(cache.keys().next().value);
      detailProblem = undefined;
    } catch (error) {
      if (token !== detailToken || !live()) return;
      detailProblem = jiraProblem(error).text;
    }
    renderDetails();
  }

  // ---- Details ----

  function fact(facts, term, value, mono) {
    if (!value) return;
    const dd = uiElement('dd', mono ? 'mono' : '', value);
    dd.title = value;
    facts.append(uiElement('dt', '', term), dd);
  }

  function action(label, handler, title, tone) {
    const node = button(label, handler, title || label);
    if (tone) node.className = tone;
    return node;
  }

  function textBlock(value, empty) {
    const node = uiElement('div', 'github-markdown jira-text');
    if (value && value.trim()) node.textContent = value;
    else node.append(uiElement('p', 'github-muted', empty));
    return node;
  }

  function renderDetails() {
    if (!form.hidden) {
      details.hidden = true;
      body.classList.add('with-details');
      return;
    }
    const row = selectedItem();
    details.hidden = !row;
    body.classList.toggle('with-details', Boolean(row));
    if (!row) return;
    const detail = cache.get(row.key);
    const item = detail || row;
    const pending = busy.has(row.key);
    const head = uiElement('div', 'github-detail-head');
    const pill = uiElement('span', 'github-pill', item.status || jiraStates[item.category]);
    pill.dataset.state = jiraTone[item.category];
    const heading = uiElement('h3', 'github-detail-title');
    heading.append(uiElement('span', 'github-number', item.key + ' '), item.summary || '(no summary)');
    head.append(pill, heading);
    const facts = uiElement('dl', 'github-facts');
    fact(facts, 'Project', detail ? detail.project + (detail.projectName ? ' · ' + detail.projectName : '') : item.project);
    fact(facts, 'Type', item.type);
    fact(facts, 'Priority', item.priority);
    fact(facts, 'Assignee', item.assignee || 'Unassigned');
    fact(facts, 'Reporter', item.reporter);
    fact(facts, 'Parent', detail?.parent, true);
    fact(facts, 'Labels', item.labels.join(', '));
    fact(facts, 'Created', detail ? githubAge(detail.created) : '');
    fact(facts, 'Updated', detail ? githubAge(detail.updated) : '');
    const actions = uiElement('div', 'github-actions');
    const move = action('Transition…', () => transitionMenu(item, move), 'Move ' + item.key + ' to another status');
    actions.append(action('Open in Browser', () => openUrl(item.url), 'Open ' + item.key + ' in Jira', 'primary'), move,
      action('Assign to Me', () => assign(item, '@me'), 'Assign ' + item.key + ' to yourself'));
    if (item.assignee) actions.append(action('Unassign…', () => assign(item, 'none'), 'Remove the assignee'));
    actions.append(action('Copy Key', () => copyValue(item.key, 'key')), action('Copy Link', () => copyValue(item.url, 'link')));
    for (const node of actions.querySelectorAll('button')) node.disabled = pending && !/^Open|^Copy/.test(node.textContent);
    const parts = [head, facts, actions];
    if (detailProblem) parts.push(uiElement('p', 'github-detail-error', detailProblem));
    else if (!detail) parts.push(uiElement('p', 'github-muted', 'Reading details…'));
    if (detail) parts.push(textBlock(detail.description, 'No description.'), commentsSection(item, detail));
    const focused = details.contains(document.activeElement) ? document.activeElement : null;
    const keep = focused?.matches('textarea') ? focused : null;
    details.replaceChildren(...parts);
    if (keep) {
      const box = details.querySelector('textarea');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }

  function commentsSection(item, detail) {
    const section = uiElement('div', 'github-section github-comments');
    const shown = detail.comments.length;
    section.append(uiElement('h4', '', shown ? 'Comments · ' + (detail.commentTotal > shown ? 'last ' + shown + ' of ' + detail.commentTotal : shown) : 'Comments'));
    for (const entry of detail.comments) {
      const node = uiElement('article', 'github-comment');
      node.append(uiElement('header', '', [entry.author || 'Someone', githubAge(entry.created)].filter(Boolean).join(' · ')), textBlock(entry.body, ''));
      section.append(node);
    }
    const box = uiElement('textarea', 'github-comment-box');
    box.name = 'jira-comment';
    box.autocomplete = 'off';
    box.rows = 3;
    box.maxLength = 16000;
    box.placeholder = 'Write a comment…';
    box.setAttribute('aria-label', 'Comment on ' + item.key);
    box.value = drafts.get(item.key) || '';
    const post = action('Comment', () => comment(item, box), 'Post the comment (Ctrl+Enter)');
    post.disabled = !box.value.trim();
    box.addEventListener('input', () => {
      if (box.value) drafts.set(item.key, box.value); else drafts.delete(item.key);
      if (drafts.size > 50) drafts.delete(drafts.keys().next().value);
      post.disabled = !box.value.trim() || busy.has(item.key);
    });
    box.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!post.disabled) post.click();
      }
    });
    const row = uiElement('div', 'github-actions');
    row.append(post);
    section.append(box, row);
    return section;
  }

  // ---- Actions ----

  function openUrl(url) {
    if (url) window.jov.openLink(url).catch(error => status.set(errorText(error), 'error'));
  }

  function copyValue(value, label) {
    if (!value) return;
    window.jov.writeClipboard(value).then(() => { if (live()) status.set('Copied the ' + label + '.'); }).catch(error => status.set(errorText(error), 'error'));
  }

  // Runs one change; the work item's actions are disabled meanwhile and the list is read again after it.
  async function change(key, work, done) {
    if (busy.has(key) || !live()) return;
    busy.add(key);
    renderDetails();
    try {
      const result = await work();
      if (signal.aborted) return;
      if (result === false) status.set('');
      else {
        status.set(done);
        // The details stay on screen until the read after the change replaces them.
        await load(false);
      }
    } catch (error) {
      if (!signal.aborted) status.set(jiraProblem(error).text, 'error');
    } finally {
      busy.delete(key);
      if (!signal.aborted) renderDetails();
    }
  }

  // Statuses used in the project; Jira refuses a move its workflow does not allow.
  async function transitionMenu(item, anchor) {
    if (busy.has(item.key)) return;
    const box = (anchor?.isConnected ? anchor : details).getBoundingClientRect();
    status.set('Reading statuses…');
    try {
      const rows = (await api.jiraStatuses(item.key)).filter(entry => entry.name !== item.status);
      if (!live()) return;
      status.set('');
      if (!rows.length) return status.set('No other statuses were found in ' + item.project + '.', 'notice');
      showMenu($('widget-menu'), rows.map(entry => actionRow(entry.category === 'done' ? 'check' : 'forward', entry.name, () => transition(item, entry.name), jiraStates[entry.category])), box.left, box.bottom + 2);
    } catch (error) {
      if (live()) status.set(jiraProblem(error).text, 'error');
    }
  }

  function transition(item, target) {
    status.set('Moving ' + item.key + ' to ' + target + '…');
    change(item.key, () => api.jiraTransition(item.key, target), 'Moved ' + item.key + ' to ' + target + '.');
  }

  function assign(item, who) {
    change(item.key, () => api.jiraAssign(item.key, who), who === 'none' ? 'Unassigned ' + item.key + '.' : 'Assigned ' + item.key + ' to you.');
  }

  function comment(item, box) {
    const text = box.value;
    change(item.key, async () => {
      await api.jiraComment(item.key, text);
      drafts.delete(item.key);
      return true;
    }, 'Commented on ' + item.key + '.');
  }

  function rowMenu(x, y) {
    const row = selectedItem();
    if (!row) return;
    showMenu($('widget-menu'), [
      actionRow('external', 'Open in Browser', () => openUrl(row.url)),
      actionRow('forward', 'Transition…', () => transitionMenu(row)),
      actionRow('stack', 'Copy Key', () => copyValue(row.key, 'key')),
      actionRow('stack', 'Copy Link', () => copyValue(row.url, 'link')),
    ], x, y);
  }

  // Sign-in belongs to acli: a command block runs it once (never again on restore). It asks for the site.
  function signIn() {
    launchCommand({ name: 'Jira sign-in', command: 'acli jira auth login --web', profile: 'powershell' });
  }

  // ---- New work item ----

  const formFields = {};
  async function openForm() {
    if (!info || !live()) return;
    status.set('');
    form.hidden = false;
    details.hidden = true;
    body.classList.add('with-details');
    form.replaceChildren(uiElement('p', 'github-muted', 'Reading projects…'));
    if (!projects) await loadProjects(false);
    if (form.hidden || !live()) return;
    if (!projects?.length) {
      form.replaceChildren(uiElement('p', 'github-detail-error', 'No projects were found for this account.'), uiActions(button('Close', () => closeForm())));
      return;
    }
    buildForm();
  }

  function buildForm() {
    const heading = uiElement('h3', 'github-detail-title', 'New work item');
    const error = uiElement('p', 'github-detail-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const start = config.project && projects.some(row => row.key === config.project) ? config.project : selectedItem()?.project || projects[0].key;
    const projectChoice = uiSelect('Project', projects.map(row => [row.key, row.key + ' · ' + row.name]), projects.some(row => row.key === start) ? start : projects[0].key, () => readTypes());
    const typeChoice = uiSelect('Work type', [], undefined);
    const summaryInput = uiElement('input');
    summaryInput.name = 'jira-summary';
    summaryInput.autocomplete = 'off';
    summaryInput.maxLength = 255;
    summaryInput.setAttribute('aria-label', 'Summary');
    const text = uiElement('textarea');
    text.name = 'jira-description';
    text.autocomplete = 'off';
    text.rows = 8;
    text.maxLength = 16000;
    text.placeholder = 'Describe the work…';
    text.setAttribute('aria-label', 'Description');
    const mine = uiSwitch('Assign to me', true, () => {});
    const create = Object.assign(button('Create', () => {}), { className: 'primary', type: 'submit' });
    const cancel = button('Cancel', () => closeForm());
    const field = (label, control) => {
      const node = uiElement('label', 'github-field');
      node.append(uiElement('span', '', label), control);
      return node;
    };
    async function readTypes() {
      const project = projectChoice.value;
      typeChoice.disabled = create.disabled = true;
      typeChoice.replaceChildren(new Option('Reading…', ''));
      try {
        const types = await api.jiraTypes(project);
        if (form.hidden || projectChoice.value !== project) return;
        typeChoice.replaceChildren(...types.map(type => new Option(type, type)));
        typeChoice.value = types.includes('Task') ? 'Task' : types[0] || '';
        typeChoice.disabled = create.disabled = !types.length;
        error.hidden = Boolean(types.length);
        if (!types.length) error.textContent = 'This project offers no work types to create.';
      } catch (failure) {
        if (form.hidden) return;
        typeChoice.replaceChildren();
        error.textContent = jiraProblem(failure).text;
        error.hidden = false;
      }
    }
    Object.assign(formFields, { projectChoice, typeChoice, summaryInput, text, mine, create, error });
    form.replaceChildren(heading, field('Project', projectChoice), field('Work type', typeChoice), field('Summary', summaryInput), field('Description', text), mine, error, uiActions(create, cancel));
    readTypes();
    summaryInput.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const { projectChoice, typeChoice, summaryInput, text, mine, create, error } = formFields;
    if (!create || create.disabled || !info) return;
    if (!summaryInput.value.trim()) {
      error.textContent = 'Enter a summary.';
      error.hidden = false;
      summaryInput.focus();
      return;
    }
    create.disabled = true;
    error.hidden = true;
    status.set('Creating the work item…');
    try {
      const created = await api.jiraCreate({ project: projectChoice.value, type: typeChoice.value, summary: summaryInput.value, description: text.value, assignToMe: mine.input.checked });
      if (signal.aborted) return;
      closeForm();
      status.set(created.key ? 'Created ' + created.key + '.' : 'Created the work item.', 'notice', created.url ? ['Open', () => openUrl(created.url)] : undefined);
      if (created.key) selected = created.key;
      await load(false);
    } catch (failure) {
      if (signal.aborted) return;
      error.textContent = jiraProblem(failure).text;
      error.hidden = false;
      status.set('');
      create.disabled = false;
    }
  });
  form.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeForm();
      list.focus({ preventScroll: true });
    } else if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  function closeForm() {
    if (form.hidden) return;
    form.hidden = true;
    form.replaceChildren();
    for (const key of Object.keys(formFields)) delete formFields[key];
    renderDetails();
  }

  // ---- Keys and events ----

  const observer = new ResizeObserver(([entry]) => { viewportHeight = entry.contentRect.height; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  list.addEventListener('keydown', event => {
    if (event.target !== list) return;
    const current = focusIndex >= 0 ? focusIndex : items.findIndex(row => row.key === selected);
    if (event.key === 'Enter' && current >= 0) {
      event.preventDefault();
      details.querySelector('button')?.focus();
      return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const node = pool.find(item => !item.hidden && Number(item.dataset.index) === current);
      const box = (node || list).getBoundingClientRect();
      rowMenu(box.left + 24, box.top + Math.min(box.height, jiraRowHeight));
      return;
    }
    const page = Math.max(1, Math.floor(viewportHeight / jiraRowHeight));
    const indices = { ArrowDown: current + 1, ArrowUp: current < 0 ? 0 : current - 1, Home: 0, End: items.length - 1, PageUp: current - page, PageDown: current + page };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    choose(Math.min(items.length - 1, Math.max(0, indices[event.key])), true);
  });
  search.addEventListener('input', () => rebuild(true));
  search.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.focus();
      if (focusIndex < 0) choose(0, true);
    }
  });
  pane.addEventListener('keydown', event => {
    if (event.altKey && !event.ctrlKey && !event.shiftKey) {
      const view = { 1: 'assigned', 2: 'reported', 3: 'project', 4: 'jql' }[event.key];
      if (!view) return;
      event.preventDefault();
      setView(view);
    } else if (event.ctrlKey && event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openForm();
    }
  });
  const onCommand = event => {
    const command = event.detail;
    if (jiraViews.some(([value]) => value === command)) {
      setView(command);
      if (command === 'jql') return jqlInput.focus();
    } else if (command === 'new') return openForm();
    else if (command === 'open-site') return info?.url ? openUrl(info.url) : status.set('The Jira sign-in is not read yet.', 'notice');
    list.focus({ preventScroll: true });
  };
  pane.addEventListener('jira-command', onCommand);

  arrange();
  fillProjects();
  rebuild(false);
  return {
    resume() {
      if (visible || signal.aborted) return;
      visible = true;
      observer.observe(viewport);
      if (config.view === 'project' && !projects) loadProjects(false);
      load(false);
      schedule();
    },
    suspend() {
      if (!visible) return;
      visible = false;
      loadToken++;
      detailToken++;
      panel.close();
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = undefined;
    },
    focus: () => list.focus({ preventScroll: true }),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      loadToken++;
      detailToken++;
      observer.disconnect();
      cancelAnimationFrame(frame);
      pane.removeEventListener('jira-command', onCommand);
    },
  };
}
