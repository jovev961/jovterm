// Menus and sheets move to a tab's own window while they are used there (detached.js).
const $ = id => document.getElementById(id) || borrowedById(id);
const tabs = [];
const terminals = new Map();
let active;
// Monospace fonts each platform ships, offered in settings. The first is the default.
const platformFonts = { win32: ['Cascadia Mono', 'Consolas', 'Cascadia Code', 'Lucida Console'], darwin: ['Menlo', 'SF Mono', 'Monaco', 'Courier New'] }[platform]
  || ['DejaVu Sans Mono', 'Liberation Mono', 'Ubuntu Mono', 'Noto Sans Mono'];
const defaults = {
  profile: defaultShellProfile, theme: 'dark', font: 15, fontFamily: platformFonts[0], cursor: 'block', scrollback: 4000, unicode11: true,
  newTab: 'shell', showRail: true, widgetLabels: true, showStatus: false, showCwd: true, showGrid: true, accent: '', effects: 'full', zen: false, appIcon: 'theme', terminalColors: '',
  backgroundMedia: '', backgroundName: '', backgroundFit: 'cover', backgroundOpacity: 55, backgroundDim: 10, backgroundBlur: false, autoUpdate: true, copyOnSelect: false, rightClickPaste: false, pasteCheck: true,
  editorIntelligence: false, editorMinimap: false,
  notifyDesktop: true, notifyBell: true, longCommand: 10, notifyReady: true,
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
if (!['', 'teal', 'violet'].includes(settings.accent)) settings.accent = defaults.accent;
settings.effects = effectLevel(settings.effects);
settings.widgetLabels = settings.widgetLabels !== false;
if (!['shell', 'launchpad'].includes(settings.newTab)) settings.newTab = defaults.newTab;
if (!['theme', 'dark', 'light', 'midnight'].includes(settings.appIcon)) settings.appIcon = defaults.appIcon;
if (!Object.hasOwn(terminalSchemes, settings.terminalColors)) settings.terminalColors = defaults.terminalColors;
if (!Number.isInteger(settings.font) || settings.font < 10 || settings.font > 32) settings.font = defaults.font;
// Lines of history each terminal keeps. Every line costs memory, so the range is bounded (docs/PERFORMANCE.md).
if (!Number.isInteger(settings.scrollback) || settings.scrollback < 1000 || settings.scrollback > 100000) settings.scrollback = defaults.scrollback;
settings.unicode11 = settings.unicode11 !== false;
settings.backgroundMedia = backgroundMediaId(settings.backgroundMedia, false) || '';
settings.backgroundName = settings.backgroundMedia && typeof settings.backgroundName === 'string' ? settings.backgroundName.slice(0, 120) : '';
if (!['cover', 'contain', 'center', 'tile'].includes(settings.backgroundFit)) settings.backgroundFit = defaults.backgroundFit;
for (const [key, low, high] of [['backgroundOpacity', 0, 100], ['backgroundDim', 0, 80]]) {
  if (!Number.isInteger(settings[key]) || settings[key] < low || settings[key] > high) settings[key] = defaults[key];
}
settings.backgroundBlur = settings.backgroundBlur === true;
settings.autoUpdate = settings.autoUpdate !== false;
settings.copyOnSelect = settings.copyOnSelect === true;
settings.rightClickPaste = settings.rightClickPaste === true;
settings.pasteCheck = settings.pasteCheck !== false;
// Code intelligence starts language workers, so it stays off until turned on.
settings.editorIntelligence = settings.editorIntelligence === true;
settings.editorMinimap = settings.editorMinimap === true;
// Browser blocks start a separate web process, so they stay off until turned on.
settings.browserBlock = settings.browserBlock === true;
settings.notifyDesktop = settings.notifyDesktop !== false;
settings.notifyBell = settings.notifyBell !== false;
settings.notifyReady = settings.notifyReady !== false;
if (![0, 10, 30, 60, 300].includes(settings.longCommand)) settings.longCommand = defaults.longCommand;
// Rotation is kept per background file, for images and videos saved sideways.
settings.mediaRotation = Object.fromEntries(Object.entries(settings.mediaRotation && typeof settings.mediaRotation === 'object' ? settings.mediaRotation : {})
  .filter(([id, turn]) => backgroundMediaId(id, false) && [90, 180, 270].includes(turn)).slice(0, 256));
const workspaces = readList('workspaces');
const sshProfiles = readList('sshProfiles');
const savedCommands = readList('commandBlocks').map(commandEntry).filter(Boolean);
const snippets = readList('snippets').map(snippetEntry).filter(Boolean);
const bookmarks = readList('bookmarks').map(bookmarkEntry).filter(Boolean);
const projects = readList('projects').map(projectEntry).filter(Boolean);
const backgroundLibrary = readList('backgroundLibrary').map(backgroundEntry).filter(Boolean)
  .filter((entry, index, list) => list.findIndex(item => item.id === entry.id) === index).slice(0, backgroundLimit);
let searchSession;

function readList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

// xterm instances owned by other blocks (Serial), by pane id. They follow theme changes and the copy and
// paste shortcuts, but are not shell sessions.
const widgetTerminals = new Map();

function activeSession(tab = active) {
  return terminals.get(tab?.current?.dataset.id);
}

function savedFilePath(value) {
  return isLocalPathText(value) ? value : undefined;
}

// A server path saved by a remote Explorer or Viewer: absolute POSIX, no NUL, no "." or ".." segments.
function savedRemotePath(value) {
  return typeof value === 'string' && value.length <= 4096 && value.startsWith('/') && !value.includes('\0') &&
    !/(^|\/)\.\.?(\/|$)/.test(value) ? value : undefined;
}

// The SSH profile copy kept in a block's config. Main validates host, user and port again before ssh starts.
function sshRemote(value) {
  if (!value || typeof value.host !== 'string' || !value.host) return undefined;
  const remote = {};
  for (const key of ['id', 'name', 'host', 'user']) {
    if (typeof value[key] === 'string') remote[key] = value[key].slice(0, 255);
  }
  const port = Number(value.port);
  remote.user ??= '';
  remote.name ||= remote.host;
  remote.port = Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  return remote;
}

// The container an Explorer or Viewer shows, on this PC, on one of its Docker contexts or (with remote) on an SSH
// host. It is kept by name, so a container Compose creates again is still found.
function fileContainer(value, remote) {
  const id = value?.id;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id)) return undefined;
  return { id, name: typeof value.name === 'string' && value.name ? value.name.slice(0, 255) : id.slice(0, 64), ...(!remote && dockerContextName(value.context) ? { context: value.context } : {}) };
}

function containerContext({ remote, container }) {
  const engine = remote?.host || container.context;
  return executionContext('container', ((engine ? engine + '/' : '') + container.id).slice(0, 255));
}

// Explorer and Viewer: local, an SSH host named by user, host and port, or a container.
function fileContext(config) {
  if (config.container) return containerContext(config);
  return config.remote ? executionContext('ssh', sshFileKey(config.remote)) : executionContext('local');
}

function localTerminalDirectory(tab) {
  const session = activeSession(tab);
  if (session && !session.remote && !session.container && session.profile !== 'wsl') tab.lastLocalTerminal = tab.current.dataset.id;
  return savedFilePath(terminals.get(tab.lastLocalTerminal)?.directory ||
    [...tab.page.querySelectorAll('.pane')].map(pane => terminals.get(pane.dataset.id))
      .find(item => item && !item.remote && !item.container && item.profile !== 'wsl')?.directory);
}

function currentDirectory(tab = active, profile) {
  const directory = activeSession(tab)?.directory || currentProject()?.directory;
  // On Windows a Linux path belongs to WSL and cannot start another shell.
  return platform === 'win32' && directory?.startsWith('/') && profile !== 'wsl' ? undefined : directory;
}

// The machine's own host name, for directory reports (OSC 7) that name a host. Until it is known, any
// report from a local shell is taken as local.
let hostName = '';
window.jov.appInfo().then(info => { hostName = String(info?.hostname || ''); }).catch(() => {});
function localHost(value) {
  const first = name => String(name).toLowerCase().split('.')[0];
  return !value || value === 'localhost' || !hostName || first(value) === first(hostName);
}

function openLink(event, url) {
  if (primaryKey(event)) window.jov.openLink(url).catch(report);
}

let terminalTheme;

function saveSettings() {
  localStorage.setItem('preferences', JSON.stringify(settings));
}

// Per-pane zoom: steps in pixels over the font size setting, kept by xterm instance and never saved, so it
// ends with the pane.
const terminalZoom = new WeakMap();
function terminalFontSize(term) {
  return Math.min(48, Math.max(6, settings.font + (terminalZoom.get(term) || 0)));
}

// `term` gives a pane its own zoom; without it the options are a new terminal's.
function terminalOptions(term) {
  return {
    fontSize: terminalFontSize(term),
    scrollback: settings.scrollback,
    fontFamily: '"' + settings.fontFamily + '", ' + platformFonts.map(name => '"' + name + '"').join(', ') + ', "JovTerm Symbols", monospace',
    cursorStyle: settings.cursor,
    allowTransparency: document.documentElement.hasAttribute('data-backdrop'),
    theme: terminalTheme,
  };
}

// Unicode 11 gives emoji and wide symbols two cells, as current shells and ConPTY count them. The addon is
// loaded once per terminal; the setting switches the active version.
const unicodeLoaded = new WeakSet();
function setUnicodeWidths(term) {
  if (!unicodeLoaded.has(term)) {
    term.loadAddon(new Unicode11Addon.Unicode11Addon());
    unicodeLoaded.add(term);
  }
  const version = settings.unicode11 ? '11' : '6';
  if (term.unicode.activeVersion !== version) term.unicode.activeVersion = version;
}

// The header chip shows a zoomed pane's size against the font setting; clicking it resets the zoom.
const zoomChips = new WeakMap();
function showZoomChip(pane, term) {
  let chip = zoomChips.get(term);
  const step = terminalZoom.get(term) || 0;
  if (!step) {
    chip?.remove();
    zoomChips.delete(term);
    return;
  }
  if (!chip) {
    chip = uiElement('button', 'zoom-chip');
    chip.type = 'button';
    chip.dataset.icon = 'search';
    chip.dataset.overflowOrder = '9';
    chip.onclick = () => zoomTerminal(pane, 0);
    zoomChips.set(term, chip);
    paneTools(pane).prepend(chip);
  }
  labelZoomChip(term, chip);
}
function labelZoomChip(term, chip) {
  const percent = Math.round(terminalFontSize(term) / settings.font * 100) + '%';
  chip.textContent = percent;
  chip.setAttribute('aria-label', 'Reset zoom (' + percent + ')');
  chip.dataset.tooltip = 'Text at ' + percent + '. Click to reset';
  chip.dataset.shortcut = 'terminal.zoom-reset';
}

// Changes the text size of one terminal block: `delta` steps it by a pixel, 0 resets it.
function zoomTerminal(pane, delta) {
  const entry = pane && (terminals.get(pane.dataset.id) || widgetTerminals.get(pane.dataset.id));
  if (!entry) return false;
  const { term, fit } = entry;
  const before = terminalFontSize(term);
  const step = delta ? (terminalZoom.get(term) || 0) + delta : 0;
  const size = Math.min(48, Math.max(6, settings.font + step));
  if (size === settings.font) terminalZoom.delete(term);
  else terminalZoom.set(term, size - settings.font);
  if (terminalFontSize(term) !== before) {
    term.options.fontSize = terminalFontSize(term);
    if (term.element?.offsetWidth) fit.fit();
  }
  showZoomChip(pane, term);
  return true;
}

function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.dataset.accent = settings.accent;
  applyEffects();
  const styles = getComputedStyle(root);
  const token = name => styles.getPropertyValue('--' + name).trim();
  const backdrop = root.hasAttribute('data-backdrop');
  const scheme = terminalSchemes[settings.terminalColors];
  terminalTheme = {
    // Over a background image the block paints the canvas so it can be translucent. Inverse text still uses
    // the opaque color, because xterm drops the alpha for it. Without an image the canvas stays opaque,
    // because transparency measurably slows heavy output.
    background: (scheme?.background || token('bg')) + (backdrop ? '00' : ''), foreground: scheme?.foreground || token('fg'),
    cursor: scheme?.cursor || token('accent'),
    selectionBackground: scheme?.selection || token('accent') + token('selection-opacity'),
    scrollbarSliderBackground: token('terminal-scroll'),
    scrollbarSliderHoverBackground: token('terminal-scroll-hover'),
    scrollbarSliderActiveBackground: token('terminal-scroll-active'),
  };
  // A theme gives one color for each normal and bright pair; a scheme gives all sixteen.
  ansiNames.forEach((color, index) => {
    const bright = 'bright' + color[0].toUpperCase() + color.slice(1);
    const pair = { black: ['ansi-black', 'ansi-bright-black'], white: ['ansi-white', 'ansi-bright-white'] }[color] || ['ansi-' + color, 'ansi-' + color];
    terminalTheme[color] = scheme ? scheme.ansi[index] : token(pair[0]);
    terminalTheme[bright] = scheme ? scheme.ansi[index + 8] : token(pair[1]);
  });
  // The terminal's padding and scroll area take the scheme's background too; the block header keeps the theme.
  if (scheme) root.style.setProperty('--terminal-bg', scheme.background);
  else root.style.removeProperty('--terminal-bg');
  applyBackdropFill();
  renderTerminalColorsPreview();
  const [iconTheme, iconAccent] = settings.appIcon === 'theme' ? [settings.theme, settings.accent] : [settings.appIcon, ''];
  window.jov.appIcon(iconTheme, iconAccent).catch(report);
  renderAppIconPreview(iconTheme, iconAccent);
  queuePhoneLook();
  for (const { term, fit } of [...terminals.values(), ...widgetTerminals.values()]) {
    term.options = terminalOptions(term);
    setUnicodeWidths(term);
    if (zoomChips.has(term)) labelZoomChip(term, zoomChips.get(term));
    if (term.element.offsetWidth) fit.fit();
  }
  refreshFileEditors();
  themeCaption();
  saveSettings();
}

// Windows paints the caption buttons above the page, so they dim here together with the dialog's backdrop.
let captionSent = '';
function themeCaption() {
  const styles = getComputedStyle(document.documentElement);
  const token = name => styles.getPropertyValue('--' + name).trim();
  const depth = document.querySelectorAll('dialog:modal').length;
  const [color, symbolColor] = captionColors({ chrome: token('chrome'), fg: token('fg'), scrim: token('scrim'), depth });
  const next = [color, symbolColor, depth > 0].join(' ');
  if (next === captionSent) return;
  captionSent = next;
  window.jov.themeWindow(color, symbolColor, depth > 0).catch(report);
}
// Every dialog fires these however it opens or closes; the count is read once the change is done.
for (const type of ['toggle', 'close']) document.addEventListener(type, event => {
  if (event.target instanceof HTMLDialogElement) requestAnimationFrame(themeCaption);
}, true);

// A button with a visible label needs no tooltip unless the title adds something. Icon buttons take
// their accessible name and themed tooltip from the title.
function button(label, action, title = label) {
  const el = document.createElement('button');
  el.textContent = label;
  if (!label) el.setAttribute('aria-label', title);
  else if (title !== label) el.setAttribute('aria-description', shortcutLabel(title));
  if (title && title !== label) el.dataset.tooltip = title;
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
  if (tab === active) clearSeenAttention();
}

function activate(tab, focus = true) {
  // A tab in its own window comes to the front there; the main window keeps showing its tab.
  if (tab.window) {
    setFront(tab.window, tab);
    if (focus) tab.window.focus();
    refreshTabRun(tab);
    if (focus) focusPane(tab, tab.current);
    return;
  }
  const previous = mainTab;
  mainTab = tab;
  if (frontWindow !== window) {
    setFront(window, tab);
    if (focus) window.focus();
  }
  active = tab;
  for (const candidate of tabs) {
    if (!candidate.window) candidate.page.hidden = candidate !== tab;
    candidate.label.setAttribute('aria-selected', String(candidate === tab));
    candidate.label.tabIndex = candidate === tab ? 0 : -1;
  }
  if (previous && previous !== tab) syncWidgets(previous);
  syncWidgets(tab, true);
  refreshTabRun(tab);
  if (tab.current && focus) focusPane(tab, tab.current);
  tab.label.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  updateBackdrop();
  layoutChanged();
  statusMetadata();
  if (!$('find-bar').hidden) find(true, true);
  clearSeenAttention();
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
  if (!workspaceOf(tab) || !tab.page.contains(pane)) return;
  if (draggedWidget === pane) draggedWidget = undefined;
  morphLayout(tab, () => {
    if (tab.maximized === pane) setMaximized(tab);
    workspaceWidgets.get(pane)?.dispose();
    const sibling = detachPane(pane);
    if (tab.current === pane) {
      focusPane(tab, sibling.matches('.pane') ? sibling : sibling.querySelector('.pane'), tab === active);
    }
    renderAttention();
    layoutChanged();
  });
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
  const view = tab.window;
  if (view) {
    releaseWindow(tab, view);
    view.close();
  }
  tab.page.remove();
  tab.label.parentElement.remove();
}

async function closeTab(tab) {
  if ([...tab.page.querySelectorAll('.pane')].some(pane => dirtyFilePanes.has(pane)) && !await confirmFileClose()) return;
  const home = workspaceOf(tab);
  if (!home) return;
  // A tab in its own window may belong to a workspace that is not shown now.
  const list = home === space ? tabs : home.tabs;
  const index = list.indexOf(tab);
  list.splice(index, 1);
  disposeTab(tab);
  if (tab === mainTab) {
    const next = tabs.slice(index).find(item => !item.window) || tabs.findLast(item => !item.window);
    if (next) activate(next);
    else newTab();
  }
  renderAttention();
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
  // The whole header is the drag handle. Text fields in it, such as the explorer path, keep text selection.
  bar.draggable = true;
  bar.addEventListener('pointerdown', event => { bar.draggable = !event.target.closest('input, textarea'); });
  heading.setAttribute('aria-label', title + ' widget actions');
  heading.setAttribute('aria-haspopup', 'true');
  heading.onclick = event => {
    // The branch in a terminal's header opens the Git block for that folder.
    const directory = event.target.closest?.('.pane-branch') && savedFilePath(terminals.get(pane.dataset.id)?.directory);
    if (directory) { openGitWidget(tab, directory); return; }
    const bounds = heading.getBoundingClientRect();
    openWidgetMenu(tab, pane, bounds.left, bounds.bottom);
  };
  heading.onkeydown = event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    heading.click();
  };
  bar.ondragstart = event => {
    if (tab.maximized || event.target !== bar) { event.preventDefault(); return; }
    draggedWidget = pane;
    pane.dataset.dragging = '';
    event.dataTransfer.setData('application/x-jovterm-widget', pane.dataset.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setDragImage(bar, event.clientX - bar.getBoundingClientRect().left, event.clientY - bar.getBoundingClientRect().top);
  };
  bar.ondragend = () => { draggedWidget = undefined; delete pane.dataset.dragging; };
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
  const splitRight = iconButton('split', 'Split right', () => { focusPane(tab, pane, false); splitActive('horizontal'); });
  const splitBelow = iconButton('below', 'Split below', () => { focusPane(tab, pane, false); splitActive('vertical'); });
  // A narrow header moves the splits into its More menu before the block's own tools.
  splitRight.dataset.overflowOrder = splitBelow.dataset.overflowOrder = '1';
  actions.append(splitRight, splitBelow, magnify, iconButton('close', 'Close block', () => closePane(tab, pane)));
  bar.append(heading, actions);
  pane.append(bar);
  fitHeader(pane);
  pane.addEventListener('focusin', () => focusPane(tab, pane, false));
  pane.addEventListener('pointerdown', () => focusPane(tab, pane, false));
  return pane;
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

// The launchpad gives way to the first other block opened in its tab: the new block takes its place.
function launchpadIn(tab, pane) {
  if (workspaceWidgets.get(pane)?.record.type === 'launchpad') return undefined;
  return [tab.current, ...tab.page.querySelectorAll('.pane')]
    .find(item => item && tab.page.contains(item) && workspaceWidgets.get(item)?.record.type === 'launchpad');
}

function place(tab, pane, orientation) {
  const launchpad = launchpadIn(tab, pane);
  if (launchpad) {
    if (tab.maximized) setMaximized(tab);
    launchpad.replaceWith(pane);
    workspaceWidgets.get(launchpad)?.dispose();
    if (tab.current === launchpad) tab.current = undefined;
    // A tab that was only the launchpad takes the new block's name and icon, unless it was renamed.
    const record = workspaceWidgets.get(pane)?.record;
    const heading = record && widgetRegistry.get(record.type)?.heading(record.config);
    if (!tab.renamed && pane.parentElement === tab.page && heading) {
      setTabTitle(tab, heading[0]);
      tab.symbol = heading[1];
      tab.label.querySelector('.icon')?.replaceWith(icon(heading[1]));
    }
    return;
  }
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
// Errors show in the danger colour; `info` shows a confirmation, such as a finished download.
function report(error, info = false) {
  const status = $('status');
  borrow(status);
  status.hidden = false;
  status.toggleAttribute('data-info', info);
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
  morphLayout(tab, () => {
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
  });
}

// A magnified block floats over the others. They keep their size, so no shell is resized,
// and syncWidgets suspends their visual work until the block is restored.
function setMaximized(tab, pane) {
  morphLayout(tab, () => setMagnified(tab, pane));
}

function setMagnified(tab, pane) {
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
  const instance = workspaceWidgets.get(pane);
  const definition = widgetRegistry.get(instance.record.type);
  const other = [...tab.page.querySelectorAll('.pane')].filter(item => item !== pane);
  const rows = [];
  function row(symbol, title, action) {
    rows.push(actionRow(symbol, title, action));
  }
  row(tab.maximized ? 'restore' : 'magnify', tab.maximized ? 'Restore Block' : 'Magnify Block', () => {
    setMaximized(tab, tab.maximized ? undefined : pane);
    focusPane(tab, pane);
  });
  if (definition?.settings && instance.hasSettings()) row('settings', 'Widget Settings', () => instance.settings());
  if (terminals.has(pane.dataset.id)) {
    if (broadcastGroup(tab)?.has(pane.dataset.id)) row('broadcast', 'Stop Typing in Several Blocks', () => stopBroadcast(tab));
    else row('broadcast', 'Type in Several Blocks…', () => openBroadcastSheet(tab));
  }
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
  showMenu($('widget-menu'), rows, x, y);
}

function terminalConfig(value) {
  const config = { profile: Object.hasOwn(profileNames, value?.profile) ? value.profile : defaultShellProfile };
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
  if (value?.container && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(value.container.id) && containerShells.includes(value.container.shell)) {
    // A shell inside a Docker container, on this PC or (with remote) on an SSH host. Only its id, name and shell are kept.
    const { id, name, shell, context } = value.container;
    config.container = { id, name: typeof name === 'string' && name ? name.slice(0, 255) : id.slice(0, 12), shell };
    // A container on a Docker context of this PC's CLI (never with an SSH host).
    if (!config.remote && dockerContextName(context)) config.container.context = context;
  }
  return config;
}

function terminalContext(config) {
  if (config.container) return containerContext(config);
  return config.remote ? executionContext('ssh', config.remote.host) : executionContext('local');
}

function addWidget(tab, record, orientation, mount, initialData) {
  // Browser and File Viewer blocks open in the main window.
  if (tab.window && !mount && Object.hasOwn(mainWindowBlocks, record.type)) {
    if (!mainTab) return undefined;
    tab = mainTab;
    activate(tab);
  }
  const definition = widgetRegistry.get(record.type);
  const heading = definition?.version === record.version ? definition.heading(record.config) : [record.type, 'stack'];
  const pane = paneFrame(tab, ...heading);
  pane.dataset.id = crypto.randomUUID();
  if (definition?.terminal) pane.dataset.terminal = '';
  mountWidget(pane, record, { tab, initialData });
  if (mount) mount(pane);
  else {
    morphLayout(tab, () => {
      place(tab, pane, orientation);
      focusPane(tab, pane);
      layoutChanged();
    });
  }
  return pane;
}

function launchWidget(type) {
  const definition = widgetRegistry.get(type);
  definition?.launch();
}

// Files can request a preview in their own tab. There is no generic IPC or shell command.
function dispatchWidgetCommand(source, tab, command, payload) {
  if (!['explorer', 'git', 'preview'].includes(source) || !workspaceOf(tab)) return;
  if (command === 'preview.open' && payload && typeof payload.name === 'string') {
    if (payload.block) showPreview(tab, payload, payload);
    else openInViewer(tab, payload, payload);
  }
  // Show History, Show Diff with Branch and Annotate's commit link open in the file's Git block.
  if (command === 'git.file' && typeof payload?.path === 'string' && ['history', 'choose-ref'].includes(payload.action)) {
    const hash = typeof payload.hash === 'string' && /^[0-9a-f]{7,64}$/.test(payload.hash) ? payload.hash : undefined;
    openGitForFile(tab, payload.path, { action: payload.action, ...(hash ? { hash } : {}) }, payload.remote);
  }
  if (source === 'explorer' && command === 'terminal.openFolder' && typeof payload === 'string') addTab({ directory: payload });
}

function explorerRecord(config) {
  const validated = widgetRegistry.get('explorer').validate(config);
  return widgetRecord('explorer', validated, fileContext(validated));
}

// Puts a new widget where `pane` is, then disposes the old one. Explorer uses it to switch connection.
function replaceWidget(tab, pane, record, initialData) {
  if (!workspaceOf(tab) || !tab.page.contains(pane)) return;
  if (tab.maximized === pane) setMaximized(tab);
  const next = addWidget(tab, record, undefined, created => {
    created.style.cssText = pane.style.cssText;
    pane.replaceWith(created);
  }, initialData);
  workspaceWidgets.get(pane)?.dispose();
  focusPane(tab, next, tab === active);
  layoutChanged();
  return next;
}

function registerBuiltInWidgets() {
  registerMonitoringWidgets();
  registerCommandWidget();
  registerClaudeWidget();
  registerGitWidget();
  registerDockerWidget();
  registerSshWidget();
  registerSerialWidget();
  registerBrowserWidget();
  registerNetworkWidget();
  registerGithubWidget();
  registerJiraWidget();
  registerLaunchpadWidget();
  registerWidget('terminal', {
    label: 'Terminal', short: 'terminal', icon: 'terminal', terminal: true, contexts: ['local', 'ssh', 'container'],
    contextFor: terminalContext,
    validate: terminalConfig, create: initializeTerminal,
    heading: ({ profile, remote, container }) => container ? [container.name + (remote ? ' · ' + remote.name : ''), 'docker'] : remote ? [remote.name, 'remote'] : [profileNames[profile], profile],
    launch: () => splitActive(),
  });
  registerWidget('preview', {
    label: 'File Viewer', short: 'viewer', icon: 'file', contexts: ['local', 'ssh', 'container'], settings: true,
    contextFor: fileContext,
    validate: config => {
      const remote = sshRemote(config?.remote);
      const name = typeof config?.name === 'string' ? config.name.slice(0, 255) : 'File Viewer';
      const container = fileContainer(config?.container, remote);
      const away = Boolean(remote || container);
      const check = away ? savedRemotePath : savedFilePath;
      const path = check(config?.path);
      // `path` is the selected file. `files` lists all open ones when there are several; an older layout has none.
      const files = savedOpenFiles(config?.files, { name, path }, check, away ? undefined : sameFilePath);
      return {
        name,
        wrap: config?.wrap === true,
        path,
        ...(files ? { files } : {}),
        ...(remote ? { remote } : {}),
        ...(container ? { container } : {}),
      };
    },
    create: initializeFileViewer,
    heading: ({ name }) => [name, 'file'],
    launch: () => pickPreview(),
  });
  registerWidget('explorer', {
    label: 'File Explorer', short: 'files', icon: 'folder', contexts: ['local', 'ssh', 'container'], settings: true,
    contextFor: fileContext,
    validate: config => {
      const remote = sshRemote(config?.remote);
      const container = fileContainer(config?.container, remote);
      const away = Boolean(remote || container);
      return {
        showHidden: config?.showHidden === true,
        followCwd: !away && config?.followCwd === true,
        directory: away ? savedRemotePath(config?.directory) : savedFilePath(config?.directory),
        view: config?.view === 'tree' ? 'tree' : 'list',
        sort: ['perm', 'modified', 'size', 'type'].includes(config?.sort) ? config.sort : 'name',
        descending: config?.descending === true,
        foldersFirst: config?.foldersFirst === true,
        ...(remote ? { remote } : {}),
        ...(container ? { container } : {}),
      };
    },
    create: initializeFileExplorer,
    heading: ({ remote, container }) => [container ? container.name : remote ? remote.name : 'File Explorer', 'folder'],
    launch: () => addWidget(active, explorerRecord({ showHidden: true })),
  });
}

function addTerminal(tab, orientation, options = {}, mount) {
  const config = terminalConfig({ ...options, profile: options.profile || $('profile').value });
  return addWidget(tab, widgetRecord('terminal', config, terminalContext(config)), orientation, mount);
}

// `waiting` holds a restored command block until the user runs it.
// A Claude block (claude.js) runs Claude Code as its one program; `prompt` is its first message, sent only once.
function initializeTerminal({ tab, pane, record, signal, waiting, prompt }) {
  const options = record.config;
  const { profile, remote, container, command, claude } = options;
  // A block that runs one program (a saved command or Claude Code) rather than a shell.
  const program = command || (claude ? 'claude' : undefined);
  // SSH and container shells have no local directory to follow.
  const away = Boolean(remote || container);
  const id = pane.dataset.id;
  const host = document.createElement('div');
  host.className = 'terminal';
  pane.append(host);
  const term = new Terminal({
    cursorBlink: false, ...terminalOptions(),
    linkHandler: { activate: openLink },
    // Decorations (the command marks) and Unicode widths are proposed xterm APIs.
    allowProposedApi: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  setUnicodeWidths(term);
  term.open(host);
  const observer = new ResizeObserver(() => {
    if (host.clientWidth && host.clientHeight) fit.fit();
  });
  // `shell`: an interactive shell, not a block that runs one program (a saved command or Claude Code).
  const session = { id, tab, term, observer, fit, profile, remote, container, signal, directory: options.directory, state: 'Starting', shell: record.type === 'terminal' };
  // Keys, composition and pastes mark input as typed, so a group of blocks copies only those (terminal-broadcast.js).
  watchTypedInput(host, session);
  // Command marks (OSC 133): the prompt, output and exit code of each command, for jumping and copying.
  session.marks = createCommandMarks(term, {
    directory: () => session.directory,
    finished: command => promptShown(command.exit),
    decorate: command => decorateCommand(term, session, command, signal),
  });
  term.parser.registerOscHandler(133, value => session.marks.handle(value));
  session.cards = createCommandCards(term, session.marks, {
    enabled: () => settings.effects !== 'off',
    quiet: () => searchSession === session,
    live: () => ['running', 'Starting'].includes(session.state),
    ready: command => canPutAtPrompt(session, command),
    copy: command => copyCommand(session, command),
    put: command => putAtPrompt(session, command),
  });
  // Ctrl+click on a file path in the output shows what to do with it (open, show, run).
  term.registerLinkProvider(pathLinkProvider(term, {
    primary: primaryKey,
    open: (link, row, event) => openTerminalPath(tab, session, id, link, row, event),
  }));
  if (program) Object.assign(session, { name: options.name, icon: options.icon });
  if (claude) session.claudeSession = claude.sessionId;
  terminals.set(id, session);
  const describe = () => {
    paneMetadata(pane, session);
    if (activeSession() === session) statusMetadata();
  };
  let branchRequest = 0;
  let lastBranchRefresh = 0;
  const updateDirectory = value => {
    // `native` is a folder of this system; `linux` a folder inside WSL, which only a WSL shell can open.
    const native = isLocalPathText(value) && !(platform === 'win32' && profile === 'wsl' && value.startsWith('/'));
    const linux = platform === 'win32' && profile === 'wsl' && /^\/[^\x00-\x1f]*$/.test(value);
    if (!away && (native || linux)) {
      const changed = session.directory !== value;
      if (changed) {
        session.directory = value;
        if (native && profile !== 'wsl') tab.page.dispatchEvent(new Event('local-directory-changed'));
        session.branch = undefined;
        layoutChanged();
        pane.querySelector('.pane-title').title = program ? program + '\n' + value : value;
        describe();
      }
      const now = performance.now();
      if (native && (changed || !branchRequest || now - lastBranchRefresh > 1000)) {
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
  // A command block keeps its launch folder, so running it again starts in the same place.
  // Shells report the folder at every prompt, which also marks the end of the command before it.
  const followDirectory = value => {
    promptShown();
    if (!program) updateDirectory(value);
  };
  const notify = message => raiseAttention(tab, pane, 'notify', message);
  // OSC 9: ConEmu commands start with a number (9;9 is the folder); anything else is an iTerm2-style
  // notification, as sent by coding agents such as Claude Code.
  term.parser.registerOscHandler(9, value => {
    if (value.startsWith('9;')) followDirectory(value.slice(2));
    else if (!/^\d+(;|$)/.test(value) && value.trim()) notify(value.slice(0, 240));
    return true;
  });
  // OSC 777 (urxvt, Ghostty): notify;title;body.
  term.parser.registerOscHandler(777, value => {
    const [kind, title = '', ...body] = value.split(';');
    if (kind === 'notify') notify([title, body.join(';')].filter(Boolean).join(': ').slice(0, 240) || 'Notification');
    return true;
  });
  // OSC 99 (kitty): metadata;payload. A notification may arrive in parts with d=0 until the last one.
  const kittyParts = new Map();
  term.parser.registerOscHandler(99, value => {
    const split = value.indexOf(';');
    if (split < 0) return true;
    const meta = Object.fromEntries(value.slice(0, split).split(':').map(part => part.split('=')));
    let payload = value.slice(split + 1);
    if (meta.e === '1') {
      try { payload = new TextDecoder().decode(Uint8Array.from(atob(payload), char => char.charCodeAt(0))); } catch { return true; }
    }
    if (meta.p && !['title', 'body'].includes(meta.p)) return true;
    const key = String(meta.i || '').slice(0, 64);
    const parts = kittyParts.get(key) || { title: '', body: '' };
    parts[meta.p || 'title'] = (parts[meta.p || 'title'] + payload).slice(0, 240);
    kittyParts.delete(key);
    if (meta.d === '0') {
      if (kittyParts.size < 8) kittyParts.set(key, parts);
    } else notify([parts.title, parts.body].filter(Boolean).join(': ') || 'Notification');
    return true;
  });
  term.onBell(() => raiseAttention(tab, pane, 'bell', 'Bell'));
  // A command typed at a prompt is timed until the next prompt. Only the shell's own prompt counts, so a
  // program that reads input, such as an editor or an agent, does not restart the clock.
  let atPrompt = false;
  let commandStarted;
  let commandText = '';
  // Where the prompt ends: the cursor at the first input after a prompt, which arrives before the shell
  // echoes it. Text right of the cursor at Enter (a right-side prompt, as zsh themes draw) is not the command.
  let promptEnd;
  // Tells when an app the command started is ready (terminal-ready.js).
  let prompted = false;
  session.ready = createReadyWatch(info => {
    if (signal.aborted || !settings.notifyReady) return;
    const name = info.name || (program ? options.name : commandText) || info.app;
    const took = formatDuration(info.elapsed);
    setRunLive(tab, pane, { label: name, took });
    raiseAttention(tab, pane, 'ready', name + ' started after ' + took + (info.address ? ' · ' + info.address : ''));
  });
  const watchReady = (text, still) => { if (settings.notifyReady) session.ready.start(text, still); };
  const cursorRow = () => {
    const buffer = term.buffer.active;
    // Up to the cursor and not trimmed, so the space after a prompt is kept.
    return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX) || '';
  };
  // `exit` comes from the shell's command mark (OSC 133;D) when it reports one.
  function promptShown(exit) {
    prompted = true;
    session.ready.stop();
    const elapsed = commandStarted === undefined ? 0 : performance.now() - commandStarted;
    // The run light ends green or red when the shell reported an exit code, and just goes out when it did not.
    // It goes first, so an in-app toast of a failure can stand in for the Windows notification below.
    if (commandStarted !== undefined) setRunState(tab, pane, exit === undefined ? undefined : exit ? 'fail' : 'ok', { exit });
    if (commandStarted !== undefined) raiseLongRun(tab, pane, commandText || 'Command', exit ? 'failed (exit ' + exit + ')' : 'finished', elapsed);
    commandStarted = undefined;
    promptEnd = undefined;
    atPrompt = true;
  }
  term.onData(value => {
    const enter = value.includes('\r');
    // A pasted command arrives with its Enter before the shell echoes it, so the text before Enter counts too.
    const typed = enter ? value.slice(0, value.indexOf('\r')).replace(/[\x00-\x1f\x7f]/g, '') : '';
    // The command as read from the prompt row, when a folder report marked the prompt.
    let guess;
    if (atPrompt) {
      const buffer = term.buffer.active;
      const row = buffer.baseY + buffer.cursorY;
      promptEnd ??= { row, column: buffer.cursorX };
      if (!enter) return;
      const bufferLine = buffer.getLine(row);
      const line = bufferLine?.translateToString(true) || '';
      // A command that wrapped onto another row falls back to removing a PowerShell or cmd style prompt.
      // Columns, not string offsets, so wide characters in the prompt do not shift the command.
      const entered = promptEnd.row === row
        ? bufferLine?.translateToString(true, promptEnd.column, Math.max(promptEnd.column, buffer.cursorX)) || ''
        : line.replace(/^(?:PS )?[^>]*>\s?/, '');
      guess = (entered + typed).trim();
    }
    if (!enter) return;
    // Without prompt reports, as over SSH, the prompt's return on the cursor's row is the end of the command.
    if (!prompted && session.shell && term.buffer.active.type === 'normal') {
      const read = readyPrompt(cursorRow() + typed);
      commandText = read ? read.command.slice(0, 80) : '';
      if (read) watchReady(read.command, () => !cursorRow().startsWith(read.prompt));
    }
    // With command marks, the shell's own prompt mark (B) says where the command starts; the guess is
    // used when the prompt has no B, as some prompt themes drop it.
    const marked = session.marks.active ? session.marks.enter(typed, guess) : undefined;
    const full = marked ?? guess;
    if (full === undefined) return;
    commandText = full.slice(0, 80);
    atPrompt = false;
    promptEnd = undefined;
    commandStarted = commandText ? performance.now() : undefined;
    if (commandStarted === undefined) return;
    setRunState(tab, pane, 'running', { label: commandText });
    watchReady(full);
  });
  term.parser.registerOscHandler(7, value => {
    try {
      const url = new URL(value);
      if (url.protocol === 'file:') {
        const directory = decodeURIComponent(url.pathname);
        promptShown();
        if (platform === 'win32' && /^\/[a-z]:\//i.test(directory) && (!url.hostname || url.hostname === 'localhost')) {
          followDirectory(directory.slice(1).replaceAll('/', '\\'));
        } else if (platform === 'win32' ? profile === 'wsl' : localHost(url.hostname)) {
          // A shell on another machine, such as ssh run inside this one, reports its own host name.
          followDirectory(directory);
        }
      }
    } catch {}
    return true;
  });
  // Copy on select copies once the mouse is released, after xterm settles word and line selections.
  host.addEventListener('mouseup', event => {
    if (event.button !== 0 || !settings.copyOnSelect) return;
    setTimeout(() => {
      if (!signal.aborted && term.hasSelection()) window.jov.writeClipboard(term.getSelection()).catch(report);
    });
  });
  // Right-click paste, as in Windows Terminal: with a selection it copies it instead. A program that reads
  // the mouse, such as vim or htop, keeps the right button unless Shift is held.
  host.addEventListener('contextmenu', event => {
    if (!settings.rightClickPaste || (term.modes.mouseTrackingMode !== 'none' && !event.shiftKey)) return;
    event.preventDefault();
    term.focus();
    if (term.hasSelection()) {
      window.jov.writeClipboard(term.getSelection()).catch(report);
      term.clearSelection();
    } else {
      window.jov.readClipboard().then(value => { if (!signal.aborted && value) pasteIntoSession(session, value, signal); }).catch(report);
    }
  });
  // The Edit menu's Paste (macOS) arrives as a paste event on xterm's textarea; text a shell would run is
  // checked first. Capture on the host runs before xterm's own handler.
  host.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (!text || !settings.pasteCheck || !pasteNeedsCheck(text, term.modes.bracketedPasteMode)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pasteIntoSession(session, text, signal);
  }, true);
  fit.fit();
  const restart = button('', start);
  restart.className = 'pane-restart';
  restart.hidden = true;
  pane.querySelector('.pane-actions').prepend(restart);
  // A shell can move between This PC and an SSH profile; a new terminal takes this pane's place.
  if (!program && !container) {
    session.changeConnection = anchor => showConnectionMenu(anchor || chip, remote, async choice => {
      if (['running', 'Starting'].includes(session.state) && !await window.jov.confirm('terminal-switch', remote?.name || profileNames[profile] || 'shell').catch(report)) return;
      if (signal.aborted) return;
      const config = terminalConfig(choice ? { profile: 'powershell', remote: choice } : { profile: $('profile').value });
      replaceWidget(tab, pane, widgetRecord('terminal', config, terminalContext(config)));
    });
    // On This PC it is a plain header tool; over SSH a chip names the host.
    const chip = remote ? connectionChip(remote, anchor => session.changeConnection(anchor))
      : toolButton('laptop', 'Connection: This PC', () => session.changeConnection());
    paneTools(pane).append(chip);
  }
  // The project's versions, once main has said what this terminal got.
  if (!away) paneTools(pane).append(session.loadoutChip = loadoutChip(session));
  // Share to Phone (phone.js): hidden until phone access is on in Settings.
  paneTools(pane).append(phoneShareTool(tab, pane, session, id));
  function offerStart(text = claude ? 'Resume' : command ? 'Run' : 'Restart') {
    restart.textContent = text;
    restart.dataset.tooltip = text + ' ' + (program ? options.name : remote?.name || container?.name || 'shell');
    restart.dataset.shortcut = 'block.run';
    restart.setAttribute('aria-label', restart.dataset.tooltip);
    restart.hidden = false;
  }
  let started;
  function start() {
    restart.hidden = true;
    session.state = 'Starting';
    describe();
    // The first message goes with the first start only; Resume continues the conversation.
    const claudeStart = claude && { ...claude, name: options.name, ...(prompt ? { prompt } : {}) };
    prompt = undefined;
    const project = projectForStart({ directory: session.directory, remote, container, profile, claude });
    session.projectId = project && projectAt(session.directory).id;
    session.loadout = undefined;
    paintLoadoutChip(session);
    if (command) watchReady(command);
    started = window.jov.start(id, { profile, command, claude: claudeStart, project, cols: term.cols, rows: term.rows, directory: session.directory, ssh: remote,
      container: container && { id: container.id, shell: container.shell, ...(container.context ? { context: container.context } : {}) } }).then(directory => {
      if (signal.aborted) return;
      updateDirectory(session.directory || directory || '');
      if (!away && profile !== 'wsl') tab.page.dispatchEvent(new Event('local-directory-changed'));
      if (session.state === 'Starting') session.state = 'running';
      if (command && session.state === 'running') setRunState(tab, pane, 'running', { label: options.name });
      describe();
    }).catch(error => {
      session.ready.stop();
      if (terminals.has(id)) {
        session.state = 'Failed';
        setRunState(tab, pane, program ? 'fail' : undefined);
        describe();
        term.writeln((program ? 'Could not run ' + options.name + '. ' : 'Could not start shell. ') + error.message);
        offerStart();
      }
    });
    if (tab === active && tab.current === pane) term.focus();
  }
  // Windows shells report Ctrl+C as an ordinary failure, so a recent one labels the command as stopped.
  let interrupted = -Infinity;
  if (program) term.onData(value => { if (value === '\x03') interrupted = performance.now(); });
  term.onData(value => started?.then(() => { if (!signal.aborted) return window.jov.input(id, value); }).catch(report));
  // In a group of blocks, typed input goes on to the others after this block's own shell has it.
  term.onData(value => forwardInput(session, value));
  // Rewrapping moves command marks; ConPTY then repaints the screen after a resize and can move them
  // again, so marks are put back right away and once more when the repaint is done.
  let realignTimer;
  term.onResize(({ cols, rows }) => {
    session.marks.realign();
    clearTimeout(realignTimer);
    realignTimer = setTimeout(() => { if (!signal.aborted) session.marks.realign(); }, 300);
    started?.then(() => { if (!signal.aborted) return window.jov.resize(id, cols, rows); }).catch(report);
    if (activeSession() === session) $('grid-status').textContent = cols + ' × ' + rows;
  });
  session.onExit = code => {
    session.ready.stop();
    const stopped = performance.now() - interrupted < 10000;
    session.state = !program ? 'Exited' : stopped ? 'Stopped' : code === 0 ? 'Finished' : 'Failed';
    commandStarted = undefined;
    setRunState(tab, pane, !program || stopped ? undefined : code === 0 ? 'ok' : 'fail', { exit: code });
    describe();
    const summary = !program ? 'Shell exited (' + code + ').' :
      options.name + (stopped ? ' stopped.' : code === 0 ? ' finished.' : ' ended with exit code ' + code + '.');
    term.writeln('\r\n' + summary);
    offerStart();
    if (!stopped && !signal.aborted) raiseAttention(tab, pane, 'exit', summary);
  };
  function initialize() {
    if (waiting) {
      session.state = 'Ready';
      offerStart();
      term.writeln(claude ? 'Claude Code · ' + options.name : command);
      term.writeln(claude ? 'Reopened with the workspace. Choose ' + withShortcut('Resume', 'block.run') + ' to continue the conversation.'
        : 'Reopened with the workspace. Choose ' + withShortcut('Run', 'block.run') + ' to start it.');
      if (session.directory) pane.querySelector('.pane-title').title = program + '\n' + session.directory;
      return describe();
    }
    if (!deferredRemotes.delete(record)) return start();
    session.state = 'Disconnected';
    offerStart('Connect');
    term.writeln(container ? 'Reopened from your last session. Choose Connect to open ' + container.shell + ' in ' + container.name + '.'
      : 'Reopened from your last session. Choose Connect to start SSH.');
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
      setRunState(tab, pane);
      terminals.delete(id);
      leaveBroadcast(tab, id);
      observer.disconnect();
      session.ready.stop();
      session.cards.dispose();
      session.marks.dispose();
      endHints(term);
      term.dispose();
      forgetPhoneTool(id);
      window.jov.close(id).catch(report);
    },
  };
}

// A finished command's mark: a short bar in the terminal's left padding beside its prompt, in the
// error colour when it failed. Its tooltip gives the exit code and duration; clicking opens its actions.
function decorateCommand(term, session, command, signal) {
  const decoration = term.registerDecoration({ marker: command.prompt, width: 1, layer: 'top' });
  decoration?.onRender(element => {
    if (element.firstChild) return;
    element.classList.add('command-mark');
    const failed = command.exit !== undefined && command.exit !== 0;
    element.toggleAttribute('data-failed', failed);
    const mark = document.createElement('button');
    mark.type = 'button';
    mark.tabIndex = -1;
    const facts = [command.exit === undefined ? 'Finished' : failed ? 'Failed · exit ' + command.exit : 'Succeeded', formatDuration(command.duration)];
    mark.dataset.tooltip = (command.text ? command.text.slice(0, 80) + '\n' : '') + facts.filter(Boolean).join(' · ');
    mark.setAttribute('aria-label', mark.dataset.tooltip);
    mark.onmousedown = event => event.preventDefault();
    mark.onclick = event => {
      if (signal.aborted) return;
      event.stopPropagation();
      const box = mark.getBoundingClientRect();
      commandMenu(session, command, box.right + 4, box.top);
    };
    element.append(mark);
  });
  return decoration;
}

// Put at Prompt types a command at the shell's prompt and leaves Enter to the user. Any program can print
// command marks, so a mark's text is never run from here, and text with a line break is refused.
function canPutAtPrompt(session, command) {
  return session.state === 'running' && session.marks.atPrompt && Boolean(promptText(command));
}

function putAtPrompt(session, command) {
  if (session.signal.aborted || !canPutAtPrompt(session, command)) return;
  session.term.focus();
  pasteIntoSession(session, promptText(command), session.signal);
}

function copyCommand(session, command) {
  return window.jov.writeClipboard([command.text || '', session.marks.output(command)].filter(Boolean).join('\n')).catch(report);
}

function commandMenu(session, command, x, y) {
  const copy = text => window.jov.writeClipboard(text).catch(report);
  const output = () => session.marks.output(command);
  const rows = [
    actionRow('copy', 'Copy Command', () => copy(command.text || '')),
    actionRow('copy', 'Copy Output', () => copy(output())),
    actionRow('copy', 'Copy Command and Output', () => copyCommand(session, command)),
    actionRow('select', 'Select Output', () => { session.marks.select(command); session.term.focus(); }),
    actionRow('terminal', 'Put at Prompt', () => putAtPrompt(session, command)),
  ];
  rows[0].disabled = !command.text;
  rows.at(-1).disabled = !canPutAtPrompt(session, command);
  showMenu($('widget-menu'), rows, x, y);
}

function clearTerminal() {
  (activeSession() || widgetTerminals.get(active.current?.dataset.id))?.term.clear();
}

// Ctrl+Up and Ctrl+Down (Cmd on macOS) scroll to the previous or next prompt of the focused terminal.
function jumpCommand(direction) {
  const session = activeSession();
  if (!session?.marks.active) return report(new Error('This shell does not mark its commands. Command marks work in PowerShell, Command Prompt, bash, zsh and fish.'), true);
  session.marks.jump(direction);
}

// A file path Ctrl+clicked in a terminal shows what to do with it at the pointer. Local paths go through the
// main process, which finds the real file and asks before opening anything outside the granted folders; over
// SSH an absolute path opens on the same host, and in a container shell in the same container.
async function openTerminalPath(tab, session, id, link, row, event) {
  const x = event?.clientX ?? 0;
  const y = event?.clientY ?? 0;
  const copy = text => window.jov.writeClipboard(text).catch(report);
  const fail = error => report(new Error(errorText(error)));
  try {
    if (session.container) return await openContainerPath(tab, session, link, x, y);
    if (session.remote) {
      if (!link.path.startsWith('/')) return report(new Error('Only absolute paths open from an SSH terminal.'), true);
      const name = link.path.split('/').filter(Boolean).at(-1) || link.path;
      return showMenu($('widget-menu'), [
        actionRow('file', 'Open in File Viewer', () => openInViewer(tab, { name, path: link.path }, { remote: session.remote }, { line: link.line, column: link.column })),
        actionRow('copy', 'Copy Path', () => copy(link.path)),
      ], x, y);
    }
    const request = { path: link.path, base: session.marks.directoryAt(row) || session.directory };
    const found = await window.jov.inspectTerminalPath(id, request);
    if (!found || !workspaceOf(tab) || session.signal.aborted) return;
    const open = () => window.jov.openTerminalPath(id, request).then(result => {
      if (!result || !workspaceOf(tab)) return;
      if (result.kind === 'folder') addWidget(tab, explorerRecord({ directory: result.path }));
      else openInViewer(tab, result.file, {}, { line: link.line, column: link.column });
    }).catch(fail);
    const action = name => window.jov.terminalPathAction(id, request, name);
    const rows = [];
    if (found.program) {
      const line = runPathCommand(found.path, session.profile);
      const run = actionRow('run', 'Run in This Terminal', () => runAtPrompt(session, line));
      run.disabled = !line || !canRunAtPrompt(session);
      rows.push(run);
    }
    if (found.kind === 'folder') {
      rows.push(actionRow('folder', 'Open in JovTerm', open));
      rows.push(actionRow('external', 'Open in ' + fileManagerName, () => action('reveal').catch(fail)));
    } else {
      rows.push(actionRow('file', 'Open in File Viewer', open));
      rows.push(actionRow('open', 'Open With…', () => action('open-with')
        .then(granted => granted && window.jov.fsOpenWith(granted.path)).catch(fail)));
      rows.push(actionRow('folder', 'Show in ' + fileManagerName, () => action('reveal').catch(fail)));
    }
    rows.push(actionRow('copy', 'Copy Path', () => copy(found.path)));
    showMenu($('widget-menu'), rows, x, y);
  } catch (error) { fail(error); }
}

// An absolute path in a container shell opens in that container, once a look inside it says what it is. Over SSH
// the look needs a Docker connection of its own, which ends with it.
async function openContainerPath(tab, session, link, x, y) {
  const { remote, container } = session;
  if (!link.path.startsWith('/')) return report(new Error('Only absolute paths open from a container shell, which does not report its folder.'), true);
  // By name, as Browse Files does, so both share a File Viewer.
  const { context } = container;
  const place = { remote, container: fileContainer({ id: container.name, name: container.name, context }, remote) || { id: container.id, name: container.name, context } };
  const look = new AbortController();
  let kind;
  try {
    const service = containerFileService(place, look.signal);
    if (!service.connected) await service.connect();
    kind = (await service.fsInspect(link.path)).kind;
  } finally { look.abort(); }
  if (!workspaceOf(tab) || session.signal.aborted) return;
  const name = link.path.split('/').filter(Boolean).at(-1) || link.path;
  const open = kind === 'folder'
    ? actionRow('folder', 'Open in JovTerm', () => addWidget(tab, explorerRecord({ directory: link.path, ...place }), undefined, undefined, { connect: true }))
    : actionRow('file', 'Open in File Viewer', () => openInViewer(tab, { name, path: link.path }, place, { line: link.line, column: link.column }));
  showMenu($('widget-menu'), [open, actionRow('copy', 'Copy Path', () => window.jov.writeClipboard(link.path).catch(report))], x, y);
}

// Run in This Terminal types a program's quoted path and Enter, only into a shell waiting at its prompt
// (or one that does not mark its prompt). The path is the real one the main process found, never the
// printed text.
function canRunAtPrompt(session) {
  return session.state === 'running' && session.shell && (!session.marks.active || session.marks.atPrompt);
}

function runAtPrompt(session, line) {
  if (!line || session.signal.aborted || !canRunAtPrompt(session)) return;
  session.term.focus();
  window.jov.input(session.id, line + '\r').catch(report);
}

// Opens a file as a tab of a File Viewer in this tab, at a line when `position` has one: the viewer that has it
// open already, else the one used last on the same computer or server. Without one it gets a new block.
// `place` names where the file is: { remote } and { container }, or neither for this computer.
function openInViewer(tab, file, place = {}, position = {}) {
  const same = place.remote || place.container ? (a, b) => a === b : sameFilePath;
  const viewers = [...tab.page.querySelectorAll('.pane')].filter(pane => {
    const record = workspaceWidgets.get(pane)?.record;
    return record?.type === 'preview' && filePlaceKey(record.config) === filePlaceKey(place);
  }).sort((a, b) => (fileViewerUse.get(b) || 0) - (fileViewerUse.get(a) || 0));
  const has = ({ record: { config } }) => (config.files || [config]).some(entry => entry.path && same(entry.path, file.path));
  const target = viewers.find(pane => has(workspaceWidgets.get(pane))) || viewers[0];
  if (target) {
    focusPane(tab, target);
    if (workspaceWidgets.get(target).openFile(file, position)) return;
  }
  showPreview(tab, { ...file, ...position }, place);
}

function copyLastOutput() {
  const session = activeSession();
  const command = session?.marks.last();
  if (!command) return report(new Error(session?.marks.active ? 'No finished command yet.' : 'This shell does not mark its commands.'), true);
  window.jov.writeClipboard(session.marks.output(command)).then(() => report(new Error('Copied the output of ' + (command.text || 'the last command').slice(0, 60) + '.'), true)).catch(report);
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
  const launchpad = first?.type === 'launchpad';
  const tab = {
    page, remote, symbol: launchpad ? 'plus' : first?.type === 'claude' ? 'claude' : options.widget ? options.widget.config.icon : remote ? 'remote' : profile, renamed: restored?.renamed ?? Boolean(title),
    title: title || (launchpad ? 'New tab' : remote?.name || profileNames[profile] || 'Terminal'),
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
  tab.close.dataset.tooltip = 'Close ' + tab.title + ' tab (middle-click)';
  bindTab(tab, group);
  group.append(tab.label, tab.close);
  $('tabs').append(group);
  $('workspace').append(page);
  tabs.push(tab);
  if (restored?.background) setTabBackground(tab, restored.background);
  tab.media = backgroundMediaId(restored?.media);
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
    // A command the user just chose starts at once; one from a layout waits (commands.js).
    if (options.widget) addWidget(tab, options.widget, undefined, undefined, { run: true });
    else addTerminal(tab, undefined, { ...options, directory });
  }
  return tab;
}

// Opens the This PC / SSH menu of the focused shell, under its connection chip.
function changeTerminalConnection() {
  const session = terminals.get(active.current?.dataset.id);
  if (!session?.changeConnection) report('Focus a terminal first.');
  else session.changeConnection();
}

// Runs a waiting or finished command, restarts an exited shell, or connects a waiting SSH block.
function runBlock() {
  const control = active.current?.querySelector('.pane-restart');
  if (!control) report('Focus a terminal or command block first.');
  else if (control.hidden) report('This block is already running.');
  else control.click();
}

function find(next, incremental = false) {
  const session = activeSession();
  if (searchSession !== session) searchSession?.search?.clearDecorations();
  searchSession = session;
  const query = $('query').value;
  $('find-result').removeAttribute('data-none');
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
  $('find-result').toggleAttribute('data-none', !found);
}

function showFind() {
  // A Browser block finds in its page, in its own find row.
  if (workspaceWidgets.get(active.current)?.record.type === 'browser') {
    active.current.dispatchEvent(new CustomEvent('browser-command', { detail: 'find' }));
    return;
  }
  borrow($('find-bar'));
  $('find-bar').hidden = false;
  $('query').focus();
  $('query').select();
  find(true, true);
}

function hideFind(focus = true) {
  $('find-bar').hidden = true;
  searchSession?.search?.clearDecorations();
  searchSession = undefined;
  if (focus) focusPane(active, active.current);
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

function fillList(select, values, placeholder, detail) {
  if (select instanceof LibraryList) return select.fill(values, detail);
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
  select.value = '';
  select.fill(values);
  select.dispatchEvent(new Event('change'));
}

// The first problem with a profile as [field, message], or undefined. The dialog and the SSH Hosts block
// share it; `port` is a number, null for OpenSSH's default, or NaN when the field holds no number.
function sshProfileProblem({ name, host, user, port }) {
  const validHost = /^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(host) || /^[a-f0-9:%._-]+$/i.test(host) && host.includes(':');
  if (!name) return ['name', 'Enter a name.'];
  if (name.length > 48) return ['name', 'Use at most 48 characters.'];
  if (!validHost) return ['host', 'Enter a host name, IP address or SSH config alias.'];
  if (user && !/^[a-z0-9_.\\-]{1,128}$/i.test(user)) return ['user', 'Use letters, digits, dot, dash, underscore or backslash.'];
  if (port !== null && !(Number.isInteger(port) && port >= 1 && port <= 65535)) return ['port', 'Enter a port from 1 to 65535.'];
}

// Every change to the profiles goes through these, so the dialog, the SSH Hosts blocks and the
// connection menus read the same list.
function saveSshProfile(entry) {
  saveNamed(sshProfiles, 'sshProfiles', entry);
  document.dispatchEvent(new Event('ssh-profiles-changed'));
}

async function deleteSshProfile(id) {
  const entry = sshProfiles.find(item => item.id === id);
  if (!entry || !await window.jov.confirm('delete-ssh', entry.name).catch(report)) return false;
  const index = sshProfiles.indexOf(entry);
  if (index === -1) return false;
  sshProfiles.splice(index, 1);
  localStorage.setItem('sshProfiles', JSON.stringify(sshProfiles));
  document.dispatchEvent(new Event('ssh-profiles-changed'));
  return true;
}

// Each field reports its own problem, like the other library dialogs.
function readSsh() {
  const entry = {
    name: $('ssh-name').value.trim(), host: $('ssh-host').value.trim(), user: $('ssh-user').value.trim(),
    port: $('ssh-port').value ? Number($('ssh-port').value) : $('ssh-port').validity.badInput ? NaN : null,
  };
  for (const control of $('ssh-form').elements) control.setCustomValidity?.('');
  $('ssh-status').textContent = '';
  const problem = sshProfileProblem(entry);
  if (problem) return invalidField($('ssh-' + problem[0]), problem[1]), null;
  return { id: $('ssh-list').value || crypto.randomUUID(), ...entry };
}

$('find').onclick = showFind;
// Find is the shared search field, with the result at its end.
const findField = uiSearch({ name: 'query', label: 'Find in active terminal', placeholder: 'Find in active terminal…' });
findField.input.id = 'query';
findField.input.maxLength = 256;
const findResult = uiElement('span');
findResult.id = 'find-result';
findResult.setAttribute('role', 'status');
findField.lastElementChild.before(findResult);
$('find-bar').prepend(findField);
$('query').oninput = () => find(true, true);
$('find-prev').onclick = () => find(false);
$('find-close').onclick = hideFind;
$('find-bar').onsubmit = event => { event.preventDefault(); find(true); };
const workspaceDetail = entry => {
  const count = Array.isArray(entry.layout) ? entry.layout.length : 0;
  return count + (count === 1 ? ' tab' : ' tabs');
};
function openWorkspaces() {
  fillList($('workspace-list'), workspaces, '', workspaceDetail);
  $('workspace-list').value = '';
  $('workspace-list').onchange();
  $('workspace-icon').value = space.icon;
  $('workspace-color').value = space.color;
  $('workspace-dialog').showModal();
}
$('workspace-list').onchange = () => {
  const entry = workspaces.find(item => item.id === $('workspace-list').value);
  $('workspace-name').value = entry?.name || space.name;
  $('workspace-name').setCustomValidity('');
  $('workspace-status').textContent = '';
  $('workspace-open').disabled = $('workspace-delete').disabled = !entry;
};
$('workspace-new').onclick = () => {
  $('workspace-list').value = '';
  $('workspace-list').onchange();
  $('workspace-name').focus();
};
$('workspace-form').onsubmit = event => {
  event.preventDefault();
  const name = $('workspace-name').value.trim();
  $('workspace-status').textContent = '';
  if (!name) return invalidField($('workspace-name'), 'Enter a name.');
  const existing = workspaces.find(item => item.name === name)?.id;
  const id = existing || (workspaces.some(item => item.id === space.id) ? crypto.randomUUID() : space.id);
  const captured = captureTabs(tabs, active);
  if (!captured.layout.length) return invalidField($('workspace-name'), 'Open a block before saving a workspace.');
  const look = { name, icon: $('workspace-icon').value, color: $('workspace-color').value };
  const snapshot = { id, ...look, project: space.project, ...captured };
  try {
    normalizeWorkspace(snapshot);
    saveNamed(workspaces, 'workspaces', snapshot);
  } catch (error) { return invalidField($('workspace-name'), 'Could not save. ' + error.message); }
  fillList($('workspace-list'), workspaces, '', workspaceDetail);
  $('workspace-list').value = id;
  $('workspace-open').disabled = $('workspace-delete').disabled = false;
  $('workspace-status').textContent = 'Saved.';
  if (!spaces.some(item => item !== space && item.id === id)) space.id = id;
  Object.assign(space, look);
  refreshSpaceSwitch();
  layoutChanged();
};
function openWorkspace(entry) {
  if (!entry) return;
  $('workspace-dialog').close();
  try { appendLayout(entry); } catch (error) { report(error); }
}
$('workspace-open').onclick = () => openWorkspace(workspaces.find(item => item.id === $('workspace-list').value));
$('workspace-delete').onclick = async () => {
  const entry = workspaces.find(item => item.id === $('workspace-list').value);
  if (!entry || !await window.jov.confirm('delete-workspace', entry.name).catch(report) || !workspaces.includes(entry)) return;
  $('workspace-list').value = entry.id;
  deleteNamed(workspaces, 'workspaces', $('workspace-list'));
};
const sshDetail = entry => (entry.user ? entry.user + '@' : '') + entry.host + (entry.port ? ':' + entry.port : '');
function openSsh() {
  fillList($('ssh-list'), sshProfiles, '', sshDetail);
  $('ssh-list').onchange();
  $('ssh-dialog').showModal();
}
$('ssh-list').onchange = () => {
  const ssh = sshProfiles.find(item => item.id === $('ssh-list').value);
  for (const key of ['name', 'host', 'user', 'port']) {
    $('ssh-' + key).value = ssh?.[key] ?? '';
    $('ssh-' + key).setCustomValidity('');
  }
  $('ssh-status').textContent = '';
  $('ssh-delete').disabled = !ssh;
};
$('ssh-new').onclick = () => {
  $('ssh-list').value = '';
  $('ssh-list').onchange();
  $('ssh-name').focus();
};
$('ssh-form').onsubmit = event => {
  event.preventDefault();
  const profile = readSsh();
  if (!profile) return;
  try { saveSshProfile(profile); }
  catch (error) { return invalidField($('ssh-name'), 'Could not save. ' + error.message); }
  $('ssh-list').value = profile.id;
  $('ssh-delete').disabled = false;
  $('ssh-status').textContent = 'Saved.';
};
// A change made in an SSH Hosts block while the dialog is open shows here too.
document.addEventListener('ssh-profiles-changed', () => {
  if (!$('ssh-dialog').open) return;
  const selected = $('ssh-list').value;
  fillList($('ssh-list'), sshProfiles, '', sshDetail);
  $('ssh-list').value = sshProfiles.some(item => item.id === selected) ? selected : '';
  if ($('ssh-list').value !== selected) $('ssh-list').onchange();
});
$('ssh-hosts').onclick = () => {
  $('ssh-dialog').close();
  sshHostsCommand();
};
$('ssh-connect').onclick = () => {
  const remote = readSsh();
  if (!remote) return;
  $('ssh-dialog').close();
  addTab({ remote, profile: defaultShellProfile });
};
$('ssh-delete').onclick = async () => {
  await deleteSshProfile($('ssh-list').value);
};
for (const control of document.querySelectorAll('[data-dismiss]')) {
  control.onclick = () => $(control.dataset.dismiss).close();
}

window.jov.onData((id, data) => {
  const session = terminals.get(id);
  session?.ready.feed(data);
  session?.term.write(data);
});
window.jov.onExit((id, code) => terminals.get(id)?.onExit(code));
fillProfileSelect($('profile'));
$('font-family').replaceChildren(...platformFonts.map(name => new Option(name, name)));
$('terminal-colors').replaceChildren(new Option('Match theme', ''), ...Object.entries(terminalSchemes).map(([id, { name }]) => new Option(name, id)));
for (const [id, key] of Object.entries({
  profile: 'profile', 'new-tab': 'newTab', theme: 'theme', accent: 'accent', effects: 'effects', 'font-family': 'fontFamily', cursor: 'cursor', 'app-icon': 'appIcon', 'terminal-colors': 'terminalColors',
})) {
  const control = $(id);
  control.value = settings[key];
  if (!control.value && key !== 'accent' && key !== 'terminalColors') control.value = settings[key] = defaults[key];
  control.onchange = () => { settings[key] = control.value; applySettings(); };
}
for (const [id, key] of Object.entries({
  'show-rail': 'showRail', 'widget-labels': 'widgetLabels', 'show-status': 'showStatus', 'show-cwd': 'showCwd', 'show-grid': 'showGrid',
})) {
  $(id).onchange = () => updateChromeSetting(key, $(id).checked);
}
for (const [id, key] of [['notify-desktop', 'notifyDesktop'], ['notify-bell', 'notifyBell'], ['notify-ready', 'notifyReady']]) {
  $(id).checked = settings[key];
  $(id).onchange = () => { settings[key] = $(id).checked; saveSettings(); };
}
$('long-command').value = settings.longCommand;
$('long-command').onchange = () => { settings.longCommand = Number($('long-command').value); saveSettings(); };
$('right-click-paste').checked = settings.rightClickPaste;
$('right-click-paste').onchange = () => {
  settings.rightClickPaste = $('right-click-paste').checked;
  saveSettings();
};
$('paste-check').checked = settings.pasteCheck;
$('paste-check').onchange = () => {
  settings.pasteCheck = $('paste-check').checked;
  saveSettings();
};
for (const [id, key] of [['editor-intelligence', 'editorIntelligence'], ['editor-minimap', 'editorMinimap']]) {
  $(id).checked = settings[key];
  $(id).onchange = () => { settings[key] = $(id).checked; refreshFileEditors(); saveSettings(); };
}
$('copy-on-select').checked = settings.copyOnSelect;
$('copy-on-select').onchange = () => {
  settings.copyOnSelect = $('copy-on-select').checked;
  saveSettings();
};
$('browser-block').checked = settings.browserBlock;
$('browser-block').onchange = () => setBrowserBlocks($('browser-block').checked);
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
$('scrollback').value = settings.scrollback;
$('scrollback').onchange = () => {
  if (!$('scrollback').value || !$('scrollback').validity.valid) $('scrollback').value = settings.scrollback;
  settings.scrollback = Number($('scrollback').value);
  applySettings();
};
$('unicode11').checked = settings.unicode11;
$('unicode11').onchange = () => {
  settings.unicode11 = $('unicode11').checked;
  applySettings();
};
$('font').value = settings.font;
$('font').onchange = () => {
  if (!$('font').value || !$('font').validity.valid) $('font').value = settings.font;
  settings.font = Number($('font').value);
  applySettings();
};
$('settings').onclick = () => $('preferences').showModal();
// The color preview and icon picture are drawn only while Settings is open.
$('preferences').addEventListener('toggle', () => {
  if (!$('preferences').open) return;
  renderTerminalColorsPreview();
  renderAppIconPreview(...appIconShown);
});

// Updates: the main process reports its state; the About page and a small notice show it.
let updateDismissed = false;
function updateText(status) {
  return {
    unavailable: status.message, idle: 'Not checked yet.', checking: 'Checking…', current: 'JovTerm is up to date.',
    downloading: 'Downloading ' + status.next + (status.percent ? ' · ' + status.percent + '%' : '') + '…',
    ready: 'Version ' + status.next + ' is ready. It installs when you restart or quit.', error: 'Could not check. ' + status.message,
  }[status.state] || '';
}

function showUpdate(status) {
  if (!status) return;
  $('app-version').textContent = 'Version ' + status.version;
  $('update-state').textContent = updateText(status);
  $('update-check').disabled = ['unavailable', 'checking', 'downloading'].includes(status.state);
  $('update-install').hidden = status.state !== 'ready';
  const notice = $('update-notice');
  notice.querySelector('span').textContent = 'JovTerm ' + status.next + ' is ready to install.';
  notice.hidden = status.state !== 'ready' || updateDismissed;
}

function initUpdates() {
  const install = () => window.jov.installUpdate().catch(report);
  $('auto-update').checked = settings.autoUpdate;
  $('auto-update').onchange = () => {
    settings.autoUpdate = $('auto-update').checked;
    saveSettings();
    window.jov.configureUpdates(settings.autoUpdate).catch(report);
  };
  $('update-check').onclick = () => window.jov.checkForUpdates().then(showUpdate).catch(report);
  $('update-install').onclick = install;
  $('update-notice').querySelector('.primary').onclick = install;
  $('update-notice').querySelector('[data-icon]').onclick = () => { updateDismissed = true; $('update-notice').hidden = true; };
  $('open-repo').onclick = () => window.jov.openLink('https://github.com/jovev961/jovterm').catch(report);
  window.jov.onUpdateStatus(showUpdate);
  window.jov.updateStatus().then(showUpdate).catch(() => {});
  window.jov.configureUpdates(settings.autoUpdate).catch(() => {});
}

function showBackgroundSettings() {
  $('background-name').textContent = settings.backgroundMedia
    ? settings.backgroundName || 'Custom' : 'None. Tabs can also choose their own from the tab menu.';
  $('background-clear').disabled = !settings.backgroundMedia;
  $('background-fit').value = settings.backgroundFit;
  $('background-opacity').value = settings.backgroundOpacity;
  $('background-dim').value = settings.backgroundDim;
  $('background-opacity-value').value = settings.backgroundOpacity + '%';
  $('background-dim-value').value = settings.backgroundDim + '%';
  $('background-blur').checked = settings.backgroundBlur;
  const named = settings.backgroundMedia;
  if (named) {
    mediaSize(named).then(size => {
      const quality = mediaQuality(named, size);
      if (quality && settings.backgroundMedia === named) $('background-name').textContent = (settings.backgroundName || 'Custom') + ' · ' + quality;
    });
  }
  $('background-rotate').value = String(settings.mediaRotation[backdropMedia] || 0);
  $('background-rotate').disabled = !backdropMedia;
}

function setBackground(values) {
  Object.assign(settings, values);
  saveSettings();
  showBackgroundSettings();
  updateBackdrop();
}

function initBackgroundSettings() {
  showBackgroundSettings();
  $('background-choose').onclick = async () => {
    try {
      const chosen = await window.jov.chooseBackground();
      if (!chosen) return;
      rememberBackground(chosen);
      setBackground({ backgroundMedia: chosen.id, backgroundName: chosen.name });
    } catch (error) { report(error); }
  };
  $('background-clear').onclick = () => setBackground({ backgroundMedia: '', backgroundName: '' });
  $('background-link').onclick = () => openBackgroundLink();
  $('background-library').onclick = () => openBackgroundLibrary();
  initBackgroundLibrary();
  initBackgroundLink();
  $('background-fit').onchange = () => setBackground({ backgroundFit: $('background-fit').value });
  $('background-rotate').onchange = () => rotateBackdrop(Number($('background-rotate').value));
  // Sliders preview while dragging and save once they are released.
  for (const [id, key] of [['background-opacity', 'backgroundOpacity'], ['background-dim', 'backgroundDim']]) {
    $(id).oninput = () => {
      settings[key] = Number($(id).value);
      $(id + '-value').value = settings[key] + '%';
      updateBackdrop();
    };
    $(id).onchange = () => setBackground({ [key]: Number($(id).value) });
  }
  $('background-blur').onchange = () => setBackground({ backgroundBlur: $('background-blur').checked });
}

// Copies that the library, a setting, a saved workspace, or an open tab do not use are removed once per launch.
function pruneBackgrounds() {
  const keep = new Set([settings.backgroundMedia]);
  const collect = layout => { for (const tab of Array.isArray(layout) ? layout : []) keep.add(tab?.media); };
  for (const entry of workspaces) collect(entry?.layout);
  for (const item of spaces) {
    for (const tab of item.tabs) keep.add(tab.media);
    collect(item.pending?.layout);
  }
  for (const tab of tabs) keep.add(tab.media);
  try { for (const item of JSON.parse(localStorage.getItem('session'))?.spaces || []) collect(item?.layout); } catch {}
  try { collect(JSON.parse(localStorage.getItem('sessionBackup'))?.layout); } catch {}
  // Backgrounds in use from before the library joined it, so none is lost from view.
  for (const id of keep) {
    if (backgroundMediaId(id, false)) rememberBackground({ id, name: id === settings.backgroundMedia ? settings.backgroundName : '' }, false);
  }
  saveBackgroundLibrary();
  for (const entry of backgroundLibrary) keep.add(entry.id);
  for (const id of Object.keys(settings.mediaRotation)) if (!keep.has(id)) delete settings.mediaRotation[id];
  saveSettings();
  window.jov.pruneBackgrounds([...keep].filter(id => backgroundMediaId(id, false)).slice(0, 1024)).catch(() => {});
}
$('rename-form').onsubmit = event => {
  event.preventDefault();
  const name = $('tab-name').value.trim();
  if (!name || !workspaceOf(renameTarget)) return;
  setTabTitle(renameTarget, name);
  renameTarget.renamed = true;
  $('rename-dialog').close();
  layoutChanged();
};
function setTabTitle(tab, title) {
  tab.title = tab.titleNode.textContent = title;
  tab.label.title = 'Switch to ' + title;
  tab.label.setAttribute('aria-label', tab.label.title);
  tab.close.setAttribute('aria-label', 'Close ' + title + ' tab');
  tab.close.dataset.tooltip = 'Close ' + title + ' tab (middle-click)';
  if (!tab.window) return;
  tab.label.setAttribute('aria-label', 'Show ' + title + ' in its own window');
  tab.window.document.title = title;
  tab.window.document.querySelector('.tab-window-bar strong').textContent = title;
}
$('add').onclick = () => newTab();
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
    if (file && workspaceOf(tab)) showPreview(tab, file);
  } catch (error) { report(error); }
}
// Opens a file in a File Viewer block of its own.
function showPreview(tab, file, { remote, container } = {}) {
  const config = widgetRegistry.get('preview').validate({ name: file.name, path: file.path, wrap: false, remote, container });
  if (Boolean(remote) !== Boolean(config.remote) || Boolean(container) !== Boolean(config.container)) return;
  addWidget(tab, widgetRecord('preview', config, fileContext(config)), undefined, undefined,
    remote || container ? { connect: true, line: file.line, column: file.column } : file);
}

// What a shortcut does when it is not simply its palette action. Returning false leaves the key to the page or
// to the program in the terminal. `terminal` is the current block's xterm, if it has one.
const shortcutRuns = {
  'tab.next': () => stepTab(1),
  'tab.previous': () => stepTab(-1),
  'palette.open': () => openPalette(),
  'block.focus-left': () => movePane('ArrowLeft'),
  'block.focus-right': () => movePane('ArrowRight'),
  'block.focus-up': () => movePane('ArrowUp'),
  'block.focus-down': () => movePane('ArrowDown'),
  ...Object.fromEntries(Array.from({ length: 9 }, (_, index) =>
    ['block.focus-' + (index + 1), () => focusPane(active, active.page.querySelectorAll('.pane')[index])])),
  'terminal.broadcast': () => toggleBroadcast(),
  'terminal.previous-command': terminal => stepCommand(terminal, -1),
  'terminal.next-command': terminal => stepCommand(terminal, 1),
  'terminal.copy': terminal => {
    if (!terminal?.hasSelection()) return false;
    window.jov.writeClipboard(terminal.getSelection()).catch(report);
  },
  'terminal.paste': terminal => {
    window.jov.readClipboard().then(value => {
      if (!terminal.element?.contains(focusedElement())) return;
      // Shells ask before running pasted lines; other terminals (Serial) paste as before.
      const session = [...terminals.values()].find(item => item.term === terminal);
      if (session) pasteIntoSession(session, value, session.signal);
      else terminal.paste(value);
    }).catch(report);
  },
};
for (const [, , , run, , id] of commands) if (id && !Object.hasOwn(shortcutRuns, id)) shortcutRuns[id] = () => { run(); };

// Steps through the main window's tabs; those in their own window are already in sight.
function stepTab(direction) {
  const shown = tabs.filter(tab => !tab.window);
  if (shown.length) activate(shown[(shown.indexOf(mainTab) + direction + shown.length) % shown.length]);
}
// Full-screen programs (the alternate buffer) and shells without command marks keep the keys.
function stepCommand(terminal, direction) {
  if (terminal.buffer.active !== terminal.buffer.normal || !activeSession()?.marks.active) return false;
  activeSession().marks.jump(direction);
}

function appKeydown(event) {
  if (event.view.document.querySelector('dialog[open]')) return;
  const hint = hintKey(event);
  if (hint === 'taken') return;
  if (event.code === 'Escape' && !$('find-bar').hidden && $('find-bar').contains(event.target)) {
    event.preventDefault();
    hideFind();
    return;
  }
  const id = shortcutFor(event);
  if (!id) {
    // Leaving or entering full screen works while the Browser block is current, wherever the focus is. Other
    // block shortcuts belong to the block's own listeners.
    if (workspaceWidgets.get(active.current)?.record.type === 'browser' && blockShortcut(event, 'browser') === 'browser.fullscreen') {
      browserCommand('fullscreen');
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const terminal = (activeSession() || widgetTerminals.get(active.current?.dataset.id))?.term;
  const inTerminal = hint === 'closed' || Boolean(terminal?.element?.contains(event.target));
  const { scope } = shortcutById.get(id);
  if (scope === 'terminal' && !inTerminal) return;
  // Copy, paste, undo and word movement keep working in text fields when an app shortcut uses their keys.
  if (!inTerminal && editingChord(eventChord(event, platform)) && event.target.closest?.('input, textarea, [contenteditable], .monaco-editor')) return;
  if (shortcutRuns[id](terminal) === false) return;
  event.preventDefault();
  event.stopPropagation();
}
window.addEventListener('keydown', appKeydown, true);

registerBuiltInWidgets();
watchTabPills();
watchDock();
bindOverview();
document.addEventListener('visibilitychange', () => {
  if (mainTab) syncWidgets(mainTab);
});
applySettings();
initCommands();
initDetached();
initProjects();
initLoadout();
initClaude();
initBookmarks();
initChrome();
initAttention();
initPaste();
initBroadcast();
initShortcuts();
initPhone();
initDockly();
initPermissions();
initBackgroundSettings();
initUpdates();
restoreSession();
updateBackdrop();
pruneBackgrounds();
window.addEventListener('pagehide', saveSession);
