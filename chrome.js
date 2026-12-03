const glyphs = {
  brand: '<path fill="currentColor" stroke="none" d="M6 3h10v8c0 3.8-2.5 6-6.4 6H6l-3-3 2-2 2 2h2.6c2 0 3.4-1.1 3.4-3V6H6z"/><path fill="currentColor" stroke="none" d="M16 15h3v2h-3z" opacity=".7"/>',
  terminal: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 8 2 2-2 2m4 0h4"/>',
  powershell: '<path d="M5 4h12l-2 12H3L5 4Z"/><path d="m7 7 3 3-3 3m4 0h2"/>',
  cmd: '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><path d="M3 7h14m-11 4h2m2 2h4"/>',
  wsl: '<path d="M3 13c2-1 3-4 3-6a4 4 0 0 1 8 0c0 2 1 5 3 6l-2 3H5l-2-3Zm5-5h.1m3.9 0h.1M9 11l1 1 1-1"/>',
  stack: '<path d="m10 3 7 4-7 4-7-4 7-4Zm-7 7 7 4 7-4m-14 3 7 4 7-4"/>',
  monitor: '<path d="M3 4h14v11H3zM5 10h2l1-3 2 6 2-4h3"/>',
  processes: '<path d="M4 4h3v3H4zM10 9h5v3h-5zM10 14h5v3h-5zM5.5 7v8.5H10m-4.5-5H10"/>',
  remote: '<rect x="3" y="3" width="14" height="10" rx="2"/><path d="M7 17h6m-3-4v4M7 8h6m-2-2 2 2-2 2"/>',
  folder: '<path d="M3 5h5l2 2h7v9H3V5Z"/>',
  branch: '<circle cx="6" cy="4" r="2"/><circle cx="6" cy="16" r="2"/><circle cx="14" cy="6" r="2"/><path d="M6 6v8m8-6c0 3-3 4-8 4"/>',
  file: '<path d="M5 3h7l3 3v11H5V3Zm7 0v4h3M8 11h4m-4 3h4"/>',
  search: '<circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4"/>',
  command: '<path d="M7 7V5a2 2 0 1 0-2 2h10a2 2 0 1 0-2-2v10a2 2 0 1 0 2-2H5a2 2 0 1 0 2 2V7Z"/>',
  settings: '<path d="m8 3-1 2-2 .5L3 8l1 2-1 2 2 2.5 2 .5 1 2h4l1-2 2-.5 2-2.5-1-2 1-2-2-2.5L13 5l-1-2H8Z"/><circle cx="10" cy="10" r="2.4"/>',
  collapse: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M8 4v12"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  close: '<path d="m6 6 8 8m0-8-8 8"/>',
  chevron: '<path d="m6 8 4 4 4-4"/>',
  up: '<path d="m6 11 4-4 4 4"/>',
  down: '<path d="m6 9 4 4 4-4"/>',
  left: '<path d="M15 10H5m4-4-4 4 4 4"/>',
  right: '<path d="M5 10h10m-4-4 4 4-4 4"/>',
  split: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M10 4v12"/>',
  below: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 10h14"/>',
  edit: '<path d="m5 12-1 4 4-1 8-8-3-3-8 8Z"/>',
  options: '<circle cx="5" cy="10" r=".6"/><circle cx="10" cy="10" r=".6"/><circle cx="15" cy="10" r=".6"/>',
};
const profileNames = { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' };
const panels = { sessions: 'Sessions', workspaces: 'Workspaces', ssh: 'SSH connections', files: 'Files' };
let sidebarPanel;
let explorer;
let explorerPending = false;
let explorerEvents;
const acquireExplorer = leaseService(() => {
  const changes = new EventTarget();
  explorerEvents = changes;
  const id = crypto.randomUUID();
  let dirty = false;
  let disposed = false;
  const refresh = async () => {
    if (disposed) return;
    if (explorerPending) { dirty = true; return; }
    try {
      explorerPending = true;
      const result = await window.jov.refreshExplorer(id);
      if (!disposed && result?.entries) explorer = result;
    } catch {
      // Directory may have been removed. Browse remains available.
    } finally {
      explorerPending = false;
      explorerEvents?.dispatchEvent(new Event('change'));
      explorerEvents?.dispatchEvent(new Event('settled'));
    }
  };
  function settled() {
    if (!dirty) return;
    dirty = false;
    void refresh();
  }
  changes.addEventListener('settled', settled);
  const unsubscribe = window.jov.onExplorerChange(refresh);
  window.jov.watchExplorer(id).then(() => { if (explorer) return refresh(); }).catch(report);
  return {
    value: changes,
    dispose() {
      disposed = true;
      if (explorerEvents === changes) explorerEvents = undefined;
      dirty = false;
      changes.removeEventListener('settled', settled);
      unsubscribe();
      window.jov.unwatchExplorer(id).catch(report);
    },
  };
});
let explorerSidebarLease;

function refreshExplorerSidebar() {
  if (sidebarPanel === 'files') refreshSidebar();
}
let commandIndex = 0;
let draggingTab;

function enableTooltip(button) {
  button.dataset.tooltip = button.title;
  button.removeAttribute('title');
}

function initTooltips() {
  const tip = $('chrome-tooltip');
  let anchor;
  let timer;
  function hide() {
    clearTimeout(timer);
    if (tip.matches(':popover-open')) tip.hidePopover();
    anchor = null;
  }
  function queue(button, delay) {
    if (!button || button.disabled || button === anchor) return;
    hide();
    anchor = button;
    timer = setTimeout(() => {
      if (!button.isConnected || !button.getClientRects().length) return hide();
      tip.textContent = button.dataset.tooltip;
      tip.showPopover();
      const bounds = button.getBoundingClientRect();
      const side = button.closest('.activity') ? bounds.right + 8 : bounds.left + (bounds.width - tip.offsetWidth) / 2;
      const below = button.closest('.activity') ? bounds.top + (bounds.height - tip.offsetHeight) / 2 : bounds.bottom + 6;
      tip.style.left = Math.max(6, Math.min(side, innerWidth - tip.offsetWidth - 6)) + 'px';
      tip.style.top = (below + tip.offsetHeight > innerHeight - 6 ? bounds.top - tip.offsetHeight - 6 : Math.max(6, below)) + 'px';
    }, delay);
  }
  document.addEventListener('pointerover', event => queue(event.target.closest('button[data-tooltip]'), 450));
  document.addEventListener('pointerout', event => { if (anchor?.contains(event.target) && !anchor.contains(event.relatedTarget)) hide(); });
  document.addEventListener('focusin', event => { if (event.target.matches('button[data-tooltip]:focus-visible')) queue(event.target, 350); });
  document.addEventListener('focusout', event => { if (event.target === anchor) hide(); });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.45');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  svg.innerHTML = glyphs[name] || glyphs.terminal;
  return svg;
}

function iconButton(name, label, action) {
  const node = button('', action, label);
  node.dataset.icon = name;
  enableTooltip(node);
  node.append(icon(name));
  return node;
}

function actionRow(name, label, action, detail) {
  const node = button('', action, label);
  node.className = 'sidebar-row';
  const text = document.createElement('span');
  text.textContent = label;
  node.append(icon(name), text);
  if (detail) {
    const meta = document.createElement('small');
    meta.textContent = detail;
    node.append(meta);
  }
  return node;
}

function empty(container, text) {
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = text;
  container.append(p);
}

function group(container, title, rows, fallback) {
  const heading = document.createElement('h2');
  heading.className = 'sidebar-section';
  heading.textContent = title;
  container.append(heading);
  if (!rows.length) return empty(container, fallback);
  const list = document.createElement('ul');
  list.className = 'sidebar-group';
  for (const row of rows) {
    const item = document.createElement('li');
    item.append(row);
    list.append(item);
  }
  container.append(list);
}

function showPanel(panel) {
  sidebarPanel = panel;
  settings.sidebar = panel || '';
  if (panel) settings.lastSidebar = panel;
  saveSettings();
  refreshSidebar();
}

function refreshSidebar() {
  const sidebar = $('sidebar');
  sidebar.hidden = $('sidebar-divider').hidden = !sidebarPanel;
  for (const control of document.querySelectorAll('[data-panel]')) {
    control.setAttribute('aria-expanded', String(control.dataset.panel === sidebarPanel));
  }
  if (sidebarPanel === 'files' && !document.hidden && !explorerSidebarLease) {
    explorerSidebarLease = acquireExplorer('local');
    explorerSidebarLease.value.addEventListener('change', refreshExplorerSidebar);
  } else if ((sidebarPanel !== 'files' || document.hidden) && explorerSidebarLease) {
    explorerSidebarLease.value.removeEventListener('change', refreshExplorerSidebar);
    explorerSidebarLease.release();
    explorerSidebarLease = undefined;
  }
  if (!sidebarPanel) return;
  $('sidebar-new').hidden = sidebarPanel !== 'sessions';
  $('sidebar-title').textContent = panels[sidebarPanel];
  const content = $('sidebar-content');
  content.replaceChildren();
  if (sidebarPanel === 'sessions') {
    const sessions = remote => tabs.filter(tab => Boolean(tab.remote) === remote).map(tab => {
      const count = tab.page.querySelectorAll('.pane').length;
      const row = actionRow(tab.symbol, tab.title, () => activate(tab), count > 1 ? String(count) : null);
      if (tab === active) row.setAttribute('aria-current', 'true');
      return row;
    });
    const local = sessions(false);
    const remote = sessions(true);
    group(content, 'Local', local.length ? local : [actionRow('plus', 'New local terminal', () => addTab())]);
    group(content, 'Remote', remote.length ? remote : [actionRow('remote', 'Connect with SSH', openSsh)]);
  } else if (sidebarPanel === 'workspaces') {
    content.append(actionRow('plus', 'Manage workspaces', openWorkspaces));
    group(content, 'Saved layouts', workspaces.map(entry => actionRow('stack', entry.name, () => openWorkspace(entry))), 'Save a tab and pane layout to reopen later.');
  } else if (sidebarPanel === 'ssh') {
    content.append(actionRow('plus', 'Manage SSH profiles', openSsh));
    group(content, 'Saved connections', sshProfiles.map(entry => actionRow('remote', entry.name, () => addTab({ remote: entry, profile: 'powershell' }))), 'Save an OpenSSH host or alias to connect.');
  } else {
    renderExplorer(content, active);
  }
}

function renderExplorer(content, tab, signal, showHidden = true) {
  const run = action => updateExplorer(action, tab, signal);
  content.append(actionRow('folder', 'Browse local folder', () => run(window.jov.chooseExplorer)));
  content.append(actionRow('file', 'Open File Viewer', () => pickPreview(tab)));
  content.append(actionRow('terminal', 'New terminal in folder', () => {
    if (explorer) dispatchWidgetCommand('explorer', tab, 'terminal.openFolder', explorer.directory);
    else openFolder();
  }));
  if (explorerPending) empty(content, 'Loading\u2026');
  else if (explorer) {
    empty(content, explorer.directory);
    content.lastElementChild.title = explorer.directory;
    if (signal) content.lastElementChild.classList.add('explorer-path');
    if (explorer.canGoUp) content.append(actionRow('left', 'Parent folder', () => run(window.jov.parentExplorer)));
    const entries = showHidden ? explorer.entries : explorer.entries.filter(entry => !entry.name.startsWith('.'));
    group(content, 'Folder contents', entries.slice(0, 500).map(entry => actionRow(entry.directory ? 'folder' : 'file', entry.name,
      () => run(() => window.jov.openExplorer(entry.name)))), 'This folder is empty.');
    if (entries.length > 500 || explorer.truncated) empty(content, 'Directory listing was limited.');
  }
}

async function updateExplorer(action, tab, signal) {
  if (explorerPending || signal?.aborted) return;
  const lease = acquireExplorer('local');
  explorerPending = true;
  lease.value.dispatchEvent(new Event('change'));
  try {
    const result = await action();
    if (result?.entries) explorer = result;
    else if (result && !signal?.aborted) dispatchWidgetCommand('explorer', tab, 'preview.open', result);
  } catch (error) { if (!signal?.aborted) report(error); }
  finally {
    explorerPending = false;
    lease.value.dispatchEvent(new Event('change'));
    lease.value.dispatchEvent(new Event('settled'));
    lease.release();
  }
}

function resizeSidebar(width, persist = false) {
  const size = Math.max(168, Math.min(380, width));
  settings.sidebarWidth = size;
  document.documentElement.style.setProperty('--sidebar-width', size + 'px');
  $('sidebar-divider').setAttribute('aria-valuenow', String(size));
  if (persist) saveSettings();
}

const commands = [
  ['New terminal', 'plus', 'Ctrl+Shift+T', () => addTab()],
  ...Object.entries(profileNames).map(([profile, name]) => ['New ' + name, profile, '', () => addTab({ profile })]),
  ['Widget actions', 'stack', '', () => {
    const bounds = active.current.getBoundingClientRect();
    openWidgetMenu(active, active.current, bounds.left + 8, bounds.top + 8);
  }],
  ['Maximize or restore pane', 'stack', '', () => setMaximized(active, active.maximized ? undefined : active.current)],
  ['Split right', 'split', '', () => splitActive('horizontal')],
  ['Split below', 'below', '', () => splitActive('vertical')],
  ['Rename tab', 'edit', 'F2', () => renameTab()],
  ['Close pane', 'close', 'Ctrl+Shift+W', () => closePane(active, active.current)],
  ['Find in terminal', 'search', 'Ctrl+Shift+F', () => showFind()],
  ['Open terminal in folder', 'folder', '', () => openFolder()],
  ['Open File Viewer', 'file', '', () => pickPreview()],
  ['Show terminal sessions', 'terminal', '', () => revealPanel('sessions')],
  ['Show saved workspaces', 'stack', '', () => revealPanel('workspaces')],
  ['Show SSH connections', 'remote', '', () => revealPanel('ssh')],
  ['Show file explorer', 'folder', '', () => revealPanel('files')],
  ['Manage workspaces', 'stack', '', () => openWorkspaces()],
  ['Manage SSH profiles', 'remote', '', () => openSsh()],
  ['Toggle sidebar', 'collapse', 'Ctrl+Shift+B', () => toggleSidebar()],
  ['Toggle activity bar', 'collapse', '', () => toggleRail()],
  ['Toggle status bar', 'collapse', '', () => updateChromeSetting('showStatus', !settings.showStatus)],
  ['Toggle distraction-free mode', 'terminal', 'Ctrl+Shift+J', () => updateChromeSetting('zen', !settings.zen)],
  ['Settings', 'settings', '', () => $('preferences').showModal()],
];

function commandResults() {
  const words = $('command-query').value.toLowerCase().trim().split(/\s+/);
  const widgets = [...widgetRegistry].map(([type, definition]) =>
    ['Add Widget: ' + definition.label, definition.icon, '', () => launchWidget(type)]);
  return [...commands, ...widgets].filter(([title]) => words.every(word => title.toLowerCase().includes(word)));
}

function executeCommand(command) {
  if (!command) return;
  $('palette').close();
  command[3]();
}

function highlightCommand() {
  const results = [...$('command-list').querySelectorAll('button')];
  results.forEach((item, index) => item.setAttribute('aria-selected', String(index === commandIndex)));
  const selected = results[commandIndex];
  if (selected) {
    $('command-query').setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  } else {
    $('command-query').removeAttribute('aria-activedescendant');
  }
}

function renderCommands() {
  const list = $('command-list');
  list.replaceChildren();
  commandIndex = 0;
  for (const command of commandResults()) {
    const [title, symbol, shortcut] = command;
    const row = actionRow(symbol, title, () => executeCommand(command));
    row.className = 'command-row';
    row.id = 'command-' + list.childElementCount;
    row.setAttribute('role', 'option');
    row.tabIndex = -1;
    row.onmousedown = event => event.preventDefault();
    if (shortcut) {
      const hint = document.createElement('kbd');
      hint.textContent = shortcut;
      row.append(hint);
    }
    list.append(row);
  }
  $('command-empty').hidden = Boolean(list.childElementCount);
  highlightCommand();
}

function openPalette() {
  $('command-query').value = '';
  $('palette').showModal();
  renderCommands();
  $('command-query').focus();
}

function positionPopup(popup, left, top) {
  popup.style.left = Math.max(4, Math.min(left, innerWidth - popup.offsetWidth - 4)) + 'px';
  popup.style.top = Math.max(4, Math.min(top, innerHeight - popup.offsetHeight - 4)) + 'px';
}

function moveTab(tab, index) {
  if (index < 0 || index >= tabs.length || tabs[index] === tab) return;
  const previous = tabs.indexOf(tab);
  const target = tabs[index].label.parentElement;
  if (previous < index) target.after(tab.label.parentElement);
  else target.before(tab.label.parentElement);
  tabs.splice(previous, 1);
  tabs.splice(index, 0, tab);
  refreshSidebar();
  tab.label.focus();
}

function tabMenu(tab, x, y) {
  const menu = $('tab-menu');
  const actions = [
    actionRow('edit', 'Rename tab', () => renameTab(tab)),
    actionRow('left', 'Move tab left', () => moveTab(tab, tabs.indexOf(tab) - 1)),
    actionRow('right', 'Move tab right', () => moveTab(tab, tabs.indexOf(tab) + 1)),
    actionRow('close', 'Close tab', () => closeTab(tab)),
  ];
  actions[1].disabled = tabs[0] === tab;
  actions[2].disabled = tabs.at(-1) === tab;
  for (const action of actions) {
    const run = action.onclick;
    action.onclick = () => { menu.hidePopover(); run(); };
  }
  menu.replaceChildren(...actions);
  if (!menu.matches(':popover-open')) menu.showPopover();
  positionPopup(menu, x, y);
  actions[0].focus();
}

function bindTab(tab, group) {
  group.draggable = true;
  group.ondragstart = event => {
    draggingTab = tab;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tab.title);
  };
  group.ondragover = event => {
    if (!draggingTab || draggingTab === tab) return;
    event.preventDefault();
    group.setAttribute('data-drag-over', '');
  };
  group.ondragleave = () => group.removeAttribute('data-drag-over');
  group.ondragend = () => { draggingTab = undefined; };
  group.ondrop = event => {
    event.preventDefault();
    group.removeAttribute('data-drag-over');
    if (draggingTab) moveTab(draggingTab, tabs.indexOf(tab));
  };
  group.oncontextmenu = event => {
    event.preventDefault();
    tabMenu(tab, event.clientX, event.clientY);
  };
  tab.label.onkeydown = event => {
    const index = tabs.indexOf(tab);
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      event.preventDefault();
      const bounds = group.getBoundingClientRect();
      tabMenu(tab, bounds.left, bounds.bottom);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const offset = event.key === 'ArrowLeft' ? -1 : 1;
      if (event.altKey) moveTab(tab, index + offset);
      else {
        const next = tabs[(index + offset + tabs.length) % tabs.length];
        activate(next, false);
        next.label.focus();
      }
    }
  };
}

function statusMetadata() {
  const session = activeSession();
  const pane = active?.current;
  const widget = workspaceWidgets.get(pane);
  const definition = widgetRegistry.get(widget?.record.type);
  const title = session ? session.remote?.name || profileNames[session.profile] : definition?.label || widget?.record.type || '';
  const label = $('session-status');
  label.replaceChildren();
  if (title) {
    const name = document.createElement('span');
    name.className = 'status-name';
    name.title = name.textContent = title;
    label.append(icon(session ? session.remote ? 'remote' : session.profile : definition?.icon || 'stack'), name);
    if (session) {
      const scope = document.createElement('span');
      scope.className = 'status-scope';
      scope.textContent = session.remote ? 'SSH' : 'Local';
      label.append(scope);
      if (session.state !== 'running') {
        const state = document.createElement('span');
        state.className = 'status-state';
        state.dataset.state = session.state;
        state.textContent = session.state;
        label.append(state);
      }
    }
  }
  const directory = $('cwd-status');
  directory.title = directory.textContent = session?.directory || '';
  directory.hidden = !settings.showCwd || !session?.directory;
  const branch = $('branch-status');
  branch.hidden = !session?.branch;
  branch.title = session?.branch || '';
  branch.replaceChildren();
  if (session?.branch) branch.append(icon('branch'), session.branch);
  $('grid-status').textContent = session ? session.term.cols + ' × ' + session.term.rows : '';
  $('grid-status').hidden = !settings.showGrid || !session;
}

function updateChromeSetting(key, value) {
  settings[key] = value;
  saveSettings();
  applyChromeSettings();
}

function applyChromeSettings() {
  const root = document.documentElement;
  root.dataset.sidebarSide = settings.sidebarSide;
  root.dataset.paneHeaders = settings.paneHeaders;
  document.querySelector('.activity').hidden = !settings.showRail || settings.zen;
  $('status-bar').hidden = !settings.showStatus || settings.zen;
  $('rail-toggle').setAttribute('aria-pressed', String(settings.showRail));
  $('show-rail').checked = settings.showRail;
  $('show-status').checked = settings.showStatus;
  $('show-cwd').checked = settings.showCwd;
  $('show-grid').checked = settings.showGrid;
  sidebarPanel = !settings.zen && Object.hasOwn(panels, settings.sidebar) ? settings.sidebar : undefined;
  resizeSidebar(settings.sidebarWidth);
  refreshSidebar();
  statusMetadata();
}

function revealPanel(panel) {
  if (settings.zen) updateChromeSetting('zen', false);
  showPanel(panel);
  $('sidebar-content').querySelector('button')?.focus();
}

function toggleSidebar() {
  if (settings.zen) updateChromeSetting('zen', false);
  showPanel(sidebarPanel ? undefined : Object.hasOwn(panels, settings.lastSidebar) ? settings.lastSidebar : 'sessions');
  if (!sidebarPanel && active?.current) focusPane(active, active.current);
}

function toggleRail() {
  updateChromeSetting('showRail', !settings.showRail);
}

function initChrome() {
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon));
  for (const node of document.querySelectorAll('button[data-icon][title]')) enableTooltip(node);
  initTooltips();
  for (const control of document.querySelectorAll('button[data-panel]')) {
    control.setAttribute('aria-controls', 'sidebar');
    control.onclick = () => showPanel(control.dataset.panel === sidebarPanel ? undefined : control.dataset.panel);
  }
  $('sidebar-close').onclick = toggleSidebar;
  $('sidebar-new').onclick = () => addTab();
  $('solo-split-right').onclick = () => splitActive('horizontal');
  $('solo-split-below').onclick = () => splitActive('vertical');
  $('rail-toggle').onclick = toggleRail;
  $('commands').onclick = openPalette;
  $('command-query').oninput = renderCommands;
  $('palette').onkeydown = event => {
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const results = commandResults();
    if (event.key === 'Enter' && event.target !== $('command-query')) return;
    event.preventDefault();
    if (event.key === 'Enter') executeCommand(results[commandIndex]);
    else if (results.length) {
      commandIndex = (commandIndex + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      $('command-query').focus({ preventScroll: true });
      highlightCommand();
    }
  };
  const launcher = $('launcher');
  for (const [profile, name] of Object.entries(profileNames)) {
    launcher.append(actionRow(profile, name, () => { launcher.hidePopover(); addTab({ profile }); }));
  }
  launcher.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    const anchor = $('profile-menu').getBoundingClientRect();
    positionPopup(launcher, anchor.left, anchor.bottom + 4);
    launcher.querySelector('button').focus();
  });
  for (const menu of [launcher, $('tab-menu'), $('widget-menu')]) menu.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = [...menu.querySelectorAll('button:not(:disabled)')];
    const index = rows.indexOf(document.activeElement);
    rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
  };
  const divider = $('sidebar-divider');
  divider.setAttribute('aria-valuemin', '168');
  divider.setAttribute('aria-valuemax', '380');
  divider.onpointerdown = event => divider.setPointerCapture(event.pointerId);
  divider.onpointermove = event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    resizeSidebar(settings.sidebarSide === 'right' ? innerWidth - event.clientX : event.clientX - document.querySelector('.activity').offsetWidth);
  };
  divider.onlostpointercapture = saveSettings;
  divider.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = settings.sidebarSide === 'right' ? -1 : 1;
    resizeSidebar(settings.sidebarWidth + direction * (event.key === 'ArrowRight' ? 12 : -12), true);
  };
  const categories = [...document.querySelectorAll('[data-settings]')];
  for (const category of categories) category.onclick = () => {
    for (const control of categories) {
      const selected = control === category;
      control.setAttribute('aria-current', String(selected));
      document.querySelector('[data-setting-page="' + control.dataset.settings + '"]').hidden = !selected;
    }
  };
  categories[0].click();
  const shortcuts = [...commands.filter(command => command[2]).map(command => [command[0], command[2]]),
    ['Command palette', 'Ctrl+Shift+P'], ['Switch tabs', 'Ctrl+Tab / Ctrl+Shift+Tab'], ['Move focused tab', 'Alt+← / →'],
    ['Focus adjacent pane', 'Ctrl+Shift+Arrow'], ['Copy terminal selection', 'Ctrl+Shift+C'], ['Paste in terminal', 'Ctrl+Shift+V']];
  for (const [title, key] of shortcuts) {
    const label = document.createElement('dt');
    const detail = document.createElement('dd');
    const hint = document.createElement('kbd');
    label.textContent = title;
    hint.textContent = key;
    detail.append(hint);
    $('shortcut-list').append(label, detail);
  }
  $('settings-workspaces').onclick = () => { $('preferences').close(); openWorkspaces(); };
  $('settings-ssh').onclick = () => { $('preferences').close(); openSsh(); };
  applyChromeSettings();
}
