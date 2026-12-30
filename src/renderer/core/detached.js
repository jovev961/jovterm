'use strict';

// Tabs in windows of their own, for a second screen. The tab's page moves into an empty window that this page opened
// (src/main/tab-windows.js); its shells, listeners and state stay here, so nothing restarts. `tab.window` is that
// window, `mainTab` the tab the main window shows, and `active` the tab in use: the front window's.
let frontWindow = typeof window === 'undefined' ? undefined : window;
let mainTab;
let mainMinimized = false;
// These draw outside the page (a native view) or keep to its document (Monaco).
const mainWindowBlocks = { browser: 'Browser', preview: 'File Viewer' };

const windowOf = node => node.ownerDocument.defaultView || window;
// The focused element of the window in use; `document.activeElement` knows only the main window.
function focusedElement() {
  return (frontWindow || window).document.activeElement;
}
function nothingFocused() {
  const { activeElement, body } = (frontWindow || window).document;
  return activeElement === body;
}

function tabShown(tab) {
  return tab.window ? !tab.window.document.hidden : tab === mainTab && !document.hidden && !mainMinimized;
}

// An observer made by one window sees nothing in another, so each element is watched by its own window's observer.
const sizeObservers = new Set();
if (typeof ResizeObserver !== 'undefined') {
  const nativeObserver = ResizeObserver;
  globalThis.ResizeObserver = class {
    #targets = new Map();
    #callback;
    constructor(callback) { this.#callback = callback; }
    observe(target, options) {
      this.unobserve(target);
      const Observer = windowOf(target) === window ? nativeObserver : windowOf(target).ResizeObserver;
      const observer = new Observer(entries => this.#callback(entries, this));
      this.#targets.set(target, { observer, options });
      sizeObservers.add(this);
      observer.observe(target, options);
    }
    unobserve(target) {
      this.#targets.get(target)?.observer.disconnect();
      this.#targets.delete(target);
      if (!this.#targets.size) sizeObservers.delete(this);
    }
    disconnect() { for (const target of [...this.#targets.keys()]) this.unobserve(target); }
    moved(root) { for (const [target, { options }] of [...this.#targets]) if (root.contains(target)) this.observe(target, options); }
  };
}

// Menus, sheets, the find bar and messages exist once. They open in the window in use and go home afterwards; a
// comment keeps their place.
const borrowed = new Map();
function borrow(node, view = frontWindow) {
  if (view === window) return giveBack(node);
  if (node.ownerDocument === view.document) return;
  if (!borrowed.has(node)) {
    const place = document.createComment('');
    node.replaceWith(place);
    borrowed.set(node, place);
  }
  const page = node.id === 'find-bar' && view.document.querySelector('main');
  if (page) page.before(node);
  else view.document.body.append(node);
}
function borrowedById(id) {
  for (const node of borrowed.keys()) {
    const found = node.id === id ? node : node.querySelector('#' + CSS.escape(id));
    if (found) return found;
  }
  return null;
}
function giveBack(node) {
  const place = borrowed.get(node);
  if (!place) return;
  borrowed.delete(node);
  place.replaceWith(node);
}
if (typeof HTMLElement !== 'undefined') {
  for (const [prototype, name] of [[HTMLElement.prototype, 'showPopover'], [HTMLDialogElement.prototype, 'showModal']]) {
    const show = prototype[name];
    prototype[name] = function (...options) {
      // Only the page's own menus and sheets move; one inside a block or a sheet is where it belongs.
      if (this.parentElement === this.ownerDocument.body && !this.matches(':popover-open, [open]')) borrow(this);
      return show.apply(this, options);
    };
  }
}

// Makes a window the one in use: its tab becomes the active one, for shortcuts, the palette and the status bar.
function setFront(view, tab) {
  if (view === frontWindow && active === tab) return;
  if (view !== frontWindow) {
    for (const popup of frontWindow.document.querySelectorAll(':popover-open')) popup.hidePopover();
    frontWindow = view;
    if (!$('find-bar').hidden) hideFind(false);
    if (view === window) for (const node of [...borrowed.keys()]) if (!node.open) giveBack(node);
  }
  if (!tab) return;
  active = tab;
  statusMetadata();
  clearSeenAttention();
}

// A window that comes to the front with nothing focused gives its current block the keys.
function windowFocused(view, tab) {
  if (!tab) return;
  setFront(view, tab);
  if (nothingFocused() && !view.document.querySelector('dialog[open]')) focusPane(tab, tab.current);
}

function movedTab(tab) {
  for (const observer of [...sizeObservers]) observer.moved(tab.page);
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const session = terminals.get(pane.dataset.id) || widgetTerminals.get(pane.dataset.id);
    // xterm.js takes the element's new window over when it is opened again.
    if (session?.term?.element) {
      session.term.open(session.term.element.parentElement);
      session.term.refresh(0, session.term.rows - 1);
    }
  }
}

function mainOnlyBlock(tab) {
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const name = mainWindowBlocks[workspaceWidgets.get(pane)?.record.type];
    if (name) return name;
  }
  return undefined;
}

async function detachTab(tab = active, at) {
  if (tab.window) return tab.window.focus();
  if (tab.detaching) return;
  const blocked = mainOnlyBlock(tab);
  if (blocked) return report(blocked + ' blocks stay in the main window. Close it or move the other blocks to a new tab first.');
  const { width, height } = tab.page.getBoundingClientRect();
  const size = { width: Math.round(Math.max(480, width || 900)), height: Math.round(Math.max(320, (height || 600) + 40)) };
  // Under the pointer where the tab was dropped, else a little off the main window.
  const left = Math.round(at ? at.x - 80 : screenX + 60);
  const top = Math.round(at ? at.y - 20 : screenY + 60);
  const view = window.open('about:blank', 'jovterm-tab-' + crypto.randomUUID(), `popup,left=${left},top=${top},width=${size.width},height=${size.height}`);
  if (!view) return report('Up to 8 tabs can have their own window. Return one to the main window first.');
  tab.detaching = true;
  await dressWindow(view, tab);
  tab.detaching = false;
  if (view.closed) return;
  if (!workspaceOf(tab) || mainOnlyBlock(tab)) return view.close();
  if (tab.maximized) setMaximized(tab);
  tab.window = view;
  view.document.querySelector('main').append(tab.page);
  tab.page.hidden = false;
  markDetached(tab);
  movedTab(tab);
  if (mainTab === tab) {
    mainTab = undefined;
    const next = tabs.find(item => !item.window);
    if (next) activate(next, false);
    else newTab();
  }
  setFront(view, tab);
  view.focus();
  syncWidgets(tab, true);
  focusPane(tab, tab.current);
  layoutChanged();
}

// Styles, theme and the title bar of a new window. Waits for the styles, so shells are resized once.
async function dressWindow(view, tab) {
  const page = view.document;
  const root = document.documentElement;
  const mirror = () => {
    for (const { name } of [...page.documentElement.attributes]) if (!root.hasAttribute(name)) page.documentElement.removeAttribute(name);
    for (const { name, value } of root.attributes) if (name !== 'data-backdrop') page.documentElement.setAttribute(name, value);
  };
  mirror();
  view.themeWatch = new MutationObserver(mirror);
  view.themeWatch.observe(root, { attributes: true });
  page.title = tab.title;
  const loads = [...document.querySelectorAll('head > link[rel="stylesheet"]')].map(link => {
    const copy = document.createElement('link');
    copy.rel = 'stylesheet';
    copy.href = link.href;
    const loaded = new Promise(resolve => { copy.onload = copy.onerror = resolve; });
    page.head.append(copy);
    return loaded;
  });
  const bar = document.createElement('header');
  bar.className = 'titlebar tab-window-bar';
  const title = document.createElement('strong');
  title.textContent = tab.title;
  const space = document.createElement('div');
  space.className = 'drag-space';
  const back = button('Return to Main Window', () => attachTab(tab));
  back.className = 'quiet';
  back.prepend(icon('restore'));
  bar.append(icon(tab.symbol), title, space, back);
  const main = document.createElement('main');
  main.className = 'tab-window';
  main.tabIndex = -1;
  main.setAttribute('aria-label', 'Blocks of ' + tab.title);
  page.body.append(bar, main);
  page.documentElement.lang = 'en';
  const front = () => { if (tab.window === view) setFront(view, tab); };
  view.addEventListener('focus', () => { if (tab.window === view) windowFocused(view, tab); });
  view.addEventListener('pointerdown', front, true);
  view.addEventListener('keydown', appKeydown, true);
  page.addEventListener('visibilitychange', () => { if (tab.window === view) syncWidgets(tab); });
  bindTooltips(view);
  // The window's own close button brings the tab back; its shells are never closed with it.
  view.addEventListener('beforeunload', () => attachTab(tab, view));
  await Promise.race([Promise.all(loads), new Promise(resolve => setTimeout(resolve, 3000))]);
}

function markDetached(tab) {
  const group = tab.label.parentElement;
  group.toggleAttribute('data-detached', Boolean(tab.window));
  group.querySelector('.tab-away')?.remove();
  if (tab.window) {
    const mark = icon('detach');
    mark.classList.add('tab-away');
    tab.label.append(mark);
  }
  setTabTitle(tab, tab.title);
}

// `closing` is the window when it is going away by itself.
function attachTab(tab = active, closing) {
  const view = tab.window;
  if (!view || (closing && closing !== view)) return;
  releaseWindow(tab, view);
  tab.page.hidden = true;
  $('workspace').append(tab.page);
  markDetached(tab);
  movedTab(tab);
  if (!closing) view.close();
  if (tabs.includes(tab)) activate(tab);
  else if (mainTab) setFront(window, mainTab);
  if (!closing) window.focus();
}

function releaseWindow(tab, view) {
  if (tab.maximized) setMaximized(tab);
  tab.window = undefined;
  view.themeWatch?.disconnect();
  if (frontWindow === view) setFront(window, mainTab);
  // Anything of the main window still there, such as an open sheet, goes home with the tab.
  for (const node of [...borrowed.keys()]) if (node.ownerDocument === view.document) giveBack(node);
}

// The tab was dropped where nothing took it and outside the window. Wayland reports no position (0, 0).
function droppedOutside(event) {
  if (event.dataTransfer.dropEffect !== 'none' || (!event.screenX && !event.screenY)) return false;
  return event.screenX < screenX || event.screenX > screenX + outerWidth || event.screenY < screenY || event.screenY > screenY + outerHeight;
}

function initDetached() {
  const front = () => { if (mainTab) setFront(window, mainTab); };
  window.addEventListener('focus', () => windowFocused(window, mainTab));
  window.addEventListener('pointerdown', front, true);
  window.jov.onWindowMinimized(on => {
    mainMinimized = on;
    if (mainTab) syncWidgets(mainTab);
  });
}
