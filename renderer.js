const $ = id => document.getElementById(id);
const tabs = [];
const terminals = new Map();
let active;
const defaults = {
  profile: 'powershell', theme: 'dark', font: 15, fontFamily: 'Cascadia Mono', cursor: 'block',
  showRail: true, showStatus: false, showCwd: true, showGrid: true, accent: '', zen: false,
  restoreSession: true, widgetOrder: ['terminal', 'explorer', 'preview', 'monitor', 'processes'], widgetHidden: [], layoutVersion: 2,
};
let saved;
try { saved = JSON.parse(localStorage.getItem('preferences')); } catch {}
const settings = { ...defaults, ...saved };
// Preferences from before the block layout keep their values except the replaced chrome.
if (saved && saved.layoutVersion !== 2) Object.assign(settings, { showRail: true, showStatus: false, layoutVersion: 2 });
for (const key of ['widgetOrder', 'widgetHidden']) {
  settings[key] = Array.isArray(settings[key]) ? [...new Set(settings[key].filter(type => typeof type === 'string'))].slice(0, 100) : [];
}
if (!Object.hasOwn(profileNames, settings.profile)) settings.profile = defaults.profile;
if (!['dark', 'light', 'midnight'].includes(settings.theme)) settings.theme = defaults.theme;
if (!Number.isInteger(settings.font) || settings.font < 10 || settings.font > 32) settings.font = defaults.font;
const workspaces = readList('workspaces');
const sshProfiles = readList('sshProfiles');
let searchSession;

function readList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function activeSession(tab = active) {
  return terminals.get(tab?.current?.dataset.id);
}

function savedFilePath(value) {
  return typeof value === 'string' && value.length <= 4096 && /^[a-z]:[\\/]/i.test(value) ? value : undefined;
}

function localTerminalDirectory(tab) {
  const session = activeSession(tab);
  if (session && !session.remote && session.profile !== 'wsl') tab.lastLocalTerminal = tab.current.dataset.id;
  return savedFilePath(terminals.get(tab.lastLocalTerminal)?.directory ||
    [...tab.page.querySelectorAll('.pane')].map(pane => terminals.get(pane.dataset.id))
      .find(item => item && !item.remote && item.profile !== 'wsl')?.directory);
}

function currentDirectory(tab = active, profile) {
  const directory = activeSession(tab)?.directory;
  return directory?.startsWith('/') && profile !== 'wsl' ? undefined : directory;
}

function openLink(event, url) {
  if (event.ctrlKey) window.jov.openLink(url).catch(report);
}

let terminalTheme;

function saveSettings() {
  localStorage.setItem('preferences', JSON.stringify(settings));
}

function terminalOptions() {
  return {
    fontSize: settings.font,
    fontFamily: '"' + settings.fontFamily + '", "Cascadia Mono", Consolas, "JovTerm Symbols", monospace',
    cursorStyle: settings.cursor,
    theme: terminalTheme,
  };
}

function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.dataset.accent = settings.accent;
  const styles = getComputedStyle(root);
  const token = name => styles.getPropertyValue('--' + name).trim();
  terminalTheme = {
    background: token('bg'), foreground: token('fg'), cursor: token('accent'),
    selectionBackground: token('accent') + token('selection-opacity'),
    scrollbarSliderBackground: token('terminal-scroll'),
    scrollbarSliderHoverBackground: token('terminal-scroll-hover'),
    scrollbarSliderActiveBackground: token('terminal-scroll-active'),
    black: token('ansi-black'), brightBlack: token('ansi-bright-black'),
    white: token('ansi-white'), brightWhite: token('ansi-bright-white'),
  };
  for (const color of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan']) {
    terminalTheme[color] = terminalTheme['bright' + color[0].toUpperCase() + color.slice(1)] = token('ansi-' + color);
  }
  for (const { term, fit } of terminals.values()) {
    term.options = terminalOptions();
    if (term.element.offsetWidth) fit.fit();
  }
  window.jov.themeWindow(token('chrome'), token('fg')).catch(report);
  saveSettings();
}

function button(label, action, title = label) {
  const el = document.createElement('button');
  el.textContent = label;
  el.title = title;
  el.setAttribute('aria-label', title);
  el.type = 'button';
  el.onclick = action;
  return el;
}

function focusPane(tab, pane, focus = true) {
  if (!pane) return;
  if (tab.maximized && tab.maximized !== pane) setMaximized(tab);
  const previous = tab.current;
  if (previous !== pane) {
    previous?.classList.remove('active');
    tab.current = pane;
    pane.classList.add('active');
  }
  if (tab === active && previous !== pane) syncWidgets(tab, focus);
  if (focus && tab === active) workspaceWidgets.get(pane)?.focus();
  if (tab === active && previous !== pane) {
    statusMetadata();
    localTerminalDirectory(tab);
    tab.page.dispatchEvent(new Event('local-directory-changed'));
    if (!$('find-bar').hidden) find(true, true);
  }
}

function activate(tab, focus = true) {
  const previous = active;
  active = tab;
  for (const candidate of tabs) {
    candidate.page.hidden = candidate !== tab;
    candidate.label.setAttribute('aria-selected', String(candidate === tab));
    candidate.label.tabIndex = candidate === tab ? 0 : -1;
  }
  if (previous && previous !== tab) syncWidgets(previous);
  syncWidgets(tab, true);
  if (tab.current && focus) focusPane(tab, tab.current);
  tab.label.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  layoutChanged();
  statusMetadata();
  if (!$('find-bar').hidden) find(true, true);
}

let renameTarget;
function renameTab(tab = active) {
  renameTarget = tab;
  $('tab-name').value = tab.title;
  $('rename-dialog').showModal();
  $('tab-name').select();
}

async function closePane(tab, pane) {
  if (!pane) return;
  if (pane.parentElement === tab.page) return closeTab(tab);
  if (dirtyFilePanes.has(pane) && !await confirmFileClose()) return;
  if (!tabs.includes(tab) || !tab.page.contains(pane)) return;
  if (draggedWidget === pane) draggedWidget = undefined;
  if (tab.maximized === pane) setMaximized(tab);
  workspaceWidgets.get(pane)?.dispose();
  const sibling = detachPane(pane);
  if (tab.current === pane) {
    focusPane(tab, sibling.matches('.pane') ? sibling : sibling.querySelector('.pane'), tab === active);
  }
  layoutChanged();
}

let confirmingFileClose = false;
async function confirmFileClose() {
  if (confirmingFileClose) return false;
  confirmingFileClose = true;
  try { return await window.jov.fsConfirmDiscard(); }
  catch (error) { report(error); return false; }
  finally { confirmingFileClose = false; }
}

window.addEventListener('beforeunload', event => {
  if (dirtyFilePanes.size) event.returnValue = false;
});

function disposeTab(tab) {
  for (const pane of tab.page.querySelectorAll('.pane')) {
    if (draggedWidget === pane) draggedWidget = undefined;
    workspaceWidgets.get(pane)?.dispose();
  }
  tab.page.remove();
  tab.label.parentElement.remove();
}

async function closeTab(tab) {
  if ([...tab.page.querySelectorAll('.pane')].some(pane => dirtyFilePanes.has(pane)) && !await confirmFileClose()) return;
  if (!tabs.includes(tab)) return;
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  disposeTab(tab);
  if (tab === active) {
    if (tabs.length) activate(tabs[Math.min(index, tabs.length - 1)]);
    else addTab();
  }
  layoutChanged();
}

function paneFrame(tab, title, symbol) {
  const pane = document.createElement('section');
  pane.className = 'pane';
  const bar = document.createElement('div');
  bar.className = 'pane-bar';
  const label = document.createElement('span');
  label.textContent = title;
  const heading = document.createElement('button');
  heading.type = 'button';
  heading.draggable = true;
  heading.setAttribute('aria-label', title + ' widget actions');
  heading.setAttribute('aria-haspopup', 'true');
  heading.onclick = () => {
    const bounds = heading.getBoundingClientRect();
    openWidgetMenu(tab, pane, bounds.left, bounds.bottom);
  };
  heading.onkeydown = event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    heading.click();
  };
  heading.ondragstart = event => {
    if (tab.maximized) { event.preventDefault(); return; }
    draggedWidget = pane;
    event.dataTransfer.setData('application/x-jovterm-widget', pane.dataset.id);
    event.dataTransfer.effectAllowed = 'move';
  };
  heading.ondragend = () => { draggedWidget = undefined; };
  const dropEdge = event => {
    const bounds = pane.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    return x < 0.25 ? 'left' : x > 0.75 ? 'right' : y < 0.25 ? 'above' : y > 0.75 ? 'below' : undefined;
  };
  pane.ondragover = event => {
    if (!canMoveWidget(tab, draggedWidget, pane)) return;
    event.preventDefault();
    const zone = dropEdge(event) || 'swap';
    if (pane.dataset.drop !== zone) pane.dataset.drop = zone;
  };
  pane.ondragleave = event => { if (!pane.contains(event.relatedTarget)) delete pane.dataset.drop; };
  pane.ondrop = event => {
    if (!canMoveWidget(tab, draggedWidget, pane)) return;
    event.preventDefault();
    delete pane.dataset.drop;
    relocateWidget(tab, draggedWidget, pane, dropEdge(event));
  };
  pane.oncontextmenu = event => {
    if (event.target.closest('.pane-bar')) {
      event.preventDefault();
      openWidgetMenu(tab, pane, event.clientX, event.clientY);
    }
  };
  heading.className = 'pane-title';
  const meta = document.createElement('span');
  meta.className = 'pane-meta';
  heading.append(icon(symbol), label, meta);
  const magnify = iconButton('magnify', 'Magnify block', () => setMaximized(tab, tab.maximized === pane ? undefined : pane));
  magnify.classList.add('pane-magnify');
  const actions = document.createElement('div');
  actions.className = 'pane-actions';
  actions.append(
    iconButton('split', 'Split right', () => { focusPane(tab, pane, false); splitActive('horizontal'); }),
    iconButton('below', 'Split below', () => { focusPane(tab, pane, false); splitActive('vertical'); }),
    magnify,
    iconButton('close', 'Close block', () => closePane(tab, pane)),
  );
  bar.append(heading, actions);
  pane.append(bar);
  pane.addEventListener('focusin', () => focusPane(tab, pane, false));
  pane.addEventListener('pointerdown', () => focusPane(tab, pane, false));
  return pane;
}

function makeSplit(orientation, initialRatio = 50) {
  const split = document.createElement('div');
  split.className = 'split ' + orientation;
  const divider = document.createElement('div');
  divider.className = 'divider';
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  const vertical = orientation === 'vertical';
  divider.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  divider.setAttribute('aria-label', 'Resize split panes');
  divider.setAttribute('aria-valuemin', '15');
  divider.setAttribute('aria-valuemax', '85');
  let ratio;
  function resize(value) {
    ratio = Math.max(15, Math.min(85, value));
    split.style.setProperty('--ratio', ratio + '%');
    split.dataset.ratio = ratio;
    divider.setAttribute('aria-valuenow', String(Math.round(ratio)));
  }
  divider.onpointerdown = event => divider.setPointerCapture(event.pointerId);
  divider.onlostpointercapture = divider.onkeyup = () => layoutChanged();
  divider.onpointermove = event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const box = split.getBoundingClientRect();
    resize(100 * (vertical ? (event.clientY - box.top) / box.height : (event.clientX - box.left) / box.width));
  };
  divider.onkeydown = event => {
    if (event.key === (vertical ? 'ArrowUp' : 'ArrowLeft')) resize(ratio - 5);
    else if (event.key === (vertical ? 'ArrowDown' : 'ArrowRight')) resize(ratio + 5);
    else return;
    event.preventDefault();
  };
  resize(initialRatio);
  split.append(divider);
  return split;
}

// Without an explicit direction, a new block splits the roomiest one along its longer side.
function roomiestPane(tab) {
  let best;
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const { offsetWidth: width, offsetHeight: height } = pane;
    if (!best || width * height > best.area) best = { pane, area: width * height, orientation: width >= height * 1.1 ? 'horizontal' : 'vertical' };
  }
  return best;
}

function place(tab, pane, orientation) {
  let target = tab.current;
  if (target && !orientation) {
    if (tab.maximized) setMaximized(tab);
    ({ pane: target, orientation } = roomiestPane(tab));
  }
  if (!target) {
    tab.page.append(pane);
    return;
  }
  if (tab.maximized) setMaximized(tab);
  const split = makeSplit(orientation);
  target.replaceWith(split);
  split.prepend(target);
  split.append(pane);
}

let notificationTimer;
function report(error) {
  const status = $('status');
  status.hidden = false;
  status.textContent = error.message || String(error);
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => { status.hidden = true; }, 6500);
}

let draggedWidget;

function detachPane(pane) {
  const parent = pane.parentElement;
  const sibling = parent.firstElementChild === pane ? parent.lastElementChild : parent.firstElementChild;
  parent.replaceWith(sibling);
  return sibling;
}

function canMoveWidget(tab, source, target) {
  return source && target && source !== target && !tab.maximized && tab.page.contains(source) && tab.page.contains(target);
}

function relocateWidget(tab, source, target, edge) {
  if (!canMoveWidget(tab, source, target)) return;
  if (edge) {
    detachPane(source);
    const split = makeSplit(['above', 'below'].includes(edge) ? 'vertical' : 'horizontal');
    target.replaceWith(split);
    const [first, second] = ['left', 'above'].includes(edge) ? [source, target] : [target, source];
    split.prepend(first);
    split.append(second);
  } else {
    const placeholder = document.createComment('widget placement');
    source.replaceWith(placeholder);
    target.replaceWith(source);
    placeholder.replaceWith(target);
  }
  focusPane(tab, source);
  layoutChanged();
}

// A magnified block floats over the others. They keep their size, so no shell is resized,
// and syncWidgets suspends their visual work until the block is restored.
function setMaximized(tab, pane) {
  tab.maximized = pane;
  tab.page.classList.toggle('has-magnified', Boolean(pane));
  for (const item of tab.page.querySelectorAll('.pane, .divider')) {
    const magnified = item === pane;
    item.inert = Boolean(pane && !magnified);
    if (!item.matches('.pane')) continue;
    item.classList.toggle('magnified', magnified);
    const control = item.querySelector('.pane-magnify');
    const label = magnified ? 'Restore block' : 'Magnify block';
    if (control.getAttribute('aria-label') === label) continue;
    control.replaceChildren(icon(magnified ? 'restore' : 'magnify'));
    control.setAttribute('aria-label', label);
    control.dataset.tooltip = label;
  }
  if (pane) focusPane(tab, pane);
  syncWidgets(tab);
  layoutChanged();
}

function openWidgetMenu(tab, pane, x, y) {
  if (!pane) return;
  const menu = $('widget-menu');
  const instance = workspaceWidgets.get(pane);
  const definition = widgetRegistry.get(instance.record.type);
  const other = [...tab.page.querySelectorAll('.pane')].filter(item => item !== pane);
  menu.replaceChildren();
  function row(symbol, title, action) {
    menu.append(actionRow(symbol, title, () => { menu.hidePopover(); action(); }));
  }
  row(tab.maximized ? 'restore' : 'magnify', tab.maximized ? 'Restore Block' : 'Magnify Block', () => {
    setMaximized(tab, tab.maximized ? undefined : pane);
    focusPane(tab, pane);
  });
  if (definition?.settings && instance.hasSettings()) row('settings', 'Widget Settings', () => instance.settings());
  if (!tab.maximized && other.length) {
    const target = other.find(item => item === tab.current) || other[0];
    row('left', 'Swap with ' + (target.querySelector('.pane-title span')?.textContent || 'other pane'),
      () => relocateWidget(tab, pane, target));
    for (const [edge, direction] of [['left', 'left of'], ['right', 'right of'], ['above', 'above'], ['below', 'below']]) {
      row('split', 'Move ' + direction + ' ' + (target.querySelector('.pane-title span')?.textContent || 'other pane'),
        () => relocateWidget(tab, pane, target, edge));
    }
  }
  row('close', 'Close Block', () => closePane(tab, pane));
  if (!menu.matches(':popover-open')) menu.showPopover();
  positionPopup(menu, x, y);
  menu.querySelector('button')?.focus();
}

function terminalConfig(value) {
  const config = { profile: Object.hasOwn(profileNames, value?.profile) ? value.profile : 'powershell' };
  if (typeof value?.directory === 'string' && value.directory.length <= 32767 && !/[\x00-\x1f]/.test(value.directory)) {
    config.directory = value.directory;
  }
  if (value?.remote && typeof value.remote.host === 'string') {
    const remote = value.remote;
    config.remote = {};
    for (const key of ['id', 'name', 'host', 'user']) {
      if (typeof remote[key] === 'string') config.remote[key] = remote[key].slice(0, 255);
    }
    const port = Number(remote.port);
    config.remote.user ??= '';
    config.remote.port = Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  }
  return config;
}

function terminalContext(config) {
  return config.remote ? executionContext('ssh', config.remote.host) : executionContext('local');
}

function addWidget(tab, record, orientation, mount, initialData) {
  const definition = widgetRegistry.get(record.type);
  const heading = definition?.version === record.version ? definition.heading(record.config) : [record.type, 'stack'];
  const pane = paneFrame(tab, ...heading);
  pane.dataset.id = crypto.randomUUID();
  if (definition?.terminal) pane.dataset.terminal = '';
  mountWidget(pane, record, { tab, initialData });
  if (mount) mount(pane);
  else {
    place(tab, pane, orientation);
    focusPane(tab, pane);
    layoutChanged();
  }
  return pane;
}

function launchWidget(type) {
  const definition = widgetRegistry.get(type);
  definition?.launch();
}

// Files can request a preview in their own tab. There is no generic IPC or shell command.
function dispatchWidgetCommand(source, tab, command, payload) {
  if (source !== 'explorer' || !tabs.includes(tab)) return;
  if (command === 'preview.open' && payload && typeof payload.name === 'string') showPreview(tab, payload);
  if (command === 'terminal.openFolder' && typeof payload === 'string') addTab({ directory: payload });
}

function registerBuiltInWidgets() {
  registerMonitoringWidgets();
  registerWidget('terminal', {
    label: 'Terminal', short: 'terminal', icon: 'terminal', terminal: true, contexts: ['local', 'ssh'],
    contextFor: terminalContext,
    validate: terminalConfig, create: initializeTerminal,
    heading: ({ profile, remote }) => [remote?.name || profileNames[profile], remote ? 'remote' : profile],
    launch: () => splitActive(),
  });
  registerWidget('preview', {
    label: 'File Viewer', short: 'viewer', icon: 'file', contexts: ['local'], settings: true,
    validate: config => ({
      name: typeof config?.name === 'string' ? config.name.slice(0, 255) : 'File Viewer',
      wrap: config?.wrap === true,
      path: savedFilePath(config?.path),
    }),
    create: initializeFileViewer,
    heading: ({ name }) => [name, 'file'],
    launch: () => pickPreview(),
  });
  registerWidget('explorer', {
    label: 'File Explorer', short: 'files', icon: 'folder', contexts: ['local'], settings: true,
    validate: config => ({
      showHidden: config?.showHidden === true,
      followCwd: config?.followCwd === true,
      directory: savedFilePath(config?.directory),
      view: config?.view === 'tree' ? 'tree' : 'list',
      sort: ['perm', 'modified', 'size', 'type'].includes(config?.sort) ? config.sort : 'name',
      descending: config?.descending === true,
      foldersFirst: config?.foldersFirst === true,
    }),
    create: initializeFileExplorer,
    heading: () => ['File Explorer', 'folder'],
    launch: () => addWidget(active, widgetRecord('explorer', widgetRegistry.get('explorer').validate({ showHidden: true }), executionContext('local'))),
  });
}

function addTerminal(tab, orientation, options = {}, mount) {
  const config = terminalConfig({ ...options, profile: options.profile || $('profile').value });
  return addWidget(tab, widgetRecord('terminal', config, terminalContext(config)), orientation, mount);
}

function initializeTerminal({ tab, pane, record, signal }) {
  const options = record.config;
  const { profile, remote } = options;
  const id = pane.dataset.id;
  const host = document.createElement('div');
  host.className = 'terminal';
  pane.append(host);
  const term = new Terminal({
    cursorBlink: false, scrollback: 4000, ...terminalOptions(),
    linkHandler: { activate: openLink },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  term.open(host);
  const observer = new ResizeObserver(() => {
    if (host.clientWidth && host.clientHeight) fit.fit();
  });
  const session = { term, observer, fit, profile, remote, directory: options.directory, state: 'Starting' };
  terminals.set(id, session);
  const describe = () => {
    paneMetadata(pane, session);
    if (activeSession() === session) statusMetadata();
  };
  let branchRequest = 0;
  let lastBranchRefresh = 0;
  const updateDirectory = value => {
    const windows = /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)[^\x00-\x1f]*$/i.test(value);
    const linux = profile === 'wsl' && /^\/[^\x00-\x1f]*$/.test(value);
    if (!remote && (windows || linux)) {
      const changed = session.directory !== value;
      if (changed) {
        session.directory = value;
        if (windows && profile !== 'wsl') tab.page.dispatchEvent(new Event('local-directory-changed'));
        session.branch = undefined;
        layoutChanged();
        pane.querySelector('.pane-title').title = value;
        describe();
      }
      const now = performance.now();
      if (windows && (changed || !branchRequest || now - lastBranchRefresh > 1000)) {
        lastBranchRefresh = now;
        const request = ++branchRequest;
        window.jov.gitBranch(value).then(branch => {
          if (request !== branchRequest || session.directory !== value || !terminals.has(id) || branch === session.branch) return;
          session.branch = branch;
          describe();
        }).catch(() => {});
      }
    }
  };
  term.onTitleChange(title => {
    if (tab.renamed || tab.primarySession !== session || !title.trim()) return;
    const clean = title.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80);
    if (/^(?:[a-z]:[\\/]|\\\\).+\.exe$/i.test(clean)) return;
    if (clean && clean !== tab.title) {
      setTabTitle(tab, clean);
    }
  });
  tab.primarySession ||= session;
  term.parser.registerOscHandler(9, value => {
    if (!value.startsWith('9;')) return false;
    updateDirectory(value.slice(2));
    return true;
  });
  term.parser.registerOscHandler(7, value => {
    try {
      const url = new URL(value);
      if (url.protocol === 'file:') {
        const directory = decodeURIComponent(url.pathname);
        if (/^\/[a-z]:\//i.test(directory) && (!url.hostname || url.hostname === 'localhost')) {
          updateDirectory(directory.slice(1).replaceAll('/', '\\'));
        } else if (profile === 'wsl') {
          updateDirectory(directory);
        }
      }
    } catch {}
    return true;
  });
  fit.fit();
  const restart = button('Restart', start, 'Restart shell');
  restart.className = 'pane-restart';
  restart.hidden = true;
  pane.querySelector('.pane-actions').prepend(restart);
  let started;
  function start() {
    restart.hidden = true;
    restart.textContent = 'Restart';
    session.state = 'Starting';
    describe();
    started = window.jov.start(id, { profile, cols: term.cols, rows: term.rows, directory: session.directory, ssh: remote }).then(directory => {
      if (signal.aborted) return;
      updateDirectory(session.directory || directory || '');
      if (!remote && profile !== 'wsl') tab.page.dispatchEvent(new Event('local-directory-changed'));
      if (session.state === 'Starting') session.state = 'running';
      describe();
    }).catch(error => {
      if (terminals.has(id)) {
        session.state = 'Failed';
        describe();
        term.writeln('Could not start shell. ' + error.message);
        restart.hidden = false;
      }
    });
    if (tab === active && tab.current === pane) term.focus();
  }
  term.onData(value => started?.then(() => { if (!signal.aborted) return window.jov.input(id, value); }).catch(report));
  term.onResize(({ cols, rows }) => {
    started?.then(() => { if (!signal.aborted) return window.jov.resize(id, cols, rows); }).catch(report);
    if (activeSession() === session) $('grid-status').textContent = cols + ' × ' + rows;
  });
  session.onExit = code => {
    session.state = 'Exited';
    describe();
    term.writeln('\r\nShell exited (' + code + ').');
    restart.hidden = false;
  };
  function initialize() {
    if (!deferredRemotes.delete(record)) return start();
    session.state = 'Disconnected';
    restart.textContent = 'Connect';
    restart.hidden = false;
    term.writeln('Reopened from your last session. Choose Connect to start SSH.');
    describe();
  }
  return {
    initialize,
    focus: () => term.focus(),
    resume() { observer.observe(host); },
    suspend() { observer.disconnect(); },
    serialize: () => ({ ...options, directory: session.directory }),
    dispose() {
      if (searchSession === session) searchSession = undefined;
      if (tab.primarySession === session) tab.primarySession = undefined;
      terminals.delete(id);
      observer.disconnect();
      term.dispose();
      window.jov.close(id).catch(report);
    },
  };
}

function addTab(options = {}, layout, title, restored, activateNow = true) {
  const directory = options.directory ?? (options.remote ? undefined : currentDirectory(active, options.profile || $('profile').value));
  const page = document.createElement('div');
  page.className = 'page';
  page.setAttribute('role', 'tabpanel');
  page.onclick = event => { if (event.target === page && tab.maximized) setMaximized(tab); };
  let first = layout;
  while (first?.first) first = first.first;
  const profile = options.profile || (first?.config?.profile || first?.profile) || $('profile').value;
  const remote = options.remote || first?.config?.remote || first?.remote;
  const tab = {
    page, remote, symbol: remote ? 'remote' : profile, renamed: restored?.renamed ?? Boolean(title),
    title: title || remote?.name || profileNames[profile] || 'Terminal',
  };
  const group = document.createElement('div');
  group.className = 'tab-label';
  tab.titleNode = document.createElement('span');
  tab.titleNode.textContent = tab.title;
  tab.label = button('', () => activate(tab), 'Switch to ' + tab.title);
  tab.label.append(icon(tab.symbol), tab.titleNode);
  tab.label.setAttribute('role', 'tab');
  tab.label.id = 'tab-' + crypto.randomUUID();
  page.id = tab.label.id + '-page';
  tab.label.setAttribute('aria-controls', page.id);
  page.setAttribute('aria-labelledby', tab.label.id);
  tab.label.ondblclick = () => renameTab(tab);
  tab.close = iconButton('close', 'Close ' + tab.title + ' tab', () => closeTab(tab));
  bindTab(tab, group);
  group.append(tab.label, tab.close);
  $('tabs').append(group);
  $('workspace').append(page);
  tabs.push(tab);
  if (restored?.background) setTabBackground(tab, restored.background);
  if (layout) {
    page.hidden = true;
    restoreLayout(tab, layout, pane => page.append(pane));
    const panes = [...page.querySelectorAll('.pane')];
    tab.current = panes.find(pane => workspaceWidgets.get(pane).record.id === restored?.current) || panes[0];
    tab.current.classList.add('active');
    const maximized = panes.find(pane => workspaceWidgets.get(pane).record.id === restored?.maximized);
    if (maximized === tab.current) setMaximized(tab, maximized);
    if (activateNow) activate(tab);
  } else {
    activate(tab);
    addTerminal(tab, undefined, { ...options, directory });
  }
  return tab;
}

function find(next, incremental = false) {
  const session = activeSession();
  if (searchSession !== session) searchSession?.search?.clearDecorations();
  searchSession = session;
  const query = $('query').value;
  if (!session || !query) {
    session?.search?.clearDecorations();
    $('find-result').textContent = session ? '' : 'Focus a terminal pane';
    return;
  }
  if (!session.search) {
    session.search = new SearchAddon.SearchAddon();
    session.term.loadAddon(session.search);
  }
  const options = { incremental };
  const found = next ? session.search.findNext(query, options) : session.search.findPrevious(query, options);
  $('find-result').textContent = found ? 'Match found' : 'No matches';
}

function showFind() {
  $('find-bar').hidden = false;
  $('query').focus();
  $('query').select();
  find(true, true);
}

function hideFind() {
  $('find-bar').hidden = true;
  searchSession?.search?.clearDecorations();
  searchSession = undefined;
  focusPane(active, active.current);
}

function movePane(direction) {
  if (active.maximized) return;
  const current = active.current.getBoundingClientRect();
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight';
  const forward = direction === 'ArrowRight' || direction === 'ArrowDown';
  const start = horizontal ? 'left' : 'top';
  const end = horizontal ? 'right' : 'bottom';
  const crossStart = horizontal ? 'top' : 'left';
  const crossEnd = horizontal ? 'bottom' : 'right';
  let best;
  let score = Infinity;
  for (const pane of active.page.querySelectorAll('.pane')) {
    if (pane === active.current) continue;
    const box = pane.getBoundingClientRect();
    const distance = forward ? box[start] - current[end] : current[start] - box[end];
    if (distance < -1) continue;
    const gap = Math.max(0, box[crossStart] - current[crossEnd], current[crossStart] - box[crossEnd]);
    const offset = Math.abs(box[crossStart] + box[crossEnd] - current[crossStart] - current[crossEnd]);
    const candidate = distance + gap * 3 + offset / 4;
    if (candidate < score) {
      best = pane;
      score = candidate;
    }
  }
  if (best) focusPane(active, best);
}

function captureLayout(node) {
  if (node.matches('.pane')) return workspaceWidgets.get(node)?.serialize();
  const first = captureLayout(node.firstElementChild);
  const second = captureLayout(node.lastElementChild);
  return {
    orientation: node.matches('.vertical') ? 'vertical' : 'horizontal',
    ratio: Number(node.dataset.ratio),
    first, second,
  };
}

function restoreLayout(tab, layout, mount) {
  if (!layout.first) {
    addWidget(tab, layout, undefined, mount);
    return;
  }
  const split = makeSplit(layout.orientation, layout.ratio);
  mount(split);
  restoreLayout(tab, layout.first, pane => split.prepend(pane));
  restoreLayout(tab, layout.second, pane => split.append(pane));
}

function fillList(select, values, placeholder) {
  select.replaceChildren(new Option(placeholder, ''));
  for (const entry of values) select.add(new Option(entry.name, entry.id));
}

function saveNamed(values, key, entry) {
  const index = values.findIndex(item => item.id === entry.id);
  const updated = [...values];
  if (index === -1) updated.push(entry);
  else updated[index] = entry;
  localStorage.setItem(key, JSON.stringify(updated));
  if (index === -1) values.push(entry);
  else values[index] = entry;
}

function deleteNamed(values, key, select) {
  const index = values.findIndex(item => item.id === select.value);
  if (index === -1) return;
  values.splice(index, 1);
  localStorage.setItem(key, JSON.stringify(values));
  select.selectedOptions[0].remove();
  select.value = '';
  select.dispatchEvent(new Event('change'));
}

function readSsh() {
  const name = $('ssh-name').value.trim();
  const host = $('ssh-host').value.trim();
  const user = $('ssh-user').value.trim();
  const port = $('ssh-port').value ? Number($('ssh-port').value) : null;
  const validHost = /^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(host) || /^[a-f0-9:%._-]+$/i.test(host) && host.includes(':');
  if (!name || !validHost ||
      (user && !/^[a-z0-9_.\\-]{1,128}$/i.test(user)) ||
      !$('ssh-port').validity.valid || (port !== null && !Number.isInteger(port))) {
    $('ssh-host').setCustomValidity('Enter a name, valid host and optional username and port.');
    $('ssh-form').reportValidity();
    $('ssh-host').setCustomValidity('');
    return null;
  }
  return { id: $('ssh-list').value || crypto.randomUUID(), name, host, user, port };
}

$('find').onclick = showFind;
$('query').oninput = () => find(true, true);
$('find-prev').onclick = () => find(false);
$('find-close').onclick = hideFind;
$('find-bar').onsubmit = event => { event.preventDefault(); find(true); };
function openWorkspaces() {
  fillList($('workspace-list'), workspaces, 'Select a workspace');
  $('workspace-name').value = space.name;
  $('workspace-icon').value = space.icon;
  $('workspace-color').value = space.color;
  $('workspace-dialog').showModal();
}
$('workspace-list').onchange = () => {
  $('workspace-name').value = workspaces.find(entry => entry.id === $('workspace-list').value)?.name || space.name;
};
$('workspace-form').onsubmit = event => {
  event.preventDefault();
  const name = $('workspace-name').value.trim();
  if (!name) return;
  const existing = workspaces.find(item => item.name === name)?.id;
  const id = existing || (workspaces.some(item => item.id === space.id) ? crypto.randomUUID() : space.id);
  const captured = captureTabs(tabs, active);
  if (!captured.layout.length) {
    report('Open a widget before saving a workspace.');
    return;
  }
  const look = { name, icon: $('workspace-icon').value, color: $('workspace-color').value };
  const snapshot = { id, ...look, ...captured };
  try {
    normalizeWorkspace(snapshot);
    saveNamed(workspaces, 'workspaces', snapshot);
  } catch (error) { report(error); return; }
  fillList($('workspace-list'), workspaces, 'Select a workspace');
  $('workspace-list').value = id;
  if (!spaces.some(item => item !== space && item.id === id)) space.id = id;
  Object.assign(space, look);
  $('workspace-dialog').close();
  refreshSpaceSwitch();
  layoutChanged();
};
function openWorkspace(entry) {
  if (!entry) return;
  $('workspace-dialog').close();
  try { appendLayout(entry); } catch (error) { report(error); }
}
$('workspace-open').onclick = () => openWorkspace(workspaces.find(item => item.id === $('workspace-list').value));
$('workspace-delete').onclick = () => {
  if (!$('workspace-list').value || !window.confirm('Delete the selected workspace?')) return;
  deleteNamed(workspaces, 'workspaces', $('workspace-list'));
};
function openSsh() {
  fillList($('ssh-list'), sshProfiles, 'New profile');
  $('ssh-list').onchange();
  $('ssh-dialog').showModal();
}
$('ssh-list').onchange = () => {
  const ssh = sshProfiles.find(item => item.id === $('ssh-list').value);
  for (const key of ['name', 'host', 'user', 'port']) $('ssh-' + key).value = ssh?.[key] ?? '';
};
$('ssh-form').onsubmit = event => {
  event.preventDefault();
  const profile = readSsh();
  if (!profile) return;
  saveNamed(sshProfiles, 'sshProfiles', profile);
  fillList($('ssh-list'), sshProfiles, 'New profile');
  $('ssh-list').value = profile.id;
};
$('ssh-connect').onclick = () => {
  const remote = readSsh();
  if (!remote) return;
  $('ssh-dialog').close();
  addTab({ remote, profile: 'powershell' });
};
$('ssh-delete').onclick = () => {
  if (!$('ssh-list').value || !window.confirm('Delete the selected SSH profile?')) return;
  deleteNamed(sshProfiles, 'sshProfiles', $('ssh-list'));
};
for (const control of document.querySelectorAll('[data-dismiss]')) {
  control.onclick = () => $(control.dataset.dismiss).close();
}

window.jov.onData((id, data) => terminals.get(id)?.term.write(data));
window.jov.onExit((id, code) => terminals.get(id)?.onExit(code));
for (const [id, key] of Object.entries({
  profile: 'profile', theme: 'theme', accent: 'accent', 'font-family': 'fontFamily', cursor: 'cursor',
})) {
  const control = $(id);
  control.value = settings[key];
  if (!control.value && key !== 'accent') control.value = settings[key] = defaults[key];
  control.onchange = () => { settings[key] = control.value; applySettings(); };
}
for (const [id, key] of Object.entries({
  'show-rail': 'showRail', 'show-status': 'showStatus', 'show-cwd': 'showCwd', 'show-grid': 'showGrid',
})) {
  $(id).onchange = () => updateChromeSetting(key, $(id).checked);
}
$('restore-session').checked = settings.restoreSession;
$('restore-session').onchange = () => {
  settings.restoreSession = $('restore-session').checked;
  saveSettings();
  if (settings.restoreSession) layoutChanged();
  else localStorage.removeItem('session');
};
for (const [id, values] of [['workspace-icon', spaceIcons], ['workspace-color', spaceColors]]) {
  for (const [value, label] of Object.entries(values)) $(id).add(new Option(label, value));
}
$('font').value = settings.font;
$('font').onchange = () => {
  if (!$('font').value || !$('font').validity.valid) $('font').value = settings.font;
  settings.font = Number($('font').value);
  applySettings();
};
$('settings').onclick = () => $('preferences').showModal();
$('rename-form').onsubmit = event => {
  event.preventDefault();
  const name = $('tab-name').value.trim();
  if (!name || !tabs.includes(renameTarget)) return;
  setTabTitle(renameTarget, name);
  renameTarget.renamed = true;
  $('rename-dialog').close();
  layoutChanged();
};
function setTabTitle(tab, title) {
  tab.title = tab.titleNode.textContent = title;
  tab.label.title = 'Switch to ' + title;
  tab.label.setAttribute('aria-label', tab.label.title);
  tab.close.title = 'Close ' + title + ' tab';
  tab.close.setAttribute('aria-label', tab.close.title);
  enableTooltip(tab.close);
}
$('add').onclick = () => addTab();
function splitActive(orientation) {
  const profile = $('profile').value;
  addTerminal(active, orientation, { profile, directory: currentDirectory(active, profile) });
}
async function openFolder() {
  try {
    const directory = await window.jov.pickFolder(currentDirectory());
    if (directory) addTab({ directory });
  } catch (error) { report(error); }
}
async function pickPreview(tab = active) {
  try {
    const file = await window.jov.preview(currentDirectory(tab));
    if (file && tabs.includes(tab)) showPreview(tab, file);
  } catch (error) { report(error); }
}
function showPreview(tab, file) {
  const name = file.name;
  addWidget(tab, widgetRecord('preview', { name, path: file.path, wrap: false }, executionContext('local')), undefined, undefined, file);
}

window.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  if (event.code === 'Escape' && !$('find-bar').hidden && $('find-bar').contains(event.target)) {
    event.preventDefault();
    hideFind();
    return;
  }
  if (event.code === 'F2' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    renameTab();
    return;
  }
  if (event.ctrlKey && !event.altKey && event.code === 'Tab') {
    const direction = event.shiftKey ? -1 : 1;
    activate(tabs[(tabs.indexOf(active) + direction + tabs.length) % tabs.length]);
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!event.ctrlKey || !event.shiftKey || event.altKey) return;
  const terminal = activeSession()?.term;
  if (event.code === 'KeyP') openPalette();
  else if (event.code === 'KeyJ') updateChromeSetting('zen', !settings.zen);
  else if (event.code === 'KeyB') toggleWidgetBar();
  else if (event.code === 'KeyN') openPalette('blocks');
  else if (event.code === 'KeyO') openSpaceMenu();
  else if (event.code === 'KeyM') setMaximized(active, active.maximized ? undefined : active.current);
  else if (event.code === 'KeyD') splitActive('horizontal');
  else if (event.code === 'KeyE') splitActive('vertical');
  else if (/^Digit[1-9]$/.test(event.code)) focusPane(active, active.page.querySelectorAll('.pane')[event.code.at(-1) - 1]);
  else if (event.code === 'KeyT') addTab();
  else if (event.code === 'KeyW') closePane(active, active.current);
  else if (event.code === 'KeyF') showFind();
  else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.code)) movePane(event.code);
  else if (event.code === 'KeyC' && terminal && terminal.hasSelection()) {
    window.jov.writeClipboard(terminal.getSelection()).catch(report);
  } else if (event.code === 'KeyV' && terminal && terminal.element.contains(event.target)) {
    window.jov.readClipboard().then(value => {
      if (terminal.element?.contains(document.activeElement)) terminal.paste(value);
    }).catch(report);
  } else return;
  event.preventDefault();
  event.stopPropagation();
}, true);

registerBuiltInWidgets();
document.addEventListener('visibilitychange', () => {
  if (active) syncWidgets(active);
});
applySettings();
initChrome();
restoreSession();
window.addEventListener('pagehide', saveSession);
