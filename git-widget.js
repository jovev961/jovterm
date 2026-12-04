'use strict';

// Git commit widget: the changes tree with include checkboxes, the commit message, Amend, Commit and
// Commit and Push, beside a diff of the selected file. Git runs in the main process (src/main/git.js) and only on request or after a
// repository change while the widget is visible.

const gitGroups = [['changes', 'Changes'], ['conflicts', 'Merge Conflicts'], ['unversioned', 'Unversioned Files']];
const gitStateNames = { modified: 'Modified', added: 'Added', deleted: 'Deleted', renamed: 'Renamed', unversioned: 'Unversioned', conflict: 'Conflict' };
const gitSubjectLimit = 72;

function gitServiceFor(context) {
  if (context?.kind === 'local') return window.jov;
  throw new Error('This Git context is unavailable.');
}

// Reads one status entry into what the tree shows.
function gitChange(file) {
  const state = file.kind === 'untracked' ? 'unversioned' : file.kind === 'conflict' ? 'conflict' : file.kind === 'renamed' ? 'renamed'
    : file.index === 'A' ? 'added' : file.index === 'D' || file.worktree === 'D' ? 'deleted' : 'modified';
  const group = state === 'unversioned' ? 'unversioned' : state === 'conflict' ? 'conflicts' : 'changes';
  const clean = file.path.replace(/\/$/, '');
  const slash = clean.lastIndexOf('/');
  return {
    key: file.path, path: file.path, orig: file.orig, state, group,
    name: clean.slice(slash + 1) + (file.path.endsWith('/') ? '/' : ''), folder: slash < 0 ? '' : clean.slice(0, slash),
  };
}

function gitRecord(config) {
  return widgetRecord('git', widgetRegistry.get('git').validate(config), executionContext('local'));
}

// Opens the Git block for a folder in a tab, reusing one that already shows that repository.
function openGitWidget(tab = active, directory) {
  const existing = [...tab.page.querySelectorAll('.pane')].find(pane => {
    const record = workspaceWidgets.get(pane)?.record;
    if (record?.type !== 'git') return false;
    const root = record.config.directory;
    return !directory || !root || sameFilePath(directory, root) || directory.toLowerCase().startsWith(root.toLowerCase().replace(/[\\/]$/, '') + '\\');
  });
  if (existing) {
    focusPane(tab, existing);
    existing.dispatchEvent(new CustomEvent('git-focus-message'));
    return existing;
  }
  const pane = addWidget(tab, gitRecord({ directory }));
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('git-focus-message')));
  return pane;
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
    label: 'Git', short: 'git', icon: 'branch', contexts: ['local'], settings: true,
    validate: config => ({
      directory: savedFilePath(config?.directory),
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
      // Favourite branches by name; only names are kept.
      favorites: Array.isArray(config?.favorites) ? [...new Set(config.favorites.filter(name => typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\x00-\x1f]/.test(name)))].slice(0, 200) : [],
    }),
    create: initializeGitWidget,
    heading: () => ['Git', 'branch'],
    launch: () => openGitWidget(active, localTerminalDirectory(active) || currentProject()?.directory),
  });
}

function initializeGitWidget({ pane, tab, record }) {
  const gitApi = gitServiceFor(record.context);
  const config = record.config;
  const rowHeight = 24;
  pane.classList.add('git-block');

  // Header: repository and branch, then the widget tools.
  const bar = pane.querySelector('.pane-bar');
  const location = uiElement('div', 'git-location');
  const repoName = uiElement('span', 'git-repo');
  const branchName = uiElement('button', 'git-branch');
  branchName.type = 'button';
  const sync = uiElement('span', 'git-sync');
  location.append(repoName, branchName, sync);
  bar.querySelector('.pane-title').after(location);
  const panel = widgetPanel(pane, 'Git settings');
  const folderToggle = toolButton('folder', 'Group by folder', () => {
    config.groupByFolder = !config.groupByFolder;
    folderToggle.setAttribute('aria-pressed', String(config.groupByFolder));
    projection();
    layoutChanged();
  }, config.groupByFolder);
  const expandButton = toolButton('down', 'Expand all', () => { collapsed.clear(); projection(); });
  const collapseButton = toolButton('up', 'Collapse all', () => {
    for (const [group] of gitGroups) collapsed.add(group);
    projection();
  });
  const rollbackButton = toolButton('undo', 'Rollback…', () => rollback(rows[selected]));
  const updateButton = toolButton('update', 'Update Project… (Ctrl+T)', () => openUpdate());
  const pushOnlyButton = toolButton('push', 'Push (Ctrl+Shift+K)', () => pushCommits());
  const fetchButton = toolButton('fetch', 'Fetch', () => fetchRemotes());
  const consoleButton = toolButton('console', 'Git Console', () => toggleConsole(), false);
  const remoteButtons = [updateButton, pushOnlyButton, fetchButton];
  paneTools(pane).append(updateButton, pushOnlyButton, fetchButton, toolButton('refresh', 'Refresh', () => refresh()), rollbackButton, folderToggle, expandButton, collapseButton, consoleButton, panel.button);
  const setting = (label, key, changed, hint) => uiSwitch(label, config[key], value => { config[key] = value; changed?.(); layoutChanged(); }, hint);
  panel.element.append(
    setting('Show unversioned files', 'showUnversioned', () => projection()),
    setting('Run Git hooks', 'hooks', undefined, 'Commit runs the repository’s pre-commit and commit-msg hooks.'),
    setting('Sign-off', 'signoff', undefined, 'Adds a Signed-off-by line to the commit message.'),
    uiActions(button('Choose Repository…', () => { panel.close(); chooseFolder(); })),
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
  updatePanel.append(updateTitle, uiSetting('Update type', updateMode, 'Merge keeps a merge commit; rebase replays your commits on top.'), updateStash, uiActions(updateGo, button('Cancel', () => closeUpdate(true))));
  const outsideUpdate = event => { if (!updatePanel.contains(event.target) && !updateButton.contains(event.target)) closeUpdate(false); };
  updatePanel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeUpdate(true);
  });

  // The branch popup, opened from the branch label, Ctrl+Alt+N (new branch) and the palette.
  const branches = gitBranchPopup({
    pane, anchor: branchName, config, layoutChanged, api: gitApi,
    root: () => root,
    canUpdate: () => !updateButton.disabled,
    update: () => openUpdate(),
    push: () => pushCommits(),
    commit: () => focusMessage(),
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
    remote: async (label, action, message) => {
      const result = await remote(label, action);
      const text = result !== undefined && !disposed ? message(result) : '';
      if (text) { setStatus(text); keepStatus(); }
    },
    openWorktree: directory => openGitWidget(active, directory),
  });

  // Long operations show their latest progress line and, while it can be stopped, Cancel.
  const progress = uiElement('div', 'git-progress');
  progress.setAttribute('role', 'status');
  progress.hidden = true;
  const progressText = uiElement('span', 'git-progress-text');
  const cancelButton = button('Cancel', () => { if (operation) gitApi.gitCancel(operation.op).catch(() => {}); });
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
  const abortButton = button('Abort…', () => finishOperation('abort'));
  banner.append(icon('warning'), bannerText, continueButton, abortButton);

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

  const commitArea = uiElement('div', 'git-commit');
  const amend = uiElement('input');
  amend.type = 'checkbox';
  amend.name = 'amend';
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
  const commitButton = button('Commit', () => commit(false), 'Commit the checked changes (Ctrl+Enter)');
  commitButton.className = 'primary';
  const pushButton = button('Commit and Push', () => commit(true), 'Commit, then push to the upstream branch (Ctrl+Alt+Enter)');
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
    onEdit: dirty => { if (dirty) dirtyFilePanes.add(pane); else dirtyFilePanes.delete(pane); },
    onSave: () => saveEdits(true),
    inclusion: {
      onDiff: (shown, file) => mapChunks(shown, file),
      state: index => chunkState(index),
      toggle: index => toggleChunk(index),
    },
  });
  main.append(changes, divider, diffView.element);

  const state = widgetState();
  const status = widgetStatus();
  content.append(panel.element, updatePanel, main, consoleDrawer, progress, state.element, status.element);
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
  const collapsed = new Set();
  let snapshot;
  let root;
  let rows = [];
  let selected = -1;
  let visible = false;
  let disposed = false;
  let request = 0;
  let refreshing = false;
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
  let consoleTicket = 0;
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

  const changeList = () => snapshot ? snapshot.files.map(gitChange).filter(change => config.showUnversioned || change.group !== 'unversioned') : [];
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  function projection() {
    const previous = rows[selected]?.id;
    const list = changeList();
    rows = [];
    for (const [group, label] of gitGroups) {
      const members = list.filter(change => change.group === group)
        .sort((a, b) => config.groupByFolder ? collator.compare(a.folder, b.folder) || collator.compare(a.name, b.name) : collator.compare(a.name, b.name) || collator.compare(a.folder, b.folder));
      if (!members.length) continue;
      const open = !collapsed.has(group);
      rows.push({ id: group, kind: 'group', group, label, level: 0, members, open });
      if (!open) continue;
      if (!config.groupByFolder) {
        for (const change of members) rows.push({ id: group + ':' + change.key, kind: 'file', group, change, level: 1 });
        continue;
      }
      const folders = new Map();
      for (const change of members) {
        if (!folders.has(change.folder)) folders.set(change.folder, []);
        folders.get(change.folder).push(change);
      }
      for (const [folder, items] of folders) {
        const id = group + '/' + folder;
        const openFolder = !collapsed.has(id);
        rows.push({ id, kind: 'folder', group, label: folder || '(root)', level: 1, members: items, open: openFolder });
        if (openFolder) for (const change of items) rows.push({ id: group + ':' + change.key, kind: 'file', group, change, level: 2 });
      }
    }
    selected = rows.findIndex(row => row.id === previous);
    if (selected < 0 && rows.length) selected = Math.min(Math.max(0, selected), rows.length - 1);
    canvas.style.height = rows.length * rowHeight + 'px';
    const count = list.length;
    viewport.setAttribute('aria-label', count ? 'Changed files (' + count + ')' : 'No changed files');
    syncHeader();
    syncCommit();
    draw();
  }

  // Changes are checked by default when they first appear; unversioned and conflicted files are not.
  function adoptSnapshot(next) {
    const current = new Set();
    for (const change of next.files.map(gitChange)) {
      current.add(change.key);
      if (!known.has(change.key) && change.group === 'changes') included.add(change.key);
    }
    for (const key of [...known]) if (!current.has(key)) known.delete(key);
    for (const key of [...included]) if (!current.has(key)) included.delete(key);
    for (const key of [...excluded.keys()]) if (!current.has(key)) excluded.delete(key);
    for (const key of current) known.add(key);
    snapshot = next;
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

  // What each checked file commits: the whole file, or its text with excluded changes put back.
  async function commitEntries(list) {
    const entries = [];
    for (const change of list) {
      const base = change.orig ? { path: change.path, orig: change.orig } : { path: change.path };
      const set = excluded.get(change.key);
      if (!set?.size) { entries.push({ ...base, mode: 'whole' }); continue; }
      const versions = await gitApi.gitVersions(root, change.path, change.orig);
      if (!versions.utf8 || !versions.exists.head || !versions.exists.work) {
        throw new Error('Part of ' + change.name + ' cannot be committed on its own. Include or exclude the whole file.');
      }
      const exact = gitDiffLines(versions.head, versions.work, 'none');
      const keep = gitChunkSignatures(exact).map(signature => !set.has(signature));
      if (keep.every(Boolean)) entries.push({ ...base, mode: 'whole' });
      else if (keep.some(Boolean)) entries.push({ ...base, mode: 'content', content: gitComposeText(versions.head, versions.work, exact, index => keep[index]) });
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
    const name = root ? root.split(/[\\/]/).filter(Boolean).pop() : '';
    repoName.textContent = name;
    repoName.title = root || '';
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
    location.hidden = !root;
    syncBanner();
    const target = rows[selected];
    rollbackButton.disabled = !rollbackTargets(target).length;
  }

  function checkedChanges() {
    return changeList().filter(change => includable(change) && included.has(change.key));
  }

  function syncCommit() {
    const count = checkedChanges().length;
    const text = message.value;
    const ready = !busy && Boolean(snapshot) && Boolean(text.trim()) && (count > 0 || amend.checked);
    commitButton.disabled = pushButton.disabled = !ready;
    commitButton.textContent = amend.checked ? 'Amend Commit' : 'Commit';
    pushButton.textContent = amend.checked ? 'Amend and Push' : 'Commit and Push';
    message.disabled = amend.disabled = busy || !snapshot;
    syncRemote();
    const subject = text.split('\n')[0].length;
    hint.hidden = subject <= gitSubjectLimit;
    hint.textContent = 'Subject is ' + subject + ' characters; ' + gitSubjectLimit + ' or fewer reads best in logs.';
    if (snapshot && !busy && status.element.dataset.keep !== 'true') {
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
        const result = await window.jov.fsWrite(target.path, pendingText.text, target.revision, target.encoding);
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
    if (change.path.endsWith('/')) {
      diffView.clear({ symbol: 'folderSolid', title: 'Unversioned folder', detail: 'Commit or add it to include everything inside ' + change.name + '.' });
      return;
    }
    if (!keepScroll || diffView.file?.path !== change.path) {
      diffView.clear({ symbol: 'refresh', tone: 'loading', title: 'Comparing…', detail: change.path });
    }
    try {
      const [versions, disk] = await Promise.all([
        gitApi.gitVersions(root, change.path, change.orig),
        change.state === 'deleted' ? null : window.jov.fsRead(absolute(change)).catch(() => null),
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
        baseLabel: versions.exists.head ? (snapshot?.oid ? snapshot.oid.slice(0, 7) : 'HEAD') + ' · ' + base : 'New file · ' + change.path,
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
        node.setAttribute('aria-label', change.path + ', ' + gitStateNames[change.state]);
        const name = uiElement('span', 'git-name', change.name);
        const folder = uiElement('span', 'git-folder', config.groupByFolder ? '' : change.orig ? change.orig + ' →' : change.folder);
        if (change.orig && !config.groupByFolder) folder.textContent = 'from ' + change.orig;
        node.title = change.path + ' · ' + gitStateNames[change.state];
        node.append(fileIcon({ name: change.name.replace(/\/$/, ''), directory: change.path.endsWith('/') }), name, folder);
      } else {
        const count = entry.members.length;
        node.setAttribute('aria-label', entry.label + ', ' + count + (count === 1 ? ' file' : ' files'));
        if (entry.kind === 'folder') node.append(icon('folderSolid'));
        node.append(uiElement('span', 'git-group-name', entry.label), uiElement('span', 'git-count', count + (count === 1 ? ' file' : ' files')));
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

  const absolute = change => root.replace(/[\\/]$/, '') + '\\' + change.path.replace(/\/$/, '').replaceAll('/', '\\');

  function openFile(change) {
    if (!change || change.state === 'deleted' || change.path.endsWith('/')) return;
    dispatchWidgetCommand('git', tab, 'preview.open', { path: absolute(change), name: change.name });
  }

  function activate(entry) {
    if (!entry) return;
    if (entry.kind === 'file') { queueDiff(); diffView.focus(); }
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
    const files = targets.flatMap(change => change.orig ? [change.path, change.orig] : [change.path]);
    const done = await run(() => gitApi.gitRollback(root, files));
    if (done) { setStatus('Rolled back ' + (targets.length === 1 ? targets[0].name : targets.length + ' files') + '.'); keepStatus(); refresh(); }
  }

  async function addToVcs(changes) {
    const done = await run(() => gitApi.gitAdd(root, changes.map(change => change.path)).then(() => true));
    if (done) {
      for (const change of changes) included.add(change.path);
      refresh();
    }
  }

  async function remove(changes) {
    const done = await run(() => gitApi.gitDelete(root, changes.map(change => change.path)));
    if (done) refresh();
  }

  function keepStatus() {
    status.element.dataset.keep = 'true';
  }

  function actions(x, y, entry) {
    if (!entry || !root) return;
    const members = entry.kind === 'file' ? [entry.change] : entry.members;
    const unversioned = members.filter(change => change.group === 'unversioned');
    const menu = [];
    const add = (symbol, label, action) => menu.push(actionRow(symbol, label, action));
    const state = inclusion(members);
    if (!state.disabled) add(state.checked ? 'close' : 'plus', state.checked ? 'Exclude from Commit' : 'Include in Commit', () => toggle(entry));
    if (entry.kind === 'file' && entry.change.state !== 'deleted' && !entry.change.path.endsWith('/')) add('file', 'Open in File Viewer', () => openFile(entry.change));
    if (rollbackTargets(entry).length) add('undo', 'Rollback…', () => rollback(entry));
    if (unversioned.length) {
      add('plus', 'Add to VCS', () => addToVcs(unversioned));
      add('close', 'Delete…', () => remove(unversioned));
    }
    if (entry.kind === 'file') {
      add('stack', 'Copy Path', () => window.jov.writeClipboard(absolute(entry.change)));
      add('stack', 'Copy Relative Path', () => window.jov.writeClipboard(entry.change.path));
    }
    if (menu.length) showMenu($('widget-menu'), menu, x, y);
  }

  function syncBanner() {
    const state = snapshot?.operation;
    banner.hidden = !state;
    if (!state) return;
    const conflicts = snapshot.files.filter(file => file.kind === 'conflict').length;
    const name = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', am: 'Patch application' }[state] || 'Operation';
    bannerText.textContent = name + ' in progress · ' + (conflicts
      ? conflicts + (conflicts === 1 ? ' conflict' : ' conflicts') + '. Resolve and stage them, then Continue.'
      : 'Conflicts are resolved. Continue to finish, or Abort.');
    continueButton.disabled = busy || conflicts > 0;
    continueButton.title = conflicts ? 'Resolve and stage every conflict first' : '';
    abortButton.disabled = busy;
  }

  function syncRemote() {
    const ready = Boolean(snapshot) && Boolean(root) && !busy;
    for (const control of remoteButtons) control.disabled = !ready;
    updateButton.disabled = !ready || Boolean(snapshot?.operation) || !snapshot?.branch;
    pushOnlyButton.disabled = !ready || !snapshot?.branch;
    syncBanner();
  }

  function openUpdate() {
    if (updateButton.disabled) return;
    const branch = snapshot.branch;
    updateTarget.textContent = snapshot.upstream ? 'Brings ' + snapshot.upstream + ' into ' + branch + '.' : branch + ' has no upstream branch yet.';
    updateMode.value = config.updateMode;
    updateStash.input.checked = config.updateStash;
    updateGo.disabled = !snapshot.upstream;
    if (updatePanel.hidden) {
      panel.close();
      updatePanel.hidden = false;
      updateButton.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outsideUpdate, true);
    }
    (updateGo.disabled ? updateMode : updateGo).focus();
  }

  function closeUpdate(focus) {
    if (updatePanel.hidden) return;
    updatePanel.hidden = true;
    updateButton.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outsideUpdate, true);
    if (focus) updateButton.focus();
  }

  // Runs a cancellable remote operation with the progress row; Cancel stops Git and its helpers.
  async function remote(label, action) {
    if (busy || !root) return;
    const op = crypto.randomUUID();
    operation = { op, label };
    progressText.textContent = label + '…';
    cancelButton.disabled = false;
    progress.hidden = false;
    try {
      return await run(async () => {
        try {
          return await action(op);
        } catch (error) {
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

  const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');

  async function fetchRemotes() {
    const result = await remote('Fetching', op => gitApi.gitFetch(root, op));
    if (!result || disposed) return;
    setStatus(result.updated ? 'Fetched · ' + plural(result.updated, 'reference') + ' updated.' : 'Fetched · Everything is up to date.');
    keepStatus();
  }

  async function updateProject() {
    closeUpdate(false);
    if (!await saveEdits()) return;
    const mode = config.updateMode;
    const result = await remote('Updating', op => gitApi.gitUpdate(root, op, { mode, stash: config.updateStash, hooks: config.hooks }));
    if (!result || disposed) return;
    if (result.result === 'current') setStatus('Already up to date with ' + result.upstream + '.' + (result.ahead ? ' ' + plural(result.ahead, 'commit') + ' to push.' : ''));
    else if (result.result === 'updated') setStatus((mode === 'rebase' ? 'Rebased onto ' + result.upstream + ' · ' : 'Merged from ' + result.upstream + ' · ') + plural(result.behind, 'new commit') + '.');
    else setStatus((result.operation === 'rebase' ? 'Rebase' : 'Merge') + ' stopped on conflicts. Resolve them, then Continue or Abort.', 'error');
    keepStatus();
  }

  async function pushCommits() {
    if (pushOnlyButton.disabled) return;
    const upstream = await remote('Pushing', op => gitApi.gitPush(root, op, config.hooks));
    if (!upstream || disposed) return;
    setStatus('Pushed to ' + upstream + '.');
    keepStatus();
  }

  async function finishOperation(action) {
    const done = await run(() => gitApi.gitOperation(root, action));
    if (done && !disposed) { setStatus(action === 'abort' ? 'Aborted.' : 'Finished.'); keepStatus(); }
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

  async function commit(push) {
    if (commitButton.disabled) return;
    if (!await saveEdits()) return;
    const changesToCommit = checkedChanges();
    const result = await run(async () => {
      const entries = await commitEntries(changesToCommit);
      if (!entries.length && !amend.checked) throw new Error('No changes are included in the commit.');
      const request = { message: message.value, amend: amend.checked, push, hooks: config.hooks, signoff: config.signoff, entries };
      return gitApi.gitCommit(root, request);
    }, push ? 'Committing and pushing…' : 'Committing…');
    if (!result || disposed) return;
    // Changes left out stay on disk and are included by default next time.
    for (const change of changesToCommit) excluded.delete(change.key);
    message.value = '';
    amend.checked = false;
    amendMessage = undefined;
    const summary = 'Committed ' + result.hash + ': ' + result.subject;
    if (result.pushError) setStatus(summary + ' · Push failed: ' + result.pushError, 'error');
    else setStatus(result.pushed ? summary + ' · Pushed to ' + result.pushed : summary);
    keepStatus();
    refresh();
  }

  async function toggleAmend() {
    if (amend.checked) {
      if (message.value.trim()) return syncCommit();
      try {
        const text = await gitApi.gitHeadMessage(root);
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
    main.hidden = true;
    location.hidden = true;
    status.set('', 'quiet');
    const browse = Object.assign(button('Choose Folder…', () => chooseFolder()), { className: 'primary' });
    const retry = button('Try Again', () => refresh());
    if (text.startsWith('NOTREPO')) {
      state.show({ symbol: 'branch', title: 'Not a Git repository', detail: (directory ? directory + ' is' : 'This folder is') + ' not inside a Git repository.', actions: [browse] });
    } else if (/does not have access|Choose the folder with Browse/.test(text)) {
      state.show({ symbol: 'folderSolid', title: 'Choose the repository folder', detail: directory ? 'Allow JovTerm to open ' + directory + '.' : 'Choose a folder inside a Git repository.', actions: [browse] });
    } else if (/Git was not found/.test(text)) {
      state.show({ symbol: 'warning', tone: 'error', title: 'Git not found', detail: 'Install Git for Windows and make sure git.exe is on PATH.', actions: [retry] });
    } else {
      state.show({ symbol: 'warning', tone: 'error', title: 'Git could not read this repository', detail: text, actions: [retry, browse] });
    }
  }

  async function chooseFolder() {
    try {
      const listing = await gitApi.fsChooseFolder(root || config.directory || localTerminalDirectory(tab));
      if (!listing || disposed) return;
      config.directory = listing.directory;
      root = undefined;
      layoutChanged();
      refresh();
    } catch (error) { setStatus(errorText(error), 'error'); }
  }

  function directoryToOpen() {
    return config.directory || localTerminalDirectory(tab) || currentProject()?.directory;
  }

  function watch(next) {
    if (lease && sameFilePath(watched, next)) return;
    unwatch();
    lease = crypto.randomUUID();
    watched = next;
    const id = lease;
    gitApi.gitWatch(id, next).catch(() => { if (lease === id) lease = undefined; });
    unsubscribe = gitApi.onGitChanged(changed => {
      if (visible && root && sameFilePath(changed, root)) scheduleRefresh();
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
  async function refresh() {
    if (!visible) return;
    if (refreshing) { pending = true; return; }
    const directory = directoryToOpen();
    if (!directory) {
      main.hidden = true;
      state.show({ symbol: 'branch', title: 'No repository open', detail: 'Choose a folder inside a Git repository.', actions: [Object.assign(button('Choose Folder…', () => chooseFolder()), { className: 'primary' })] });
      return;
    }
    refreshing = true;
    pending = false;
    const ticket = ++request;
    if (!snapshot) {
      main.hidden = true;
      state.show({ symbol: 'refresh', tone: 'loading', title: 'Reading repository…', detail: directory });
    }
    try {
      if (!snapshot && !await gitApi.gitAvailable()) throw new Error('Git was not found on PATH.');
      const next = await gitApi.gitStatus(root || directory);
      if (!visible || ticket !== request || disposed) return;
      if (!root || !sameFilePath(root, next.root)) {
        root = next.root;
        if (!sameFilePath(config.directory, root)) { config.directory = root; layoutChanged(); }
        watch(root);
      }
      adoptSnapshot(next);
      state.hide();
      main.hidden = false;
      arrange();
      projection();
      queueDiff(true);
    } catch (error) {
      if (visible && ticket === request && !disposed) {
        root = undefined;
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
    if (key === 'ArrowDown') choose(selected + 1, true);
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
    if (event.key !== 'Enter' || !event.ctrlKey) return;
    event.preventDefault();
    commit(event.altKey);
  };
  amend.onchange = () => toggleAmend();
  // F7 moves between changes, Alt+Left and Alt+Right between files, F4 opens the file.
  // Ctrl+T updates, Ctrl+K focuses the commit message, Ctrl+Shift+K pushes and Ctrl+Alt+N starts a new
  // branch, inside this block only.
  content.addEventListener('keydown', event => {
    const plain = event.ctrlKey && !event.altKey && !event.metaKey;
    if (plain && !event.shiftKey && event.code === 'KeyT') openUpdate();
    else if (plain && event.shiftKey && event.code === 'KeyK') pushCommits();
    else if (plain && !event.shiftKey && event.code === 'KeyK') focusMessage();
    else if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.code === 'KeyN') { if (root && snapshot) branches.newBranch(); }
    else if (event.target === message) return;
    else if (event.key === 'F7' && !event.ctrlKey && !event.altKey) {
      if (!diffView.step(event.shiftKey ? -1 : 1)) stepFile(event.shiftKey ? -1 : 1);
    } else if (event.key === 'F4' && !event.ctrlKey && !event.altKey && !event.shiftKey) openFile(diffChange() || selectedChange());
    else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) stepFile(event.key === 'ArrowLeft' ? -1 : 1);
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
  const focusMessage = () => { if (!main.hidden && !message.disabled) message.focus(); };
  pane.addEventListener('git-focus-message', focusMessage);
  const onCommand = event => {
    const action = { update: openUpdate, fetch: fetchRemotes, push: pushCommits, console: () => toggleConsole(true), branches: () => branches.open(), 'new-branch': () => branches.newBranch() }[event.detail];
    if (!action) return;
    if (snapshot) action();
    else setTimeout(() => { if (snapshot) action(); }, 600);
  };
  pane.addEventListener('git-command', onCommand);

  function suspend(save = true) {
    if (!visible) return;
    if (save) saveEdits();
    visible = false;
    request++;
    refreshing = false;
    pending = false;
    clearTimeout(timer);
    clearTimeout(diffTimer);
    diffRequest++;
    diffKey = undefined;
    observer.disconnect();
    diffView.suspend();
    panel.close();
    closeUpdate(false);
    branches.close();
    unwatch();
  }

  return {
    resume() {
      if (disposed) return;
      visible = true;
      observer.observe(viewport);
      observer.observe(content);
      diffView.resume();
      if (root) watch(root);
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
      unsubscribeProgress();
      unsubscribeConsole();
      branches.dispose();
      if (operation) gitApi.gitCancel(operation.op).catch(() => {});
    },
    focus: () => main.hidden ? state.focus() : viewport.focus(),
    settings: () => panel.show(),
  };
}
