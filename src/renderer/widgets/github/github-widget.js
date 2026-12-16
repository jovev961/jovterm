'use strict';

// GitHub block: pull requests, issues and Actions runs for the GitHub repository of a folder on this PC or
// on an SSH host, through the GitHub CLI service in src/main/github.js (gh on the host over SSH). gh keeps the sign-in; the block stores only its
// folder and view choices. It reads when shown, on Refresh, after its own changes and when Git reports a
// change in the repository; the only timer re-reads running Actions and pending checks while visible.
const githubRowHeight = 40;
const githubViews = [['pulls', 'Pull requests', 'Pull requests (Alt+1)'], ['issues', 'Issues', 'Issues (Alt+2)'], ['actions', 'Actions', 'Actions runs (Alt+3)'], ['inbox', 'Inbox', 'Notifications (Alt+4)']];
const githubFilters = {
  pulls: [['open', 'Open'], ['mine', 'Created by me'], ['review', 'Review requested'], ['closed', 'Closed']],
  issues: [['open', 'Open'], ['assigned', 'Assigned to me'], ['mine', 'Created by me'], ['closed', 'Closed']],
  actions: [['all', 'All runs'], ['branch', 'This branch']],
  inbox: [['unread', 'Unread'], ['all', 'All']],
};
const githubFilterKey = { pulls: 'prFilter', issues: 'issueFilter', actions: 'runFilter', inbox: 'inboxFilter' };
const githubReasons = {
  review_requested: 'Review requested', approval_requested: 'Approval requested', mention: 'Mentioned', team_mention: 'Team mentioned', assign: 'Assigned',
  author: 'Author', comment: 'Commented', ci_activity: 'Actions', state_change: 'State changed', subscribed: 'Subscribed', manual: 'Subscribed',
  invitation: 'Invitation', security_alert: 'Security alert', security_advisory_credit: 'Advisory credit', member_feature_requested: 'Feature request',
};
// Notifications that raise attention when "Notify while hidden" is on.
const githubAlertReasons = new Set(['review_requested', 'approval_requested', 'mention', 'team_mention', 'assign']);
const githubTypeNames = { PullRequest: 'Pull request', Issue: 'Issue', Release: 'Release', Discussion: 'Discussion', CheckSuite: 'Actions', Commit: 'Commit' };
const githubMergeMethods = [['merge', 'Merge commit'], ['squash', 'Squash and merge'], ['rebase', 'Rebase and merge']];
const githubStateNames = {
  open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed',
  pass: 'Succeeded', fail: 'Failed', pending: 'In progress', cancelled: 'Cancelled', skip: 'Skipped', none: 'No checks', unread: 'Unread', read: 'Read',
};
const githubInstall = platform === 'win32' ? 'winget install --id GitHub.cli' : 'brew install gh';
// Re-read interval for running Actions and pending checks while the block is visible.
let githubPollMs = 30000;
// The Inbox is read again every minute while shown (GitHub's suggested interval), and every five minutes
// while hidden only when "Notify while hidden" is on.
let githubInboxMs = 60000;
let githubWatchMs = 300000;

function registerGithubWidget() {
  registerWidget('github', {
    label: 'GitHub', short: 'github', icon: 'pullRequest', contexts: ['local', 'ssh'], settings: true,
    contextFor: fileContext,
    heading: config => [config.remote ? 'GitHub · ' + config.remote.name : 'GitHub', 'pullRequest'],
    validate: config => ({
      ...(sshRemote(config?.remote) ? { remote: sshRemote(config.remote) } : {}),
      ...((sshRemote(config?.remote) ? savedRemotePath(config?.directory) : savedFilePath(config?.directory)) ? { directory: sshRemote(config?.remote) ? savedRemotePath(config.directory) : savedFilePath(config.directory) } : {}),
      view: githubViews.some(([view]) => view === config?.view) ? config.view : 'pulls',
      prFilter: githubFilters.pulls.some(([value]) => value === config?.prFilter) ? config.prFilter : 'open',
      issueFilter: githubFilters.issues.some(([value]) => value === config?.issueFilter) ? config.issueFilter : 'open',
      runFilter: config?.runFilter === 'branch' ? 'branch' : 'all',
      githubRemote: typeof config?.githubRemote === 'string' && /^[\w.-]{1,100}$/.test(config.githubRemote) ? config.githubRemote : '',
      mergeMethod: githubMergeMethods.some(([value]) => value === config?.mergeMethod) ? config.mergeMethod : 'merge',
      deleteBranch: config?.deleteBranch === true,
      logMode: config?.logMode === 'full' ? 'full' : 'failed',
      inboxFilter: config?.inboxFilter === 'all' ? 'all' : 'unread',
      notifyHidden: config?.notifyHidden === true,
    }),
    create: initializeGithub,
    launch: () => openGithubWidget(active, localTerminalDirectory(active) || currentProject()?.directory),
  });
}

function githubRecord(config) {
  const validated = widgetRegistry.get('github').validate(config);
  return widgetRecord('github', validated, fileContext(validated));
}

// Reuses a GitHub block in the tab on the same connection that shows the folder's repository, or opens one.
// Over SSH, `directory` is a path on the host.
function openGithubWidget(tab = active, directory, view, remote) {
  remote = sshRemote(remote);
  const key = remote ? sshFileKey(remote) : '';
  const existing = [...tab.page.querySelectorAll('.pane')].find(pane => {
    const record = workspaceWidgets.get(pane)?.record;
    if (record?.type !== 'github' || (record.config.remote ? sshFileKey(record.config.remote) : '') !== key) return false;
    const root = record.config.directory;
    return !directory || !root || gitPathInside(directory, root, remote);
  });
  if (existing) {
    focusPane(tab, existing);
    return existing;
  }
  return addWidget(tab, githubRecord({ ...(directory ? { directory } : {}), ...(view ? { view } : {}), ...(remote ? { remote } : {}) }));
}

// The GitHub service a block calls. On an SSH host every call first opens this block's lease on the host
// (once, checking for gh there); the lease ends with the block. Folder ids there are `ssh://<key><path>`.
function githubService(remote, signal) {
  const calls = Object.entries(window.jov).filter(([name, action]) => /^github[A-Z]/.test(name) && !/^githubSsh/.test(name) && typeof action === 'function');
  if (!remote) return { remote: null, info: null, connect: async () => null, ...Object.fromEntries(calls) };
  const lease = crypto.randomUUID();
  let pending;
  const service = {
    remote, info: null,
    connect() {
      pending ||= window.jov.githubSshConnect(lease, remote).then(info => { service.info = info; return info; }, error => { pending = undefined; throw error; });
      return pending;
    },
  };
  for (const [name, action] of calls) {
    service[name] = name === 'githubCancel' ? action : async (...args) => { await service.connect(); return action(...args); };
  }
  signal?.addEventListener('abort', () => { window.jov.githubSshRelease(lease).catch(() => {}); }, { once: true });
  return service;
}

// Palette entries reuse the block in view, or open one for the tab's terminal folder.
function githubCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.github-block')];
  const view = githubViews.some(([value]) => value === action) ? action : undefined;
  const pane = panes.includes(active.current) ? active.current : panes[0] || openGithubWidget(active, localTerminalDirectory(active) || currentProject()?.directory, view);
  focusPane(active, pane);
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('github-command', { detail: action })));
}

// main prefixes the failures the block shows as states.
function githubProblem(error) {
  const text = errorText(error);
  const code = /^(NOGH|NOAUTH|NOTGITHUB|NOTFOUND|RATELIMIT|OFFLINE|PENDINGLOG|NOPUSH|NOTREPO): /.exec(text)?.[1];
  if (!code && /does not have access|Choose the folder with Browse/.test(text)) return { code: 'NOACCESS', text };
  return { code, text: code ? text.slice(code.length + 2) : text };
}

// "4m", "3h", "2d" for the last month, then the date.
function githubAge(time) {
  if (!Number.isFinite(time)) return '';
  const seconds = Math.max(0, (Date.now() - time) / 1000);
  if (seconds < 60) return 'now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
  if (seconds < 30 * 86400) return Math.floor(seconds / 86400) + 'd';
  return compactFileDate(time);
}

function githubDuration(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const seconds = Math.round((end - start) / 1000);
  return seconds < 60 ? seconds + 's' : seconds < 3600 ? Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's' : Math.floor(seconds / 3600) + 'h ' + Math.floor((seconds % 3600) / 60) + 'm';
}

function initializeGithub({ tab, pane, record, signal }) {
  const config = record.config;
  const remote = config.remote;
  const api = githubService(remote, signal);
  const remotePrefix = remote ? 'ssh://' + sshFileKey(remote) : '';
  const locate = directory => (remote && directory ? remotePrefix + directory : directory);
  const serverPath = id => (remote && id?.startsWith(remotePrefix) ? id.slice(remotePrefix.length) || '/' : id);
  pane.classList.add('github-block');
  const host = uiElement('div', 'github-widget');
  const panel = widgetPanel(pane, 'GitHub settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');

  const switcher = uiSegmented('GitHub view', githubViews, config.view, value => setView(value));
  const filter = uiSelect('Filter', [], undefined, value => {
    config[githubFilterKey[config.view]] = value;
    loaded[config.view] = null;
    data[config.view] = [];
    layoutChanged();
    rebuild(true);
    load(false);
  });
  filter.classList.add('github-filter');
  const search = uiElement('input');
  search.type = 'search';
  search.name = 'github-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  const searchField = uiElement('label', 'pane-search');
  searchField.append(icon('search'), search);
  // Over SSH a chip names the host; on This PC the connection choice is a plain header tool.
  const connection = remote ? connectionChip(remote, chip => connectionMenu(chip)) : toolButton('laptop', 'Connection: This PC', () => connectionMenu());
  if (remote) pane.querySelector('.pane-title').after(connection, switcher, filter, searchField);
  else pane.querySelector('.pane-title').after(switcher, filter, searchField);
  const newPull = toolButton('plus', 'New Pull Request (Ctrl+Alt+N)', () => openForm());
  const readAll = toolButton('check', 'Mark All as Read', () => markAllRead());
  const inboxButton = switcher.querySelector('[data-value="inbox"]');
  const openRepository = toolButton('external', 'Open Repository in Browser', () => openUrl(info?.url));
  const refresh = toolButton('refresh', 'Refresh', () => load(true));
  paneTools(pane).append(newPull, readAll, openRepository, ...(remote ? [] : [connection]), refresh, panel.button);

  // Settings: the GitHub remote when there are several, merge choices, the log and the folder.
  const remoteSelect = uiSelect('GitHub remote', [['', 'Automatic']], config.githubRemote, value => {
    config.githubRemote = value;
    layoutChanged();
    cache.clear();
    load(true);
  });
  const remoteSetting = uiSetting('Remote', remoteSelect, 'The repository whose pull requests are shown');
  const methodSelect = uiSelect('Merge method', githubMergeMethods, config.mergeMethod, value => { config.mergeMethod = value; layoutChanged(); renderDetails(); });
  const deleteSwitch = uiSwitch('Delete branch after merge', config.deleteBranch, value => { config.deleteBranch = value; layoutChanged(); }, 'Deletes the branch on GitHub');
  const notifySwitch = uiSwitch('Notify while hidden', config.notifyHidden, value => { config.notifyHidden = value; layoutChanged(); watch(); },
    'Checks every 5 minutes for review requests, mentions and assignments');
  const about = uiElement('p', 'github-about');
  panel.element.append(remoteSetting, uiSetting('Merge method', methodSelect), deleteSwitch, notifySwitch,
    uiActions(button('Choose Repository…', () => chooseFolder(), 'Choose a folder inside a Git repository')), about);

  // List: a virtualized two-line list with a details pane beside it (under it below 640 px).
  const body = uiElement('div', 'github-body');
  const list = uiElement('div', 'github-list');
  list.setAttribute('role', 'listbox');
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
  details.setAttribute('aria-label', 'Selected item');
  details.hidden = true;
  const form = uiElement('form', 'github-form');
  form.setAttribute('aria-label', 'New pull request');
  form.hidden = true;
  body.append(list, details, form);
  // Files changed for one pull request: fills the block in place of the list until Back.
  const review = githubReview({
    api, signal, status, openUrl: url => openUrl(url), markdown: (text, empty) => markdown(text, empty),
    onClose: () => {
      body.hidden = false;
      renderDetails();
      list.focus({ preventScroll: true });
    },
  });
  host.append(panel.element, body, review.element, status.element);
  pane.append(host);

  let visible = false;
  let disposed = false;
  let loadToken = 0;
  let detailToken = 0;
  let info;
  let problem;
  let data = { pulls: [], issues: [], actions: [], inbox: [] };
  let loaded = { pulls: null, issues: null, actions: null, inbox: null };
  let items = [];
  const selected = { pulls: undefined, issues: undefined, actions: undefined, inbox: undefined };
  // Notifications already seen (id → updated), so only new ones raise attention.
  const seen = new Map();
  let seeded = false;
  let watchTimer;
  // Details by view and id. Shown until a fresh read replaces them, so a reload does not blank the pane.
  const cache = new Map();
  const busy = new Set();
  let detailProblem;
  let viewportHeight = 0;
  let focusIndex = -1;
  let frame;
  let timer;
  let changedTimer;
  let removeGitListener;
  let logRequest;
  let logState = { key: undefined, text: '', note: '', reading: false, job: null };
  let draft = { pulls: new Map(), issues: new Map() };
  const pool = [];

  const live = () => visible && !signal.aborted && !disposed;
  const root = () => info?.root || config.directory;
  const keyOf = (view, row) => (view === 'actions' || view === 'inbox' ? row.id : row.number);
  const selectedItem = () => items.find(row => keyOf(config.view, row) === selected[config.view]);

  function directoryToOpen() {
    if (remote) return locate(config.directory);
    return config.directory || localTerminalDirectory(tab) || currentProject()?.directory;
  }

  // Over SSH without a folder yet: the home folder on the host (reached once the lease is open).
  async function folderToRead() {
    const directory = directoryToOpen();
    if (directory || !remote) return directory;
    return locate((await api.connect()).home || '/');
  }

  // The folder the Inbox names its host by: the repository, else the folder on the host, else none (github.com).
  function inboxDirectory() {
    return info?.root ?? (remote ? locate(config.directory || api.info?.home || '/') : null);
  }

  function connectionMenu(anchor) {
    showConnectionMenu(anchor?.isConnected ? anchor : panel.button, remote, choice => {
      if ((choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
      // Folders do not carry over between machines.
      const { remote: _, directory: __, ...settings } = config;
      replaceWidget(tab, pane, githubRecord({ ...settings, ...(choice ? { remote: choice } : {}) }));
    });
  }

  function setFilterOptions() {
    const options = githubFilters[config.view];
    filter.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    filter.value = config[githubFilterKey[config.view]];
    filter.setAttribute('aria-label', { actions: 'Runs to show', issues: 'Issues to show', inbox: 'Notifications to show' }[config.view] || 'Pull requests to show');
  }

  function setView(view) {
    if (!githubFilters[view]) return;
    review.close();
    if (config.view !== view) {
      config.view = view;
      switcher.set(view);
      search.value = '';
      status.set('');
      layoutChanged();
      setFilterOptions();
      closeForm();
      rebuild(true);
      watch();
    }
    // Notifications change on their own: the Inbox is read again whenever it is chosen.
    if (view === 'inbox' || loaded[view] !== config[githubFilterKey[view]]) return load(false);
    arm();
  }

  // ---- Listing ----

  function matches(row, query) {
    if (!query) return true;
    const fields = config.view === 'inbox' ? [row.title, row.repo, githubReasons[row.reason], githubTypeNames[row.type], row.number ? '#' + row.number : '']
      : config.view === 'actions'
      ? [row.title, row.workflow, row.branch, row.event, String(row.number ?? '')]
      : [row.title, row.author, '#' + row.number, String(row.number), row.head || '', row.base || '', ...(row.labels || []).map(label => label.name), ...(row.assignees || [])];
    return fields.some(value => value && value.toLowerCase().includes(query));
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    const view = config.view;
    search.placeholder = view === 'inbox' ? 'Title, repository or reason…' : view === 'actions' ? 'Workflow, branch or title…' : 'Title, number, author or label…';
    search.setAttribute('aria-label', { actions: 'Search runs', issues: 'Search issues', inbox: 'Search notifications' }[view] || 'Search pull requests');
    list.setAttribute('aria-label', githubViews.find(([value]) => value === view)[1]);
    items = data[view].filter(row => matches(row, query));
    if (resetScroll) viewport.scrollTop = 0;
    focusIndex = items.findIndex(row => keyOf(view, row) === selected[view]);
    spacer.style.height = items.length * githubRowHeight + 'px';
    newPull.hidden = view !== 'pulls' || !info;
    readAll.hidden = view !== 'inbox';
    readAll.disabled = !data.inbox.some(row => row.unread);
    openRepository.disabled = !info?.url;
    describe(query);
    renderDetails();
    schedule();
  }

  function describe(query) {
    const view = config.view;
    const text = info && !problem ? info.owner + '/' + info.name + (info.host !== 'github.com' ? ' · ' + info.host : '') : '';
    if (summary.textContent !== text) summary.textContent = text;
    summary.title = info ? 'Remote ' + info.remote + (info.branch ? ' · branch ' + info.branch : '') : '';
    const symbol = { actions: 'workflow', issues: 'issue', inbox: 'bell' }[view] || 'pullRequest';
    if (problem) {
      const retry = Object.assign(button('Retry', () => load(true)), { className: 'primary' });
      const choose = button('Choose Folder…', () => chooseFolder());
      const { code, text: detail } = problem;
      if (code === 'NOFOLDER') {
        state.show({ symbol: 'folderSolid', title: 'Choose a repository folder', detail: 'Choose a folder inside a Git repository with a GitHub remote.', actions: [Object.assign(choose, { className: 'primary' })] });
      } else if (code === 'NOACCESS') {
        state.show({ symbol: 'folderSolid', title: 'Choose the repository folder', detail: 'Allow JovTerm to open ' + directoryToOpen() + '.', actions: [Object.assign(choose, { className: 'primary' })] });
      } else if (code === 'NOTREPO') {
        state.show({ symbol: 'branch', title: 'Not a Git repository', detail: (directoryToOpen() || 'This folder') + ' is not inside a Git repository.', actions: [Object.assign(choose, { className: 'primary' })] });
      } else if (code === 'NOGH' && remote) {
        state.show({ symbol: 'pullRequest', tone: 'error', title: 'GitHub CLI not found on ' + remote.name,
          detail: 'Install gh on the host (see cli.github.com) so the login shell finds it, then choose Retry.', actions: [retry, button('Open Install Guide', () => openUrl('https://github.com/cli/cli#installation'))] });
      } else if (code === 'NOGH') {
        state.show({ symbol: 'pullRequest', tone: 'error', title: 'GitHub CLI not found', detail: 'Install it with ' + githubInstall + ', then choose Retry.',
          actions: [retry, button('Copy Install Command', () => copyValue(githubInstall, 'install command'))] });
      } else if (code === 'NOAUTH') {
        const host = info?.host || 'github.com';
        state.show({ symbol: 'pullRequest', tone: 'error', title: 'Sign in to the GitHub CLI',
          detail: 'gh ' + (remote ? 'on ' + remote.name + ' ' : '') + 'is not signed in to ' + host + '. Sign in in a terminal, then choose Retry.',
          actions: [Object.assign(button('Sign In in Terminal', () => signIn(), 'Run gh auth login in a new terminal block'), { className: 'primary' }), button('Retry', () => load(true))] });
      } else if (code === 'NOTGITHUB') {
        state.show({ symbol: 'remote', tone: 'error', title: 'No GitHub remote', detail,
          actions: [Object.assign(button('Manage Remotes…', () => gitAction('remotes')), { className: 'primary' }), choose] });
      } else if (code === 'NOTFOUND') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Repository not found', detail: 'GitHub does not show this repository to the signed-in account. ' + detail, actions: [retry] });
      } else if (code === 'RATELIMIT') {
        state.show({ symbol: 'warning', tone: 'error', title: 'GitHub rate limit reached', detail: 'Wait a few minutes, then choose Retry.', actions: [retry] });
      } else if (code === 'OFFLINE') {
        state.show({ symbol: 'warning', tone: 'error', title: 'Could not reach GitHub', detail, actions: [retry] });
      } else {
        state.show({ symbol: 'warning', tone: 'error', title: 'GitHub could not be read', detail, actions: [retry, choose] });
      }
    } else if (loaded[view] == null) {
      state.show({ symbol, tone: 'loading',
        title: view === 'inbox' ? 'Reading notifications…' : !info ? 'Reading the repository…' : view === 'actions' ? 'Reading workflow runs…' : view === 'issues' ? 'Reading issues…' : 'Reading pull requests…' });
    } else if (items.length) {
      state.hide();
    } else if (query) {
      state.show({ symbol: 'search', title: 'No matches', detail: 'Nothing matches “' + query + '”.', actions: [button('Clear Search', () => { search.value = ''; rebuild(true); search.focus(); })] });
    } else {
      const empty = {
        pulls: { open: 'No open pull requests', mine: 'No open pull requests by you', review: 'Nothing waiting for your review', closed: 'No closed pull requests' },
        issues: { open: 'No open issues', assigned: 'No open issues assigned to you', mine: 'No open issues by you', closed: 'No closed issues' },
        actions: { all: 'No workflow runs', branch: 'No runs on ' + (info?.branch || 'this branch') },
        inbox: { unread: 'No unread notifications', all: 'No notifications' },
      }[view][config[githubFilterKey[view]]];
      const actions = view === 'pulls' && info ? [button('New Pull Request…', () => openForm())] : [];
      state.show({ symbol, title: empty, detail: view === 'inbox' ? 'Notifications for ' + (info?.host || 'github.com') + ' appear here.' : 'Choose another filter or Refresh.', actions });
    }
  }

  function stateOf(view, row) {
    if (view === 'inbox') return row.unread ? 'unread' : 'read';
    if (view === 'actions') return row.state;
    if (view === 'pulls' && row.state === 'open' && row.draft) return 'draft';
    return row.state;
  }

  function rowParts(row) {
    const view = config.view;
    const glyph = uiElement('span', 'github-glyph');
    glyph.dataset.state = stateOf(view, row);
    const kind = view === 'inbox' ? { PullRequest: 'pullRequest', Issue: 'issue', CheckSuite: 'workflow', Release: 'tag', Commit: 'history' }[row.type] || 'bell' : null;
    glyph.append(icon(kind || (view === 'actions' ? (row.state === 'pass' ? 'check' : row.state === 'fail' ? 'cross' : 'workflow') : view === 'issues' ? 'issue' : 'pullRequest')));
    glyph.title = githubStateNames[glyph.dataset.state] || '';
    glyph.setAttribute('role', 'img');
    glyph.setAttribute('aria-label', glyph.title);
    const main = uiElement('span', 'github-row-main');
    const line = uiElement('span', 'github-row-title');
    line.append(uiElement('span', 'github-title-text', row.title || '(no title)'));
    for (const label of (row.labels || []).slice(0, 3)) {
      const pill = uiElement('span', 'github-label', label.name);
      if (label.color) pill.style.setProperty('--label', '#' + label.color);
      line.append(pill);
    }
    let meta;
    if (view === 'inbox') {
      meta = [row.repo + (row.number ? ' #' + row.number : ''), githubReasons[row.reason], githubAge(row.updated)];
    } else if (view === 'actions') {
      meta = [row.workflow, row.number ? '#' + row.number : '', row.event, row.branch, (row.attempt > 1 ? 'attempt ' + row.attempt + ' · ' : '') + githubAge(row.updated || row.created)];
    } else if (view === 'issues') {
      meta = ['#' + row.number, row.author, row.assignees?.length ? '→ ' + row.assignees.join(', ') : '', githubAge(row.updated)];
    } else {
      meta = ['#' + row.number, row.author, row.head + ' → ' + row.base, row.review === 'approved' ? 'approved' : row.review === 'changes_requested' ? 'changes requested' : '', githubAge(row.updated)];
    }
    main.append(line, uiElement('span', 'github-row-meta', meta.filter(Boolean).join(' · ')));
    const parts = [glyph, main];
    if (view === 'pulls' && row.checks?.state && row.checks.state !== 'none') {
      const checks = uiElement('span', 'github-checks');
      checks.dataset.state = row.checks.state;
      checks.append(icon(row.checks.state === 'pass' ? 'check' : row.checks.state === 'fail' ? 'cross' : 'history'));
      checks.title = checkLine(row.checks);
      checks.setAttribute('role', 'img');
      checks.setAttribute('aria-label', 'Checks: ' + checks.title);
      parts.push(checks);
    }
    return parts;
  }

  function checkLine(checks) {
    return [checks.passing && checks.passing + ' passing', checks.failing && checks.failing + ' failing', checks.pending && checks.pending + ' pending', checks.skipped && checks.skipped + ' skipped'].filter(Boolean).join(' · ') || 'No checks';
  }

  function draw() {
    frame = undefined;
    if (!visible) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / githubRowHeight) - 3);
    const count = Math.max(0, Math.min(items.length - first, Math.ceil(viewportHeight / githubRowHeight) + 7));
    windowRows.style.transform = 'translateY(' + first * githubRowHeight + 'px)';
    list.removeAttribute('aria-activedescendant');
    const current = selected[config.view];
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
      node.id = pane.dataset.id + '-github-row-' + index;
      node.setAttribute('aria-posinset', index + 1);
      node.setAttribute('aria-setsize', items.length);
      const isSelected = keyOf(config.view, row) === current;
      node.setAttribute('aria-selected', String(isSelected));
      node.classList.toggle('focused', index === focusIndex && !isSelected);
      node.dataset.read = String(config.view === 'inbox' && !row.unread);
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
    const key = keyOf(config.view, row);
    const changed = selected[config.view] !== key;
    selected[config.view] = key;
    focusIndex = index;
    if (scroll) {
      const top = index * githubRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + githubRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + githubRowHeight - viewportHeight;
    }
    if (changed) {
      closeForm();
      detailProblem = undefined;
    }
    renderDetails();
    schedule();
    if (changed || !cache.has(config.view + ':' + key)) loadDetail();
  }

  // ---- Reading ----

  async function load(manual) {
    if (!live()) return;
    const token = ++loadToken;
    const view = config.view;
    const filterValue = config[githubFilterKey[view]];
    clearTimeout(timer);
    if (!directoryToOpen() && !remote && view !== 'inbox') {
      problem = { code: 'NOFOLDER' };
      rebuild(false);
      return;
    }
    refresh.disabled = true;
    try {
      const directory = await folderToRead();
      if (token !== loadToken || !live()) return;
      const next = directory ? await readStatus(directory, manual, view === 'inbox') : undefined;
      if (token !== loadToken || !live()) return;
      info = next;
      if (next && config.directory !== serverPath(next.root)) {
        config.directory = serverPath(next.root);
        layoutChanged();
      }
      updateSettings();
      const rows = view === 'inbox' ? await api.githubNotifications(next?.root ?? (remote ? directory : null), filterValue)
        : view === 'actions' ? await api.githubRuns(next.root, filterValue)
        : view === 'issues' ? await api.githubIssues(next.root, filterValue) : await api.githubPullRequests(next.root, filterValue);
      if (token !== loadToken || !live()) return;
      if (view === 'inbox') noteInbox(rows, filterValue);
      data[view] = rows;
      loaded[view] = filterValue;
      problem = undefined;
      if (manual) status.set('');
    } catch (error) {
      if (token !== loadToken || !live()) return;
      problem = githubProblem(error);
      if (problem.code === 'NOTREPO' || problem.code === 'NOACCESS' || problem.code === 'NOTGITHUB') info = undefined;
      data = { pulls: [], issues: [], actions: [], inbox: [] };
      loaded = { pulls: null, issues: null, actions: null, inbox: null };
      status.set('');
    } finally {
      if (token === loadToken) refresh.disabled = false;
    }
    rebuild(false);
    if (!problem && selectedItem()) loadDetail();
    arm();
  }

  // The Inbox needs no repository: without one, or outside a GitHub repository, it reads github.com.
  async function readStatus(directory, manual, optional) {
    try {
      return await api.githubStatus(directory, { refresh: manual === true, remote: config.githubRemote });
    } catch (error) {
      if (optional && ['NOTREPO', 'NOACCESS', 'NOTGITHUB', 'NOTFOUND'].includes(githubProblem(error).code)) return undefined;
      throw error;
    }
  }

  // Visible timers: running workflow runs or pending checks every 30 seconds, the Inbox every minute.
  function arm() {
    clearTimeout(timer);
    timer = undefined;
    if (!live() || problem) return;
    if (config.view === 'inbox') {
      timer = setTimeout(() => load(false), githubInboxMs);
      return;
    }
    const detail = cache.get(config.view + ':' + selected[config.view]);
    const running = config.view === 'actions' ? data.actions.some(row => row.state === 'pending') || detail?.state === 'pending'
      : config.view === 'pulls' && (detail?.checks?.state === 'pending' || data.pulls.some(row => row.checks?.state === 'pending'));
    if (running) timer = setTimeout(() => load(false), githubPollMs);
  }

  async function loadDetail() {
    const row = selectedItem();
    const token = ++detailToken;
    if (!row || !live() || !info || config.view === 'inbox') return;
    const view = config.view;
    const key = view + ':' + keyOf(view, row);
    try {
      const detail = view === 'actions' ? await api.githubRun(info.root, row.id)
        : view === 'issues' ? await api.githubIssue(info.root, row.number) : await api.githubPullRequest(info.root, row.number);
      if (token !== detailToken || !live()) return;
      cache.delete(key);
      cache.set(key, detail);
      if (cache.size > 100) cache.delete(cache.keys().next().value);
      detailProblem = undefined;
    } catch (error) {
      if (token !== detailToken || !live()) return;
      detailProblem = githubProblem(error).text;
    }
    renderDetails();
    if (view === 'actions' && logState.key !== key) loadLog(false);
    arm();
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

  function markdown(text, empty) {
    const node = uiElement('div', 'github-markdown');
    if (text && text.trim()) renderFileMarkdown(node, text);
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
    const view = config.view;
    if (view === 'inbox') return renderNotification(row);
    const key = keyOf(view, row);
    const detail = cache.get(view + ':' + key);
    const item = detail || row;
    const pending = busy.has(view + ':' + key);
    const head = uiElement('div', 'github-detail-head');
    const pill = uiElement('span', 'github-pill', githubStateNames[stateOf(view, item)] || item.state);
    pill.dataset.state = stateOf(view, item);
    const heading = uiElement('h3', 'github-detail-title');
    if (view !== 'actions') heading.append(uiElement('span', 'github-number', '#' + item.number + ' '));
    heading.append(item.title || '(no title)');
    head.append(pill, heading);
    const facts = uiElement('dl', 'github-facts');
    const actions = uiElement('div', 'github-actions');
    const parts = [head, facts, actions];
    const canWrite = info?.canWrite;
    if (view === 'pulls') {
      fact(facts, 'Author', item.author);
      fact(facts, 'Branch', item.head + ' → ' + item.base, true);
      if (detail) {
        fact(facts, 'Changes', detail.changedFiles == null ? '' : '+' + detail.additions + ' −' + detail.deletions + ' · ' + detail.changedFiles + (detail.changedFiles === 1 ? ' file' : ' files'));
        fact(facts, 'Review', { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' }[detail.review] || '');
        fact(facts, 'Reviewers', detail.requested?.join(', '));
        fact(facts, 'Assignees', detail.assignees?.join(', '));
        fact(facts, 'Mergeable', { mergeable: 'Yes', conflicting: 'Conflicts with the base branch' }[detail.mergeable] || '');
      }
      fact(facts, 'Labels', item.labels?.map(label => label.name).join(', '));
      fact(facts, 'Updated', githubAge(item.updated));
      actions.append(action('Open in Browser', () => openUrl(item.url), 'Open #' + item.number + ' on GitHub', 'primary'),
        action('Files Changed', () => openReview(item), 'Show the diff and review comments (Ctrl+Alt+F)'), action('Copy Link', () => copyValue(item.url, 'link')));
      if (item.state === 'open') {
        actions.append(action('Check Out', () => checkout(item), 'Check out ' + item.head + ' in ' + (info?.root || 'the repository')));
        if (canWrite) actions.append(action('Merge…', () => merge(item), githubMergeMethods.find(([value]) => value === config.mergeMethod)[1] + ' into ' + item.base));
        actions.append(action('Close…', () => setState('pr', item, 'close'), 'Close #' + item.number, 'danger'));
      } else if (item.state === 'closed') actions.append(action('Reopen', () => setState('pr', item, 'reopen'), 'Reopen #' + item.number));
      if (detail?.checks?.items?.length) parts.push(checksSection(detail.checks));
    } else if (view === 'issues') {
      fact(facts, 'Author', item.author);
      fact(facts, 'Assignees', item.assignees?.join(', '));
      fact(facts, 'Labels', item.labels?.map(label => label.name).join(', '));
      fact(facts, 'Milestone', detail?.milestone);
      fact(facts, 'Updated', githubAge(item.updated));
      actions.append(action('Open in Browser', () => openUrl(item.url), 'Open #' + item.number + ' on GitHub', 'primary'), action('Copy Link', () => copyValue(item.url, 'link')));
      if (item.state === 'open') actions.append(action('Close…', () => setState('issue', item, 'close'), 'Close #' + item.number, 'danger'));
      else actions.append(action('Reopen', () => setState('issue', item, 'reopen'), 'Reopen #' + item.number));
    } else {
      fact(facts, 'Workflow', item.workflow);
      fact(facts, 'Run', item.number ? '#' + item.number + (item.attempt > 1 ? ' · attempt ' + item.attempt : '') : '');
      fact(facts, 'Event', item.event);
      fact(facts, 'Branch', item.branch, true);
      fact(facts, 'Started', githubAge(item.created));
      fact(facts, 'Duration', item.state === 'pending' ? '' : githubDuration(item.created, item.updated));
      actions.append(action('Open in Browser', () => openUrl(item.url), 'Open the run on GitHub', 'primary'));
      if (canWrite && item.state === 'pending') actions.append(action('Cancel Run…', () => runAction(item, 'cancel'), 'Cancel this run', 'danger'));
      if (canWrite && item.state === 'fail') actions.append(action('Re-run Failed…', () => runAction(item, 'rerun-failed'), 'Run the failed jobs again'));
      if (canWrite && item.state !== 'pending') actions.append(action('Re-run…', () => runAction(item, 'rerun'), 'Run every job again'));
      if (detail?.jobs?.length) parts.push(jobsSection(detail.jobs));
      parts.push(logSection(view + ':' + key));
    }
    for (const node of actions.querySelectorAll('button')) node.disabled = pending && !/^Open|^Copy|^Files/.test(node.textContent);
    if (detailProblem) parts.push(uiElement('p', 'github-detail-error', detailProblem));
    else if (!detail) parts.push(uiElement('p', 'github-muted', 'Reading details…'));
    if (view !== 'actions' && detail) {
      parts.push(markdown(detail.body, 'No description.'));
      parts.push(commentsSection(view === 'pulls' ? 'pr' : 'issue', item, detail));
    }
    const focused = details.contains(document.activeElement) ? document.activeElement : null;
    const keep = focused?.matches('textarea') ? focused : null;
    details.replaceChildren(...parts);
    if (keep) {
      const box = details.querySelector('textarea');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }

  function renderNotification(row) {
    const head = uiElement('div', 'github-detail-head');
    const pill = uiElement('span', 'github-pill', githubStateNames[stateOf('inbox', row)]);
    pill.dataset.state = stateOf('inbox', row);
    const heading = uiElement('h3', 'github-detail-title');
    if (row.number) heading.append(uiElement('span', 'github-number', '#' + row.number + ' '));
    heading.append(row.title || '(no title)');
    head.append(pill, heading);
    const facts = uiElement('dl', 'github-facts');
    fact(facts, 'Repository', row.repo, true);
    fact(facts, 'Type', githubTypeNames[row.type] || row.type);
    fact(facts, 'Reason', githubReasons[row.reason]);
    fact(facts, 'Updated', githubAge(row.updated));
    const actions = uiElement('div', 'github-actions');
    const here = Boolean(ownItem(row));
    actions.append(action(here ? 'Show' : 'Open in Browser', () => openNotification(row), here ? 'Show #' + row.number + ' in this block' : 'Open on GitHub', 'primary'));
    if (here) actions.append(action('Open in Browser', () => openUrl(row.url)));
    if (row.unread) actions.append(action('Mark as Read', () => markRead(row), 'Mark this notification as read'));
    actions.append(action('Copy Link', () => copyValue(row.url, 'link')));
    for (const node of actions.querySelectorAll('button')) node.disabled = busy.has('inbox:' + row.id) && !/^Open|^Copy/.test(node.textContent);
    details.replaceChildren(head, facts, actions);
  }

  function checksSection(checks) {
    const section = uiElement('details', 'github-section');
    section.open = checks.state === 'fail';
    const summaryLine = uiElement('summary', '', 'Checks · ' + checkLine(checks));
    summaryLine.dataset.state = checks.state;
    section.append(summaryLine);
    const rows = uiElement('ul', 'github-check-list');
    for (const check of checks.items) {
      const item = uiElement('li', 'github-check');
      const dot = uiElement('span', 'github-dot');
      dot.dataset.state = check.state;
      const name = uiElement('span', '', check.workflow ? check.workflow + ' / ' + check.name : check.name);
      name.title = name.textContent + ' · ' + githubStateNames[check.state];
      item.append(dot, name);
      if (check.url) item.append(iconButton('external', 'Open ' + check.name + ' on GitHub', () => openUrl(check.url)));
      rows.append(item);
    }
    section.append(rows);
    return section;
  }

  function jobsSection(jobs) {
    const section = uiElement('div', 'github-section github-jobs');
    section.append(uiElement('h4', '', 'Jobs'));
    const rows = uiElement('ul', 'github-check-list');
    for (const job of jobs) {
      const item = uiElement('li', 'github-check');
      const dot = uiElement('span', 'github-dot');
      dot.dataset.state = job.state;
      const name = button(job.name, () => loadLog(true, job.id), 'Show the log of ' + job.name);
      name.className = 'github-job-name';
      name.setAttribute('aria-pressed', String(logState.job === job.id));
      item.append(dot, name, uiElement('small', '', job.state === 'pending' ? githubStateNames.pending : githubDuration(job.started, job.completed)));
      rows.append(item);
    }
    section.append(rows);
    return section;
  }

  function logSection(key) {
    const logs = uiElement('div', 'github-logs');
    const logHead = uiElement('div', 'github-logs-head');
    const mode = uiSelect('Log', [['failed', 'Failed steps'], ['full', 'Full log']], config.logMode, value => {
      config.logMode = value;
      layoutChanged();
      loadLog(true, null);
    });
    const note = uiElement('span', 'github-logs-note', logState.key === key ? logState.note : '');
    logHead.append(mode, note);
    if (logState.reading) logHead.append(action('Cancel', () => cancelLog(), 'Stop reading the log'));
    else logHead.append(iconButton('refresh', 'Read the log again', () => loadLog(true, logState.job)));
    const text = uiElement('pre', 'github-log-text', logState.key === key ? logState.text : '');
    text.tabIndex = 0;
    text.setAttribute('aria-label', 'Workflow log');
    logs.append(logHead, text);
    requestAnimationFrame(() => { text.scrollTop = text.scrollHeight; });
    return logs;
  }

  function commentsSection(kind, item, detail) {
    const section = uiElement('div', 'github-section github-comments');
    section.append(uiElement('h4', '', detail.comments.length ? 'Comments · ' + detail.comments.length + (detail.comments.length === 50 ? '+' : '') : 'Comments'));
    for (const comment of detail.comments) {
      const entry = uiElement('article', 'github-comment');
      entry.append(uiElement('header', '', [comment.author || 'ghost', githubAge(comment.created)].filter(Boolean).join(' · ')), markdown(comment.body, ''));
      section.append(entry);
    }
    const store = draft[kind === 'pr' ? 'pulls' : 'issues'];
    const box = uiElement('textarea', 'github-comment-box');
    box.name = 'github-comment';
    box.autocomplete = 'off';
    box.rows = 3;
    box.maxLength = 65536;
    box.placeholder = 'Write a comment… (Markdown)';
    box.setAttribute('aria-label', 'Comment on #' + item.number);
    box.value = store.get(item.number) || '';
    const post = action('Comment', () => comment(kind, item, box), 'Post the comment (Ctrl+Enter)');
    post.disabled = !box.value.trim();
    box.addEventListener('input', () => {
      if (box.value) store.set(item.number, box.value); else store.delete(item.number);
      if (store.size > 50) store.delete(store.keys().next().value);
      post.disabled = !box.value.trim() || busy.has(config.view + ':' + item.number);
    });
    box.addEventListener('keydown', event => {
      if (event.key === 'Enter' && primaryKey(event)) {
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

  async function loadLog(force, job = logState.job) {
    const row = selectedItem();
    if (config.view !== 'actions' || !row || !info || !live()) return;
    const key = 'actions:' + row.id;
    if (!force && logState.key === key) return;
    cancelLog(true);
    const request = crypto.randomUUID();
    logRequest = request;
    logState = { key, text: logState.key === key ? logState.text : '', note: 'Reading…', reading: true, job: job || null };
    renderDetails();
    try {
      const result = await api.githubRunLog(request, info.root, row.id, { mode: config.logMode, ...(job ? { job } : {}) });
      if (logRequest !== request || !live()) return;
      const scope = job ? 'This job' : config.logMode === 'full' ? 'Full log' : 'Failed steps';
      logState = {
        key, job: job || null, reading: false, text: result.text,
        note: result.pending ? 'The log is available when the run completes.' : !result.text ? (config.logMode === 'failed' && !job ? 'No failed steps.' : 'No output.')
          : scope + (result.truncated ? ' · last 512 KiB' : ''),
      };
    } catch (error) {
      if (logRequest !== request) return;
      logState = { key, job: job || null, reading: false, text: '', note: githubProblem(error).text };
    }
    logRequest = undefined;
    if (live()) renderDetails();
  }

  function cancelLog(quiet) {
    if (!logRequest) return;
    api.githubCancel(logRequest).catch(() => {});
    logRequest = undefined;
    logState = { ...logState, reading: false, note: quiet ? logState.note : 'Stopped.' };
    if (!quiet && live()) renderDetails();
  }

  // ---- Actions ----

  function openUrl(url) {
    if (url) window.jov.openLink(url).catch(error => status.set(errorText(error), 'error'));
  }

  function copyValue(value, label) {
    if (!value) return;
    window.jov.writeClipboard(value).then(() => { if (live()) status.set('Copied the ' + label + '.'); }).catch(error => status.set(errorText(error), 'error'));
  }

  // Runs one change; the item's actions are disabled meanwhile and the lists are read again after it.
  async function change(key, work, done) {
    if (busy.has(key) || !live() || (!info && config.view !== 'inbox')) return;
    busy.add(key);
    renderDetails();
    try {
      const result = await work();
      if (signal.aborted) return;
      if (result === false) status.set('');
      else {
        status.set(typeof done === 'function' ? done(result) : done);
        await load(false);
      }
    } catch (error) {
      if (!signal.aborted) status.set(githubProblem(error).text, 'error');
    } finally {
      busy.delete(key);
      if (!signal.aborted) renderDetails();
    }
  }

  function openReview(item = config.view === 'pulls' ? selectedItem() : undefined) {
    if (!item || !info || !live()) return status.set('Choose a pull request first.', 'notice');
    closeForm();
    body.hidden = true;
    review.open(info, item);
  }

  function checkout(item) {
    status.set('Checking out #' + item.number + '…');
    change('pulls:' + item.number, () => api.githubCheckout(info.root, item.number), result => 'Checked out #' + item.number + (result?.branch ? ' as ' + result.branch : '') + '.');
  }

  function merge(item) {
    change('pulls:' + item.number, () => api.githubMerge(info.root, item.number, { method: config.mergeMethod, deleteBranch: config.deleteBranch }), 'Merged #' + item.number + '.');
  }

  function setState(kind, item, verb) {
    const view = kind === 'pr' ? 'pulls' : 'issues';
    change(view + ':' + item.number, () => api.githubSetState(info.root, kind, item.number, verb), (verb === 'close' ? 'Closed #' : 'Reopened #') + item.number + '.');
  }

  function comment(kind, item, box) {
    const view = kind === 'pr' ? 'pulls' : 'issues';
    const text = box.value;
    change(view + ':' + item.number, async () => {
      await api.githubComment(info.root, kind, item.number, text);
      draft[view].delete(item.number);
      return true;
    }, 'Commented on #' + item.number + '.');
  }

  function runAction(item, verb) {
    change('actions:' + item.id, () => api.githubRunAction(info.root, item.id, verb),
      { cancel: 'Cancelling the run…', rerun: 'Started the run again.', 'rerun-failed': 'Started the failed jobs again.' }[verb]);
  }

  // ---- Notifications ----

  // The view and number of a notification about this block's repository, or null.
  function ownItem(row) {
    const view = row.type === 'PullRequest' ? 'pulls' : row.type === 'Issue' ? 'issues' : '';
    if (!view || !row.number || !info || row.repo.toLowerCase() !== (info.owner + '/' + info.name).toLowerCase()) return null;
    return { view, number: row.number };
  }

  // Shows a pull request or issue of this repository in the block (marking it read), or opens it in the browser.
  async function openNotification(row) {
    if (row.unread) markRead(row, true);
    const target = ownItem(row);
    if (!target) return openUrl(row.url);
    selected[target.view] = target.number;
    await setView(target.view);
    if (!live()) return;
    if (!selectedItem()) {
      status.set('#' + row.number + ' is not in this list; it opened in the browser.', 'notice');
      return openUrl(row.url);
    }
    renderDetails();
    loadDetail();
  }

  function markRead(row, quiet) {
    return change('inbox:' + row.id, async () => {
      await api.githubNotificationRead(inboxDirectory(), row.id);
      row.unread = false;
      return true;
    }, quiet ? '' : 'Marked as read.');
  }

  function markAllRead() {
    change('inbox:*', () => api.githubNotificationsReadAll(inboxDirectory()), 'Marked all notifications as read.');
  }

  // Counts unread notifications on the Inbox button and raises attention for new review requests,
  // mentions and assignments when "Notify while hidden" is on. The first reading only sets the baseline.
  function noteInbox(rows, filterValue) {
    const unread = rows.filter(row => row.unread).length;
    const label = unread ? (unread >= 50 && filterValue === 'unread' ? '50+' : String(unread)) : '';
    inboxButton.dataset.count = label;
    inboxButton.title = 'Notifications (Alt+4)' + (label ? ' · ' + label + ' unread' : '');
    const fresh = rows.filter(row => row.unread && githubAlertReasons.has(row.reason) && seen.get(row.id) !== row.updated);
    for (const row of rows) seen.set(row.id, row.updated);
    while (seen.size > 500) seen.delete(seen.keys().next().value);
    if (!seeded) {
      seeded = true;
      return;
    }
    if (!config.notifyHidden || !fresh.length) return;
    const first = fresh[0];
    raiseAttention(tab, pane, 'notify', fresh.length === 1 ? githubReasons[first.reason] + ': ' + first.title + ' (' + first.repo + ')' : fresh.length + ' new GitHub notifications need you');
  }

  // The opt-in background read: every five minutes unless the Inbox is on screen (it reads every minute).
  function watch() {
    clearTimeout(watchTimer);
    watchTimer = undefined;
    if (!config.notifyHidden || disposed || (visible && config.view === 'inbox')) return;
    watchTimer = setTimeout(async () => {
      watchTimer = undefined;
      try {
        const rows = await api.githubNotifications(remote ? inboxDirectory() : info?.root ?? config.directory ?? null, 'unread');
        if (!disposed) noteInbox(rows, 'unread');
      } catch {
        // Signed out or offline: try again next time.
      }
      watch();
    }, githubWatchMs);
  }

  function rowMenu(x, y) {
    const row = selectedItem();
    if (!row) return;
    const rows = [actionRow('external', 'Open in Browser', () => openUrl(row.url)), actionRow('stack', 'Copy Link', () => copyValue(row.url, 'link'))];
    if (config.view === 'inbox' && row.unread) rows.push(actionRow('check', 'Mark as Read', () => markRead(row)));
    if (config.view !== 'actions' && config.view !== 'inbox') rows.push(actionRow('stack', 'Copy Number', () => copyValue('#' + row.number, 'number')));
    if (config.view === 'pulls') rows.push(actionRow('compare', 'Files Changed', () => openReview(row)));
    if (config.view === 'pulls' && row.state === 'open') rows.push(actionRow('branch', 'Check Out', () => checkout(row)));
    showMenu($('widget-menu'), rows, x, y);
  }

  // Sign-in belongs to gh: a command block runs `gh auth login` once (never again on restore).
  function signIn() {
    const host = info?.host || 'github.com';
    if (!/^[a-z0-9.-]+(?::\d{1,5})?$/.test(host)) return;
    if (remote) launchCommand({ name: 'GitHub sign-in on ' + remote.name, command: 'gh auth login --hostname ' + host, remote });
    else launchCommand({ name: 'GitHub sign-in', command: 'gh auth login --hostname ' + host, profile: defaultShellProfile, directory: root() });
  }

  // Git actions for this repository run in its Git block.
  function gitAction(action) {
    const directory = serverPath(root() || directoryToOpen());
    const target = openGitWidget(tab, directory, true, remote);
    requestAnimationFrame(() => target.dispatchEvent(new CustomEvent('git-command', { detail: action })));
  }

  async function chooseFolder() {
    if (remote) return chooseRemoteFolder();
    try {
      const listing = await window.jov.fsChooseFolder(root() || localTerminalDirectory(tab));
      if (!listing || disposed) return;
      config.directory = listing.directory;
      info = undefined;
      cache.clear();
      data = { pulls: [], issues: [], actions: [], inbox: [] };
      loaded = { pulls: null, issues: null, actions: null, inbox: null };
      layoutChanged();
      load(true);
    } catch (error) {
      status.set(errorText(error), 'error');
    }
  }

  // Choose Repository over SSH: a folder path on the host, starting from the current one or home.
  async function chooseRemoteFolder() {
    const start = config.directory || (await api.connect().then(connected => connected.home, () => '')) || '/';
    if (disposed) return;
    review.close();
    const chooser = gitForm({
      id: pane.dataset.id + '-github-folder', title: 'Choose Repository on ' + remote.name,
      detail: 'A folder inside a Git repository with a GitHub remote on this host.', label: 'Folder', value: start, placeholder: '/home/user/project', submit: 'Open',
      check: value => (savedRemotePath(value.replace(/(.)\/+$/, '$1')) ? '' : 'Enter an absolute path, such as /home/user/project.'),
      action: value => {
        config.directory = savedRemotePath(value.replace(/(.)\/+$/, '$1'));
        info = undefined;
        cache.clear();
        data = { pulls: [], issues: [], actions: [], inbox: [] };
        loaded = { pulls: null, issues: null, actions: null, inbox: null };
        layoutChanged();
      },
      onCancel: () => closeForm(),
      onDone: () => { closeForm(); load(true); },
    });
    status.set('');
    form.hidden = false;
    details.hidden = true;
    body.classList.add('with-details');
    form.replaceChildren(chooser.element);
    chooser.focus();
  }

  function updateSettings() {
    const remotes = info?.remotes || [];
    remoteSelect.replaceChildren(new Option('Automatic', ''), ...remotes.map(name => new Option(name, name)));
    remoteSelect.value = remotes.includes(config.githubRemote) ? config.githubRemote : '';
    remoteSetting.hidden = remotes.length < 2;
    for (const option of methodSelect.options) option.disabled = Boolean(info?.methods) && !info.methods.includes(option.value);
    about.textContent = info ? ['gh ' + (info.version || ''), info.login ? 'signed in as ' + info.login + ' on ' + info.host : ''].filter(Boolean).join(' · ') : '';
  }

  // ---- New pull request ----

  const formFields = {};
  async function openForm() {
    if (!info || !live()) return;
    review.close();
    if (config.view !== 'pulls') setView('pulls');
    status.set('');
    form.hidden = false;
    details.hidden = true;
    body.classList.add('with-details');
    form.replaceChildren(uiElement('p', 'github-muted', 'Reading the branch…'));
    try {
      const defaults = await api.githubPrDefaults(info.root);
      if (form.hidden || !live()) return;
      buildForm(defaults);
    } catch (error) {
      if (form.hidden || !live()) return;
      form.replaceChildren(uiElement('p', 'github-detail-error', githubProblem(error).text), uiActions(button('Close', () => closeForm())));
    }
  }

  function buildForm(defaults) {
    const heading = uiElement('h3', 'github-detail-title', 'New pull request');
    const branchLine = uiElement('p', 'github-form-branch');
    const error = uiElement('p', 'github-detail-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const titleInput = uiElement('input');
    titleInput.name = 'github-pr-title';
    titleInput.autocomplete = 'off';
    titleInput.maxLength = 256;
    titleInput.value = defaults.title || '';
    titleInput.setAttribute('aria-label', 'Title');
    const base = uiSelect('Base branch', defaults.bases.map(name => [name, name]), defaults.base);
    const text = uiElement('textarea');
    text.name = 'github-pr-body';
    text.autocomplete = 'off';
    text.rows = 8;
    text.maxLength = 65536;
    text.placeholder = 'Describe the change… (Markdown)';
    text.setAttribute('aria-label', 'Description');
    const draftSwitch = uiSwitch('Draft', false, () => {}, 'Not ready for review yet');
    // A submit button: the form's submit handler creates the pull request.
    const create = Object.assign(button('Create Pull Request', () => {}), { className: 'primary', type: 'submit' });
    const cancel = button('Cancel', () => closeForm());
    const field = (label, control) => {
      const node = uiElement('label', 'github-field');
      node.append(uiElement('span', '', label), control);
      return node;
    };
    if (defaults.pushed) {
      branchLine.append('Merge ', uiElement('code', '', defaults.head), ' into the base branch.');
    } else {
      branchLine.append(defaults.branch ? 'Push ' : 'Check out a branch first.', ...(defaults.branch ? [uiElement('code', '', defaults.branch), ' to GitHub first: it has no branch there yet. '] : []));
      if (defaults.branch) branchLine.append(Object.assign(button('Push…', () => gitAction('push'), 'Push the branch in the Git block'), { className: 'github-inline' }));
    }
    create.disabled = !defaults.pushed;
    Object.assign(formFields, { titleInput, base, text, draftSwitch, create, error });
    form.replaceChildren(heading, branchLine, field('Title', titleInput), field('Base', base), field('Description', text), draftSwitch, error, uiActions(create, cancel));
    titleInput.focus();
    titleInput.select();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const { titleInput, base, text, draftSwitch, create, error } = formFields;
    if (!create || create.disabled || !info) return;
    if (!titleInput.value.trim()) {
      error.textContent = 'Enter a title.';
      error.hidden = false;
      titleInput.focus();
      return;
    }
    create.disabled = true;
    error.hidden = true;
    status.set('Creating the pull request…');
    try {
      const created = await api.githubCreatePullRequest(info.root, { title: titleInput.value, body: text.value, base: base.value, draft: draftSwitch.input.checked });
      if (signal.aborted) return;
      closeForm();
      status.set('Created #' + created.number + '.', 'notice', created.url ? ['Open', () => openUrl(created.url)] : undefined);
      selected.pulls = created.number;
      if (config.prFilter !== 'open' && config.prFilter !== 'mine') {
        config.prFilter = 'open';
        layoutChanged();
        setFilterOptions();
      }
      await load(false);
    } catch (failure) {
      if (signal.aborted) return;
      error.textContent = githubProblem(failure).text;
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
    const current = focusIndex >= 0 ? focusIndex : items.findIndex(row => keyOf(config.view, row) === selected[config.view]);
    if (event.key === 'Enter' && current >= 0) {
      event.preventDefault();
      details.querySelector('button')?.focus();
      return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const node = pool.find(item => !item.hidden && Number(item.dataset.index) === current);
      const box = (node || list).getBoundingClientRect();
      rowMenu(box.left + 24, box.top + Math.min(box.height, githubRowHeight));
      return;
    }
    const page = Math.max(1, Math.floor(viewportHeight / githubRowHeight));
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
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const view = { 1: 'pulls', 2: 'issues', 3: 'actions', 4: 'inbox' }[chordKey(event)];
      if (!view) return;
      event.preventDefault();
      setView(view);
    } else if (primaryKey(event) && event.altKey && !event.shiftKey && chordKey(event) === 'n') {
      event.preventDefault();
      openForm();
    } else if (primaryKey(event) && event.altKey && !event.shiftKey && chordKey(event) === 'f' && !review.isOpen()) {
      event.preventDefault();
      openReview();
    }
  });
  const onCommand = event => {
    const command = event.detail;
    if (githubFilters[command]) setView(command);
    else if (command === 'new-pull') return openForm();
    else if (command === 'files') return review.isOpen() ? review.focus() : openReview();
    else if (command === 'open-repository') return info?.url ? openUrl(info.url) : status.set('The repository is not read yet.', 'notice');
    list.focus({ preventScroll: true });
  };
  pane.addEventListener('github-command', onCommand);

  // Git reports changes in the repository (a commit, a branch switch, a push); re-read shortly after.
  function subscribe() {
    removeGitListener = window.jov.onGitChanged(changedRoot => {
      if (!info || typeof changedRoot !== 'string' || changedRoot.toLowerCase() !== info.root.toLowerCase()) return;
      clearTimeout(changedTimer);
      changedTimer = setTimeout(() => load(false), 600);
    });
  }

  setFilterOptions();
  rebuild(false);
  watch();
  return {
    resume() {
      if (visible || signal.aborted) return;
      visible = true;
      observer.observe(viewport);
      subscribe();
      load(false);
      review.resume();
      watch();
      schedule();
    },
    suspend() {
      if (!visible) return;
      visible = false;
      loadToken++;
      detailToken++;
      clearTimeout(timer);
      clearTimeout(changedTimer);
      timer = changedTimer = undefined;
      cancelLog(true);
      review.suspend();
      logState = { key: undefined, text: '', note: '', reading: false, job: null };
      panel.close();
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = undefined;
      removeGitListener?.();
      removeGitListener = undefined;
      watch();
    },
    focus: () => (review.isOpen() ? review.focus() : list.focus({ preventScroll: true })),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      clearTimeout(timer);
      clearTimeout(watchTimer);
      clearTimeout(changedTimer);
      cancelLog(true);
      observer.disconnect();
      cancelAnimationFrame(frame);
      removeGitListener?.();
      removeGitListener = undefined;
      pane.removeEventListener('github-command', onCommand);
    },
  };
}
