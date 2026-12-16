'use strict';

// Jira block: work items on the Jira Cloud site the Atlassian CLI (acli) is signed in to, through the
// service in src/main/jira.js. acli keeps the sign-in; the block stores only its view choices. It reads
// when shown, on Refresh and after its own changes; it has no timers. Views: a board (a Jira board's
// active sprint, or its project's open work, in status columns), work items assigned to or reported by
// the account, a project's, and a JQL search. The work item view draws Jira's rich text, attachments and
// comments; image previews use the Browser block's Atlassian sign-in. Shared pieces live in jira-rich.js,
// jira-picker.js and jira-board.js; the list reuses the GitHub block's virtualized list structure.
const jiraRowHeight = 44;
const jiraViews = [
  ['board', 'Board', 'A Jira board (Alt+1)'], ['assigned', 'Assigned', 'Assigned to me (Alt+2)'], ['reported', 'Reported', 'Reported by me (Alt+3)'],
  ['project', 'Project', 'A project (Alt+4)'], ['jql', 'JQL', 'Search with JQL (Alt+5)'],
];
const jiraStates = { new: 'To do', indeterminate: 'In progress', done: 'Done' };
const jiraInstall = 'https://developer.atlassian.com/cloud/acli/guides/install-' + (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux') + '/';
const jiraProjectTypes = { software: 'Software', business: 'Business', service_desk: 'Service', product_discovery: 'Discovery' };
const jiraBoardTypes = { scrum: 'Scrum', kanban: 'Kanban', simple: 'Team' };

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
  const board = typeof config?.board === 'string' && /^[1-9]\d{0,19}$/.test(config.board) ? config.board : '';
  return {
    view: jiraViews.some(([view]) => view === config?.view) ? config.view : 'assigned',
    project: typeof config?.project === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(config.project) ? config.project : '',
    jql,
    done: config?.done === true,
    board,
    boardName: board && typeof config?.boardName === 'string' && !/[\x00-\x1f\x7f]/.test(config.boardName) ? config.boardName.slice(0, 200) : '',
    sprint: board && typeof config?.sprint === 'string' && /^[1-9]\d{0,19}$/.test(config.sprint) ? config.sprint : 'active',
    mine: config?.mine === true,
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
  const code = /^(NOACLI|NOAUTH|NOTFOUND|RATELIMIT|OFFLINE|BADJQL|NOSESSION): /.exec(text)?.[1];
  return { code, text: code ? text.slice(code.length + 2) : text };
}

// A header chip: a leading mark, a label and a chevron; opens a picker.
function jiraChip(label, action) {
  const chip = uiElement('button', 'jira-chip-button');
  chip.type = 'button';
  chip.setAttribute('aria-label', label);
  chip.onclick = () => action(chip);
  chip.set = (lead, text, title) => {
    chip.replaceChildren(...(lead ? [lead] : []), uiElement('span', 'jira-chip-text', text), icon('down'));
    chip.title = title || text;
  };
  return chip;
}

function jiraSprintDates(sprint) {
  if (!sprint) return '';
  const span = [jiraDate(sprint.start), jiraDate(sprint.end)].filter(Boolean).join(' – ');
  if (sprint.state !== 'active' || !Number.isFinite(sprint.end)) return span;
  const days = Math.ceil((sprint.end - Date.now()) / 86400000);
  if (days > 0) return span + ' · ' + days + (days === 1 ? ' day left' : ' days left');
  return span + (days === 0 ? ' · ends today' : ' · ended ' + -days + (days === -1 ? ' day ago' : ' days ago'));
}

function initializeJira({ tab, pane, record, signal }) {
  const config = record.config;
  const api = window.jov;
  pane.classList.add('jira-block');
  const host = uiElement('div', 'github-widget jira-widget');
  const panel = widgetPanel(pane, 'Jira settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');
  const picker = jiraPicker(pane);

  // ---- Header ----

  const switcher = uiSegmented('Jira view', jiraViews, config.view, value => setView(value));
  const projectChip = jiraChip('Project', chip => pickProject(chip, project => {
    config.project = project.key;
    layoutChanged();
    reload();
  }));
  const boardChip = jiraChip('Board', chip => pickBoard(chip));
  const sprintChip = jiraChip('Sprint', chip => pickSprint(chip));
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
  pane.querySelector('.pane-title').after(switcher, boardChip, sprintChip, projectChip, filter, searchField);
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

  // Board view: who to show, and the sprint's goal and dates.
  const boardBar = uiElement('div', 'jira-board-bar');
  const mineButton = button('', () => {
    config.mine = !config.mine;
    layoutChanged();
    reload();
  }, 'Show only work items assigned to me');
  mineButton.className = 'jira-toggle';
  mineButton.append(icon('person'), uiElement('span', '', 'Only mine'));
  const people = uiElement('div', 'jira-people');
  people.setAttribute('role', 'group');
  people.setAttribute('aria-label', 'Filter by assignee');
  const sprintInfo = uiElement('span', 'jira-sprint-info');
  boardBar.append(mineButton, people, sprintInfo);

  // ---- Body ----

  const body = uiElement('div', 'github-body jira-body');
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
  const board = jiraBoard({
    open: (key, focusDetails) => openItem(key, focusDetails),
    move: (key, column) => move(key, column),
    menu: (key, x, y, moveOnly) => cardMenu(key, x, y, moveOnly),
    toggle: name => {
      const column = board.columns().find(entry => entry.name === name);
      collapsed.set(name, !(collapsed.get(name) ?? defaultCollapsed(column)));
      rebuild(false);
    },
  });
  const boardState = widgetState();
  board.element.append(boardState.element);
  const chooser = uiElement('div', 'jira-chooser');
  const details = uiElement('section', 'jira-details');
  details.setAttribute('aria-label', 'Selected work item');
  details.hidden = true;
  const form = uiElement('form', 'github-form jira-form');
  form.setAttribute('aria-label', 'New work item');
  form.hidden = true;
  body.append(list, board.element, chooser, details, form);
  host.append(panel.element, jqlBar, boardBar, body, status.element);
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
  let boards = null;
  let boardEntry;
  let sprintList;
  let sprintsFor;
  let sprint;
  let columnStatuses = [];
  let chooserList;
  let chooserKind = '';
  let lightbox;
  let previewNotice = false;
  const assignees = new Set();
  const collapsed = new Map();
  const cache = new Map();
  const drafts = new Map();
  const busy = new Set();
  let detailProblem;
  let viewportHeight = 0;
  let focusIndex = -1;
  let frame;
  const pool = [];
  const previews = jiraPreviews({
    root: details,
    onSession: ok => {
      if (previewNotice === !ok) return;
      previewNotice = !ok;
      renderDetails();
    },
  });

  const live = () => visible && !signal.aborted && !disposed;
  const selectedItem = () => items.find(row => row.key === selected) || (config.view === 'board' ? data.find(row => row.key === selected) : undefined);
  const boardMode = () => config.view === 'board';
  const loadKey = () => JSON.stringify(boardMode() ? ['board', config.board, config.sprint, config.mine]
    : [config.view, config.view === 'project' ? config.project : '', config.view === 'jql' ? config.jql : '', config.view === 'jql' ? false : config.done]);
  const defaultCollapsed = column => Boolean(column && column.category === 'done' && !sprint && column.items.length > 8);

  function setView(view) {
    if (!jiraViews.some(([value]) => value === view)) return;
    if (config.view !== view) {
      config.view = view;
      switcher.set(view);
      search.value = '';
      status.set('');
      selected = undefined;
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
    const view = config.view;
    projectChip.hidden = view !== 'project' || !config.project;
    boardChip.hidden = view !== 'board' || !config.board;
    sprintChip.hidden = view !== 'board' || !sprint;
    filter.hidden = view === 'jql' || view === 'board';
    jqlBar.hidden = view !== 'jql';
    boardBar.hidden = view !== 'board' || !config.board || Boolean(problem);
    body.dataset.mode = view === 'board' ? 'board' : 'list';
    if (config.project) projectChip.set(jiraProjectTile(config.project), projectLabel(config.project), 'Project ' + projectLabel(config.project) + '. Choose another project.');
    if (config.board) boardChip.set(icon('board'), boardEntry?.name || config.boardName || 'Board', 'Board ' + (boardEntry?.name || config.boardName) + '. Choose another board.');
    if (sprint) sprintChip.set(icon('sprint'), sprint.name, sprint.name + (sprint.state === 'future' ? ' (not started)' : '') + '. Choose another sprint.');
    mineButton.setAttribute('aria-pressed', String(config.mine));
  }

  const projectLabel = key => {
    const entry = projects?.find(row => row.key === key);
    return entry ? entry.name : key;
  };

  function reload() {
    data = [];
    loaded = null;
    selected = boardMode() ? undefined : selected;
    rebuild(true);
    load(false);
  }

  // ---- Choosing a project, a board and a sprint ----

  function projectRows(item) {
    return { key: item.key, lead: jiraProjectTile(item.key), title: item.name, detail: item.key, badge: jiraProjectTypes[item.type] || '', section: allProjects ? 'All projects' : 'Recent projects' };
  }

  function pickProject(anchor, choose) {
    picker.open(anchor, {
      label: 'Projects', placeholder: 'Find a project', current: config.project, empty: 'No projects were found.',
      rows: async () => { if (!projects) await loadProjects(false); return projects || []; },
      describe: projectRows,
      onPick: choose,
      footer: allProjects ? undefined : { label: 'Show All Projects', icon: 'project', keep: true, run: () => { projects = null; allProjects = true; } },
    });
  }

  async function loadBoards(fresh) {
    if (boards && !fresh) return boards;
    boards = await api.jiraBoards();
    return boards;
  }

  function boardRows(item) {
    return { key: item.id, lead: jiraProjectTile(item.project || item.name, item.projectName), title: item.name, detail: item.projectName || item.project, badge: jiraBoardTypes[item.type] || '', section: item.project ? item.projectName || item.project : 'Other boards' };
  }

  const sortedBoards = rows => [...rows].sort((a, b) => (a.projectName || '').localeCompare(b.projectName || '', undefined, { numeric: true }) || a.name.localeCompare(b.name));

  function chooseBoard(entry) {
    config.board = entry.id;
    config.boardName = entry.name;
    config.sprint = 'active';
    collapsed.clear();
    assignees.clear();
    sprintsFor = undefined;
    layoutChanged();
    reload();
  }

  function pickBoard(anchor) {
    picker.open(anchor, {
      label: 'Boards', placeholder: 'Find a board', current: config.board, empty: 'No boards were found.',
      rows: async () => sortedBoards(await loadBoards(false)), describe: boardRows, onPick: chooseBoard,
    });
  }

  function pickSprint(anchor) {
    if (!sprintList?.length) return;
    picker.open(anchor, {
      label: 'Sprints', placeholder: 'Find a sprint', current: sprint?.id,
      rows: async () => sprintList,
      describe: item => ({ key: item.id, lead: icon('sprint'), title: item.name, detail: jiraSprintDates(item), badge: item.state === 'active' ? 'Active' : 'Future', section: item.state === 'active' ? 'Active' : 'Next' }),
      onPick: item => {
        config.sprint = item.state === 'active' && item.id === sprintList.find(row => row.state === 'active')?.id ? 'active' : item.id;
        layoutChanged();
        reload();
      },
    });
  }

  // Shown in the body while the Project or Board view has nothing chosen.
  function showChooser(kind) {
    if (chooserKind === kind && chooserList) return;
    chooserKind = kind;
    chooserList?.cancel();
    const heading = uiElement('div', 'jira-chooser-head');
    if (kind === 'project') {
      heading.append(uiElement('strong', '', 'Choose a project'), uiElement('span', '', 'Its work items open here. Change it later from the header.'));
      chooserList = jiraChoiceList({
        label: 'Projects', placeholder: 'Find a project', current: config.project, empty: 'No projects were found for this account.',
        rows: async () => { if (!projects) await loadProjects(false); return projects || []; },
        describe: projectRows,
        onPick: item => { config.project = item.key; layoutChanged(); reload(); },
        footer: { label: 'Show All Projects', icon: 'project', keep: true, run: () => { projects = null; allProjects = true; chooserList.load(); } },
      });
    } else {
      heading.append(uiElement('strong', '', 'Choose a board'), uiElement('span', '', 'Its active sprint, or its open work, shows in status columns.'));
      chooserList = jiraChoiceList({
        label: 'Boards', placeholder: 'Find a board', current: config.board, empty: 'No boards were found for this account.',
        rows: async () => sortedBoards(await loadBoards(false)), describe: boardRows, onPick: chooseBoard,
      });
    }
    chooser.replaceChildren(heading, chooserList.element);
    chooserList.load();
  }

  function hideChooser() {
    if (!chooserKind) return;
    chooserKind = '';
    chooserList?.cancel();
    chooserList = undefined;
    chooser.replaceChildren();
  }

  // ---- Listing ----

  function matches(row, query) {
    if (!query) return true;
    return [row.key, row.summary, row.status, row.type, row.assignee, row.reporter, row.priority, ...row.labels].some(value => value && value.toLowerCase().includes(query));
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    items = data.filter(row => matches(row, query) && (!boardMode() || !assignees.size || assignees.has(row.assignee || '')));
    if (resetScroll) viewport.scrollTop = 0;
    focusIndex = items.findIndex(row => row.key === selected);
    spacer.style.height = items.length * jiraRowHeight + 'px';
    newItem.disabled = !info;
    openSite.disabled = !info?.url;
    arrange();
    const choosing = !problem && info && ((config.view === 'project' && !config.project) || (boardMode() && !config.board));
    if (choosing) showChooser(config.view === 'project' ? 'project' : 'board');
    else hideChooser();
    list.hidden = boardMode() || Boolean(choosing);
    board.element.hidden = !boardMode() || Boolean(choosing);
    chooser.hidden = !choosing;
    describe(query);
    if (boardMode()) {
      renderPeople();
      board.render({ items, statuses: columnStatuses, selected, pending: busy, collapsed: column => collapsed.get(column.name) ?? defaultCollapsed(column) });
    }
    renderDetails();
    schedule();
  }

  function renderPeople() {
    const names = new Map();
    for (const row of data) names.set(row.assignee || '', (names.get(row.assignee || '') || 0) + 1);
    const sorted = [...names.entries()].sort((a, b) => (a[0] === '') - (b[0] === '') || b[1] - a[1]).slice(0, 12);
    for (const name of [...assignees]) if (!names.has(name)) assignees.delete(name);
    people.replaceChildren(...sorted.map(([name, count]) => {
      const node = button('', () => {
        if (assignees.has(name)) assignees.delete(name); else assignees.add(name);
        rebuild(false);
      }, (name || 'Unassigned') + ' · ' + count + (count === 1 ? ' work item' : ' work items'));
      node.className = 'jira-person';
      node.setAttribute('aria-pressed', String(assignees.has(name)));
      node.append(jiraAvatar(name));
      return node;
    }));
    people.hidden = config.mine || sorted.length < 2;
    people.dataset.filtered = String(assignees.size > 0);
    const sprintText = sprint ? jiraSprintDates(sprint) + (sprint.goal ? ' · ' + sprint.goal : '') : boardEntry && sprintList === null ? 'No sprints: open work and the last two weeks of done' : '';
    sprintInfo.textContent = sprintText;
    sprintInfo.title = sprint?.goal ? 'Sprint goal: ' + sprint.goal : sprintText;
  }

  function describe(query) {
    const text = info && !problem ? info.site : '';
    if (summary.textContent !== text) summary.textContent = text;
    summary.title = info ? 'Signed in' + (info.email ? ' as ' + info.email : '') : '';
    const target = boardMode() ? boardState : state;
    const other = boardMode() ? state : boardState;
    other.hide();
    if (problem) {
      // Problems show over the list, which takes the body while one is shown.
      list.hidden = false;
      board.element.hidden = true;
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
        state.show({ symbol: 'warning', tone: 'error', title: 'Not found', detail, actions: boardMode() ? [retry, button('Choose a Board', () => { config.board = ''; config.boardName = ''; layoutChanged(); reload(); })] : [retry] });
      } else if (code === 'RATELIMIT') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Jira rate limit reached', detail: 'Wait a few minutes, then choose Retry.', actions: [retry] });
      } else if (code === 'OFFLINE') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Could not reach Jira', detail, actions: [retry] });
      } else {
        state.show({ symbol: 'warning', tone: 'error', title: 'Jira could not be read', detail, actions: [retry] });
      }
    } else if (!info || ((config.view === 'project' && !config.project) || (boardMode() && !config.board))) {
      if (!info) target.show({ symbol: 'ticket', tone: 'loading', title: 'Reading the Jira sign-in…' });
      else target.hide();
    } else if (config.view === 'jql' && !config.jql) {
      state.show({ symbol: 'search', title: 'Search with JQL', detail: 'Write a query above and press Enter.', actions: [button('Assigned to Me', () => { jqlInput.value = 'assignee = currentUser() ORDER BY updated DESC'; jqlBar.requestSubmit(); })] });
    } else if (loaded !== loadKey()) {
      target.show({ symbol: boardMode() ? 'board' : 'ticket', tone: 'loading', title: boardMode() ? 'Reading the board…' : 'Reading work items…' });
    } else if (items.length) {
      target.hide();
    } else if (query || (boardMode() && assignees.size)) {
      target.show({ symbol: 'search', title: 'No matches', detail: query ? 'Nothing matches “' + query + '”.' : 'No work items for the chosen people.', actions: [button('Clear Filter', () => { search.value = ''; assignees.clear(); rebuild(true); search.focus(); })] });
    } else if (boardMode()) {
      const where = sprint ? sprint.name : boardEntry?.name || 'this board';
      boardState.show({ symbol: 'board', title: config.mine ? 'Nothing in ' + where + ' is assigned to you' : 'No work items in ' + where, detail: config.mine ? 'Show everyone’s work or choose another sprint.' : 'Choose another sprint or board, or Refresh.',
        actions: [...(config.mine ? [button('Show Everyone', () => mineButton.click())] : []), button('New Work Item…', () => openForm())] });
    } else {
      const open = config.done ? '' : 'open ';
      const title = { assigned: 'No ' + open + 'work items assigned to you', reported: 'No ' + open + 'work items reported by you', project: 'No ' + open + 'work items in ' + config.project, jql: 'No work items match the query' }[config.view];
      state.show({ symbol: 'ticket', title, detail: config.view === 'jql' ? 'Change the query or Refresh.' : 'Show done work items or Refresh.', actions: info ? [button('New Work Item…', () => openForm())] : [] });
    }
    if (more && !problem && items.length) {
      status.set(boardMode() ? 'Showing the first 500 work items of the board.' : 'Showing the first 100 work items. Narrow the view or the query to see the rest.', 'notice');
      noticeShown = true;
    } else if (noticeShown) {
      status.set('');
      noticeShown = false;
    }
  }

  function rowParts(row) {
    const main = uiElement('span', 'jira-row-main');
    const line = uiElement('span', 'jira-row-title');
    line.append(uiElement('span', 'jira-key', row.key), uiElement('span', 'github-title-text', row.summary || '(no summary)'));
    const labels = uiElement('span', 'jira-row-labels');
    for (const label of row.labels.slice(0, 2)) labels.append(uiElement('span', 'jira-chip', label));
    main.append(line, labels);
    const side = uiElement('span', 'jira-row-side');
    side.append(jiraPriorityIcon(row.rank, row.priority), jiraLozenge(row.status, row.category), jiraAvatar(row.assignee));
    return [jiraTypeIcon(row.kind, row.type), main, side];
  }

  function draw() {
    frame = undefined;
    if (!visible || boardMode()) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / jiraRowHeight) - 3);
    const count = Math.max(0, Math.min(items.length - first, Math.ceil(viewportHeight / jiraRowHeight) + 7));
    windowRows.style.transform = 'translateY(' + first * jiraRowHeight + 'px)';
    list.removeAttribute('aria-activedescendant');
    for (let i = 0; i < count; i++) {
      if (!pool[i]) {
        const node = uiElement('div', 'github-row jira-row');
        node.setAttribute('role', 'option');
        node.addEventListener('click', () => { choose(Number(node.dataset.index)); list.focus({ preventScroll: true }); });
        node.addEventListener('dblclick', () => openUrl(items[Number(node.dataset.index)]?.url));
        node.addEventListener('contextmenu', event => {
          event.preventDefault();
          choose(Number(node.dataset.index));
          rowMenu(selectedItem(), event.clientX, event.clientY);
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
      node.setAttribute('aria-label', [row.key, row.summary, row.status, row.assignee || 'Unassigned'].join(', '));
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
    focusIndex = index;
    if (scroll) {
      const top = index * jiraRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + jiraRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + jiraRowHeight - viewportHeight;
    }
    select(row.key);
  }

  function select(key) {
    const changed = selected !== key;
    selected = key;
    if (changed) {
      closeForm();
      lightbox?.close();
      detailProblem = undefined;
      details.scrollTop = 0;
    }
    if (boardMode()) rebuild(false);
    else {
      renderDetails();
      schedule();
    }
    if (changed || !cache.has(key)) loadDetail();
  }

  // A board card opens the work item beside the board; Enter moves focus into it.
  function openItem(key, focusDetails) {
    select(key);
    if (focusDetails) requestAnimationFrame(() => details.querySelector('.jira-status-button, button')?.focus());
  }

  function closeDetails() {
    if (!selected) return;
    const key = selected;
    selected = undefined;
    lightbox?.close();
    rebuild(false);
    if (boardMode()) board.focusCard(key, false);
    else list.focus({ preventScroll: true });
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
      if (boardMode()) {
        await loadBoard(token, manual, key === loaded);
        if (token !== loadToken || !live()) return;
        loaded = config.board ? key : null;
      } else if ((config.view === 'project' && !config.project) || (config.view === 'jql' && !config.jql)) {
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
        previews.retry();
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
    if (config.project && !projects && config.view === 'project') loadProjects(false);
    rebuild(false);
    if (!problem && selected && selectedItem()) loadDetail();
  }

  // The board, its sprints (when it has them) and the chosen sprint's work items, or the board project's.
  // Reading the same board again keeps its cards until the new ones arrive, so a card dragged meanwhile
  // (just after another move, while the board reloads) still moves.
  async function loadBoard(token, manual, same) {
    if (!same) {
      data = [];
      more = false;
    }
    if (!config.board) {
      boardEntry = undefined;
      sprint = undefined;
      await loadBoards(manual);
      return;
    }
    const rows = await loadBoards(manual || (boards && !boards.some(row => row.id === config.board)));
    if (token !== loadToken) return;
    boardEntry = rows.find(row => row.id === config.board);
    if (!boardEntry) throw new Error('NOTFOUND: The board ' + (config.boardName || config.board) + ' is no longer available. Choose another board.');
    if (config.boardName !== boardEntry.name) {
      config.boardName = boardEntry.name;
      layoutChanged();
    }
    if (manual || sprintsFor !== boardEntry.id) {
      sprintList = await api.jiraSprints(boardEntry.id);
      if (token !== loadToken) return;
      sprintsFor = boardEntry.id;
    }
    sprint = sprintList?.length ? (config.sprint !== 'active' && sprintList.find(row => row.id === config.sprint)) || sprintList.find(row => row.state === 'active') || sprintList[0] : undefined;
    const result = await api.jiraBoardItems({ board: boardEntry.id, ...(sprint ? { sprint: sprint.id } : {}), mine: config.mine });
    if (token !== loadToken) return;
    data = result.items;
    more = result.more;
    columnStatuses = [];
    if (data.length) {
      // Statuses seen across the project give the board its empty columns too.
      const statuses = await api.jiraStatuses(data[0].key).catch(() => []);
      if (token !== loadToken) return;
      const projectsOnBoard = new Set(data.map(row => row.project));
      columnStatuses = projectsOnBoard.size === 1 ? statuses : [];
    }
  }

  async function loadProjects(all) {
    if (!live() && projects) return;
    try {
      const rows = await api.jiraProjects({ all: all || allProjects });
      if (disposed) return;
      projects = rows;
      allProjects = all || allProjects;
    } catch (error) {
      if (!disposed) status.set(jiraProblem(error).text, 'error');
    }
    if (live()) arrange();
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

  // ---- Work item view ----

  function attachmentContext(item, detail) {
    return {
      item: item.key, attachments: detail?.attachments || [], previews: previewNotice ? null : previews,
      open: entry => openUrl(info?.site ? 'https://' + info.site + '/rest/api/3/attachment/content/' + entry.id : item.url),
      view: entry => {
        const images = (detail?.attachments || []).filter(file => file.image);
        lightbox?.close();
        lightbox = jiraLightbox(host, {
          item: item.key, images, index: Math.max(0, images.indexOf(entry)), previews,
          open: file => openUrl(info?.site ? 'https://' + info.site + '/rest/api/3/attachment/content/' + file.id : item.url),
          onClose: () => { lightbox = undefined; },
        });
      },
    };
  }

  function previewSignIn() {
    if (!info?.site) return;
    if (!settings.browserBlock) {
      status.set('Image previews use a Browser block’s Atlassian sign-in. Turn on Browser blocks in Settings → Library first.', 'notice', ['Open Settings', () => $('preferences').showModal()]);
      return;
    }
    addWidget(tab, widgetRecord('browser', browserConfig({ url: 'https://' + info.site + '/' }), executionContext('local')));
    status.set('Sign in to Atlassian in the Browser block, then choose Retry Previews.', 'notice');
  }

  function previewNoticeNode() {
    const node = uiElement('div', 'jira-preview-notice');
    node.append(icon('image'), uiElement('span', '', 'Image previews need an Atlassian sign-in in a Browser block.'));
    const signInButton = button('Sign In for Previews', () => previewSignIn(), 'Open ' + (info?.site || 'Jira') + ' in a Browser block to sign in');
    const retry = button('Retry Previews', () => { previews.retry(); previewNotice = false; renderDetails(); });
    node.append(signInButton, retry);
    return node;
  }

  function detailField(list, term, value) {
    if (!value) return;
    const row = uiElement('div', 'jira-field');
    row.append(uiElement('dt', '', term));
    const dd = uiElement('dd');
    if (value instanceof Node) dd.append(value);
    else {
      dd.textContent = value;
      dd.title = value;
    }
    row.append(dd);
    list.append(row);
  }

  // A date with how long ago it was: "Dec 6, 2026 · 9d".
  function stamp(time) {
    if (!Number.isFinite(time)) return '';
    const node = uiElement('span', 'jira-stamp');
    node.append(uiElement('span', '', jiraDate(time)), uiElement('small', '', githubAge(time)));
    node.title = jiraDate(time, true);
    return node;
  }

  function person(name, fallback) {
    const node = uiElement('span', 'jira-person-line');
    node.append(jiraAvatar(name, 'small'), uiElement('span', '', name || fallback));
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
    if (!row) return details.replaceChildren();
    const detail = cache.get(row.key);
    const item = detail || row;
    const pending = busy.has(row.key);
    const focused = details.contains(document.activeElement) ? document.activeElement : null;
    const keep = focused?.matches('textarea') ? focused : null;
    const scroll = details.scrollTop;

    // Head: where the item sits, its summary, and its status and actions.
    const head = uiElement('header', 'jira-detail-head');
    const crumbs = uiElement('div', 'jira-crumbs');
    crumbs.append(jiraProjectTile(item.project), uiElement('span', 'jira-crumb', detail?.projectName || projectLabel(item.project)));
    if (detail?.parent) {
      crumbs.append(uiElement('span', 'jira-crumb-sep', '/'));
      const parent = button(detail.parent, () => {
        const listed = data.find(entry => entry.key === detail.parent);
        if (listed) select(listed.key); else openUrl('https://' + info.site + '/browse/' + detail.parent);
      }, detail.parentSummary ? detail.parent + ' · ' + detail.parentSummary : 'Open ' + detail.parent);
      parent.className = 'jira-crumb-link';
      crumbs.append(parent);
    }
    crumbs.append(uiElement('span', 'jira-crumb-sep', '/'), jiraTypeIcon(item.kind, item.type));
    const keyButton = button(item.key, () => copyValue(item.key, 'key'), 'Copy ' + item.key);
    keyButton.className = 'jira-crumb-link jira-crumb-key';
    crumbs.append(keyButton);
    const close = toolButton('close', boardMode() ? 'Close (Esc)' : 'Close details (Esc)', () => closeDetails());
    close.classList.add('jira-detail-close');
    const top = uiElement('div', 'jira-detail-top');
    top.append(crumbs, close);
    const title = uiElement('h3', 'jira-detail-title', item.summary || '(no summary)');
    const bar = uiElement('div', 'jira-detail-bar');
    const statusButton = jiraLozenge(item.status || jiraStates[item.category], item.category, 'button');
    statusButton.classList.add('jira-status-button');
    statusButton.type = 'button';
    statusButton.title = 'Move ' + item.key + ' to another status';
    statusButton.setAttribute('aria-haspopup', 'menu');
    statusButton.append(icon('down'));
    statusButton.onclick = () => transitionMenu(item, statusButton);
    statusButton.disabled = pending;
    const assignButton = button('', () => assign(item, item.assignee ? 'none' : '@me'), item.assignee ? 'Remove the assignee' : 'Assign ' + item.key + ' to yourself');
    assignButton.className = 'jira-quiet';
    assignButton.append(icon('person'), uiElement('span', '', item.assignee ? 'Unassign…' : 'Assign to Me'));
    assignButton.disabled = pending;
    const tools = uiElement('span', 'jira-detail-tools');
    tools.append(toolButton('link', 'Copy Link', () => copyValue(item.url, 'link')), toolButton('external', 'Open in Browser', () => openUrl(item.url)),
      toolButton('options', 'More Actions', event => rowMenu(item, ...menuPoint(tools.lastChild))));
    bar.append(statusButton, assignButton, tools);
    head.append(top, title, bar);

    // Body: description, attachments and activity, with the fields beside them on wide panes.
    const main = uiElement('div', 'jira-detail-main');
    const context = attachmentContext(item, detail);
    if (detailProblem) main.append(uiElement('p', 'github-detail-error', detailProblem));
    else if (!detail) main.append(uiElement('p', 'jira-loading', 'Reading details…'));
    if (detail) {
      const description = uiElement('section', 'jira-section');
      description.append(uiElement('h4', 'jira-section-title', 'Description'), jiraRich(detail.descriptionTree, context, 'No description.'));
      main.append(description);
      if (detail.attachments.length) {
        main.append(jiraAttachments(detail.attachments, { ...context, notice: previewNotice && detail.attachments.some(file => file.image) ? previewNoticeNode() : null }));
      }
      main.append(activitySection(item, detail, context));
    }
    const side = uiElement('aside', 'jira-detail-side');
    const fields = uiElement('dl', 'jira-fields');
    detailField(fields, 'Assignee', person(item.assignee, 'Unassigned'));
    detailField(fields, 'Reporter', item.reporter ? person(item.reporter) : '');
    if (item.priority) {
      const priority = uiElement('span', 'jira-person-line');
      priority.append(jiraPriorityIcon(item.rank, item.priority), uiElement('span', '', item.priority));
      detailField(fields, 'Priority', priority);
    }
    const type = uiElement('span', 'jira-person-line');
    type.append(jiraTypeIcon(item.kind, item.type), uiElement('span', '', item.type || 'Task'));
    detailField(fields, 'Type', type);
    if (item.labels.length) {
      const chips = uiElement('span', 'jira-chips');
      for (const label of item.labels) chips.append(uiElement('span', 'jira-chip', label));
      detailField(fields, 'Labels', chips);
    }
    if (boardMode() && sprint) detailField(fields, 'Sprint', sprint.name);
    if (detail) {
      detailField(fields, 'Created', stamp(detail.created));
      detailField(fields, 'Updated', stamp(detail.updated));
    }
    side.append(uiElement('h4', 'jira-section-title', 'Details'), fields);
    const grid = uiElement('div', 'jira-detail-grid');
    grid.append(main, side);
    details.replaceChildren(head, grid);
    details.scrollTop = scroll;
    if (keep) {
      const box = details.querySelector('textarea');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }

  function activitySection(item, detail, context) {
    const section = uiElement('section', 'jira-section jira-activity');
    const shown = detail.comments.length;
    const head = uiElement('h4', 'jira-section-title');
    head.append(uiElement('span', '', 'Activity'), uiElement('span', 'jira-count', detail.commentTotal > shown ? shown + ' of ' + detail.commentTotal : String(shown)));
    section.append(head);
    const thread = uiElement('ol', 'jira-thread');
    for (const entry of detail.comments) {
      const node = uiElement('li', 'jira-comment');
      const meta = uiElement('div', 'jira-comment-meta');
      meta.append(uiElement('strong', '', entry.author || 'Someone'), jiraWhen(entry.created));
      if (entry.updated && entry.created && entry.updated - entry.created > 60000) meta.append(uiElement('span', 'jira-edited', 'edited'));
      const content = uiElement('div', 'jira-comment-body');
      content.append(meta, jiraRich(entry.tree, context, entry.body ? undefined : '(empty comment)'));
      node.append(jiraAvatar(entry.author), content);
      thread.append(node);
    }
    if (!shown) thread.append(uiElement('li', 'jira-empty', 'No comments yet.'));
    section.append(thread, composer(item));
    return section;
  }

  function composer(item) {
    const node = uiElement('div', 'jira-composer');
    const box = uiElement('textarea', 'jira-composer-box');
    box.name = 'jira-comment';
    box.autocomplete = 'off';
    box.rows = 2;
    box.maxLength = 16000;
    box.placeholder = 'Add a comment…';
    box.setAttribute('aria-label', 'Comment on ' + item.key);
    box.value = drafts.get(item.key) || '';
    const post = Object.assign(button('Comment', () => comment(item, box), 'Post the comment (Ctrl+Enter)'), { className: 'primary' });
    post.disabled = !box.value.trim() || busy.has(item.key);
    const grow = () => {
      box.style.height = 'auto';
      box.style.height = Math.min(240, box.scrollHeight + 2) + 'px';
    };
    box.addEventListener('input', () => {
      if (box.value) drafts.set(item.key, box.value); else drafts.delete(item.key);
      if (drafts.size > 50) drafts.delete(drafts.keys().next().value);
      post.disabled = !box.value.trim() || busy.has(item.key);
      grow();
    });
    box.addEventListener('keydown', event => {
      if (event.key === 'Enter' && primaryKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!post.disabled) post.click();
      }
    });
    const foot = uiElement('div', 'jira-composer-foot');
    foot.append(uiElement('span', 'jira-hint', shortcutLabel('Ctrl+Enter') + ' to post · plain text'), post);
    const field = uiElement('div', 'jira-composer-field');
    field.append(box, foot);
    node.append(jiraAvatar(info?.email ? info.email.split('@')[0].replace(/[._-]+/g, ' ') : ''), field);
    if (box.value) requestAnimationFrame(grow);
    return node;
  }

  // ---- Actions ----

  function openUrl(url) {
    if (url) window.jov.openLink(url).catch(error => status.set(errorText(error), 'error'));
  }

  function copyValue(value, label) {
    if (!value) return;
    window.jov.writeClipboard(value).then(() => { if (live()) status.set('Copied the ' + label + '.'); }).catch(error => status.set(errorText(error), 'error'));
  }

  const menuPoint = node => {
    const box = (node?.isConnected ? node : details).getBoundingClientRect();
    return [box.left, box.bottom + 2];
  };

  // Runs one change; the work item's actions are disabled meanwhile and the list is read again after it.
  async function change(key, work, done, undo) {
    if (busy.has(key) || !live()) return;
    busy.add(key);
    rebuild(false);
    try {
      const result = await work();
      if (signal.aborted) return;
      if (result === false) {
        status.set('');
        undo?.();
      } else {
        status.set(done);
        // The details stay on screen until the read after the change replaces them.
        cache.delete(key);
        await load(false);
      }
    } catch (error) {
      if (signal.aborted) return;
      undo?.();
      status.set(jiraProblem(error).text, 'error');
    } finally {
      busy.delete(key);
      if (!signal.aborted) rebuild(false);
    }
  }

  // Statuses used in the project; Jira refuses a move its workflow does not allow.
  async function transitionMenu(item, anchor, point) {
    if (busy.has(item.key)) return;
    const [x, y] = point || menuPoint(anchor);
    status.set('Reading statuses…');
    try {
      const rows = (await api.jiraStatuses(item.key)).filter(entry => entry.name !== item.status);
      if (!live()) return;
      status.set('');
      if (!rows.length) return status.set('No other statuses were found in ' + item.project + '.', 'notice');
      showMenu($('widget-menu'), rows.map(entry => actionRow(entry.category === 'done' ? 'check' : 'move', entry.name, () => transition(item, entry), jiraStates[entry.category])), x, y);
    } catch (error) {
      if (live()) status.set(jiraProblem(error).text, 'error');
    }
  }

  // Moves the item at once (on the board) and back again if Jira refuses.
  function transition(item, target) {
    const row = data.find(entry => entry.key === item.key);
    const before = row && { status: row.status, category: row.category };
    if (row) Object.assign(row, { status: target.name, category: target.category });
    status.set('Moving ' + item.key + ' to ' + target.name + '…');
    change(item.key, () => api.jiraTransition(item.key, target.name), 'Moved ' + item.key + ' to ' + target.name + '.', () => {
      if (row) Object.assign(row, before);
    });
  }

  function move(key, column) {
    const row = data.find(entry => entry.key === key);
    if (!row || busy.has(key)) return;
    transition(row, { name: column.name, category: column.category });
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

  function rowMenu(row, x, y) {
    if (!row) return;
    showMenu($('widget-menu'), [
      actionRow('external', 'Open in Browser', () => openUrl(row.url)),
      actionRow('move', 'Move to…', () => transitionMenu(row, null, [x, y])),
      row.assignee ? actionRow('person', 'Unassign…', () => assign(row, 'none')) : actionRow('person', 'Assign to Me', () => assign(row, '@me')),
      actionRow('stack', 'Copy Key', () => copyValue(row.key, 'key')),
      actionRow('link', 'Copy Link', () => copyValue(row.url, 'link')),
    ], x, y);
  }

  function cardMenu(key, x, y, moveOnly) {
    const row = data.find(entry => entry.key === key);
    if (!row) return;
    if (moveOnly) transitionMenu(row, null, [x, y]);
    else rowMenu(row, x, y);
  }

  // Sign-in belongs to acli: a command block runs it once (never again on restore). It asks for the site.
  function signIn() {
    launchCommand({ name: 'Jira sign-in', command: 'acli jira auth login --web', profile: defaultShellProfile });
  }

  // ---- New work item ----

  const formFields = {};
  async function openForm() {
    if (!info || !live()) return;
    status.set('');
    lightbox?.close();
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
    const heading = uiElement('h3', 'jira-detail-title', 'New work item');
    const error = uiElement('p', 'github-detail-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const preferred = boardMode() ? boardEntry?.project : config.project || selectedItem()?.project;
    let projectKey = projects.some(row => row.key === preferred) ? preferred : projects[0].key;
    const projectButton = jiraChip('Project', chip => pickProject(chip, entry => {
      projectKey = entry.key;
      setProject();
      readTypes();
    }));
    const setProject = () => projectButton.set(jiraProjectTile(projectKey), projectLabel(projectKey) + ' · ' + projectKey, 'Project ' + projectKey + '. Choose another project.');
    setProject();
    const typeChoice = uiSelect('Work type', [], undefined);
    const summaryInput = uiElement('input');
    summaryInput.name = 'jira-summary';
    summaryInput.autocomplete = 'off';
    summaryInput.maxLength = 255;
    summaryInput.placeholder = 'What needs to be done?';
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
    const field = (label, control, tag = 'label') => {
      const node = uiElement(tag, 'github-field');
      node.append(uiElement('span', '', label), control);
      return node;
    };
    async function readTypes() {
      const project = projectKey;
      typeChoice.disabled = create.disabled = true;
      typeChoice.replaceChildren(new Option('Reading…', ''));
      try {
        const types = await api.jiraTypes(project);
        if (form.hidden || projectKey !== project) return;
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
    Object.assign(formFields, { project: () => projectKey, typeChoice, summaryInput, text, mine, create, error });
    form.replaceChildren(heading, field('Project', projectButton, 'div'), field('Work type', typeChoice), field('Summary', summaryInput), field('Description', text), mine, error, uiActions(create, cancel));
    readTypes();
    summaryInput.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const { project, typeChoice, summaryInput, text, mine, create, error } = formFields;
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
      const created = await api.jiraCreate({ project: project(), type: typeChoice.value, summary: summaryInput.value, description: text.value, assignToMe: mine.input.checked });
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
      (boardMode() ? board : list).focus({ preventScroll: true });
    } else if (event.key === 'Enter' && primaryKey(event)) {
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
      details.querySelector('.jira-status-button, button')?.focus();
      return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const node = pool.find(item => !item.hidden && Number(item.dataset.index) === current);
      const box = (node || list).getBoundingClientRect();
      rowMenu(selectedItem(), box.left + 24, box.top + Math.min(box.height, jiraRowHeight));
      return;
    }
    const page = Math.max(1, Math.floor(viewportHeight / jiraRowHeight));
    const indices = { ArrowDown: current + 1, ArrowUp: current < 0 ? 0 : current - 1, Home: 0, End: items.length - 1, PageUp: current - page, PageDown: current + page };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    choose(Math.min(items.length - 1, Math.max(0, indices[event.key])), true);
  });
  details.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.target.matches('textarea, input')) return;
    event.preventDefault();
    event.stopPropagation();
    closeDetails();
  });
  search.addEventListener('input', () => rebuild(true));
  search.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (boardMode()) return board.focus();
    list.focus();
    if (focusIndex < 0) choose(0, true);
  });
  pane.addEventListener('keydown', event => {
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const view = { 1: 'board', 2: 'assigned', 3: 'reported', 4: 'project', 5: 'jql' }[chordKey(event)];
      if (!view) return;
      event.preventDefault();
      setView(view);
    } else if (primaryKey(event) && event.altKey && !event.shiftKey && chordKey(event) === 'n') {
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
    (boardMode() ? board : list).focus({ preventScroll: true });
  };
  pane.addEventListener('jira-command', onCommand);

  arrange();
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
      picker.close();
      lightbox?.close();
      previews.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = undefined;
    },
    focus: () => (boardMode() ? board : list).focus({ preventScroll: true }),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      loadToken++;
      detailToken++;
      observer.disconnect();
      previews.disconnect();
      lightbox?.close();
      picker.dispose();
      chooserList?.cancel();
      cancelAnimationFrame(frame);
      pane.removeEventListener('jira-command', onCommand);
    },
  };
}
