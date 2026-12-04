'use strict';

// Live workspaces. `tabs` always holds the current workspace's tabs; the others are parked
// here with their pages hidden, so their shells keep running and their visual work is suspended.
// The automatic session lives under its own key. Saved workspaces change only on an explicit save.
const sessionVersion = 1;
const maxSpaces = 32;
const spaceIcons = { stack: 'Layers', terminal: 'Terminal', folder: 'Folder', branch: 'Branch', remote: 'Remote', monitor: 'Monitor' };
const spaceColors = { accent: 'Accent', teal: 'Teal', violet: 'Violet', green: 'Green', amber: 'Amber', red: 'Red' };
const spaces = [];
const deferredRemotes = new WeakSet();
let space;
let sessionTimer;
let sessionReady = false;

function createSpace(options = {}) {
  const base = options.name || 'Workspace';
  let name = base;
  if (!options.name) for (let index = 2; spaces.some(item => item.name === name); index++) name = base + ' ' + index;
  const created = {
    id: typeof options.id === 'string' && /^[\w-]{1,80}$/.test(options.id) && !spaces.some(item => item.id === options.id)
      ? options.id : crypto.randomUUID(),
    name: String(name).slice(0, 48),
    icon: Object.hasOwn(spaceIcons, options.icon) ? options.icon : 'stack',
    color: Object.hasOwn(spaceColors, options.color) ? options.color : 'accent',
    project: savedId(options.project),
    tabs: [], activeTab: undefined, pending: options.pending, deferRemote: options.deferRemote === true,
  };
  spaces.push(created);
  return created;
}

function captureTabs(list, current) {
  const kept = list.map(tab => ({ tab, root: tab.page.firstElementChild && captureLayout(tab.page.firstElementChild) }))
    .filter(entry => entry.root);
  return {
    version: workspaceVersion,
    active: Math.max(0, kept.findIndex(entry => entry.tab === current)),
    layout: kept.map(({ tab, root }) => ({
      title: tab.title, renamed: tab.renamed, background: tab.background || undefined, media: tab.media, root,
      current: workspaceWidgets.get(tab.current)?.record.id,
      maximized: workspaceWidgets.get(tab.maximized)?.record.id,
    })),
  };
}

function captureSpace(item) {
  if (item.pending) return item.pending;
  return item === space ? captureTabs(tabs, active) : captureTabs(item.tabs, item.activeTab);
}

function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = undefined;
  if (!sessionReady || !settings.restoreSession) return;
  try {
    localStorage.setItem('session', JSON.stringify({
      version: sessionVersion, current: spaces.indexOf(space),
      spaces: spaces.map(item => ({ id: item.id, name: item.name, icon: item.icon, color: item.color, project: item.project, ...captureSpace(item) })),
    }));
  } catch (error) { report(error); }
}

// Structural changes settle into one write. Closing the window writes immediately.
function layoutChanged() {
  if (!sessionReady) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSession, 800);
}

function deferRemoteTerminals(node) {
  if (node.first) {
    deferRemoteTerminals(node.first);
    deferRemoteTerminals(node.second);
  } else if (node.config?.remote) deferredRemotes.add(node);
}

// Appends a validated layout to the current workspace. Invalid layouts open nothing.
function appendLayout(entry, deferRemote = false) {
  const layout = normalizeWorkspace(entry);
  if (deferRemote) for (const tab of layout) deferRemoteTerminals(tab.root);
  const opened = layout.map(tab => addTab({}, tab.root, tab.title, tab, false));
  activate(opened[entry.active] || opened.at(-1));
}

function parkSpace() {
  if (!space) return;
  const previous = active;
  space.tabs = [...tabs];
  space.activeTab = previous;
  active = undefined;
  for (const tab of space.tabs) {
    tab.page.hidden = true;
    tab.label.parentElement.hidden = true;
  }
  if (previous) syncWidgets(previous);
  tabs.length = 0;
}

// `first` opens the first tab of a workspace that has none.
function enterSpace(target, first = () => addTab()) {
  if (target === space) {
    if (active?.current) focusPane(active, active.current);
    return;
  }
  parkSpace();
  space = target;
  tabs.push(...target.tabs);
  for (const tab of tabs) tab.label.parentElement.hidden = false;
  const pending = target.pending;
  target.pending = undefined;
  if (pending?.layout?.length) {
    try {
      appendLayout(pending, target.deferRemote);
    } catch (error) {
      // Keep the unreadable record so a later version or a manual repair can recover it.
      localStorage.setItem('sessionBackup', JSON.stringify(pending));
      report('This workspace could not be restored. ' + error.message);
    }
  }
  if (!tabs.length) first();
  else if (!active) activate(tabs.includes(target.activeTab) ? target.activeTab : tabs[0]);
  refreshSpaceSwitch();
  renderWidgetBar();
  layoutChanged();
}

function openSavedSpace(entry) {
  const live = spaces.find(item => item.id === entry.id);
  if (live) return enterSpace(live);
  try {
    if (spaces.length >= maxSpaces) throw new Error('Close a workspace before opening another.');
    normalizeWorkspace(entry);
    enterSpace(createSpace({ ...entry, pending: { version: entry.version, active: entry.active, layout: entry.layout } }));
  } catch (error) { report(error); }
}

function newSpace() {
  if (spaces.length >= maxSpaces) return report('Close a workspace before opening another.');
  enterSpace(createSpace());
}

async function closeSpace(target = space) {
  const list = target === space ? tabs : target.tabs;
  const panes = list.flatMap(tab => [...tab.page.querySelectorAll('.pane')]);
  const running = panes.filter(pane => terminals.get(pane.dataset.id)?.state === 'running').length;
  if (running && !window.confirm('Close ' + target.name + '? Its ' + (running === 1 ? 'running terminal' : running + ' running terminals') + ' will stop.')) return;
  if (panes.some(pane => dirtyFilePanes.has(pane)) && !await confirmFileClose()) return;
  if (!spaces.includes(target)) return;
  if (target === space) enterSpace(spaces.find(item => item !== target) || createSpace());
  for (const tab of target.tabs) disposeTab(tab);
  target.tabs = [];
  spaces.splice(spaces.indexOf(target), 1);
  refreshSpaceSwitch();
  layoutChanged();
}

function refreshSpaceSwitch() {
  const control = $('space-switch');
  control.dataset.color = space.color;
  control.replaceChildren(icon(space.icon), Object.assign(document.createElement('span'), { textContent: space.name }), icon('chevron'));
  control.setAttribute('aria-label', 'Workspace ' + space.name + '. Switch workspace');
}

function renderSpaceMenu() {
  const menu = $('space-menu');
  menu.replaceChildren();
  const row = (container, symbol, title, action, detail) => {
    const node = actionRow(symbol, title, () => { menu.hidePopover(); action(); }, detail);
    container.push(node);
    return node;
  };
  const live = [];
  for (const item of spaces) {
    const count = item.pending ? item.pending.layout?.length || 0 : item === space ? tabs.length : item.tabs.length;
    const node = row(live, item.icon, item.name, () => enterSpace(item), count === 1 ? '1 tab' : count + ' tabs');
    node.dataset.color = item.color;
    if (item === space) node.setAttribute('aria-current', 'true');
  }
  group(menu, 'Open', live);
  const closed = [];
  for (const entry of workspaces) {
    if (spaces.some(item => item.id === entry.id)) continue;
    const node = row(closed, Object.hasOwn(spaceIcons, entry.icon) ? entry.icon : 'stack', String(entry.name), () => openSavedSpace(entry));
    node.dataset.color = Object.hasOwn(spaceColors, entry.color) ? entry.color : 'accent';
  }
  if (closed.length) group(menu, 'Saved', closed);
  const actions = [];
  row(actions, 'plus', 'New Workspace', newSpace);
  row(actions, 'edit', 'Save or Edit Workspace…', openWorkspaces);
  row(actions, 'close', 'Close Workspace', () => closeSpace());
  group(menu, 'Manage', actions);
}

function openSpaceMenu() {
  if (!$('space-menu').matches(':popover-open')) $('space-menu').showPopover();
}

// Reads the last session without starting anything. Workspaces open when first entered.
function restoreSession() {
  let current;
  if (settings.restoreSession) {
    const raw = localStorage.getItem('session');
    try {
      const value = JSON.parse(raw);
      if (value) {
        if (value.version !== sessionVersion || !Array.isArray(value.spaces)) throw new Error('Unsupported session.');
        const restored = value.spaces.slice(0, maxSpaces).filter(item => item && typeof item === 'object').map(item => createSpace({
          ...item, deferRemote: true,
          pending: { version: item.version, active: item.active, layout: Array.isArray(item.layout) ? item.layout : [] },
        }));
        current = restored[value.current] || restored[0];
      }
    } catch {
      localStorage.setItem('sessionBackup', raw);
      spaces.length = 0;
    }
  }
  enterSpace(current || createSpace());
  sessionReady = true;
}
