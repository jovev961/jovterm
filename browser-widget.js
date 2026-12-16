'use strict';

// Browser block: a web page in its own web contents, owned by src/main/browser.js and laid over the
// block's surface. The block is off until the Browser block setting is turned on. A restored block opens its
// saved address the first time it is shown, never in a hidden tab or workspace. The page stays loaded while
// the block is hidden. The native page paints above the window's own content, so while an app menu,
// dialog, tooltip or drag covers it, the block shows a picture of the page instead.
const browserZooms = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
// Pages by view id, for main's events, and every live block, for the setting and covering checks.
const browserBlocks = new Map();
const browserAdapters = new Set();
let browserDragging = false;

function browserConfig(config) {
  const zoom = Number(config?.zoom);
  return {
    url: typeof config?.url === 'string' && config.url.length <= 8192 && /^https?:\/\/[^\s]+$/i.test(config.url) ? config.url : '',
    zoom: browserZooms.includes(zoom) ? zoom : 1,
  };
}

// What the address field turns into: http and https addresses as typed, a bare host gets https, or http for
// this PC and private addresses. Anything else (other schemes, spaces) is refused; there is no search engine.
function browserAddress(text) {
  const value = String(text ?? '').trim();
  if (!value || value.length > 8192 || /\s/.test(value)) return null;
  let candidate = value;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value) || /^[^/:]+:\d+(\/|$)/.test(value)) {
    const host = value.split(/[/:?#]/)[0].toLowerCase();
    const local = host === 'localhost' || /^(127|10)\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) || host.endsWith('.local');
    if (!local && !host.includes('.')) return null;
    candidate = (local ? 'http://' : 'https://') + value;
  }
  try {
    const url = new URL(candidate);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

function setBrowserBlocks(on) {
  settings.browserBlock = on === true;
  saveSettings();
  if ($('browser-block')) $('browser-block').checked = settings.browserBlock;
  window.jov.browserEnable(settings.browserBlock).catch(report);
  renderWidgetBar();
  for (const block of browserAdapters) block.gate();
}

// Open modal dialogs cover every page. Popovers (menus, tooltips) cover the pages they overlap. A drag
// covers every page, so the drop targets under it get the pointer. Settings panels take room above the
// page instead, and the page follows its smaller surface.
function browserCovered(rectangle) {
  // Open select pickers are drawn inside the window too, below their select.
  // A select hidden with its panel can still match :open, so only rendered ones count.
  if (browserDragging || document.querySelector('dialog:modal')) return true;
  if ([...document.querySelectorAll('select:open')].some(select => select.checkVisibility())) return true;
  for (const node of document.querySelectorAll(':popover-open')) {
    const box = node.getBoundingClientRect();
    if (box.width && box.height && box.left < rectangle.right && box.right > rectangle.left && box.top < rectangle.bottom && box.bottom > rectangle.top) return true;
  }
  return false;
}

function checkBrowserCovers() {
  for (const block of browserAdapters) block.cover();
}

function registerBrowserWidget() {
  registerWidget('browser', {
    label: 'Browser', short: 'browser', icon: 'globe', contexts: ['local'], settings: true,
    available: () => settings.browserBlock,
    heading: () => ['Browser', 'globe'],
    validate: browserConfig,
    create: initializeBrowser,
    launch: () => addWidget(active, widgetRecord('browser', browserConfig(), executionContext('local'))),
  });
  window.jov.browserEnable(settings.browserBlock).catch(report);
  window.jov.onBrowserState((id, state) => browserBlocks.get(id)?.state(state));
  window.jov.onBrowserFocus(id => browserBlocks.get(id)?.focused());
  window.jov.onBrowserKey((id, code, shift) => browserBlocks.get(id)?.key(code, shift));
  // Dialogs and popovers both fire toggle when they open or close.
  document.addEventListener('toggle', () => requestAnimationFrame(checkBrowserCovers), true);
  // Select pickers fire no toggle event; check after the interactions that open and close them.
  for (const type of ['pointerdown', 'keydown', 'change', 'focusout']) {
    document.addEventListener(type, event => {
      if (browserBlocks.size && (event.target instanceof HTMLSelectElement || document.querySelector('select:open'))) requestAnimationFrame(checkBrowserCovers);
    }, true);
  }
  document.addEventListener('dragstart', () => { browserDragging = true; checkBrowserCovers(); }, true);
  document.addEventListener('dragend', () => { browserDragging = false; checkBrowserCovers(); }, true);
  document.addEventListener('drop', () => { browserDragging = false; requestAnimationFrame(checkBrowserCovers); }, true);
  // Moves that keep a block's size, such as swapping two blocks, change only its position.
  const place = () => { for (const block of browserAdapters) block.place(); };
  document.addEventListener('layout-changed', () => requestAnimationFrame(place));
  window.addEventListener('resize', () => requestAnimationFrame(place));
}

function browserCommand(command) {
  let pane = active.current;
  if (workspaceWidgets.get(pane)?.record.type !== 'browser') {
    pane = [...active.page.querySelectorAll('.pane')].find(item => workspaceWidgets.get(item)?.record.type === 'browser');
  }
  if (!pane) {
    if (!settings.browserBlock) return openPalette('blocks');
    pane = addWidget(active, widgetRecord('browser', browserConfig(), executionContext('local')));
  } else focusPane(active, pane, false);
  pane.dispatchEvent(new CustomEvent('browser-command', { detail: command }));
}

function initializeBrowser({ pane, record, tab }) {
  const config = record.config;
  pane.classList.add('browser-block');
  const title = pane.querySelector('.pane-title > span');
  const host = uiElement('div', 'browser-widget');
  const panel = widgetPanel(pane, 'Browser settings');
  const status = widgetStatus();
  const state = widgetState();

  // Header: history, reload and the address beside the title.
  const backButton = toolButton('back', 'Back (Alt+Left)', () => command('back'));
  const forwardButton = toolButton('forward', 'Forward (Alt+Right)', () => command('forward'));
  const reloadButton = toolButton('refresh', 'Reload (F5)', () => (page.loading ? command('stop') : reload()));
  const address = uiElement('input', 'browser-address');
  address.type = 'text';
  address.name = 'browser-address';
  address.inputMode = 'url';
  address.spellcheck = false;
  address.autocomplete = 'off';
  address.placeholder = 'Enter address';
  address.setAttribute('aria-label', 'Address');
  address.value = config.url;
  address.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      go(address.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      address.value = page.url || config.url;
      focusPage();
    }
  });
  address.addEventListener('focus', () => address.select());
  const controls = uiElement('div', 'browser-controls');
  controls.append(backButton, forwardButton, reloadButton, address);
  pane.querySelector('.pane-title').after(controls);
  const externalButton = toolButton('external', 'Open in your browser', () => {
    const url = page.url || config.url;
    if (url) window.jov.openLink(url).catch(report);
  });
  const toolsButton = toolButton('source', 'Developer tools', () => command('devtools'));
  paneTools(pane).append(externalButton, toolsButton, panel.button);

  const zoomSelect = uiSelect('Zoom', browserZooms.map(zoom => [String(zoom), Math.round(zoom * 100) + '%']), String(config.zoom), value => {
    config.zoom = Number(value);
    if (viewId) window.jov.browserZoom(viewId, config.zoom).catch(report);
    layoutChanged();
  });
  const clearButton = button('Clear Browsing Data…', async () => {
    try {
      if (await window.jov.browserClearData()) status.set('Cookies, site data and cache for Browser blocks were cleared.', 'info');
    } catch (error) { report(error); }
  });
  panel.element.append(
    uiSetting('Zoom', zoomSelect),
    uiActions(clearButton),
    uiElement('p', 'browser-note', 'Pages run in a separate process with their own cookies and storage, shared by every Browser block. Downloads and pop-up windows are not supported.'),
  );

  const surface = uiElement('div', 'browser-surface');
  const snapshot = uiElement('img', 'browser-snapshot');
  snapshot.alt = '';
  snapshot.hidden = true;
  surface.append(snapshot);
  const body = uiElement('div', 'browser-body');
  body.append(surface, state.element);
  host.append(panel.element, body, status.element);
  pane.append(host);

  let viewId;
  let phase = 'closed';
  let shown = false;
  let viewShown = false;
  let covered = false;
  let coverRequest = 0;
  let problem = '';
  let notice = '';
  let disposed = false;
  let lastBounds = '';
  let page = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: '' };
  const observer = new ResizeObserver(() => place());

  const controller = {
    state(next) {
      page = { ...page, ...next };
      if (next.notice) notice = next.notice;
      if (page.url && page.url !== config.url) {
        config.url = page.url;
        layoutChanged();
      }
      if (document.activeElement !== address) address.value = page.url || config.url;
      describe();
    },
    focused() {
      if (tabs.includes(tab) && tab === active && tab.current !== pane) focusPane(tab, pane, false);
    },
    key(code, shift) {
      if (!tabs.includes(tab) || tab !== active) return;
      if (tab.current !== pane) focusPane(tab, pane, false);
      if (code === 'KeyL' && !shift) return address.focus();
      // The same modifier the user held: Ctrl for Ctrl+Tab, otherwise the app modifier (Cmd on macOS).
      const command = mac && code !== 'Tab';
      window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, ctrlKey: !command, metaKey: command, shiftKey: shift, bubbles: true, cancelable: true }));
    },
    gate() {
      if (!settings.browserBlock && viewId) closeView();
      if (settings.browserBlock && shown && phase === 'closed') open();
      else describe();
    },
    place,
    cover,
  };

  function command(name) {
    if (viewId && phase === 'open') window.jov.browserCommand(viewId, name).catch(report);
  }

  function reload() {
    if (phase !== 'open') return open();
    page.error = '';
    command('reload');
  }

  function focusPage() {
    if (viewId && viewShown) command('focus');
  }

  function go(text) {
    const url = browserAddress(text);
    if (!url) {
      status.set('Enter an http or https address, such as example.com.', 'error');
      return;
    }
    notice = '';
    config.url = url;
    address.value = url;
    page.error = '';
    layoutChanged();
    if (phase === 'open') window.jov.browserNavigate(viewId, url).then(focusPage).catch(report);
    else open();
  }

  async function open() {
    if (phase !== 'closed' || disposed || !settings.browserBlock) return describe();
    const id = crypto.randomUUID();
    viewId = id;
    phase = 'opening';
    problem = '';
    describe();
    const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    browserBlocks.set(id, controller);
    try {
      await window.jov.browserOpen(id, config.url, { zoom: config.zoom, background });
    } catch (error) {
      browserBlocks.delete(id);
      if (viewId !== id || disposed) return;
      viewId = undefined;
      phase = 'closed';
      problem = errorText(error);
      return describe();
    }
    if (viewId !== id || disposed) {
      browserBlocks.delete(id);
      window.jov.browserClose(id).catch(() => {});
      return;
    }
    phase = 'open';
    page = { url: '', title: '', loading: Boolean(config.url), canGoBack: false, canGoForward: false, error: '' };
    lastBounds = '';
    describe();
    if (config.url && tabs.includes(tab) && tab === active && tab.current === pane && !document.querySelector('dialog:modal')) focusPage();
    else if (!config.url && tab === active && tab.current === pane) address.focus();
  }

  function closeView() {
    if (!viewId) return;
    browserBlocks.delete(viewId);
    window.jov.browserClose(viewId).catch(() => {});
    viewId = undefined;
    phase = 'closed';
    viewShown = false;
    covered = false;
    snapshot.hidden = true;
    snapshot.removeAttribute('src');
  }

  // Sends the surface's place in the window when it changed. The view follows the block's size and position.
  function place() {
    if (!viewId || phase !== 'open' || !shown) return;
    const box = surface.getBoundingClientRect();
    const rectangle = { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
    const key = Object.values(rectangle).join();
    if (key !== lastBounds) {
      lastBounds = key;
      window.jov.browserBounds(viewId, rectangle).catch(report);
    }
    cover();
  }

  // The page is shown only while the block is visible, the page has no error and nothing covers it.
  function wanted() {
    return Boolean(viewId) && phase === 'open' && shown && state.element.hidden && !disposed;
  }

  function cover() {
    if (!wanted()) return apply();
    const next = browserCovered(surface.getBoundingClientRect());
    if (next === covered) return apply();
    covered = next;
    const request = ++coverRequest;
    if (!covered) {
      apply();
      snapshot.hidden = true;
      return;
    }
    // Take the picture first, so the page and its picture swap without a blank frame.
    const id = viewId;
    window.jov.browserSnapshot(id).then(image => {
      if (request !== coverRequest || id !== viewId) return;
      if (image) {
        snapshot.src = image;
        snapshot.hidden = false;
      }
      apply();
    }, () => { if (request === coverRequest) apply(); });
  }

  function apply() {
    const next = wanted() && !covered;
    if (!wanted()) {
      snapshot.hidden = true;
      covered = false;
    }
    if (next === viewShown || !viewId) return;
    viewShown = next;
    if (next) place();
    window.jov.browserShow(viewId, next).catch(report);
  }

  // One place decides what the header, the state and the status line show.
  function describe() {
    if (disposed) return;
    const on = settings.browserBlock;
    const ready = phase === 'open';
    backButton.disabled = !ready || !page.canGoBack;
    forwardButton.disabled = !ready || !page.canGoForward;
    reloadButton.disabled = !on || phase === 'opening' || (!ready && !config.url);
    const stop = ready && page.loading;
    reloadButton.replaceChildren(icon(stop ? 'close' : 'refresh'));
    reloadButton.setAttribute('aria-label', stop ? 'Stop' : 'Reload');
    reloadButton.dataset.tooltip = stop ? 'Stop loading' : 'Reload (F5)';
    address.disabled = !on;
    externalButton.disabled = !(page.url || config.url);
    toolsButton.disabled = !ready;
    const label = page.title || hostName(page.url || config.url) || 'Browser';
    title.textContent = label;
    pane.querySelector('.pane-title').setAttribute('aria-label', label + ' widget actions');

    if (!on) {
      status.set('', 'info');
      state.show({
        symbol: 'globe', title: 'Browser blocks are off',
        detail: 'Pages open in a separate web process with their own cookies and storage. Turn the block on to open ' + (hostName(config.url) || 'web pages') + ' here.',
        actions: [button('Turn On Browser Blocks', () => setBrowserBlocks(true))],
      });
    } else if (problem) {
      status.set('', 'info');
      state.show({ symbol: 'warning', tone: 'error', title: 'The page could not open', detail: problem, actions: [button('Try Again', () => open())] });
    } else if (ready && page.error) {
      status.set('', 'info');
      state.show({
        symbol: 'warning', tone: 'error', title: 'This page could not load', detail: page.error,
        actions: [button('Try Again', () => reload()), ...(config.url ? [button('Open in Your Browser', () => window.jov.openLink(config.url).catch(report))] : [])],
      });
    } else if (!config.url && phase !== 'opening') {
      status.set('', 'info');
      state.show({ symbol: 'globe', title: 'Enter an address', detail: 'Type a web address above, such as localhost:3000 or example.com.' });
    } else if (phase === 'opening') {
      status.set('Opening ' + hostName(config.url) + '…', 'info');
      state.hide();
    } else {
      state.hide();
      if (notice) status.set(notice, 'notice');
      else status.set(page.loading ? 'Loading ' + hostName(page.url || config.url) + '…' : '', 'info');
    }
    cover();
  }

  function hostName(url) {
    try { return url ? new URL(url).host : ''; } catch { return ''; }
  }

  pane.addEventListener('browser-command', event => {
    if (event.detail === 'address') address.focus();
    else if (event.detail === 'reload') reload();
  });
  // F5, Ctrl+R and Alt+arrows when the header has focus; the page handles its own in main.
  host.addEventListener('keydown', event => {
    if (event.key === 'F5' || (primaryKey(event) && !event.shiftKey && event.code === 'KeyR')) { event.preventDefault(); reload(); }
  });
  pane.querySelector('.pane-bar').addEventListener('keydown', event => {
    if (event.target === address) return;
    if (event.altKey && event.code === 'ArrowLeft') { event.preventDefault(); command('back'); }
    else if (event.altKey && event.code === 'ArrowRight') { event.preventDefault(); command('forward'); }
  });

  browserAdapters.add(controller);
  describe();

  return {
    resume() {
      if (disposed) return;
      shown = true;
      observer.observe(surface);
      if (phase === 'closed' && settings.browserBlock && !problem) open();
      else {
        lastBounds = '';
        place();
        describe();
      }
    },
    suspend() {
      shown = false;
      panel.close();
      observer.disconnect();
      apply();
    },
    focus() {
      if (!state.element.hidden) return state.focus();
      if (!config.url || phase !== 'open') return address.focus();
      focusPage();
    },
    settings: () => panel.show(),
    serialize: () => ({ url: config.url, zoom: config.zoom }),
    dispose() {
      if (disposed) return;
      disposed = true;
      browserAdapters.delete(controller);
      observer.disconnect();
      closeView();
    },
  };
}
