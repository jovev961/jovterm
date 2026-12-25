'use strict';

// Git commit widget: the changes tree with include checkboxes, the commit message, Amend, Commit and
// Commit and Push, beside a diff of the selected file. Git runs in the main process (src/main/git.js) and only on request or after a
// repository change while the widget is visible.

const gitGroups = [['changes', 'Changes'], ['conflicts', 'Merge Conflicts'], ['unversioned', 'Unversioned Files']];
const gitStateNames = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed', unversioned: 'Unversioned', conflict: 'Conflict' };
const gitSubjectLimit = 72;
const gitConflictNames = {
  'both-modified': 'Both modified', 'both-added': 'Both added', 'deleted-by-us': 'Deleted by you', 'deleted-by-them': 'Deleted by them',
  'added-by-us': 'Added by you', 'added-by-them': 'Added by them', 'both-deleted': 'Both deleted',
};
const gitConflictMarker = /^(?:<{7}|={7}|>{7})(?: |$)/m;
// Repositories one block shows: the one it opened and those nested in it (submodules and folders with
// their own .git), read level by level.
const gitRepositoryLimit = 16;
// The default changelist holds every change no named list claims. Named lists keep paths only.
const gitDefaultChangelist = 'Changes';
const gitChangelistLimit = 32;
const gitChangelistPathLimit = 5000;

function gitChangelistName(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 64 && !/[\x00-\x1f\x7f]/.test(value);
}

function gitChangelistPath(value) {
  return typeof value === 'string' && value.length > 0 && value.length < 4096 && !/[\x00-\x1f\x7f]/.test(value) && !/^[\\/]|^[a-z]:/i.test(value)
    && !value.split(/[\\/]/).includes('..');
}

// Named changelists from a saved layout: valid unique names (never the default's), valid unique paths,
// each path in one list only, within the limits.
function gitChangelists(value) {
  if (!Array.isArray(value)) return [];
  const names = new Set([gitDefaultChangelist.toLowerCase()]);
  const paths = new Set();
  const lists = [];
  for (const entry of value) {
    if (lists.length >= gitChangelistLimit) break;
    if (!gitChangelistName(entry?.name) || names.has(entry.name.toLowerCase())) continue;
    names.add(entry.name.toLowerCase());
    const kept = [];
    for (const file of Array.isArray(entry.paths) ? entry.paths : []) {
      if (paths.size >= gitChangelistPathLimit || !gitChangelistPath(file) || paths.has(file)) continue;
      paths.add(file);
      kept.push(file);
    }
    lists.push({ name: entry.name, paths: kept });
  }
  return lists;
}

function gitServiceFor(record, signal) {
  if (record.context?.kind === 'local') return window.jov;
  if (record.context?.kind === 'ssh' && record.config.remote) return remoteGitService(record.config.remote, signal);
  throw new Error('This Git context is unavailable.');
}

// The repository id main reads for a folder on an SSH host: `ssh://<user@host:port><path>`.
const gitRemotePrefix = remote => 'ssh://' + sshFileKey(remote);

// Git over SSH: the same calls as the local service, each after this block's lease on the host is open.
// Every Git command is its own ssh process in main; nothing is watched, and the lease ends with the block.
function remoteGitService(remote, signal) {
  const lease = crypto.randomUUID();
  let pending;
  const service = {
    ...window.jov, remote, info: null,
    connect() {
      pending ||= window.jov.gitSshConnect(lease, remote).then(info => { service.info = info; return info; }, error => { pending = undefined; throw error; });
      return pending;
    },
    gitAvailable: async () => { await service.connect(); return true; },
    gitWatch: async () => null,
    gitUnwatch: async () => {},
    // Working files are read through Git's own versions; nothing is written outside Git over SSH.
    fsRead: async () => null,
    fsWrite: async () => { throw new Error('Editing is not available over SSH yet.'); },
  };
  for (const [name, action] of Object.entries(window.jov)) {
    if (!/^git[A-Z]/.test(name) || /^gitSsh|^gitBranch$|^gitCancel$|^gitAvailable$|^gitWatch$|^gitUnwatch$/.test(name) || typeof action !== 'function') continue;
    service[name] = async (...args) => { await service.connect(); return action(...args); };
  }
  signal?.addEventListener('abort', () => { window.jov.gitSshRelease(lease).catch(() => {}); }, { once: true });
  return service;
}

// Reads one status entry into what the tree shows. `key` is the path from the block's repository, so
// files of nested repositories stay distinct; `path` is relative to the file's own repository.
function gitChange(file, repo) {
  const state = file.kind === 'untracked' ? 'unversioned' : file.kind === 'conflict' ? 'conflict' : file.kind === 'renamed' ? 'renamed'
    : file.index === 'A' ? 'added' : file.index === 'D' || file.worktree === 'D' ? 'deleted' : 'modified';
  const group = state === 'unversioned' ? 'unversioned' : state === 'conflict' ? 'conflicts' : 'changes';
  const clean = file.path.replace(/\/$/, '');
  const slash = clean.lastIndexOf('/');
  return {
    key: (repo?.rel ? repo.rel + '/' : '') + file.path, path: file.path, orig: file.orig, state, group, conflictKind: file.conflictKind,
    name: clean.slice(slash + 1) + (file.path.endsWith('/') ? '/' : ''), folder: slash < 0 ? '' : clean.slice(0, slash),
    repo, root: repo?.root, submodule: file.submodule,
  };
}

function gitRecord(config) {
  const validated = widgetRegistry.get('git').validate(config);
  return widgetRecord('git', validated, fileContext(validated));
}

// Whether `directory` lies in `root` (or is it): as this system compares paths locally, with case on an SSH host.
function gitPathInside(directory, root, remote) {
  if (remote) return directory === root || directory.startsWith(root.replace(/\/+$/, '') + '/');
  return sameFilePath(directory, root) || pathKeyText(directory).startsWith(pathKeyText(root).replace(/[\\/]$/, '') + pathSeparator);
}

// Opens the Git block for a folder in a tab, reusing one that already shows that repository.
// `quiet` leaves the view as it is (a command follows) instead of focusing the commit message.
// With `remote` (an SSH profile copy) the folder is a path on that host.
function openGitWidget(tab = active, directory, quiet = false, remote) {
  remote = sshRemote(remote);
  const key = remote ? sshFileKey(remote) : '';
  const existing = [...tab.page.querySelectorAll('.pane')].find(pane => {
    const record = workspaceWidgets.get(pane)?.record;
    if (record?.type !== 'git' || (record.config.remote ? sshFileKey(record.config.remote) : '') !== key) return false;
    const root = record.config.directory;
    return !directory || !root || gitPathInside(directory, root, remote);
  });
  // Blocks over SSH name folders by their repository id.
  const located = directory && remote ? gitRemotePrefix(remote) + directory : directory;
  if (existing) {
    focusPane(tab, existing);
    // A folder inside a nested repository makes that repository the block's current one.
    if (directory) existing.dispatchEvent(new CustomEvent('git-repository', { detail: located }));
    if (!quiet) existing.dispatchEvent(new CustomEvent('git-focus-message'));
    return existing;
  }
  const pane = addWidget(tab, gitRecord({ directory, ...(remote ? { remote } : {}) }));
  if (!quiet) requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('git-focus-message')));
  return pane;
}

// Show History, Show Diff with Branch and Annotate's commit link for a file anywhere on disk: the
// Git block for its folder shows it in the Log. `detail` is {action: 'history', hash?} or
// {action: 'diff-ref', ref}. A file on an SSH host comes with its `remote`.
function openGitForFile(tab, filename, detail, remote) {
  if (typeof filename !== 'string' || !filename) return;
  remote = sshRemote(remote);
  if (remote && !savedRemotePath(filename)) return;
  const parent = remote ? filename.replace(/\/[^/]*$/, '') || '/' : fileParent(filename);
  const pane = openGitWidget(tab, parent, true, remote);
  const file = remote ? gitRemotePrefix(remote) + filename : filename;
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('git-command', { detail: { ...detail, file } })));
}

// Runs a Git block action from the palette: in the active tab's Git block, opening one when needed.
function gitCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.git-block')];
  const pane = panes.includes(active.current) ? active.current : panes[0] || openGitWidget(active, localTerminalDirectory(active) || currentProject()?.directory);
  focusPane(active, pane);
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('git-command', { detail: action })));
}

function registerGitWidget() {
  registerWidget('git', {
    label: 'Git', short: 'git', icon: 'branch', contexts: ['local', 'ssh'], settings: true,
    contextFor: fileContext,
    validate: config => ({
      ...(sshRemote(config?.remote) ? { remote: sshRemote(config.remote) } : {}),
      directory: sshRemote(config?.remote) ? savedRemotePath(config?.directory) : savedFilePath(config?.directory),
      groupByFolder: config?.groupByFolder === true,
      showUnversioned: config?.showUnversioned !== false,
      hooks: config?.hooks !== false,
      signoff: config?.signoff === true,
      viewer: config?.viewer === 'unified' ? 'unified' : 'split',
      whitespace: ['trim', 'all'].includes(config?.whitespace) ? config.whitespace : 'none',
      highlight: ['lines', 'none'].includes(config?.highlight) ? config.highlight : 'words',
      collapse: config?.collapse === true,
      split: Number.isFinite(config?.split) ? Math.max(20, Math.min(80, Math.round(config.split))) : 36,
      updateMode: config?.updateMode === 'rebase' ? 'rebase' : 'merge',
      updateStash: config?.updateStash !== false,
      confirmPush: config?.confirmPush !== false,
      // Favourite branches by name; only names are kept.
      view: ['log', 'stash'].includes(config?.view) ? config.view : 'commit',
      logSplit: Number.isFinite(config?.logSplit) ? Math.max(25, Math.min(80, Math.round(config.logSplit))) : 55,
      // The Log's diff keeps its own viewer choices.
      logDiff: {
        viewer: config?.logDiff?.viewer === 'split' ? 'split' : 'unified',
        whitespace: ['trim', 'all'].includes(config?.logDiff?.whitespace) ? config.logDiff.whitespace : 'none',
        highlight: ['lines', 'none'].includes(config?.logDiff?.highlight) ? config.logDiff.highlight : 'words',
        collapse: config?.logDiff?.collapse !== false,
      },
      stashSplit: Number.isFinite(config?.stashSplit) ? Math.max(25, Math.min(80, Math.round(config.stashSplit))) : 45,
      stashIndex: config?.stashIndex === true,
      // The Stashes preview keeps its own viewer choices too.
      stashDiff: {
        viewer: config?.stashDiff?.viewer === 'split' ? 'split' : 'unified',
        whitespace: ['trim', 'all'].includes(config?.stashDiff?.whitespace) ? config.stashDiff.whitespace : 'none',
        highlight: ['lines', 'none'].includes(config?.stashDiff?.highlight) ? config.stashDiff.highlight : 'words',
        collapse: config?.stashDiff?.collapse !== false,
      },
      nested: config?.nested !== false,
      groupByRepository: config?.groupByRepository !== false,
      changelists: gitChangelists(config?.changelists),
      activeChangelist: gitChangelists(config?.changelists).some(list => list.name === config?.activeChangelist) ? config.activeChangelist : '',
      favorites: Array.isArray(config?.favorites) ? [...new Set(config.favorites.filter(name => typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\x00-\x1f]/.test(name)))].slice(0, 200) : [],
    }),
    create: initializeGitWidget,
    heading: ({ remote }) => [remote ? 'Git · ' + remote.name : 'Git', 'branch'],
    launch: () => openGitWidget(active, localTerminalDirectory(active) || currentProject()?.directory),
  });
}

function initializeGitWidget({ pane, tab, record, signal }) {
  const gitApi = gitServiceFor(record, signal);
  const config = record.config;
  // An SSH profile copy when the repository is on a host. Folder ids there are `ssh://<key><path>`.
  const host = config.remote;
  const remotePrefix = host ? gitRemotePrefix(host) : '';
  const locate = directory => (host && directory ? remotePrefix + directory : directory);
  const serverPath = id => (host && id?.startsWith(remotePrefix) ? id.slice(remotePrefix.length) || '/' : id);
  const joinPath = (base, relative) => host
    ? base.replace(/\/+$/, '') + '/' + relative.replace(/\/$/, '')
    : base.replace(/[\\/]+$/, '') + pathSeparator + relative.replace(/\/$/, '').replaceAll('/', pathSeparator);
  // Says why an action is unavailable over SSH; returns true when it is.
  const localOnly = label => {
    if (!host) return false;
    setStatus(label + ' is not available over SSH yet.', 'error');
    keepStatus();
    return true;
  };
  const rowHeight = 24;
  pane.classList.add('git-block');

  // Header: repository and branch, then the widget tools.
  const bar = pane.querySelector('.pane-bar');
  const location = uiElement('div', 'git-location');
  // The repository name; with nested repositories it opens a menu that chooses the current one, which
  // the branch, Log, Stashes and remote actions of one repository follow.
  const repoName = uiElement('button', 'git-repo');
  repoName.type = 'button';
  repoName.onclick = () => repositoryMenu();
  const branchName = uiElement('button', 'git-branch');
  branchName.type = 'button';
  const sync = uiElement('span', 'git-sync');
  // Commit | Log | Stashes switches the block's view; Branches stays in the popup under the branch label.
  const views = uiSegmented('Git view', [['commit', 'Commit', 'Commit', 'git.changes'], ['log', 'Log', 'Log', 'git.log'], ['stash', 'Stashes', 'Stashes', 'git.stashes']], config.view, value => setView(value));
  views.classList.add('git-views');
  // Over SSH the header names the host the repository is on; it opens the connection choice.
  if (host) {
    const hostChip = connectionChip(host, chip => connectionMenu(chip));
    location.append(hostChip, repoName, branchName, sync);
  } else location.append(repoName, branchName, sync);
  // The views sit in the header itself: the location clips, and layoutHeader folds only what the header holds.
  bar.querySelector('.pane-title').after(views, location);
  const panel = widgetPanel(pane, 'Git settings');
  const folderToggle = toolButton('folder', 'Group by folder', () => {
    config.groupByFolder = !config.groupByFolder;
    folderToggle.setAttribute('aria-pressed', String(config.groupByFolder));
    projection();
    layoutChanged();
  }, config.groupByFolder);
  const repositoryToggle = toolButton('project', 'Group by repository', () => {
    config.groupByRepository = !config.groupByRepository;
    repositoryToggle.setAttribute('aria-pressed', String(config.groupByRepository));
    projection();
    layoutChanged();
  }, config.groupByRepository);
  const expandButton = toolButton('down', 'Expand all', () => { collapsed.clear(); projection(); });
  const collapseButton = toolButton('up', 'Collapse all', () => {
    for (const row of rows) if (row.level === 0) collapsed.add(row.id);
    projection();
  });
  const rollbackButton = toolButton('undo', 'Rollback…', () => rollback(rows[selected]));
  const updateButton = keyed(toolButton('update', 'Update Project…', () => openUpdate()), 'git.update');
  const pushOnlyButton = keyed(toolButton('push', 'Push', () => pushCommits()), 'git.push');
  const fetchButton = toolButton('fetch', 'Fetch', () => fetchRemotes());
  const consoleButton = toolButton('console', 'Git Console', () => toggleConsole(), false);
  const remoteButtons = [updateButton, pushOnlyButton, fetchButton];
  const refreshButton = toolButton('refresh', 'Refresh', () => refresh(true));
  // A narrow header moves the tree layout tools first, then Fetch, Refresh and the console, and keeps Update
  // and Push longest; all stay in its More menu.
  for (const [order, nodes] of [[2, [repositoryToggle, folderToggle, expandButton, collapseButton]], [3, [fetchButton, refreshButton, consoleButton]], [7, [updateButton, pushOnlyButton]]]) {
    for (const node of nodes) node.dataset.overflowOrder = String(order);
  }
  paneTools(pane).append(updateButton, pushOnlyButton, fetchButton, refreshButton, rollbackButton, repositoryToggle, folderToggle, expandButton, collapseButton, consoleButton, panel.button);
  // Tools that act on the changes tree show only in the Commit view; Group by repository only with
  // more than one repository.
  const commitTools = [rollbackButton, repositoryToggle, folderToggle, expandButton, collapseButton];
  repositoryToggle.hidden = true;
  const remotesButton = button('Manage Remotes…', () => { panel.close(); openRemotes(); });
  const setting = (label, key, changed, hint) => uiSwitch(label, config[key], value => { config[key] = value; changed?.(); layoutChanged(); }, hint);
  panel.element.append(
    setting('Show unversioned files', 'showUnversioned', () => projection()),
    setting('Detect nested repositories', 'nested', () => refresh(), 'Shows submodules and folders with their own repository beside this one.'),
    setting('Run Git hooks', 'hooks', undefined, 'Commit runs the repository’s pre-commit and commit-msg hooks.'),
    setting('Sign-off', 'signoff', undefined, 'Adds a Signed-off-by line to the commit message.'),
    setting('Confirm before pushing', 'confirmPush', undefined, 'Shows the commits and where they go before each push.'),
    uiActions(
      button('Choose Repository…', () => { panel.close(); chooseFolder(); }),
      button('Connection…', () => connectionMenu(panel.button), 'This PC or an SSH profile'),
      ...(host ? [] : [button('Clone…', () => { panel.close(); openClone(); })]),
      remotesButton,
    ),
  );

  // Update Project: merge or rebase onto the upstream, optionally stashing local changes meanwhile.
  const updatePanel = uiElement('div', 'widget-panel git-update-panel');
  updatePanel.id = pane.dataset.id + '-update';
  updatePanel.setAttribute('role', 'group');
  updatePanel.setAttribute('aria-label', 'Update Project');
  updatePanel.hidden = true;
  updateButton.setAttribute('aria-expanded', 'false');
  updateButton.setAttribute('aria-controls', updatePanel.id);
  const updateTitle = uiElement('div', 'git-update-title');
  const updateTarget = uiElement('small', 'git-update-target');
  updateTitle.append(uiElement('strong', '', 'Update Project'), updateTarget);
  const updateMode = uiSelect('Update type', [['merge', 'Merge incoming changes'], ['rebase', 'Rebase onto incoming changes']], config.updateMode, value => { config.updateMode = value; layoutChanged(); });
  const updateStash = uiSwitch('Stash local changes during the update', config.updateStash, value => { config.updateStash = value; layoutChanged(); }, 'Git sets uncommitted changes aside and puts them back afterwards.');
  const updateGo = Object.assign(button('Update', () => updateProject()), { className: 'primary' });
  updatePanel.append(updateTitle, uiSetting('Update type', updateMode, 'Merge keeps a merge commit; rebase replays your commits on top.'), updateStash, uiActions(updateGo, Object.assign(button('Cancel', () => closeUpdate(true)), { className: 'quiet' })));
  const outsideUpdate = event => { if (!updatePanel.contains(event.target) && !updateButton.contains(event.target)) closeUpdate(false); };
  updatePanel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeUpdate(true);
  });

  // Stash Changes: message, what to stash and whether unversioned files go too.
  const stashPanel = uiElement('div', 'widget-panel git-log-form git-stash-panel');
  stashPanel.hidden = true;
  stashPanel.setAttribute('role', 'group');
  stashPanel.setAttribute('aria-label', 'Stash Changes');
  stashPanel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeStash(true);
  });
  const outsideStash = event => { if (!stashPanel.contains(event.target)) closeStash(false); };

  // The branch popup, opened from the branch label, Ctrl+Alt+N (new branch) and the palette.
  const branches = gitBranchPopup({
    pane, anchor: branchName, config, layoutChanged, api: gitApi, sshHost: host,
    root: () => root,
    canUpdate: () => !updateButton.disabled,
    update: () => openUpdate(),
    push: () => pushCommits(),
    confirmPush: name => confirmPush(name),
    commit: () => focusMessage(),
    stash: () => openStash(),
    unstash: () => setView('stash'),
    saveEdits: () => saveEdits(),
    status: (text, tone) => { if (disposed || !text) return; setStatus(text, tone); keepStatus(); },
    run: async action => { const result = await run(action); if (!disposed) refresh(); return result; },
    // Like run, but errors go back to the form that started the action.
    attempt: async action => {
      if (busy) return undefined;
      busy = true;
      syncCommit();
      try { return await action(); } finally { busy = false; if (!disposed) { syncCommit(); refresh(); } }
    },
    remote: (label, action, message) => remoteWithStatus(label, action, message),
    openWorktree: directory => openGitWidget(active, directory),
    diffWithWorkingTree: ref => fileCommand({ action: 'diff-ref', ref }),
    manageRemotes: () => openRemotes(),
  });

  // Long operations show their latest progress line and, while it can be stopped, Cancel.
  const progress = uiElement('div', 'git-progress');
  progress.setAttribute('role', 'status');
  progress.hidden = true;
  const progressText = uiElement('span', 'git-progress-text');
  const cancelButton = Object.assign(button('Cancel', () => { if (operation) { operation.cancelled = true; gitApi.gitCancel(operation.op).catch(() => {}); } }), { className: 'quiet' });
  progress.append(uiElement('span', 'git-progress-dot'), progressText, cancelButton);

  // The Git Console: mutating commands and their output, newest last, capped by the service.
  const consoleDrawer = uiElement('div', 'git-console');
  consoleDrawer.hidden = true;
  const consoleHead = uiElement('div', 'git-console-head');
  consoleHead.append(uiElement('strong', '', 'Git Console'), iconButton('close', 'Close console', () => toggleConsole(false)));
  const consoleLog = uiElement('div', 'git-console-log mono');
  consoleLog.tabIndex = 0;
  consoleLog.setAttribute('role', 'log');
  consoleLog.setAttribute('aria-label', 'Git Console');
  consoleDrawer.append(consoleHead, consoleLog);

  // A merge, rebase, cherry-pick or revert that stopped part way.
  const banner = uiElement('div', 'git-banner');
  banner.setAttribute('role', 'status');
  banner.hidden = true;
  const bannerText = uiElement('span', 'git-banner-text');
  const continueButton = button('Continue', () => finishOperation('continue'));
  const abortButton = Object.assign(button('Abort…', () => finishOperation('abort')), { className: 'danger' });
  const resolveButton = button('Resolve…', () => resolveNext(), 'Open the next conflict in the merge view');
  banner.append(icon('warning'), bannerText, resolveButton, continueButton, abortButton);

  // Body: the changes tree over the commit area, then the divider and the diff.
  const content = uiElement('div', 'widget-content git-widget');
  const main = uiElement('div', 'git-main');
  const changes = uiElement('div', 'git-changes');
  const viewport = uiElement('div', 'file-scroll git-tree');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'tree');
  viewport.setAttribute('aria-label', 'Changes');
  viewport.setAttribute('aria-multiselectable', 'false');
  const canvas = uiElement('div', 'file-canvas');
  viewport.append(canvas);
  const hover = glideHover(viewport, canvas, rowHeight, () => rows.length);

  const commitArea = uiElement('div', 'git-commit');
  const amend = uiElement('input');
  amend.type = 'checkbox';
  amend.name = 'amend';
  amend.setAttribute('role', 'switch');
  const amendLabel = uiElement('label', 'git-amend');
  amendLabel.append(amend, uiElement('span', '', 'Amend'));
  const message = uiElement('textarea', 'git-message mono');
  message.name = 'commit-message';
  message.placeholder = 'Commit Message';
  message.setAttribute('aria-label', 'Commit message');
  message.spellcheck = true;
  message.maxLength = 20000;
  const hint = uiElement('small', 'git-hint');
  hint.hidden = true;
  const commitButton = keyed(button('Commit', () => commit(false), 'Commit the checked changes'), 'git.commit');
  commitButton.className = 'primary';
  const pushButton = keyed(button('Commit and Push', () => commit(true), 'Commit, then push to the upstream branch'), 'git.commit-push');
  const commitActions = uiElement('div', 'git-commit-actions');
  commitActions.append(commitButton, pushButton);
  commitArea.append(amendLabel, message, hint, commitActions);
  changes.append(banner, viewport, commitArea);

  const divider = uiElement('div', 'git-split');
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', 'Resize changes and diff');
  divider.setAttribute('aria-valuemin', '20');
  divider.setAttribute('aria-valuemax', '80');
  const diffView = gitDiffView({
    config,
    onOpenFile: () => openFile(diffChange()),
    onStep: direction => stepFile(direction),
    onChange: () => layoutChanged(),
    onEdit: () => syncDirty(),
    onSave: () => saveEdits(true),
    inclusion: {
      onDiff: (shown, file) => mapChunks(shown, file),
      state: index => chunkState(index),
      toggle: index => toggleChunk(index),
    },
  });
  // The merge view takes the whole body while a conflicted file is being merged.
  const mergeView = gitMergeView({
    onApply: (text, left) => applyMerge(text, left),
    onCancel: () => cancelMerge(),
    onAccept: side => { const change = merging?.change; if (change) resolveWith([change], side); },
    onDirty: () => syncDirty(),
  });
  mergeView.element.hidden = true;
  main.append(changes, divider, diffView.element, mergeView.element);

  const logView = gitLogView({
    pane, tab, config, api: gitApi, layoutChanged, sshHost: host,
    root: () => root,
    snapshot: () => snapshot,
    busy: () => busy,
    saveEdits: () => saveEdits(),
    // Counts are quiet and give way to the result of an action until the view changes.
    status: (text, tone) => {
      if (disposed || !text || (tone === 'quiet' && status.element.dataset.keep === 'true')) return;
      setStatus(text, tone);
      if (tone !== 'quiet') keepStatus();
    },
    run: async action => { const result = await run(action); if (!disposed) refresh(true); return result; },
    attempt: async action => {
      if (busy) return undefined;
      busy = true;
      syncCommit();
      try { return await action(); } finally { busy = false; if (!disposed) { syncCommit(); refresh(true); } }
    },
    rebase: start => openRebase(start),
    undoCommit: commit => undoCommit(commit.hash),
    remote: (label, action, message) => remoteWithStatus(label, action, message),
  });

  // Interactive rebase opens from the Log in place of the history.
  const rebaseEditor = gitRebaseEditor({
    pane, api: gitApi,
    root: () => root,
    busy: () => busy,
    hooks: () => config.hooks,
    status: (text, tone) => {
      if (disposed || !text) return;
      setStatus(text, tone);
      keepStatus();
    },
    run: async action => { const result = await run(action); if (!disposed) refresh(true); return result; },
    dirtyChanged: () => syncDirty(),
    showCommit: () => setView('commit'),
    closed: () => { if (bodyShown) showBody(true); if (config.view === 'log') logView.focus(); },
  });

  const stashView = gitStashView({
    pane, config, api: gitApi,
    layoutChanged: () => layoutChanged(),
    root: () => root,
    snapshot: () => snapshot,
    busy: () => busy,
    formOpen: () => formOpen(),
    saveEdits: () => saveEdits(),
    stashChanges: () => openStash(),
    status: (text, tone) => {
      if (disposed || !text || (tone === 'quiet' && status.element.dataset.keep === 'true')) return;
      setStatus(text, tone);
      if (tone !== 'quiet') keepStatus();
    },
    run: async action => { const result = await run(action); if (!disposed) refresh(); return result; },
    attempt: async action => {
      if (busy) return undefined;
      busy = true;
      syncCommit();
      try { return await action(); } finally { busy = false; if (!disposed) { syncCommit(); refresh(); } }
    },
  });

  const state = widgetState();
  const status = widgetStatus();
  content.append(panel.element, updatePanel, stashPanel, main, logView.element, rebaseEditor.element, stashView.element, consoleDrawer, progress, state.element, status.element);
  pane.append(content);

  const observer = new ResizeObserver(() => { arrange(); draw(); });
  const included = new Set();
  const known = new Set();
  // Changes left out of an included file, by exact chunk signature (gitChunkSignatures).
  const excluded = new Map();
  let partial;
  // The file "Your version" edits: its path, revision and encoding from File Viewer's reader.
  let editing;
  let saving = null;
  // The conflicted file open in the merge view: its change, absolute path, revision and encoding.
  let merging;
  const collapsed = new Set();
  // `home` is the repository the block opened (its watcher and saved folder); `repos` lists it first,
  // then the repositories nested in it. `root` and `snapshot` belong to the current repository, which
  // the header, branches, Log, Stashes and single-repository actions use.
  let home;
  let repos = [];
  let current;
  let activeRel = '';
  // A folder asked for before the repositories were read; its repository becomes current.
  let wantDirectory;
  let warnedRepositories = false;
  let warnedPassword = false;
  let snapshot;
  let root;
  let rows = [];
  let selected = -1;
  let visible = false;
  let disposed = false;
  let request = 0;
  let refreshing = false;
  let foldedUntracked = false;
  let pending = false;
  let timer;
  let lease;
  let watched;
  let unsubscribe;
  let busy = false;
  let amendMessage;
  let diffKey;
  let diffRequest = 0;
  let diffTimer;
  let stacked = false;
  let operation;
  // Ends the run light of the remote operation or commit under way; closing the block calls it too.
  let endRun = () => {};
  let consoleTicket = 0;
  // A refresh asked for by Refresh or a Log action also reloads the history.
  let forceLog = false;
  const forceLogNext = () => { const value = forceLog; forceLog = false; return value; };
  const unsubscribeProgress = gitApi.onGitProgress((op, update) => {
    if (operation?.op !== op) return;
    progressText.textContent = operation.label + (update.line && update.line !== operation.label + '…' ? ' · ' + update.line : '…');
    cancelButton.disabled = !update.cancellable;
  });
  const unsubscribeConsole = gitApi.onGitConsole(changed => {
    if (!consoleDrawer.hidden && root && sameFilePath(changed, root)) loadConsole();
  });

  function setStatus(text, tone = 'notice') {
    status.set(text, tone);
  }

  // Every repository's changes, the block's own first.
  const allChanges = () => repos.flatMap(repo => repo.snapshot.files.map(file => gitChange(file, repo)));
  const changeList = () => allChanges().filter(change => config.showUnversioned || change.group !== 'unversioned');
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const byName = (a, b) => config.groupByFolder ? collator.compare(a.folder, b.folder) || collator.compare(a.name, b.name) : collator.compare(a.name, b.name) || collator.compare(a.folder, b.folder);

  // Which named changelist claims a path; the default list takes the rest.
  let claims = new Map();
  function syncClaims() {
    claims = new Map();
    for (const list of config.changelists) for (const file of list.paths) claims.set(file, list.name);
  }
  syncClaims();
  const changelistOf = change => claims.get(change.key) || '';
  const activeList = () => config.activeChangelist || '';
  const listLabel = name => name || gitDefaultChangelist;

  // Rows under a group: a repository level when the block shows several repositories, then folders.
  function appendMembers(prefix, members, level) {
    const showRepos = config.groupByRepository && repos.length > 1;
    if (showRepos) {
      for (const repo of repos) {
        const items = members.filter(change => change.repo === repo);
        if (!items.length) continue;
        const id = prefix + '@' + repo.rel;
        const open = !collapsed.has(id);
        rows.push({ id, kind: 'repo', repo, label: repo.name, level, members: items, open });
        if (open) appendFolders(id, items, level + 1);
      }
      return;
    }
    appendFolders(prefix, members, level);
  }

  function appendFolders(prefix, members, level) {
    if (!config.groupByFolder) {
      for (const change of members) rows.push({ id: prefix + ':' + change.key, kind: 'file', change, level });
      return;
    }
    const folders = new Map();
    for (const change of members) {
      const folder = (repos.length > 1 && !config.groupByRepository && change.repo.rel ? change.repo.rel + '/' : '') + change.folder;
      if (!folders.has(folder)) folders.set(folder, []);
      folders.get(folder).push(change);
    }
    for (const [folder, items] of folders) {
      const id = prefix + '/' + folder;
      const open = !collapsed.has(id);
      rows.push({ id, kind: 'folder', label: folder || '(root)', level, members: items, open });
      if (open) for (const change of items) rows.push({ id: prefix + ':' + change.key, kind: 'file', change, level: level + 1 });
    }
  }

  function projection() {
    const previous = rows[selected]?.id;
    const list = changeList();
    rows = [];
    const named = config.changelists.length > 0;
    for (const [group, label] of gitGroups) {
      const members = list.filter(change => change.group === group).sort(byName);
      if (group !== 'changes') {
        if (!members.length) continue;
        const open = !collapsed.has(group);
        rows.push({ id: group, kind: 'group', group, label, level: 0, members, open });
        if (open) appendMembers(group, members, 1);
        continue;
      }
      // Changes: one group per changelist. With named lists every list shows, even when empty.
      for (const name of ['', ...config.changelists.map(item => item.name)]) {
        const items = members.filter(change => changelistOf(change) === name);
        if (!items.length && !named) continue;
        const id = name ? 'list:' + name : 'changes';
        const open = !collapsed.has(id);
        rows.push({ id, kind: 'group', group, list: name, label: listLabel(name), active: named && name === activeList(), level: 0, members: items, open });
        if (open) appendMembers(id, items, 1);
      }
    }
    selected = rows.findIndex(row => row.id === previous);
    if (selected < 0 && rows.length) selected = Math.min(Math.max(0, selected), rows.length - 1);
    canvas.style.height = rows.length * rowHeight + 'px';
    hover.refresh();
    const count = list.length;
    viewport.setAttribute('aria-label', count ? 'Changed files (' + count + ')' : 'No changed files');
    syncHeader();
    syncCommit();
    draw();
  }

  // Changes are checked by default when they first appear in the active changelist; unversioned and
  // conflicted files are not. New changes join the active list. Paths no longer changed leave their
  // lists, but only after a complete read (`complete`), so a failed nested read loses nothing.
  function adoptRepositories(list, complete) {
    const changed = new Set();
    let claimsChanged = false;
    const target = config.changelists.find(item => item.name === activeList());
    for (const repo of list) {
      for (const change of repo.snapshot.files.map(file => gitChange(file, repo))) {
        changed.add(change.key);
        if (known.has(change.key) || change.group !== 'changes') continue;
        if (target && !claims.has(change.key) && claims.size < gitChangelistPathLimit) { target.paths.push(change.key); claims.set(change.key, target.name); claimsChanged = true; }
        if ((claims.get(change.key) || '') === activeList()) included.add(change.key);
      }
    }
    if (complete) {
      const tracked = new Set(list.flatMap(repo => repo.snapshot.files.filter(file => file.kind !== 'untracked' && file.kind !== 'conflict').map(file => (repo.rel ? repo.rel + '/' : '') + file.path)));
      for (const item of config.changelists) {
        const kept = item.paths.filter(file => tracked.has(file));
        if (kept.length !== item.paths.length) { item.paths = kept; claimsChanged = true; }
      }
    }
    for (const key of [...known]) if (!changed.has(key)) known.delete(key);
    for (const key of [...included]) if (!changed.has(key)) included.delete(key);
    for (const key of [...excluded.keys()]) if (!changed.has(key)) excluded.delete(key);
    for (const key of changed) known.add(key);
    repos = list;
    if (claimsChanged) { syncClaims(); layoutChanged(); }
  }

  function includable(change) {
    return change.group !== 'conflicts';
  }

  function fileState(change) {
    if (!included.has(change.key)) return 'off';
    return excluded.get(change.key)?.size ? 'mixed' : 'on';
  }

  function inclusion(members) {
    const states = members.filter(includable).map(fileState);
    const on = states.filter(value => value === 'on').length;
    const any = states.filter(value => value !== 'off').length;
    return { checked: on > 0 && on === states.length, mixed: any > 0 && on < states.length, disabled: !states.length };
  }

  function toggle(row) {
    if (!row) return;
    const members = row.kind === 'file' ? [row.change] : row.members;
    const candidates = members.filter(includable);
    if (!candidates.length) return;
    const on = !inclusion(members).checked;
    for (const change of candidates) {
      excluded.delete(change.key);
      if (on) included.add(change.key);
      else included.delete(change.key);
    }
    syncCommit();
    draw();
    diffView.refreshInclusion();
  }

  // Each change the viewer shows covers one or more exact chunks; choices are kept per exact chunk so
  // they hold across whitespace modes and refreshes. Only text files present on both sides split.
  function mapChunks(shown, file) {
    const change = diffChange();
    partial = undefined;
    if (!change || !file.partial) return;
    const exact = config.whitespace === 'none' ? shown : gitDiffLines(file.base, file.work, 'none');
    const signatures = gitChunkSignatures(exact);
    const set = excluded.get(change.key);
    if (set) {
      const present = new Set(signatures);
      for (const signature of [...set]) if (!present.has(signature)) set.delete(signature);
      if (!set.size) excluded.delete(change.key);
    }
    partial = { key: change.key, signatures, groups: gitChunkGroups(exact, shown) };
    queueMicrotask(() => { syncCommit(); draw(); });
  }

  const chunkSignatures = index => partial.groups[index].map(item => partial.signatures[item]);

  function chunkState(index) {
    if (!partial || partial.key !== diffKey || !partial.groups[index]?.length) return null;
    if (!included.has(partial.key)) return 'off';
    const set = excluded.get(partial.key);
    const signatures = chunkSignatures(index);
    const out = signatures.filter(signature => set?.has(signature)).length;
    return out === 0 ? 'on' : out === signatures.length ? 'off' : 'mixed';
  }

  // Checking a change in an excluded file includes the file with only that change; unchecking the last
  // included change excludes the file.
  function toggleChunk(index) {
    if (chunkState(index) === null) return;
    const key = partial.key;
    const mine = chunkSignatures(index);
    const shown = partial.groups.flat().map(item => partial.signatures[item]);
    let set = excluded.get(key) || new Set();
    if (!included.has(key)) {
      included.add(key);
      set = new Set(shown.filter(signature => !mine.includes(signature)));
    } else if (chunkState(index) === 'off') {
      for (const signature of mine) set.delete(signature);
    } else {
      for (const signature of mine) set.add(signature);
      if (shown.every(signature => set.has(signature))) { included.delete(key); set.clear(); }
    }
    if (set.size) excluded.set(key, set);
    else excluded.delete(key);
    syncCommit();
    draw();
  }

  // What each checked file commits (or stashes): the whole file, or its text with excluded changes
  // put back. A stash also takes the text left on disk and the file's revision when it was read.
  async function commitEntries(list, stash = false) {
    const entries = [];
    for (const change of list) {
      const base = change.orig ? { path: change.path, orig: change.orig } : { path: change.path };
      const set = excluded.get(change.key);
      if (!set?.size) { entries.push({ ...base, mode: 'whole' }); continue; }
      const versions = await gitApi.gitVersions(change.root, change.path, change.orig);
      if (!versions.utf8 || !versions.exists.head || !versions.exists.work) {
        throw new Error('Part of ' + change.name + ' cannot be ' + (stash ? 'stashed' : 'committed') + ' on its own. Include or exclude the whole file.');
      }
      const exact = gitDiffLines(versions.head, versions.work, 'none');
      const keep = gitChunkSignatures(exact).map(signature => !set.has(signature));
      if (keep.every(Boolean)) entries.push({ ...base, mode: 'whole' });
      else if (keep.some(Boolean)) {
        const content = gitComposeText(versions.head, versions.work, exact, index => keep[index]);
        entries.push(stash
          ? { ...base, mode: 'content', content, remain: gitComposeText(versions.head, versions.work, exact, index => !keep[index]), revision: versions.revision }
          : { ...base, mode: 'content', content });
      }
    }
    return entries;
  }

  function setOpen(row, open) {
    if (!row || row.kind === 'file' || row.open === open) return;
    if (open) collapsed.delete(row.id);
    else collapsed.add(row.id);
    projection();
  }

  function syncHeader() {
    const name = current?.name || (root ? fileName(root) : '');
    const others = repos.length - 1;
    repoName.replaceChildren(uiElement('span', '', name));
    if (others > 0) repoName.append(uiElement('span', 'git-repo-more', '+' + others));
    repoName.title = (root || '') + (others > 0 ? ' · ' + (others + 1) + ' repositories, choose the current one' : '');
    repoName.disabled = others < 1;
    repoName.setAttribute('aria-label', 'Repository ' + name + (others > 0 ? ', ' + (others + 1) + ' repositories, choose one' : ''));
    if (others > 0) repoName.setAttribute('aria-haspopup', 'menu');
    else repoName.removeAttribute('aria-haspopup');
    const branch = snapshot ? snapshot.branch || (snapshot.oid ? snapshot.oid.slice(0, 7) + ' (detached)' : 'No commits') : '';
    branchName.replaceChildren();
    if (branch) branchName.append(icon('branch'), branch);
    branchName.title = (snapshot?.upstream ? branch + ' → ' + snapshot.upstream : branch) + ' · Branches';
    branchName.setAttribute('aria-label', 'Branch ' + branch + ', open branches');
    const ahead = snapshot?.ahead || 0;
    const behind = snapshot?.behind || 0;
    sync.textContent = [ahead ? '↑' + ahead : '', behind ? '↓' + behind : ''].filter(Boolean).join(' ');
    sync.title = [ahead ? ahead + ' to push' : '', behind ? behind + ' to pull' : ''].filter(Boolean).join(', ');
    sync.hidden = !sync.textContent;
    views.hidden = location.hidden = !root;
    syncCommitTools();
    syncBanner();
    const target = rows[selected];
    rollbackButton.disabled = !rollbackTargets(target).length;
  }

  function checkedChanges() {
    return changeList().filter(change => includable(change) && included.has(change.key));
  }

  // The repositories the checked changes belong to, in commit order: nested ones before the
  // repositories holding them, so a submodule's new commit exists before its pointer is committed.
  function commitRepositories(list = checkedChanges()) {
    const chosen = repos.filter(repo => list.some(change => change.repo === repo));
    return chosen.sort((a, b) => (b.rel ? b.rel.split('/').length : 0) - (a.rel ? a.rel.split('/').length : 0));
  }

  // Amend changes one repository's last commit: the one every checked change is in, or with nothing
  // checked the current one.
  function amendRepository() {
    const chosen = commitRepositories();
    return chosen.length > 1 ? null : chosen[0] || current;
  }

  function formOpen() { return !updatePanel.hidden || !stashPanel.hidden; }

  function syncCommit() {
    const count = checkedChanges().length;
    const text = message.value;
    const spread = amend.checked && !amendRepository();
    const ready = !busy && Boolean(snapshot) && Boolean(text.trim()) && (count > 0 || amend.checked) && !spread;
    commitButton.disabled = pushButton.disabled = !ready;
    // One main button: Commit steps back while the update panel or a form shows its own.
    commitButton.classList.toggle('primary', !formOpen());
    commitButton.textContent = amend.checked ? 'Amend Commit' : 'Commit';
    pushButton.textContent = amend.checked ? 'Amend and Push' : 'Commit and Push';
    message.disabled = amend.disabled = busy || !snapshot;
    syncRemote();
    stashView.syncTools();
    rebaseEditor.syncTools();
    const subject = text.split('\n')[0].length;
    hint.hidden = subject <= gitSubjectLimit && !spread;
    hint.textContent = spread ? 'Amend changes one repository’s last commit. Check files from one repository only.'
      : 'Subject is ' + subject + ' characters; ' + gitSubjectLimit + ' or fewer reads best in logs.';
    if (snapshot && !busy && config.view === 'commit' && status.element.dataset.keep !== 'true') {
      const files = changeList().length;
      setStatus(files ? count + ' of ' + files + (files === 1 ? ' file' : ' files') + ' included' : 'No local changes', 'quiet');
    }
  }

  function paintSelection() {
    let current;
    for (const node of canvas.children) {
      const on = Number(node.dataset.index) === selected;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
      if (on) current = node.id;
    }
    if (current) viewport.setAttribute('aria-activedescendant', current);
    else viewport.removeAttribute('aria-activedescendant');
    rollbackButton.disabled = !rollbackTargets(rows[selected]).length;
    queueDiff();
  }

  // The diff follows the selected file. Group and folder rows show a prompt instead.
  function selectedChange() {
    const entry = rows[selected];
    return entry?.kind === 'file' ? entry.change : undefined;
  }

  function diffChange() {
    return changeList().find(change => change.key === diffKey);
  }

  function queueDiff(force = false) {
    if (config.view !== 'commit') return;
    const change = selectedChange();
    const key = change?.key;
    if (!force && key === diffKey) return;
    clearTimeout(diffTimer);
    diffTimer = setTimeout(() => loadDiff(change, force && key === diffKey), force ? 0 : 60);
  }

  // Saves edits of "Your version" through File Viewer's checked write, which refuses a file that
  // changed on disk since it was read.
  function saveEdits(announce = false) {
    if (saving) return saving.then(() => saveEdits(announce));
    const pendingText = diffView.pendingText();
    if (!pendingText || !editing) return Promise.resolve(true);
    const target = editing;
    saving = (async () => {
      try {
        const result = await gitApi.fsWrite(target.path, pendingText.text, target.revision, target.encoding);
        target.revision = result.revision;
        if (editing === target) diffView.markSaved(pendingText.draft);
        if (announce && visible) setStatus('Saved ' + target.name + '.');
        return true;
      } catch (error) {
        if (!disposed) { setStatus('Could not save ' + target.name + ': ' + errorText(error), 'error'); keepStatus(); }
        return false;
      } finally {
        saving = null;
      }
    })();
    return saving;
  }

  // Only files File Viewer would edit, whose text matches what Git read and whose line endings are
  // uniform, are edited here; saving never rewrites endings or encoding.
  function editMeta(change, versions, disk) {
    if (!disk?.editable || disk.truncated || typeof disk.text !== 'string' || typeof versions.work !== 'string' || change.group === 'conflicts') return null;
    const text = disk.text.replace(/\r\n/g, '\n');
    if (text !== versions.work.replace(/\r\n/g, '\n')) return null;
    if (disk.eol === 'crlf' && disk.text.replace(/\r\n/g, '').includes('\n')) return null;
    return { eol: disk.eol, revision: disk.revision, encoding: disk.encoding };
  }

  function syncDirty() {
    if (diffView?.dirty || mergeView?.dirty || rebaseEditor?.dirty) dirtyFilePanes.add(pane);
    else dirtyFilePanes.delete(pane);
  }

  // A conflicted file shows what happened to it and how to resolve it, instead of a diff.
  async function showConflict(change, ticket, reload) {
    const kind = gitConflictNames[change.conflictKind] || 'Conflict';
    // A refresh of the file already shown keeps its actions in place until the new reply arrives.
    if (!reload) diffView.clear({ symbol: 'refresh', tone: 'loading', title: kind, detail: change.path });
    try {
      const versions = await gitApi.gitConflictVersions(change.root, change.path);
      if (ticket !== diffRequest || !visible || disposed) return;
      const merge = Object.assign(button('Merge…', () => openMerge(change)), { className: 'primary' });
      if (host) Object.assign(merge, { disabled: true, title: 'The merge view is not available over SSH yet. Accept a side, or edit the file and Mark as Resolved.' });
      const yours = button('Accept Yours…', () => resolveWith([change], 'yours'));
      const theirs = button('Accept Theirs…', () => resolveWith([change], 'theirs'));
      const why = mergeBlocker(versions);
      const sides = 'Yours: ' + versions.labels.yours + (versions.exists.yours ? '' : ' (deleted)') + ' · Theirs: ' + versions.labels.theirs + (versions.exists.theirs ? '' : ' (deleted)');
      diffView.clear({
        symbol: 'merge', title: kind + ' · ' + change.name,
        detail: sides + (why ? '. ' + why : '. Merge… opens your and their changes beside the result.'),
        actions: why ? [yours, theirs] : [merge, yours, theirs],
      });
    } catch (error) {
      if (ticket !== diffRequest || !visible || disposed) return;
      // Resolved since the last status read: the refresh that follows shows its new state.
      if (/not in conflict/.test(errorText(error))) { scheduleRefresh(); return; }
      diffView.clear({ symbol: 'warning', tone: 'error', title: 'Could not read this conflict', detail: errorText(error) });
    }
  }

  // Why a conflict cannot be merged line by line here, or '' when it can.
  function mergeBlocker(versions) {
    if (versions.binary) return 'It is not text, so take one side whole.';
    if (versions.tooLarge) return 'Files over 2 MiB are merged by taking one side whole.';
    if (!versions.mergeable) return 'Its text does not convert back to the same bytes, so take one side whole.';
    return '';
  }

  async function openMerge(change) {
    if (localOnly('The merge view')) return;
    if (!change || change.group !== 'conflicts' || busy) return;
    if (merging && !await cancelMerge()) return;
    if (!await saveEdits()) return;
    try {
      const versions = await gitApi.gitConflictVersions(change.root, change.path);
      if (disposed || !visible) return;
      const why = mergeBlocker(versions);
      if (why) { setStatus(change.name + ': ' + why, 'error'); keepStatus(); return; }
      // The result keeps the line endings most of your version (or theirs, when you deleted it) uses.
      const sample = versions.yours ?? versions.theirs ?? '';
      const crlf = (sample.match(/\r\n/g) || []).length * 2 > (sample.match(/\n/g) || []).length;
      // A side that deleted the file shows as empty; an empty result then deletes the file.
      const deleted = side => (versions.exists[side] ? '' : ' (deleted)');
      merging = { change, name: change.name, revision: versions.revision, encoding: versions.encoding, deletable: !versions.exists.yours || !versions.exists.theirs };
      showMerge(true);
      mergeView.show({
        path: change.path, name: change.name, base: versions.base ?? '', yours: versions.yours ?? '', theirs: versions.theirs ?? '', eol: crlf ? 'crlf' : 'lf',
        labels: { yours: versions.labels.yours + deleted('yours'), theirs: versions.labels.theirs + deleted('theirs') },
      });
      mergeView.focus();
      setStatus(mergeView.unresolved ? 'Merging ' + change.name + ' · resolve each conflict, then Apply.' : 'Merging ' + change.name + ' · no conflicting lines; check the result, then Apply.', 'info');
      keepStatus();
    } catch (error) {
      setStatus(errorText(error), 'error');
      keepStatus();
    }
  }

  // `load` reloads the diff at once; after a resolution the refresh that follows does it instead.
  function showMerge(on, load = true) {
    main.classList.toggle('merging', on);
    mergeView.element.hidden = !on;
    if (on) { diffView.suspend(); mergeView.resume(); }
    else {
      mergeView.suspend();
      if (visible && config.view === 'commit') { diffView.resume(); if (load) queueDiff(true); }
    }
  }

  function closeMerge(load = true) {
    merging = undefined;
    mergeView.close();
    showMerge(false, load);
    syncDirty();
    viewport.focus();
  }

  async function cancelMerge() {
    if (!merging) return true;
    if (mergeView.dirty && !await window.jov.confirm('git-merge-discard', merging.name)) return false;
    closeMerge();
    return true;
  }

  // The service writes the result in the file's encoding, refusing a file that changed on disk since
  // the merge opened, and stages it, which resolves it. An empty result deletes a file one side deleted.
  async function applyMerge(text, left) {
    const target = merging;
    if (!target || busy) return;
    if (left && !await window.jov.confirm('git-resolve-markers', target.name, left)) return;
    const remove = text === '' && target.deletable;
    const done = await run(() => gitApi.gitMergeResult(target.change.root, target.change.path, { text, encoding: target.encoding, revision: target.revision, remove }));
    if (!done || disposed) return;
    closeMerge(false);
    setStatus((remove ? 'Resolved ' + target.name + ' by deleting it' : 'Resolved ' + target.name) + '.');
    keepStatus();
    refresh();
  }

  // Accept Yours / Accept Theirs: the service asks first.
  async function resolveWith(list, side) {
    const files = list.filter(change => change.group === 'conflicts');
    if (!files.length) return;
    const done = await run(() => perRepository(files, (repo, items) => gitApi.gitResolve(repo.root, items.map(change => change.path), side)));
    if (!done || disposed) return;
    if (merging && files.some(change => change.key === merging.change.key)) closeMerge(false);
    setStatus('Resolved ' + (files.length === 1 ? files[0].name : files.length + ' files') + ' with ' + (side === 'yours' ? 'your' : 'their') + ' version.');
    keepStatus();
    refresh();
  }

  // Stages conflicted files as they are on disk. Files that still hold conflict markers ask first.
  async function markResolved(list) {
    const files = list.filter(change => change.group === 'conflicts');
    if (!files.length || busy) return;
    const marked = [];
    for (const change of files) {
      // Over SSH the working text comes through Git's own file reader.
      const disk = host
        ? await gitApi.gitVersions(change.root, change.path).then(versions => ({ text: versions.work }), () => null)
        : await window.jov.fsRead(absolute(change)).catch(() => null);
      if (typeof disk?.text === 'string' && gitConflictMarker.test(disk.text)) marked.push(change);
    }
    if (marked.length && !await window.jov.confirm('git-resolve-markers', marked.length === 1 ? marked[0].name : marked.length + ' files', marked.length === 1 ? 1 : marked.length)) return;
    const done = await run(() => perRepository(files, (repo, items) => gitApi.gitAdd(repo.root, items.map(change => change.path)).then(() => true)));
    if (!done || disposed) return;
    setStatus('Marked ' + (files.length === 1 ? files[0].name : files.length + ' files') + ' as resolved.');
    keepStatus();
    refresh();
  }

  function conflictList() {
    return changeList().filter(change => change.group === 'conflicts');
  }

  // Selects the next conflicted file and opens it in the merge view when it can be merged.
  async function resolveNext() {
    const list = conflictList();
    if (!list.length) return;
    if (collapsed.has('conflicts')) setOpen(rows.find(row => row.id === 'conflicts'), true);
    const index = rows.findIndex(row => row.kind === 'file' && row.change.key === list[0].key);
    if (index >= 0) choose(index, true);
    const versions = await gitApi.gitConflictVersions(list[0].root, list[0].path).catch(() => null);
    if (versions && !mergeBlocker(versions)) openMerge(list[0]);
    else viewport.focus();
  }

  async function loadDiff(change, keepScroll) {
    const ticket = ++diffRequest;
    if (diffView.dirty && diffView.file?.path !== change?.path) {
      if (!await saveEdits() || ticket !== diffRequest) return;
    }
    diffKey = change?.key;
    if (!visible || !root) return;
    if (!change) {
      diffView.clear({ symbol: 'file', title: 'Select a file', detail: rows.length ? 'Choose a changed file to compare it with the last commit.' : 'There are no local changes.' });
      return;
    }
    if (change.group === 'conflicts') {
      showConflict(change, ticket, keepScroll);
      return;
    }
    if (change.path.endsWith('/')) {
      diffView.clear({ symbol: 'folderSolid', title: 'Unversioned folder', detail: 'Commit or add it to include everything inside ' + change.name + '.' });
      return;
    }
    // A submodule commits only the commit it points at; its own files show under its repository.
    if (change.submodule) {
      const inner = repos.find(repo => sameFilePath(repo.root, absolute(change)));
      const what = [change.submodule.commit ? 'It points at a new commit' : '', change.submodule.modified ? 'it has uncommitted changes' : '', change.submodule.untracked ? 'it has unversioned files' : ''].filter(Boolean).join(', ');
      diffView.clear({
        symbol: 'project', title: 'Submodule ' + change.name,
        detail: (what ? what.charAt(0).toUpperCase() + what.slice(1) + '. ' : '') + 'Committing it here records the commit it points at.',
        actions: inner && inner !== current ? [button('Make Current Repository', () => selectRepository(inner))] : [],
      });
      return;
    }
    if (!keepScroll || diffView.file?.path !== change.path) {
      diffView.clear({ symbol: 'refresh', tone: 'loading', title: 'Comparing…', detail: change.path });
    }
    try {
      const [versions, disk] = await Promise.all([
        gitApi.gitVersions(change.root, change.path, change.orig),
        change.state === 'deleted' ? null : gitApi.fsRead(absolute(change)).catch(() => null),
      ]);
      if (ticket !== diffRequest || !visible || disposed) return;
      const open = button('Open in File Viewer', () => openFile(change));
      const openable = change.state !== 'deleted';
      if (versions.binary) {
        diffView.clear({ symbol: 'file', title: 'Binary file', detail: change.name + ' changed, but it is not text.', actions: openable ? [open] : [] });
        return;
      }
      if (versions.tooLarge) {
        diffView.clear({ symbol: 'file', title: 'Too large to compare', detail: 'Files over 2 MiB are not compared here.', actions: openable ? [open] : [] });
        return;
      }
      const base = change.orig || change.path;
      const edit = versions.exists.work ? editMeta(change, versions, disk) : null;
      // A reload while edits are unsaved keeps the revision they were made against.
      const keep = diffView.dirty && editing?.key === change.key;
      if (!keep) editing = edit ? { key: change.key, path: absolute(change), name: change.name, revision: edit.revision, encoding: edit.encoding } : undefined;
      diffView.show({
        edit: keep ? diffView.file.edit : edit,
        path: change.path, name: change.name, base: versions.head ?? '', work: versions.work ?? '', openable,
        baseLabel: versions.exists.head ? (change.repo.snapshot.oid ? change.repo.snapshot.oid.slice(0, 7) : 'HEAD') + ' · ' + base : 'New file · ' + change.path,
        workLabel: versions.exists.work ? 'Your version' : 'Deleted',
        partial: change.group === 'changes' && versions.exists.head && versions.exists.work && versions.utf8 === true,
      }, { keepScroll });
    } catch (error) {
      if (ticket !== diffRequest || !visible || disposed) return;
      diffView.clear({ symbol: 'warning', tone: 'error', title: 'Could not compare this file', detail: errorText(error) });
    }
  }

  function stepFile(direction) {
    for (let index = selected + direction; index >= 0 && index < rows.length; index += direction) {
      if (rows[index].kind !== 'file') continue;
      choose(index, true);
      return;
    }
  }

  // Side by side in wide blocks; the diff goes under the changes when the block is narrow.
  function arrange() {
    const next = content.clientWidth > 0 && content.clientWidth < 640;
    if (next !== stacked) {
      stacked = next;
      main.classList.toggle('stacked', stacked);
      divider.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    }
    changes.style.flexBasis = config.split + '%';
    divider.setAttribute('aria-valuenow', String(config.split));
  }

  function resize(value) {
    config.split = Math.max(20, Math.min(80, Math.round(value)));
    arrange();
    draw();
    layoutChanged();
  }

  function choose(index, reveal = false) {
    if (!rows.length) return;
    selected = Math.max(0, Math.min(rows.length - 1, index));
    const top = selected * rowHeight;
    if (reveal && (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight)) {
      viewport.scrollTop = top < viewport.scrollTop ? top : top + rowHeight - viewport.clientHeight;
      draw();
    } else paintSelection();
  }

  function checkbox(state, label) {
    const box = uiElement('input');
    box.type = 'checkbox';
    box.tabIndex = -1;
    box.checked = state.checked;
    box.indeterminate = state.mixed;
    box.disabled = state.disabled;
    box.setAttribute('aria-label', label);
    return box;
  }

  function draw() {
    if (!visible) return;
    const start = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - 5);
    const end = Math.min(rows.length, start + Math.ceil(viewport.clientHeight / rowHeight) + 11);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const entry = rows[index];
      const node = uiElement('div', 'file-row git-row');
      node.style.top = index * rowHeight + 'px';
      node.style.paddingInlineStart = 6 + entry.level * 16 + 'px';
      node.dataset.index = index;
      node.dataset.kind = entry.kind;
      node.id = pane.dataset.id + '-git-' + index;
      node.setAttribute('role', 'treeitem');
      node.setAttribute('aria-level', String(entry.level + 1));
      const state = inclusion(entry.kind === 'file' ? [entry.change] : entry.members);
      node.setAttribute('aria-checked', state.disabled ? 'false' : state.mixed ? 'mixed' : String(state.checked));
      const twist = uiElement('span', 'file-twist', entry.kind === 'file' ? '' : entry.open ? '▾' : '▸');
      if (entry.kind !== 'file') {
        node.setAttribute('aria-expanded', String(entry.open));
        twist.onclick = event => { event.stopPropagation(); setOpen(entry, !entry.open); };
      }
      const box = checkbox(state, 'Include ' + (entry.kind === 'file' ? entry.change.path : entry.label));
      box.onclick = event => { event.stopPropagation(); viewport.focus(); choose(index); toggle(entry); };
      node.append(twist, box);
      if (entry.kind === 'file') {
        const change = entry.change;
        node.dataset.state = change.state;
        node.setAttribute('aria-label', change.path + ', ' + (gitConflictNames[change.conflictKind] || gitStateNames[change.state]));
        const name = uiElement('span', 'git-name', change.name);
        const folder = uiElement('span', 'git-folder', config.groupByFolder ? '' : change.orig ? change.orig + ' →' : change.folder);
        if (change.orig && !config.groupByFolder) folder.textContent = 'from ' + change.orig;
        if (change.group === 'conflicts') folder.textContent = [gitConflictNames[change.conflictKind], folder.textContent].filter(Boolean).join(' · ');
        if (change.submodule) folder.textContent = ['submodule', folder.textContent].filter(Boolean).join(' · ');
        node.title = change.path + ' · ' + gitStateNames[change.state];
        node.append(fileIcon({ name: change.name.replace(/\/$/, ''), directory: change.path.endsWith('/') || Boolean(change.submodule) }), name, folder);
      } else {
        const count = entry.members.length;
        const files = count + (count === 1 ? ' file' : ' files');
        if (entry.kind === 'folder') node.append(icon('folderSolid'));
        if (entry.kind === 'repo') {
          // A repository level: its name, branch and how far it is from its upstream.
          const repoState = entry.repo.snapshot;
          const branch = repoState.branch || (repoState.oid ? repoState.oid.slice(0, 7) : 'No commits');
          const drift = [repoState.ahead ? '↑' + repoState.ahead : '', repoState.behind ? '↓' + repoState.behind : ''].filter(Boolean).join(' ');
          node.append(icon('project'), uiElement('span', 'git-group-name', entry.label), uiElement('span', 'git-repo-branch', branch + (drift ? ' ' + drift : '')), uiElement('span', 'git-count', files));
          node.title = entry.repo.root + ' · ' + branch;
          node.setAttribute('aria-label', 'Repository ' + entry.label + ', ' + branch + ', ' + files);
        } else {
          node.append(uiElement('span', 'git-group-name', entry.label));
          if (entry.active) node.append(uiElement('span', 'git-list-active', 'active'));
          node.append(uiElement('span', 'git-count', files));
          node.setAttribute('aria-label', entry.label + (entry.active ? ' (active changelist)' : '') + ', ' + files);
        }
        if (entry.list !== undefined) node.dataset.list = entry.list || 'default';
      }
      node.onclick = () => { viewport.focus(); choose(index); };
      node.ondblclick = () => activate(entry);
      node.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        choose(index);
        actions(event.clientX, event.clientY, entry);
      };
      fragment.append(node);
    }
    canvas.replaceChildren(fragment);
    paintSelection();
  }

  // A change's full path: on this PC a Windows path, over SSH its repository id form (`ssh://…/file`).
  const absolute = change => joinPath(change.root, change.path);

  function openFile(change) {
    if (!change || change.state === 'deleted' || change.path.endsWith('/') || change.submodule) return;
    dispatchWidgetCommand('git', tab, 'preview.open', { path: serverPath(absolute(change)), name: change.name, ...(host ? { remote: host } : {}) });
  }

  function activate(entry) {
    if (!entry) return;
    if (entry.kind === 'file' && entry.change.group === 'conflicts') openMerge(entry.change);
    else if (entry.kind === 'file') { queueDiff(); diffView.focus(); }
    else setOpen(entry, !entry.open);
  }

  // Tracked changes can be rolled back; unversioned files are deleted instead.
  function rollbackTargets(entry) {
    if (!entry || !snapshot) return [];
    const members = entry.kind === 'file' ? [entry.change] : entry.members;
    return members.filter(change => change.group === 'changes');
  }

  async function run(action, progress) {
    if (busy) return;
    busy = true;
    syncCommit();
    if (progress) setStatus(progress, 'info');
    try {
      return await action();
    } catch (error) {
      if (visible) setStatus(errorText(error).replace(/^NOTREPO: /, ''), 'error');
    } finally {
      busy = false;
      syncCommit();
    }
  }

  async function rollback(entry) {
    const targets = rollbackTargets(entry);
    if (!targets.length) return;
    const done = await run(() => perRepository(targets, (repo, items) => gitApi.gitRollback(repo.root, items.flatMap(change => change.orig ? [change.path, change.orig] : [change.path]))));
    if (done) { setStatus('Rolled back ' + (targets.length === 1 ? targets[0].name : targets.length + ' files') + '.'); keepStatus(); refresh(); }
  }

  async function addToVcs(changes) {
    const done = await run(() => perRepository(changes, (repo, items) => gitApi.gitAdd(repo.root, items.map(change => change.path)).then(() => true)));
    if (done) {
      for (const change of changes) included.add(change.key);
      refresh();
    }
  }

  async function remove(changes) {
    if (localOnly('Deleting files')) return;
    const done = await run(() => perRepository(changes, (repo, items) => gitApi.gitDelete(repo.root, items.map(change => change.path))));
    if (done) refresh();
  }

  // One call per repository for changes from several, nested ones first; stops at the first that is
  // declined (a confirmation answered No) and returns that answer.
  async function perRepository(list, call) {
    let result = true;
    for (const repo of commitRepositories(list)) {
      result = await call(repo, list.filter(change => change.repo === repo));
      if (!result) break;
    }
    return result;
  }

  function keepStatus() {
    status.element.dataset.keep = 'true';
  }

  function actions(x, y, entry) {
    if (!entry || !root) return;
    const members = entry.kind === 'file' ? [entry.change] : entry.members;
    const unversioned = members.filter(change => change.group === 'unversioned');
    const conflicted = members.filter(change => change.group === 'conflicts');
    const menu = [];
    const add = (symbol, label, action) => menu.push(actionRow(symbol, label, action));
    const state = inclusion(members);
    if (!state.disabled) add(state.checked ? 'close' : 'plus', state.checked ? 'Exclude from Commit' : 'Include in Commit', () => toggle(entry));
    if (conflicted.length) {
      if (entry.kind === 'file' && !host) add('merge', 'Merge…', () => openMerge(entry.change));
      add('left', 'Accept Yours…', () => resolveWith(conflicted, 'yours'));
      add('right', 'Accept Theirs…', () => resolveWith(conflicted, 'theirs'));
      add('plus', 'Mark as Resolved', () => markResolved(conflicted));
    }
    if (entry.kind === 'file' && entry.change.state !== 'deleted' && !entry.change.path.endsWith('/') && !entry.change.submodule) add('file', 'Open in File Viewer', () => openFile(entry.change));
    if (entry.kind === 'file' && entry.change.group === 'changes' && !entry.change.path.endsWith('/') && !entry.change.submodule) {
      add('history', 'Show History', () => fileCommand({ action: 'history', file: absolute(entry.change) }));
      add('compare', 'Show Diff with Branch…', () => chooseRef(absolute(entry.change)));
    }
    if (rollbackTargets(entry).length) add('undo', 'Rollback…', () => rollback(entry));
    if (unversioned.length) {
      add('plus', 'Add to VCS', () => addToVcs(unversioned));
      if (entry.kind === 'file') {
        if (!host) add('eyeOff', 'Add to .gitignore', () => ignore(entry.change, false));
        const extension = /\.([A-Za-z0-9_+-]{1,32})$/.exec(entry.change.path)?.[1];
        if (extension && !host) add('eyeOff', 'Ignore All .' + extension + ' Files', () => ignore(entry.change, true));
      }
      if (!host) add('close', 'Delete…', () => remove(unversioned));
    }
    const tracked = members.filter(change => change.group === 'changes');
    if (tracked.length) add('stack', withShortcut('Move to Another Changelist…', 'git.move-changelist'), () => openMoveChangelist(tracked));
    if (entry.kind === 'group' && entry.group === 'changes') {
      add('plus', 'New Changelist…', () => openChangelistForm());
      if (entry.list) add('edit', 'Rename Changelist…', () => openChangelistForm(entry.list));
      if (config.changelists.length && entry.list !== activeList()) add('star', 'Set Active Changelist', () => setActiveChangelist(entry.list));
      if (entry.list) add('close', 'Delete Changelist', () => deleteChangelist(entry.list));
    }
    if (entry.kind === 'repo' && entry.repo !== current) add('project', 'Make Current Repository', () => selectRepository(entry.repo));
    if (!state.disabled && !snapshot?.operation) add('stack', 'Stash Changes…', () => openStash());
    if (entry.kind === 'file') {
      add('stack', 'Copy Path', () => window.jov.writeClipboard(serverPath(absolute(entry.change))));
      add('stack', 'Copy Relative Path', () => window.jov.writeClipboard(entry.change.path));
    }
    if (menu.length) showMenu($('widget-menu'), menu, x, y);
  }

  // The repository whose merge, rebase, cherry-pick or revert stopped part way: the current one first.
  function operationRepository() {
    return snapshot?.operation ? current : repos.find(repo => repo.snapshot.operation);
  }

  function syncBanner() {
    const repo = operationRepository();
    const state = repo?.snapshot.operation;
    banner.hidden = !state;
    if (!state) return;
    const conflicts = repo.snapshot.files.filter(file => file.kind === 'conflict').length;
    const name = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', am: 'Patch application' }[state] || 'Operation';
    bannerText.textContent = name + ' in progress' + (repos.length > 1 ? ' in ' + repo.name : '') + ' · ' + (conflicts
      ? conflicts + (conflicts === 1 ? ' conflict' : ' conflicts') + '. Resolve and stage them, then Continue.'
      : 'Conflicts are resolved. Continue to finish, or Abort.');
    continueButton.disabled = busy || conflicts > 0;
    resolveButton.hidden = !conflicts;
    resolveButton.disabled = busy;
    continueButton.title = conflicts ? 'Resolve and stage every conflict first' : '';
    abortButton.disabled = busy;
  }

  // Update, push and fetch reach every repository: update those on a branch with an upstream and no
  // operation in progress, push those with commits the upstream lacks (and the current one).
  const updateTargets = () => repos.length > 1 ? repos.filter(repo => repo.snapshot.branch && repo.snapshot.upstream && !repo.snapshot.operation) : [current].filter(Boolean);
  const pushTargets = () => repos.length > 1
    ? repos.filter(repo => repo.snapshot.branch && (repo === current || (repo.snapshot.upstream && repo.snapshot.ahead > 0)))
    : [current].filter(repo => repo?.snapshot.branch);

  function syncRemote() {
    const ready = Boolean(snapshot) && Boolean(root) && !busy;
    for (const control of remoteButtons) control.disabled = !ready;
    remotesButton.disabled = !root;
    updateButton.disabled = !ready || (repos.length > 1 ? !updateTargets().length : Boolean(snapshot?.operation) || !snapshot?.branch);
    pushOnlyButton.disabled = !ready || !pushTargets().length;
    syncBanner();
  }

  function openUpdate() {
    if (updateButton.disabled) return;
    const targets = updateTargets();
    if (repos.length > 1) {
      const names = targets.map(repo => repo.name);
      updateTarget.textContent = 'Brings each upstream into ' + (names.length === 1 ? names[0] : names.length + ' repositories: ' + names.join(', ')) + '.';
    } else {
      const branch = snapshot.branch;
      updateTarget.textContent = snapshot.upstream ? 'Brings ' + snapshot.upstream + ' into ' + branch + '.' : branch + ' has no upstream branch yet.';
    }
    updateMode.value = config.updateMode;
    updateStash.input.checked = config.updateStash;
    updateGo.disabled = repos.length > 1 ? !targets.length : !snapshot.upstream;
    if (updatePanel.hidden) {
      panel.close();
      updatePanel.hidden = false;
      syncCommit();
      updateButton.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outsideUpdate, true);
    }
    (updateGo.disabled ? updateMode : updateGo).focus();
  }

  function closeUpdate(focus) {
    if (updatePanel.hidden) return;
    updatePanel.hidden = true;
    syncCommit();
    updateButton.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outsideUpdate, true);
    if (focus) updateButton.focus();
  }

  // Runs a cancellable remote operation with the progress row; Cancel stops Git and its helpers.
  // Clone runs without a repository open (`needsRoot` false). The run light, the tab and the activity island
  // follow it; `stopped(result)` gives the words for a result that needs the user, such as conflicts.
  async function remote(label, action, needsRoot = true, stopped) {
    if (busy || (needsRoot && !root)) return;
    const op = crypto.randomUUID();
    operation = { op, label };
    progressText.textContent = label + '…';
    cancelButton.disabled = false;
    progress.hidden = false;
    endRun = startRun(tab, pane, label);
    try {
      return await run(async () => {
        try {
          const result = await action(op);
          const outcome = stopped?.(result);
          // A declined confirmation answers false: nothing ran.
          endRun(outcome ? 'fail' : result === undefined || result === false ? undefined : 'ok', outcome ? { outcome } : {});
          return result;
        } catch (error) {
          endRun(errorText(error) === 'Cancelled.' ? undefined : 'fail');
          if (errorText(error) === 'Cancelled.') { setStatus(label + ' cancelled.'); keepStatus(); return undefined; }
          throw error;
        }
      });
    } finally {
      operation = undefined;
      progress.hidden = true;
      refresh();
    }
  }

  // One remote operation over several repositories in turn, under one progress row: each gets its own
  // cancellable Git operation, and Cancel also stops the ones not started. `stop(result)` ends early.
  // Resolves to [{repo, result}] for the repositories done, or undefined when cancelled.
  function remoteEach(label, targets, action, stop) {
    return remote(label, async op => {
      const results = [];
      for (const [index, repo] of targets.entries()) {
        if (operation.cancelled) throw new Error('Cancelled.');
        const step = index ? crypto.randomUUID() : op;
        operation.op = step;
        operation.label = targets.length > 1 ? label + ' ' + repo.name + ' (' + (index + 1) + ' of ' + targets.length + ')' : label;
        progressText.textContent = operation.label + '…';
        const result = await action(repo, step);
        results.push({ repo, result });
        if (stop?.(result)) break;
      }
      return results;
    }, true, results => (stop?.(results.at(-1)?.result) ? 'stopped on conflicts' : ''));
  }

  async function remoteWithStatus(label, action, message) {
    const result = await remote(label, action);
    const text = result !== undefined && !disposed ? message(result) : '';
    if (text) { setStatus(text); keepStatus(); }
  }

  // The form slot under the header holds one form at a time: Stash Changes, Show Diff with Branch,
  // Manage Remotes or Clone.
  function openSlot(label, element) {
    closeUpdate(false);
    panel.close();
    if (!stashPanel.hidden && stashPanel.firstChild !== element) remotesPanel.cancel();
    stashPanel.setAttribute('aria-label', label);
    stashPanel.replaceChildren(element);
    if (stashPanel.hidden) {
      stashPanel.hidden = false;
      syncCommit();
      document.addEventListener('pointerdown', outsideStash, true);
    }
  }

  const remotesPanel = gitRemotesPanel({
    id: pane.dataset.id, api: gitApi,
    root: () => root,
    run: action => run(action),
    attempt: async action => {
      if (busy) return undefined;
      busy = true;
      syncCommit();
      try { return await action(); } finally { busy = false; if (!disposed) { syncCommit(); refresh(); } }
    },
    status: (text, tone) => { if (disposed || !text) return; setStatus(text, tone); keepStatus(); },
    close: focus => closeStash(focus),
  });

  function openRemotes() {
    if (!root) return;
    openSlot('Manage Remotes', remotesPanel.element);
    remotesPanel.load();
  }

  function openClone() {
    if (localOnly('Clone')) return;
    const form = gitCloneForm({
      id: pane.dataset.id + '-clone', api: gitApi,
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      clone: (url, parent, name) => {
        if (busy) throw new Error('Wait for the current Git operation to finish.');
        cloneRepository(url, parent, name);
        return true;
      },
    });
    openSlot('Clone Repository', form.element);
    form.focus();
  }

  // A clone opens in this block when it has no repository, otherwise in a new Git block.
  async function cloneRepository(url, parent, name) {
    if (!await saveEdits()) return;
    const result = await remote('Cloning', op => gitApi.gitClone(op, { url, parent, name }).then(cloned => {
      if (!disposed && !root) { config.directory = cloned.path; layoutChanged(); }
      return cloned;
    }), false);
    if (!result || disposed) return;
    setStatus('Cloned into ' + result.path + '.');
    keepStatus();
    if (!sameFilePath(config.directory, result.path)) openGitWidget(tab, result.path);
  }

  // Create Repository: `git init` in the folder this block was asked to open.
  async function createRepository() {
    if (localOnly('Create Repository')) return;
    if (root) { setStatus(fileName(root) + ' is already a Git repository.'); keepStatus(); return; }
    const directory = directoryToOpen();
    if (!directory) { chooseFolder(); return; }
    const done = await run(() => gitApi.gitInit(directory));
    if (!done || disposed) return;
    config.directory = done.root;
    layoutChanged();
    setStatus('Created a Git repository in ' + done.root + '.');
    keepStatus();
    refresh();
  }

  async function ignore(change, extension) {
    if (localOnly('Add to .gitignore')) return;
    const result = await run(() => gitApi.gitIgnore(change.root, { path: change.path, extension }));
    if (!result || disposed) return;
    setStatus(result.added ? 'Added ' + result.pattern + ' to .gitignore.' : result.pattern + ' is already in .gitignore.');
    keepStatus();
    refresh();
  }

  const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

  async function fetchRemotes() {
    const results = await remoteEach('Fetching', repos.length > 1 ? repos : [current], (repo, op) => gitApi.gitFetch(repo.root, op));
    if (!results || disposed) return;
    const updated = results.reduce((sum, item) => sum + (item.result?.updated || 0), 0);
    const where = results.length > 1 ? ' ' + results.length + ' repositories' : '';
    setStatus(updated ? 'Fetched' + where + ' · ' + plural(updated, 'reference') + ' updated.' : 'Fetched' + where + ' · Everything is up to date.');
    keepStatus();
  }

  async function updateProject() {
    closeUpdate(false);
    if (!await saveEdits()) return;
    const mode = config.updateMode;
    const targets = updateTargets();
    const skipped = repos.length > 1 ? repos.filter(repo => !targets.includes(repo)).map(repo => repo.name) : [];
    const results = await remoteEach('Updating', targets, (repo, op) => gitApi.gitUpdate(repo.root, op, { mode, stash: config.updateStash, hooks: config.hooks }), result => result?.result === 'conflicts');
    if (!results?.length || disposed) return;
    if (results.length > 1 || skipped.length) {
      const stopped = results.find(item => item.result?.result === 'conflicts');
      const pulled = results.filter(item => item.result?.result === 'updated');
      const parts = stopped
        ? [(stopped.result.operation === 'rebase' ? 'Rebase' : 'Merge') + ' in ' + stopped.repo.name + ' stopped on conflicts. Resolve them, then Continue or Abort.']
        : [pulled.length ? 'Updated ' + pulled.map(item => item.repo.name + ' (' + plural(item.result.behind, 'new commit') + ')').join(', ') + '.' : 'Everything is up to date.'];
      if (skipped.length) parts.push('Skipped ' + skipped.join(', ') + ' (no upstream or an operation in progress).');
      setStatus(parts.join(' '), stopped ? 'error' : 'notice');
      keepStatus();
      return;
    }
    const result = results[0].result;
    if (result.result === 'current') setStatus('Already up to date with ' + result.upstream + '.' + (result.ahead ? ' ' + plural(result.ahead, 'commit') + ' to push.' : ''));
    else if (result.result === 'updated') setStatus((mode === 'rebase' ? 'Rebased onto ' + result.upstream + ' · ' : 'Merged from ' + result.upstream + ' · ') + plural(result.behind, 'new commit') + '.');
    else setStatus((result.operation === 'rebase' ? 'Rebase' : 'Merge') + ' stopped on conflicts. Resolve them, then Continue or Abort.', 'error');
    keepStatus();
  }

  // The Push Commits sheet, unless turned off in the settings. `name` is a branch other than the current one.
  // `name` is a branch of the current repository other than its current one; without it the sheet
  // covers `targets`, each repository's current branch.
  async function confirmPush(name, targets = [current]) {
    if (!config.confirmPush) return true;
    if (busy || !root) return false;
    const many = targets.length > 1;
    return gitPushDialog({
      api: gitApi,
      repository: many ? targets.length + ' repositories' : targets[0].root,
      targets: name ? [{ root, branch: name, repository: current.name }] : targets.map(repo => ({ root: repo.root, repository: repo.name })),
    });
  }

  // Pushes repositories in turn; the summary names each upstream.
  async function pushRepositories(targets, prefix = '') {
    const results = await remoteEach('Pushing', targets, (repo, op) => gitApi.gitPush(repo.root, op, config.hooks));
    if (!results?.length || disposed) return;
    const where = results.map(item => (targets.length > 1 ? item.repo.name + ' → ' : '') + item.result).join(', ');
    setStatus(prefix + (prefix ? ' · Pushed to ' : 'Pushed to ') + where + (prefix ? '' : '.'));
    keepStatus();
  }

  async function pushCommits() {
    if (pushOnlyButton.disabled) return;
    const targets = pushTargets();
    const chosen = targets.length ? await confirmPush(undefined, targets) : false;
    if (!chosen || disposed) return;
    // The sheet leaves out repositories with nothing to push.
    await pushRepositories(Array.isArray(chosen) ? targets.filter(repo => chosen.includes(repo.root)) : targets);
  }

  async function finishOperation(action) {
    const repo = operationRepository();
    if (!repo) return;
    const done = await run(() => gitApi.gitOperation(repo.root, action));
    if (done?.result === 'conflicts' && !disposed) { setStatus('Continued, and the ' + done.operation + ' stopped on conflicts again. Resolve them, then Continue.', 'error'); keepStatus(); }
    else if (done && !disposed) { setStatus(action === 'abort' ? 'Aborted.' : 'Finished.'); keepStatus(); }
    refresh();
  }

  function toggleConsole(open = consoleDrawer.hidden) {
    consoleDrawer.hidden = !open;
    consoleButton.setAttribute('aria-pressed', String(open));
    if (open) { loadConsole(); consoleLog.focus(); }
    else consoleButton.focus();
  }

  const consoleTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  async function loadConsole() {
    if (!root) { consoleLog.replaceChildren(uiElement('p', 'git-console-empty', 'No repository open.')); return; }
    const ticket = ++consoleTicket;
    try {
      const entries = await gitApi.gitConsole(root);
      if (ticket !== consoleTicket || disposed) return;
      const follow = consoleLog.scrollTop + consoleLog.clientHeight >= consoleLog.scrollHeight - 4;
      const nodes = entries.map(entry => {
        const node = uiElement('div', 'git-console-entry');
        node.dataset.ok = String(entry.ok);
        const head = uiElement('div', 'git-console-command');
        head.append(uiElement('span', 'git-console-time', consoleTime.format(entry.time)), uiElement('span', '', entry.command));
        node.append(head);
        if (entry.output) node.append(uiElement('pre', 'git-console-output', entry.output));
        return node;
      });
      consoleLog.replaceChildren(...(nodes.length ? nodes : [uiElement('p', 'git-console-empty', 'Commands that change the repository appear here.')]));
      if (follow || nodes.length) consoleLog.scrollTop = consoleLog.scrollHeight;
    } catch (error) {
      if (ticket === consoleTicket) consoleLog.replaceChildren(uiElement('p', 'git-console-empty', errorText(error)));
    }
  }

  // Commits the checked changes of each repository with the same message, nested repositories first.
  // A failure stops the rest and says which repositories were already committed.
  async function commit(push) {
    if (commitButton.disabled) return;
    if (!await saveEdits() || busy) return;
    const changesToCommit = checkedChanges();
    const targets = amend.checked ? [amendRepository()] : commitRepositories(changesToCommit);
    const done = [];
    // Commit hooks can take long, so a commit shows as a run like a push does.
    const end = endRun = startRun(tab, pane, push && !config.confirmPush ? 'Committing and pushing' : 'Committing');
    const results = await run(async () => {
      for (const repo of targets) {
        const entries = await commitEntries(changesToCommit.filter(change => change.repo === repo));
        if (!entries.length && !amend.checked) continue;
        const request = { message: message.value, amend: amend.checked, push: push && !config.confirmPush, hooks: config.hooks, signoff: config.signoff, entries };
        try {
          done.push({ repo, result: await gitApi.gitCommit(repo.root, request) });
        } catch (error) {
          if (!done.length) throw error;
          throw new Error('Committed ' + done.map(item => item.repo.name).join(', ') + ', then ' + repo.name + ' failed: ' + errorText(error));
        }
        for (const change of changesToCommit) if (change.repo === repo) excluded.delete(change.key);
      }
      if (!done.length) throw new Error('No changes are included in the commit.');
      return done;
    }, push ? 'Committing and pushing…' : 'Committing…');
    end(results && !results.some(item => item.result.pushError) ? 'ok' : 'fail');
    if (done.length && !results && !disposed) refresh();
    if (!results || disposed) return;
    // Changes left out stay on disk and are included by default next time.
    message.value = '';
    amend.checked = false;
    amendMessage = undefined;
    const many = results.length > 1;
    const summary = many
      ? 'Committed ' + results.map(item => item.repo.name + ' ' + item.result.hash).join(', ') + ': ' + results[0].result.subject
      : 'Committed ' + results[0].result.hash + ': ' + results[0].result.subject;
    const failed = results.filter(item => item.result.pushError);
    const pushed = results.filter(item => item.result.pushed);
    if (failed.length) setStatus(summary + ' · Push failed: ' + failed.map(item => (many ? item.repo.name + ': ' : '') + item.result.pushError).join('; '), 'error');
    else setStatus(pushed.length ? summary + ' · Pushed to ' + pushed.map(item => (many ? item.repo.name + ' → ' : '') + item.result.pushed).join(', ') : summary);
    keepStatus();
    refresh();
    if (push && config.confirmPush) {
      const committed = results.map(item => item.repo).filter(repo => repo.snapshot.branch);
      const chosen = committed.length ? await confirmPush(undefined, committed) : false;
      if (!chosen || disposed) return;
      await pushRepositories(Array.isArray(chosen) ? committed.filter(repo => chosen.includes(repo.root)) : committed, summary);
    }
  }

  function closeStash(focus) {
    if (stashPanel.hidden) return;
    remotesPanel.cancel();
    stashPanel.hidden = true;
    stashPanel.replaceChildren();
    syncCommit();
    document.removeEventListener('pointerdown', outsideStash, true);
    if (focus) (config.view === 'stash' ? stashView : config.view === 'log' ? logView : { focus: () => viewport.focus() }).focus();
  }

  // Changelists. Names and paths are kept in the layout; the default list ("Changes") is implicit.
  function changelistProblem(value, except) {
    if (!value) return '';
    if (!gitChangelistName(value)) return 'Use up to 64 characters, without line breaks or spaces at either end.';
    const taken = [gitDefaultChangelist, ...config.changelists.map(list => list.name)].some(name => name.toLowerCase() === value.toLowerCase() && name !== except);
    return taken ? 'There is already a changelist named ' + value + '.' : '';
  }

  // The list a typed name means: an existing one (case ignored), the default, or '' for a new name.
  function changelistNamed(value) {
    if (value.toLowerCase() === gitDefaultChangelist.toLowerCase()) return { name: '' };
    return config.changelists.find(list => list.name.toLowerCase() === value.toLowerCase());
  }

  function addChangelist(name) {
    if (config.changelists.length >= gitChangelistLimit) throw new Error('A block keeps up to ' + gitChangelistLimit + ' changelists.');
    const list = { name, paths: [] };
    config.changelists.push(list);
    return list;
  }

  function changelistsChanged() {
    syncClaims();
    layoutChanged();
    projection();
  }

  // Moves tracked changes to a list ('' is the default). Checkboxes stay as they are.
  function moveToChangelist(list, name) {
    const keys = new Set(list.map(change => change.key));
    for (const item of config.changelists) item.paths = item.paths.filter(file => !keys.has(file));
    const target = config.changelists.find(item => item.name === name);
    if (target) {
      const room = gitChangelistPathLimit - config.changelists.reduce((sum, item) => sum + item.paths.length, 0);
      if (keys.size > room) throw new Error('Changelists keep up to ' + gitChangelistPathLimit + ' files.');
      target.paths.push(...keys);
    }
    changelistsChanged();
    setStatus('Moved ' + (list.length === 1 ? list[0].name : list.length + ' files') + ' to ' + listLabel(name) + '.');
    keepStatus();
  }

  function setActiveChangelist(name) {
    if (name && !config.changelists.some(list => list.name === name)) return;
    config.activeChangelist = name;
    changelistsChanged();
    setStatus(listLabel(name) + ' is the active changelist. New changes go there.');
    keepStatus();
  }

  // Deleting a list moves its files to the default list; an active list hands over to the default.
  function deleteChangelist(name) {
    const index = config.changelists.findIndex(list => list.name === name);
    if (index < 0) return;
    const count = config.changelists[index].paths.length;
    config.changelists.splice(index, 1);
    if (config.activeChangelist === name) config.activeChangelist = '';
    collapsed.delete('list:' + name);
    changelistsChanged();
    setStatus('Deleted changelist ' + name + (count ? '; its ' + (count === 1 ? 'file moved' : count + ' files moved') + ' to ' + gitDefaultChangelist + '.' : '.'));
    keepStatus();
  }

  // New Changelist… and, with `renaming`, Rename Changelist…, in the form slot.
  function openChangelistForm(renaming) {
    if (!root) return;
    const makeActive = uiSwitch('Make it the active changelist', false, () => {}, 'New changes go to the active changelist, and its files are checked for commit.');
    const form = gitForm({
      id: pane.dataset.id + '-changelist', title: renaming ? 'Rename Changelist' : 'New Changelist',
      detail: renaming ? 'Files in ' + renaming + ' stay in it.' : 'Groups changes you want to commit together.',
      label: 'Name', value: renaming || '', placeholder: 'Feature work', submit: renaming ? 'Rename' : 'Create',
      check: value => changelistProblem(value, renaming), extra: renaming ? [] : [makeActive],
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async name => {
        if (renaming) {
          const list = config.changelists.find(item => item.name === renaming);
          if (!list) return true;
          list.name = name;
          if (config.activeChangelist === renaming) config.activeChangelist = name;
          if (collapsed.delete('list:' + renaming)) collapsed.add('list:' + name);
          changelistsChanged();
          setStatus('Renamed ' + renaming + ' to ' + name + '.');
        } else {
          addChangelist(name);
          if (makeActive.input.checked) config.activeChangelist = name;
          changelistsChanged();
          setStatus('Created changelist ' + name + (makeActive.input.checked ? '; new changes go there.' : '.'));
        }
        keepStatus();
        return true;
      },
    });
    openSlot(renaming ? 'Rename Changelist' : 'New Changelist', form.element);
    form.focus();
  }

  // Move to Another Changelist (F6): an existing list or a new name, which creates it.
  function openMoveChangelist(list) {
    const files = (list || []).filter(change => change.group === 'changes');
    if (!files.length) { setStatus('Choose changed files to move.', 'error'); keepStatus(); return; }
    const from = new Set(files.map(changelistOf));
    const names = [gitDefaultChangelist, ...config.changelists.map(item => item.name)].filter(name => !(from.size === 1 && from.has(name === gitDefaultChangelist ? '' : name)));
    const form = gitForm({
      id: pane.dataset.id + '-move-changelist', title: 'Move to Another Changelist',
      detail: (files.length === 1 ? files[0].name : files.length + ' files') + '. Type a new name to create a changelist.',
      label: 'Changelist', value: names[0] || '', placeholder: gitDefaultChangelist, submit: 'Move', options: names,
      check: value => changelistNamed(value || '') ? '' : changelistProblem(value),
      hint: value => value && !changelistNamed(value) ? 'Creates the changelist ' + value + '.' : '',
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async value => {
        const existing = changelistNamed(value);
        const name = existing ? existing.name : addChangelist(value).name;
        moveToChangelist(files, name);
        return true;
      },
    });
    openSlot('Move to Another Changelist', form.element);
    form.focus();
  }

  // Set Active Changelist… from the palette.
  function openActiveChangelist() {
    if (!config.changelists.length) { openChangelistForm(); return; }
    const names = [gitDefaultChangelist, ...config.changelists.map(item => item.name)];
    const form = gitForm({
      id: pane.dataset.id + '-active-changelist', title: 'Set Active Changelist', detail: 'New changes go to the active changelist.',
      label: 'Changelist', value: listLabel(activeList()), submit: 'Set Active', options: names,
      check: value => !value || changelistNamed(value) ? '' : 'Choose an existing changelist.',
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async value => { setActiveChangelist(changelistNamed(value).name); return true; },
    });
    openSlot('Set Active Changelist', form.element);
    form.focus();
  }

  // The changes F6 and the palette move: the selected row's tracked changes.
  function selectedTracked() {
    const entry = rows[selected];
    if (!entry) return [];
    return (entry.kind === 'file' ? [entry.change] : entry.members).filter(change => change.group === 'changes');
  }

  // Stash Changes. The checked changes are offered when they are not everything: some files are
  // unchecked or have changes left out.
  function openStash() {
    if (!root || !snapshot) return;
    if (snapshot.operation || snapshot.files.some(file => file.kind === 'conflict')) {
      setStatus('Finish or abort the operation in progress before stashing.', 'error');
      keepStatus();
      return;
    }
    // Stashing is per repository: the current one.
    const all = changeList().filter(change => change.group === 'changes' && change.repo === current);
    const checked = checkedChanges().filter(change => change.repo === current);
    const loose = snapshot.files.filter(file => file.kind === 'untracked').length;
    if (!all.length && !loose) {
      setStatus('No local changes to stash.');
      keepStatus();
      return;
    }
    closeUpdate(false);
    panel.close();
    const narrowed = checked.length > 0 && (checked.length !== all.length || checked.some(change => excluded.get(change.key)?.size || change.group === 'unversioned'));
    const message = uiElement('input', 'mono');
    message.name = 'stash-message';
    message.maxLength = 1000;
    message.placeholder = 'Optional: what these changes are';
    message.spellcheck = true;
    message.autocomplete = 'off';
    message.setAttribute('aria-label', 'Stash message');
    const messageField = uiElement('label', 'git-branches-field');
    messageField.append(uiElement('span', '', 'Message'), message);
    const files = count => count === 1 ? '1 file' : count + ' files';
    const scope = uiSelect('What to stash', [['all', 'All local changes (' + files(all.length) + ')'], ['checked', 'Checked changes (' + files(checked.length) + ')']], narrowed ? 'checked' : 'all', () => sync());
    scope.name = 'stash-scope';
    if (!checked.length) scope.options[1].disabled = true;
    const scopeRow = uiSetting('Stash', scope, 'Checked changes keep their per-change choices from the diff.');
    const untracked = uiSwitch('Include unversioned files', false, () => {}, loose ? loose + (loose === 1 ? ' unversioned file' : ' unversioned files') + ' would be stashed and removed from disk.' : 'There are no unversioned files.');
    untracked.input.disabled = !loose;
    const sync = () => { untracked.hidden = scope.value !== 'all'; };
    sync();
    const form = gitForm({
      id: pane.dataset.id + '-stash-changes', title: repos.length > 1 ? 'Stash Changes in ' + current.name : 'Stash Changes', detail: 'Sets changes aside and rolls them back on disk. Bring them back from the Stashes view.',
      submit: 'Stash', extra: [messageField, scopeRow, untracked],
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async () => {
        if (!await saveEdits()) return false;
        const chosen = scope.value === 'checked' ? checkedChanges().filter(change => change.repo === current) : null;
        if (busy) return false;
        busy = true;
        syncCommit();
        let result;
        try {
          const entries = chosen ? await commitEntries(chosen, true) : undefined;
          if (chosen && !entries.length) throw new Error('No changes are checked.');
          result = await gitApi.gitStashPush(root, { message: message.value, untracked: !chosen && untracked.input.checked, ...(entries ? { entries } : {}) });
        } finally {
          busy = false;
          if (!disposed) syncCommit();
        }
        if (disposed) return true;
        if (result.result === 'none') setStatus('Nothing to stash.');
        else {
          for (const change of chosen || all) excluded.delete(change.key);
          stashView.reveal();
          setStatus('Stashed ' + (chosen ? files(chosen.length) : 'local changes') + (message.value.trim() ? ' as “' + message.value.trim() + '”' : '') + '. Unstash from the Stashes view.');
        }
        keepStatus();
        refresh();
        return true;
      },
    });
    message.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); form.element.requestSubmit(); } });
    openSlot('Stash Changes', form.element);
    message.focus();
  }

  // Show Diff with Branch: a branch, tag or commit to compare one file's working version with.
  async function chooseRef(filename) {
    if (selectRepository(repoFor(filename)) === false) return;
    const relative = inside(filename);
    if (!root) return;
    if (!relative) { setStatus(fileName(filename || '') + ' is not in ' + fileName(root) + '.', 'error'); keepStatus(); return; }
    closeUpdate(false);
    panel.close();
    let names = [];
    try {
      const refs = await gitApi.gitBranches(root);
      names = [...refs.local.map(branch => branch.name), ...refs.remote.map(branch => branch.name), ...refs.tags];
    } catch {}
    if (disposed) return;
    const form = gitForm({
      id: pane.dataset.id + '-diff-ref', title: 'Show Diff with Branch', detail: 'Compare your version of ' + relative + ' with a branch, tag or commit.',
      label: 'Branch, tag or commit', placeholder: 'main', submit: 'Compare', options: names,
      check: value => (value && (value.startsWith('-') || /[\x00-\x20\x7f]/.test(value)) ? 'Enter a branch, tag or commit.' : ''),
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async ref => {
        await gitApi.gitCommitDetails(root, { hash: ref, against: 'local' });
        if (!disposed) fileCommand({ action: 'diff-ref', ref, file: filename });
        return true;
      },
    });
    openSlot('Show Diff with Branch', form.element);
    form.focus();
  }

  async function toggleAmend() {
    if (amend.checked) {
      if (message.value.trim()) return syncCommit();
      try {
        const text = await gitApi.gitHeadMessage((amendRepository() || current).root);
        if (!amend.checked || message.value.trim()) return;
        message.value = amendMessage = text;
      } catch (error) { setStatus(errorText(error), 'error'); }
    } else if (amendMessage !== undefined && message.value === amendMessage) {
      message.value = '';
      amendMessage = undefined;
    }
    syncCommit();
  }

  function showProblem(error, directory) {
    const text = errorText(error);
    snapshot = undefined;
    rows = [];
    canvas.replaceChildren();
    showBody(false);
    views.hidden = location.hidden = true;
    status.set('', 'quiet');
    const browse = Object.assign(button('Choose Folder…', () => chooseFolder()), { className: 'primary' });
    const retry = button('Try Again', () => refresh());
    if (text.startsWith('NOTREPO')) {
      browse.className = '';
      const create = Object.assign(button('Create Repository', () => createRepository(), 'Run git init in this folder'), { className: 'primary' });
      const shown = serverPath(directory);
      state.show({ symbol: 'branch', title: 'Not a Git repository', detail: (shown ? shown + ' is' : 'This folder is') + ' not inside a Git repository.', actions: host ? [Object.assign(browse, { className: 'primary' })] : [create, button('Clone…', () => openClone()), browse] });
    } else if (/does not have access|Choose the folder with Browse/.test(text)) {
      state.show({ symbol: 'folderSolid', title: 'Choose the repository folder', detail: directory ? 'Allow JovTerm to open ' + directory + '.' : 'Choose a folder inside a Git repository.', actions: [browse] });
    } else if (/Git was not found/.test(text)) {
      state.show({ symbol: 'warning', tone: 'error', title: 'Git not found', detail: host ? text : platform === 'win32' ? 'Install Git for Windows and make sure git.exe is on PATH.' : 'Install Git (xcode-select --install or Homebrew) and make sure git is on PATH.', actions: [retry] });
    } else if (host && !snapshot && !gitApi.info) {
      state.show({ symbol: 'remote', tone: 'error', title: 'Could not connect to ' + host.name, detail: text, actions: [Object.assign(retry, { className: 'primary' }), button('Connection…', () => connectionMenu(retry))] });
    } else {
      state.show({ symbol: 'warning', tone: 'error', title: 'Git could not read this repository', detail: text, actions: [retry, browse] });
    }
  }

  async function chooseFolder() {
    if (host) { openRemoteFolder(); return; }
    try {
      const listing = await gitApi.fsChooseFolder(root || config.directory || localTerminalDirectory(tab));
      if (!listing || disposed) return;
      config.directory = listing.directory;
      root = home = undefined;
      activeRel = '';
      layoutChanged();
      refresh();
    } catch (error) { setStatus(errorText(error), 'error'); }
  }

  function directoryToOpen() {
    if (host) return locate(config.directory);
    return config.directory || localTerminalDirectory(tab) || currentProject()?.directory;
  }

  // Choose Repository over SSH: a folder path on the host, starting from the current one or home.
  async function openRemoteFolder() {
    const start = config.directory || (await gitApi.connect().then(info => info.home, () => '')) || '/';
    if (disposed) return;
    const form = gitForm({
      id: pane.dataset.id + '-remote-folder', title: 'Choose Repository on ' + host.name,
      detail: 'A folder inside a Git repository on this host.', label: 'Folder', value: start, placeholder: '/home/user/project', submit: 'Open',
      check: value => (savedRemotePath(value.replace(/(.)\/+$/, '$1')) ? '' : 'Enter an absolute path, such as /home/user/project.'),
      onCancel: () => closeStash(true), onDone: () => closeStash(false),
      action: async value => {
        config.directory = value.replace(/(.)\/+$/, '$1');
        root = home = snapshot = undefined;
        activeRel = '';
        layoutChanged();
        refresh();
        return true;
      },
    });
    openSlot('Choose Repository', form.element);
    form.focus();
  }

  // This PC or an SSH profile: switching puts a new Git block in this one's place.
  function connectionMenu(anchor) {
    showConnectionMenu(anchor?.isConnected ? anchor : panel.button, host, switchConnection);
  }

  async function switchConnection(choice) {
    if ((choice ? sshFileKey(choice) : '') === (host ? sshFileKey(host) : '')) return;
    if (!await saveEdits()) return;
    // Paths are kept per repository, so changelists and favourites stay with this block's repository.
    const { remote: _, directory, changelists, activeChangelist, favorites, ...settings } = config;
    replaceWidget(tab, pane, gitRecord({ ...settings, ...(choice ? { remote: choice } : {}) }));
  }

  function watch(next) {
    if (host) return;
    if (lease && sameFilePath(watched, next)) return;
    unwatch();
    lease = crypto.randomUUID();
    watched = next;
    const id = lease;
    gitApi.gitWatch(id, next).catch(() => { if (lease === id) lease = undefined; });
    // The watcher covers the block's repository, nested ones included.
    unsubscribe = gitApi.onGitChanged(changed => {
      if (visible && home && sameFilePath(changed, home)) scheduleRefresh();
    });
  }

  function unwatch() {
    if (lease) gitApi.gitUnwatch(lease).catch(() => {});
    lease = undefined;
    watched = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
  }

  function scheduleRefresh() {
    clearTimeout(timer);
    timer = setTimeout(() => refresh(), 150);
  }

  // One status read at a time; a change during a read schedules one more. Stale replies are dropped.
  async function refresh(log = false) {
    if (!visible) return;
    if (log) forceLog = true;
    if (refreshing) { pending = true; return; }
    const directory = directoryToOpen();
    if (!directory) {
      showBody(false);
      const choose = Object.assign(button('Choose Folder…', () => chooseFolder()), { className: 'primary' });
      state.show(host
        ? { symbol: 'remote', title: 'No repository open on ' + host.name, detail: 'Enter the path of a folder inside a Git repository on this host.', actions: [choose] }
        : { symbol: 'branch', title: 'No repository open', detail: 'Choose a folder inside a Git repository, or clone one.', actions: [choose, button('Clone…', () => openClone())] });
      return;
    }
    refreshing = true;
    pending = false;
    const reloadLog = forceLogNext();
    const ticket = ++request;
    if (!snapshot) {
      showBody(false);
      state.show({ symbol: 'refresh', tone: 'loading', title: 'Reading repository…', detail: directory });
    }
    try {
      if (!snapshot && !await gitApi.gitAvailable()) throw new Error('Git was not found on PATH.');
      const next = await gitApi.gitStatus(home || directory);
      if (!visible || ticket !== request || disposed) return;
      const { list, complete, more } = await readRepositories(next);
      if (!visible || ticket !== request || disposed) return;
      if (!home || !sameFilePath(home, next.root)) {
        home = next.root;
        if (config.directory !== serverPath(home)) { config.directory = serverPath(home); layoutChanged(); }
        watch(home);
      }
      const previousRoot = root;
      adoptRepositories(list, complete);
      const wanted = wantDirectory && repoFor(wantDirectory);
      wantDirectory = undefined;
      current = (wanted && !rebaseEditor.open ? wanted : null) || repos.find(repo => repo.rel === activeRel) || repos[0];
      activeRel = current.rel;
      root = current.root;
      snapshot = current.snapshot;
      if (more && !warnedRepositories) {
        setStatus('Showing the first ' + gitRepositoryLimit + ' repositories. Open nested ones in their own Git block to see the rest.');
        keepStatus();
      }
      warnedRepositories = more;
      if (merging && !repos.some(repo => sameFilePath(repo.root, merging.change.root) && repo.snapshot.files.some(file => file.kind === 'conflict' && file.path === merging.change.path))) {
        const name = merging.name;
        closeMerge(false);
        setStatus(name + ' was resolved outside the merge view.');
        keepStatus();
      }
      logView.sync(snapshot, reloadLog || !sameFilePath(previousRoot || '', root));
      rebaseEditor.sync(snapshot);
      stashView.sync();
      state.hide();
      showBody(true);
      arrange();
      projection();
      queueDiff(true);
      if (queuedCommand) { const action = queuedCommand; queuedCommand = undefined; action(); }
      // Said once when it starts: past 5,000 unversioned files, new folders are listed as one row each.
      if (next.untrackedFolders && !foldedUntracked) {
        setStatus('Over 5,000 unversioned files, so each new folder is listed as one row. Add generated folders to .gitignore to see their files.');
        keepStatus();
      }
      foldedUntracked = Boolean(next.untrackedFolders);
      // Each Git command over SSH is its own connection, so a host without a key or agent asks every time.
      if (host && gitApi.info?.askedSecret && !warnedPassword) {
        warnedPassword = true;
        setStatus(host.name + ' asks for a password on every Git command. Use an SSH key or ssh-agent to avoid the prompts.');
        keepStatus();
      }
    } catch (error) {
      if (visible && ticket === request && !disposed) {
        root = home = current = undefined;
        repos = [];
        unwatch();
        showProblem(error, directory);
      }
    } finally {
      if (ticket === request) refreshing = false;
      if (pending && visible) refresh();
    }
  }

  // Keyboard: arrows move, Space includes, Enter opens, Left and Right fold, Delete rolls back.
  viewport.onscroll = () => draw();
  viewport.onkeydown = event => {
    const key = event.key;
    const entry = rows[selected];
    const action = blockShortcut(event, 'git');
    if (action === 'git.move-changelist') openMoveChangelist(selectedTracked());
    else if (action) return;
    else if (key === 'ArrowDown') choose(selected + 1, true);
    else if (key === 'ArrowUp') choose(selected - 1, true);
    else if (key === 'Home') choose(0, true);
    else if (key === 'End') choose(rows.length - 1, true);
    else if (key === ' ') toggle(entry);
    else if (key === 'Enter') activate(entry);
    else if (key === 'ArrowRight') { if (entry && entry.kind !== 'file' && !entry.open) setOpen(entry, true); else choose(selected + 1, true); }
    else if (key === 'ArrowLeft') {
      if (entry && entry.kind !== 'file' && entry.open) setOpen(entry, false);
      else { const parent = rows.slice(0, selected).findLastIndex(row => row.level < (entry?.level ?? 0)); if (parent >= 0) choose(parent, true); }
    } else if (key === 'Delete') {
      if (rollbackTargets(entry).length) rollback(entry);
      else if (entry?.kind === 'file' && entry.change.group === 'unversioned') remove([entry.change]);
    } else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      const box = (canvas.querySelector('.selected') || viewport).getBoundingClientRect();
      actions(box.left + 24, Math.min(box.bottom, innerHeight), entry);
    } else return;
    event.preventDefault();
  };
  message.oninput = () => {
    delete status.element.dataset.keep;
    syncCommit();
  };
  message.onkeydown = event => {
    const action = blockShortcut(event, 'git');
    if (action !== 'git.commit' && action !== 'git.commit-push') return;
    event.preventDefault();
    commit(action === 'git.commit-push');
  };
  amend.onchange = () => toggleAmend();
  // The block's shortcuts (`git.*` in shortcuts.js). Those for changes and files belong to the Commit view; the Log
  // and Stashes handle their own.
  content.addEventListener('keydown', event => {
    const action = blockShortcut(event, 'git');
    const direction = action?.startsWith('git.previous-') ? -1 : 1;
    if (action === 'git.update') openUpdate();
    else if (action === 'git.push') pushCommits();
    else if (action === 'git.message') focusMessage();
    else if (action === 'git.new-branch') { if (root && snapshot) branches.newBranch(); }
    else if (action === 'git.changes') setView('commit');
    else if (action === 'git.log') setView('log');
    else if (action === 'git.stashes') setView('stash');
    else if (event.target === message || config.view !== 'commit') return;
    else if (action === 'git.previous-change' || action === 'git.next-change') {
      if (!diffView.step(direction)) stepFile(direction);
    } else if (action === 'git.open-file') openFile(diffChange() || selectedChange());
    else if (action === 'git.previous-file' || action === 'git.next-file') stepFile(direction);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const box = main.getBoundingClientRect();
    const move = moved => resize(stacked ? (moved.clientY - box.top) / box.height * 100 : (moved.clientX - box.left) / box.width * 100);
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', () => divider.removeEventListener('pointermove', move), { once: true });
  });
  divider.addEventListener('keydown', event => {
    const back = stacked ? 'ArrowUp' : 'ArrowLeft';
    const forward = stacked ? 'ArrowDown' : 'ArrowRight';
    if (event.key === back || event.key === forward) resize(config.split + (event.key === back ? -2 : 2));
    else if (event.key === 'Home' || event.key === 'End') resize(event.key === 'Home' ? 20 : 80);
    else return;
    event.preventDefault();
  });
  const focusMessage = () => {
    if (config.view !== 'commit') setView('commit');
    if (!main.hidden && !message.disabled) message.focus();
  };

  // The body shows the chosen view once the repository is read, and nothing while a state shows.
  let bodyShown = false;
  function syncCommitTools() {
    for (const tool of commitTools) tool.hidden = config.view !== 'commit' || (tool === repositoryToggle && repos.length < 2);
  }

  function showBody(on) {
    bodyShown = on;
    main.hidden = !on || config.view !== 'commit';
    const rebasing = on && config.view === 'log' && rebaseEditor.open;
    if (on && config.view === 'log' && !rebasing) logView.show();
    else logView.hide();
    if (rebasing) rebaseEditor.show();
    else rebaseEditor.hide();
    if (on && config.view === 'stash') stashView.show();
    else stashView.hide();
    syncCommitTools();
    pane.classList.toggle('git-log-view', config.view !== 'commit');
  }

  function setView(value) {
    if (value === config.view) return;
    if (config.view === 'commit') saveEdits();
    config.view = value;
    views.set(value);
    delete status.element.dataset.keep;
    panel.close();
    closeUpdate(false);
    if (bodyShown) {
      showBody(true);
      if (value === 'commit') { arrange(); draw(); if (merging) mergeView.resume(); else { diffView.resume(); queueDiff(true); } }
      else { clearTimeout(diffTimer); diffView.suspend(); mergeView.suspend(); }
    } else syncCommitTools();
    syncCommit();
    layoutChanged();
    (value === 'log' ? (rebaseEditor.open ? rebaseEditor : logView) : value === 'stash' ? stashView : { focus: () => viewport.focus() }).focus();
  }

  // Interactive rebase from a commit (included), or of the commits not yet on the upstream.
  async function openRebase(start) {
    if (localOnly('Interactive rebase')) return;
    if (!root || !snapshot) return;
    if (config.view !== 'log') setView('log');
    if (!await rebaseEditor.begin(start) || disposed) return;
    if (bodyShown) showBody(true);
    rebaseEditor.focus();
  }

  // Undo Commit: the branch moves back one commit, its changes stay staged, and its message returns to
  // the commit box when that is empty.
  async function undoCommit(hash) {
    if (!root || !hash || !await saveEdits()) return;
    const result = await run(() => gitApi.gitUndoCommit(root, { hash }));
    if (disposed) return;
    if (result?.result === 'undone') {
      // Amending now would change the commit before the one just undone.
      if (amend.checked) { amend.checked = false; if (message.value === amendMessage) message.value = ''; amendMessage = undefined; }
      if (!message.value.trim()) message.value = result.message;
      setView('commit');
      setStatus('Undid ' + result.short + '. Its changes are kept; commit them again when ready.');
      keepStatus();
      syncCommit();
    }
    refresh(true);
  }
  pane.addEventListener('git-focus-message', focusMessage);
  // The block's repository and, with Detect nested repositories on, those nested in it, level by level
  // and up to gitRepositoryLimit. `complete` is false when a nested read failed or the limit cut the list.
  async function readRepositories(top) {
    const list = [{ root: top.root, rel: '', name: fileName(top.root.replace(/[\\/]+$/, '')) || top.root, snapshot: top }];
    if (!config.nested) return { list, complete: true, more: false };
    const seen = new Set([pathKey(top.root)]);
    let complete = true;
    let more = false;
    let level = list;
    while (level.length && !more) {
      const reads = level.flatMap(repo => (repo.snapshot.nested || []).map(rel => joinPath(repo.root, rel)));
      if (list.length + reads.length > gitRepositoryLimit) { more = true; complete = false; reads.length = Math.max(0, gitRepositoryLimit - list.length); }
      const results = await Promise.all(reads.map(folder => gitApi.gitStatus(folder).catch(() => null)));
      level = [];
      for (const status of results) {
        if (!status) { complete = false; continue; }
        const key = pathKey(status.root);
        if (seen.has(key) || !key.startsWith(pathKey(top.root) + '/')) continue;
        seen.add(key);
        // The path from the block's repository, as written on disk, names the nested one.
        const rel = status.root.replace(/[\\/]+$/, '').replaceAll(pathSeparator, '/').slice(pathKey(top.root).length + 1);
        const repo = { root: status.root, rel, name: rel, snapshot: status };
        list.push(repo);
        level.push(repo);
      }
    }
    return { list, complete, more };
  }

  function pathKey(value) {
    if (host) return String(value || '').replace(/\/+$/, '');
    return pathKeyText(String(value || '').replace(/[\\/]+$/, '').replaceAll(pathSeparator, '/'));
  }

  // The innermost repository holding a file or folder.
  function repoFor(filename) {
    const key = pathKey(filename);
    if (!key) return undefined;
    let found;
    for (const repo of repos) {
      const base = pathKey(repo.root);
      if ((key === base || key.startsWith(base + '/')) && (!found || base.length > pathKey(found.root).length)) found = repo;
    }
    return found;
  }

  // Makes a repository current; returns false when it cannot change now (an interactive rebase is open).
  function selectRepository(repo) {
    if (!repo || repo === current) return true;
    if (rebaseEditor.open) {
      setStatus('Finish or cancel the interactive rebase before switching repositories.', 'error');
      keepStatus();
      return false;
    }
    current = repo;
    activeRel = repo.rel;
    root = repo.root;
    snapshot = repo.snapshot;
    branches.close();
    closeUpdate(false);
    logView.sync(snapshot, true);
    rebaseEditor.sync(snapshot);
    stashView.sync();
    if (!consoleDrawer.hidden) loadConsole();
    syncHeader();
    syncCommit();
    return true;
  }

  function repositoryMenu() {
    if (repos.length < 2) return;
    const menu = repos.map(repo => {
      const branch = repo.snapshot.branch || (repo.snapshot.oid ? repo.snapshot.oid.slice(0, 7) : 'No commits');
      const row = actionRow(repo === current ? 'branch' : 'project', repo.name, () => { selectRepository(repo); repoName.focus(); }, branch);
      if (repo === current) row.setAttribute('aria-current', 'true');
      return row;
    });
    const box = repoName.getBoundingClientRect();
    showMenu($('widget-menu'), menu, box.left, box.bottom + 2);
  }

  // A file's path inside this repository, or '' when it lies elsewhere.
  function inside(filename) {
    if (host) {
      const top = root?.replace(/\/+$/, '');
      return top && typeof filename === 'string' && filename.startsWith(top + '/') ? filename.slice(top.length + 1) : '';
    }
    const base = root?.replace(/[\\/]$/, '');
    if (!base || typeof filename !== 'string' || !pathKeyText(filename).startsWith(pathKeyText(base) + pathSeparator)) return '';
    return filename.slice(base.length + 1).replaceAll(pathSeparator, '/');
  }

  // History and diff requests for one file (or the whole tree) open in the Log.
  function fileCommand(detail) {
    if (detail.file && selectRepository(repoFor(detail.file)) === false) return;
    const relative = detail.file ? inside(detail.file) : '';
    if (detail.file && !relative) {
      setStatus(fileName(detail.file) + ' is not in ' + fileName(root || '') + '.', 'error');
      keepStatus();
      return;
    }
    if (detail.action === 'history') {
      logView.showPath(relative);
      if (detail.hash) logView.select(detail.hash);
    } else logView.compareRef(detail.ref, relative);
    if (config.view !== 'log') setView('log');
    else logView.focus();
  }

  // Commands that arrive before the first status read wait for it.
  let queuedCommand;
  const onCommand = event => {
    const detail = event.detail;
    const action = typeof detail === 'object' && detail
      ? (detail.action === 'history' || (detail.action === 'diff-ref' && typeof detail.ref === 'string') ? () => fileCommand(detail)
        : detail.action === 'choose-ref' ? () => chooseRef(detail.file) : null)
      : { resolve: () => { setView('commit'); resolveNext(); }, update: openUpdate, fetch: fetchRemotes, push: pushCommits, console: () => toggleConsole(true), branches: () => branches.open(), 'new-branch': () => branches.newBranch(), log: () => setView('log'), commit: () => setView('commit'),
        rebase: () => { const commit = logView.selectedCommit; openRebase(commit && commit.parents.length < 2 ? { from: commit.hash } : { upstream: true }); },
        'undo-commit': () => undoCommit(snapshot?.oid), stash: openStash, stashes: () => setView('stash'),
        remotes: openRemotes, 'push-tags': () => branches.pushTags(), clone: openClone, init: createRepository,
        'new-changelist': () => { setView('commit'); openChangelistForm(); },
        'move-changelist': () => { setView('commit'); openMoveChangelist(selectedTracked()); },
        'active-changelist': () => { setView('commit'); openActiveChangelist(); },
        repositories: () => { if (repos.length > 1) repositoryMenu(); else { setStatus('This block shows one repository. Choose Repository… in the settings opens another.'); keepStatus(); } } }[detail];
    if (!action) return;
    // Clone and Create Repository work without a repository.
    if (snapshot || detail === 'clone' || detail === 'init') action();
    else queuedCommand = action;
  };
  pane.addEventListener('git-command', onCommand);
  // Opening the block for a folder inside a nested repository makes that repository current.
  const onRepository = event => {
    if (typeof event.detail !== 'string') return;
    const repo = repos.length ? repoFor(event.detail) : undefined;
    if (repo) selectRepository(repo);
    else wantDirectory = event.detail;
  };
  pane.addEventListener('git-repository', onRepository);

  // Nothing on an SSH host is watched, so coming back to the window reads the repository again.
  const onWindowFocus = () => { if (visible && host) scheduleRefresh(); };

  function suspend(save = true) {
    if (!visible) return;
    if (save) saveEdits();
    visible = false;
    window.removeEventListener('focus', onWindowFocus);
    request++;
    refreshing = false;
    pending = false;
    clearTimeout(timer);
    clearTimeout(diffTimer);
    diffRequest++;
    diffKey = undefined;
    observer.disconnect();
    hover.clear();
    diffView.suspend();
    mergeView.suspend();
    logView.suspend();
    rebaseEditor.suspend();
    stashView.suspend();
    panel.close();
    closeUpdate(false);
    closeStash(false);
    branches.close();
    unwatch();
  }

  return {
    resume() {
      if (disposed) return;
      visible = true;
      observer.observe(viewport);
      observer.observe(content);
      if (config.view === 'commit') (merging ? mergeView : diffView).resume();
      logView.resume();
      rebaseEditor.resume();
      stashView.resume();
      if (home) watch(home);
      if (host) window.addEventListener('focus', onWindowFocus);
      refresh();
    },
    suspend: () => suspend(),
    dispose() {
      if (disposed) return;
      // Closing already asked about unsaved edits, so they are discarded here.
      suspend(false);
      disposed = true;
      dirtyFilePanes.delete(pane);
      pane.removeEventListener('git-focus-message', focusMessage);
      pane.removeEventListener('git-command', onCommand);
      pane.removeEventListener('git-repository', onRepository);
      unsubscribeProgress();
      unsubscribeConsole();
      branches.dispose();
      logView.dispose();
      rebaseEditor.dispose();
      stashView.dispose();
      if (operation) gitApi.gitCancel(operation.op).catch(() => {});
      endRun();
    },
    focus: () => (!bodyShown ? state.focus() : config.view === 'log' ? (rebaseEditor.open ? rebaseEditor : logView).focus() : config.view === 'stash' ? stashView.focus() : merging ? mergeView.focus() : viewport.focus()),
    settings: () => panel.show(),
  };
}

if (typeof module !== 'undefined') module.exports = { gitChangelists, gitChangelistName, gitChange };
