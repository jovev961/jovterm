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
  return item === space ? captureTabs(tabs, mainTab) : captureTabs(item.tabs, item.activeTab);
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
  // SSH Hosts blocks recount the blocks open on each host.
  document.dispatchEvent(new Event('layout-changed'));
  if (!sessionReady) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSession, 800);
}

function deferRemoteTerminals(node) {
  if (node.first) {
    deferRemoteTerminals(node.first);
    deferRemoteTerminals(node.second);
  } else if (node.config?.remote || node.config?.container) deferredRemotes.add(node);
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
  const previous = mainTab;
  space.tabs = [...tabs];
  space.activeTab = previous;
  active = mainTab = undefined;
  for (const tab of space.tabs) {
    // A tab in its own window stays in sight.
    if (!tab.window) tab.page.hidden = true;
    tab.label.parentElement.hidden = true;
  }
  if (previous) syncWidgets(previous);
  tabs.length = 0;
}

// `first` opens the first tab of a workspace that has none.
function enterSpace(target, first = () => newTab(), focus = true) {
  if (target === space) {
    if (focus && mainTab?.current) activate(mainTab);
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
  const shown = tabs.filter(tab => !tab.window);
  if (!shown.length) (first || (() => newTab()))();
  else if (!mainTab) activate(shown.includes(target.activeTab) ? target.activeTab : shown[0], focus);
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
  if (running && !await window.jov.confirm('close-workspace', target.name, running).catch(report)) return;
  if (panes.some(pane => dirtyFilePanes.has(pane)) && !await confirmFileClose()) return;
  if (!spaces.includes(target)) return;
  if (target === space) enterSpace(spaces.find(item => item !== target) || createSpace());
  for (const tab of target.tabs) disposeTab(tab);
  target.tabs = [];
  spaces.splice(spaces.indexOf(target), 1);
  refreshSpaceSwitch();
  layoutChanged();
}

// Open workspaces are the top row of tabs. Each shows its icon in its color, its name, and a badge when a
// block in it needs attention. The menu beside them lists saved workspaces and workspace actions.
function refreshSpaceSwitch() {
  const list = $('space-tabs');
  list.replaceChildren();
  for (const item of spaces) {
    const node = document.createElement('div');
    node.className = 'space-tab';
    node.dataset.color = item.color;
    const label = button('', () => enterSpace(item), 'Switch to workspace ' + item.name);
    label.setAttribute('role', 'tab');
    label.setAttribute('aria-selected', String(item === space));
    label.tabIndex = item === space ? 0 : -1;
    const name = document.createElement('span');
    name.textContent = item.name;
    label.append(icon(item.icon), name);
    const close = iconButton('close', 'Close workspace ' + item.name, () => closeSpace(item));
    close.dataset.tooltip = 'Close workspace ' + item.name + ' (middle-click)';
    node.append(label, close);
    node.oncontextmenu = event => { event.preventDefault(); spaceTabMenu(item, event.clientX, event.clientY); };
    bindMiddleClose(node, () => closeSpace(item));
    // Dragging reorders workspaces. Only a workspace can drop here; tabs have their own row.
    node.draggable = true;
    node.ondragstart = event => {
      draggingSpace = item;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', item.name);
    };
    node.ondragover = event => {
      if (!draggingSpace || draggingSpace === item) return;
      event.preventDefault();
      node.dataset.dragOver = spaces.indexOf(draggingSpace) < spaces.indexOf(item) ? 'after' : 'before';
    };
    node.ondragleave = () => node.removeAttribute('data-drag-over');
    node.ondragend = () => { draggingSpace = undefined; };
    node.ondrop = event => {
      event.preventDefault();
      node.removeAttribute('data-drag-over');
      if (draggingSpace) moveSpace(draggingSpace, spaces.indexOf(item));
    };
    label.onkeydown = event => {
      const index = spaces.indexOf(item);
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        const bounds = node.getBoundingClientRect();
        spaceTabMenu(item, bounds.left, bounds.bottom);
      } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.altKey) {
        event.preventDefault();
        moveSpace(item, index + (event.key === 'ArrowLeft' ? -1 : 1));
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const next = spaces[(index + (event.key === 'ArrowLeft' ? -1 : 1) + spaces.length) % spaces.length];
        enterSpace(next, undefined, false);
        next.tabNode?.querySelector('[role="tab"]').focus();
      }
    };
    item.tabNode = node;
    list.append(node);
  }
  space.tabNode?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('tabs').setAttribute('aria-label', 'Tabs in ' + space.name);
  renderAttention();
}

let draggingSpace;

// Moves an open workspace to a new position in the top row. The session saves workspaces in this order.
function moveSpace(item, index) {
  if (index < 0 || index >= spaces.length || spaces[index] === item) return;
  const previous = spaces.indexOf(item);
  const target = spaces[index].tabNode;
  if (previous < index) target.after(item.tabNode);
  else target.before(item.tabNode);
  spaces.splice(previous, 1);
  spaces.splice(index, 0, item);
  layoutChanged();
  item.tabNode.querySelector('[role="tab"]').focus();
}

function spaceTabMenu(item, x, y) {
  const actions = [
    actionRow('right', 'Switch to Workspace', () => enterSpace(item)),
    actionRow('edit', 'Save or Edit Workspace…', () => { enterSpace(item); openWorkspaces(); }),
    actionRow('plus', 'New Workspace', newSpace),
    actionRow('left', 'Move Workspace Left', () => moveSpace(item, spaces.indexOf(item) - 1)),
    actionRow('right', 'Move Workspace Right', () => moveSpace(item, spaces.indexOf(item) + 1)),
    actionRow('close', 'Close Workspace', () => closeSpace(item)),
  ];
  actions[3].disabled = spaces[0] === item;
  actions[4].disabled = spaces.at(-1) === item;
  showMenu($('space-tab-menu'), actions, x, y);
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
  row(actions, 'overview', 'Overview', openOverview, shortcutText('overview.open'));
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
