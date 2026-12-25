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
  window.jov.onBrowserKey((id, chord) => browserBlocks.get(id)?.key(chord));
  window.jov.onBrowserFound((id, result) => browserBlocks.get(id)?.found(result));
  window.jov.onBrowserDownload((id, download) => browserBlocks.get(id)?.download(download));
  // Dialogs and popovers both fire toggle when they open or close.
  document.addEventListener('toggle', () => requestAnimationFrame(checkBrowserCovers), true);
  // Select pickers fire no toggle event; check after the interactions that open and close them.
  for (const type of ['pointerdown', 'keydown', 'change', 'focusout']) {
    document.addEventListener(type, event => {
      if (browserBlocks.size && (event.target instanceof HTMLSelectElement || document.querySelector('select:open'))) requestAnimationFrame(checkBrowserCovers);
    }, true);
  }
  // Escape leaves the monitor also when the app has focus instead of the page, such as over an error. A dialog, a
  // menu, the find row and the address field take their own Escape first.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) for (const block of browserAdapters) block.leaveFull();
  });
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
  const backButton = keyed(toolButton('back', 'Back', () => command('back')), 'browser.back');
  const forwardButton = keyed(toolButton('forward', 'Forward', () => command('forward')), 'browser.forward');
  const reloadButton = toolButton('refresh', 'Reload', () => (page.loading ? command('stop') : reload()));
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
  const fullButton = keyed(toolButton('fullscreen', 'Full screen', () => toggleFull()), 'browser.fullscreen');
  paneTools(pane).append(externalButton, toolsButton, fullButton, panel.button);

  const zoomSelect = uiSelect('Zoom', browserZooms.map(zoom => [String(zoom), Math.round(zoom * 100) + '%']), String(config.zoom), value => {
    config.zoom = Number(value);
    if (viewId) window.jov.browserZoom(viewId, config.zoom).catch(report);
    layoutChanged();
  });
  const clearButton = Object.assign(button('Clear Browsing Data…', async () => {
    try {
      if (await window.jov.browserClearData()) status.set('Cookies, site data and cache for Browser blocks were cleared.', 'info');
    } catch (error) { report(error); }
  }), { className: 'danger' });
  panel.element.append(
    uiSetting('Zoom', zoomSelect),
    uiActions(clearButton),
    uiElement('p', 'browser-note', 'Pages run in a separate process with their own cookies and storage, shared by every Browser block. Downloads ask where to save and keep running after the block closes. Sign-in pop-ups open in a small window that closes with the block.'),
  );

  // Find in page: a row above the page, so the page's area shrinks to make room for it.
  const findRow = uiElement('div', 'browser-find');
  findRow.setAttribute('role', 'search');
  findRow.hidden = true;
  const findInput = uiElement('input', 'browser-find-input');
  findInput.type = 'search';
  findInput.name = 'browser-find';
  findInput.maxLength = 256;
  findInput.spellcheck = false;
  findInput.autocomplete = 'off';
  findInput.placeholder = 'Find in page';
  findInput.setAttribute('aria-label', 'Find in page');
  const findResult = uiElement('span', 'browser-find-result');
  findResult.setAttribute('role', 'status');
  findRow.append(
    icon('search'), findInput, findResult,
    toolButton('up', 'Previous match (Shift+Enter)', () => find(false)),
    toolButton('down', 'Next match (Enter)', () => find(true)),
    toolButton('close', 'Close (Escape)', () => closeFind()),
  );
  findInput.addEventListener('input', () => find(true));
  findInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      find(!event.shiftKey);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    }
  });

  // Full screen: a row above the page names the site and the way out for a few seconds, then the page takes its place.
  const fullHint = uiElement('div', 'browser-full-hint');
  fullHint.setAttribute('role', 'status');
  fullHint.hidden = true;

  const surface = uiElement('div', 'browser-surface');
  const snapshot = uiElement('img', 'browser-snapshot');
  snapshot.alt = '';
  snapshot.hidden = true;
  surface.append(snapshot);
  const body = uiElement('div', 'browser-body');
  body.append(surface, state.element);
  host.append(fullHint, panel.element, findRow, body, status.element);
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
  // `full`: this block has the whole monitor. `video`: the page's own full screen, which fills the block's page area.
  let full = false;
  let video = false;
  let videoHint = '';
  let hintTimer;
  let page = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: '' };
  // The text the page was last searched for; a changed text starts a new search.
  let findText = '';
  // This block's downloads by id, in the order they started. Finished ones clear when the page changes.
  const downloads = new Map();
  const observer = new ResizeObserver(() => place());

  const controller = {
    state(next) {
      const moved = Boolean(next.url) && next.url !== page.url;
      const newSite = moved && hostName(next.url) !== hostName(page.url);
      page = { ...page, ...next };
      if (next.notice) notice = next.notice;
      if (moved) {
        findText = '';
        findResult.textContent = '';
        for (const [key, item] of downloads) if (item.state !== 'progressing') downloads.delete(key);
      }
      if (page.url && page.url !== config.url) {
        config.url = page.url;
        layoutChanged();
      }
      if (document.activeElement !== address) address.value = page.url || config.url;
      if (typeof next.full === 'boolean') showFull(next.full);
      else if (full && newSite) hint();
      if (typeof next.video === 'boolean' && next.video !== video) {
        video = next.video;
        hint();
      }
      describe();
    },
    leaveFull,
    focused() {
      if (tabs.includes(tab) && tab === active && tab.current !== pane) focusPane(tab, pane, false);
    },
    // A chord pressed in the page (`Mod+Shift+KeyP`). The app's own actions come first, then this block's keys.
    key(chord) {
      if (!tabs.includes(tab) || tab !== active) return;
      if (tab.current !== pane) focusPane(tab, pane, false);
      const held = chord.split('+');
      const code = held.pop();
      const event = new KeyboardEvent('keydown', { code, key: code, ctrlKey: held.includes(mac ? 'Ctrl' : 'Mod'), metaKey: mac && held.includes('Mod'),
        altKey: held.includes('Alt'), shiftKey: held.includes('Shift'), bubbles: true, cancelable: true });
      const action = shortcutFor(event);
      if (action === 'terminal.find') return showFindRow();
      if (action || !runShortcut(blockShortcut(event, 'browser'))) window.dispatchEvent(event);
    },
    gate() {
      if (!settings.browserBlock && viewId) closeView();
      if (settings.browserBlock && shown && phase === 'closed') open();
      else describe();
    },
    found(result) {
      if (findRow.hidden || !findText) return;
      const matches = Number(result?.matches) || 0;
      findResult.textContent = matches ? (Number(result.active) || 1) + ' of ' + matches : 'No matches';
    },
    download(item) {
      if (!item || typeof item.id !== 'string') return;
      downloads.delete(item.id);
      downloads.set(item.id, item);
      while (downloads.size > 20) downloads.delete(downloads.keys().next().value);
      describe();
    },
    place,
    cover,
  };

  function toggleFull() {
    if (full) leaveFull();
    else if (viewId && phase === 'open') window.jov.browserFullscreen(viewId, true).catch(report);
  }

  // The block takes its old place at once; main then gives the window back.
  function leaveFull() {
    if (!full) return;
    showFull(false);
    if (viewId) window.jov.browserFullscreen(viewId, false).catch(report);
  }

  // The block covers the window, and main makes the window cover the monitor. The page follows its surface.
  function showFull(on) {
    if (full === on) return;
    full = on;
    pane.classList.toggle('page-full', on);
    document.documentElement.toggleAttribute('data-page-full', on);
    hint();
    if (on && !document.querySelector('dialog:modal')) focusPage();
  }

  // Names the site that is full screen and how to leave, for a few seconds. On the monitor the header and its
  // address are hidden, so the hint has a row of its own; inside the block it uses the status line.
  function hint() {
    clearTimeout(hintTimer);
    const site = hostName(page.url || config.url) || 'This page';
    const keys = full && !video && shortcutText('browser.fullscreen');
    fullHint.textContent = full ? site + ' is full screen. Press Esc' + (keys ? ' or ' + keys : '') + ' to exit.' : '';
    fullHint.hidden = !full;
    videoHint = video && !full ? site + ' is full screen in this block. Press Esc to exit.' : '';
    if (!full && !video) return;
    hintTimer = setTimeout(() => {
      fullHint.hidden = true;
      videoHint = '';
      describe();
    }, 4000);
  }

  function focusAddress() {
    leaveFull();
    address.focus();
  }

  function showFindRow() {
    if (phase !== 'open' || !state.element.hidden) return;
    findRow.hidden = false;
    findInput.focus();
    findInput.select();
    findText = '';
    if (findInput.value) find(true);
  }

  function find(forward) {
    const text = findInput.value;
    if (!viewId || phase !== 'open') return;
    if (!text) {
      findText = '';
      findResult.textContent = '';
      window.jov.browserFindStop(viewId).catch(() => {});
      return;
    }
    const start = text !== findText;
    findText = text;
    window.jov.browserFind(viewId, text, { forward, start }).catch(report);
  }

  function closeFind() {
    if (findRow.hidden) return;
    findRow.hidden = true;
    findText = '';
    findResult.textContent = '';
    if (viewId && phase === 'open') window.jov.browserFindStop(viewId).catch(() => {});
    focusPage();
  }

  // The status line's download text: running downloads first, then the last one that finished.
  function downloadLine() {
    const items = [...downloads.values()];
    const running = items.filter(item => item.state === 'progressing');
    if (running.length) {
      const [first] = running;
      const share = first.total ? ' \u2014 ' + Math.min(100, Math.floor(first.received / first.total * 100)) + '%' : ' \u2014 ' + bytes(first.received);
      const more = running.length > 1 ? ' and ' + (running.length - 1) + ' more' : '';
      return ['Downloading ' + first.name + share + more, 'info', ['Cancel', () => window.jov.browserDownloadCancel(viewId, first.id).catch(report)]];
    }
    const last = items.at(-1);
    if (!last) return null;
    if (last.state === 'completed') {
      return ['Saved ' + last.name, 'info', ['Show in Folder', () => window.jov.browserDownloadShow(viewId, last.id).catch(report)]];
    }
    if (last.state === 'cancelled') return ['The download of ' + last.name + ' was cancelled.', 'info'];
    return ['The download of ' + last.name + ' failed.', 'error'];
  }

  function bytes(value) {
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(0) + ' KB';
    return (value / 1024 / 1024).toFixed(1) + ' MB';
  }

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
    showFull(false);
    video = false;
    hint();
    findRow.hidden = true;
    findText = '';
    findResult.textContent = '';
    downloads.clear();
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
    reloadButton.dataset.tooltip = stop ? 'Stop loading' : 'Reload';
    if (stop) delete reloadButton.dataset.shortcut;
    else keyed(reloadButton, 'browser.reload');
    address.disabled = !on;
    externalButton.disabled = !(page.url || config.url);
    toolsButton.disabled = !ready;
    fullButton.disabled = !ready;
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
    // Downloads keep the status line while the page loads, fails or shows a notice. The way out of the page's full
    // screen comes before them for its few seconds.
    const line = on && viewId && downloadLine();
    if (videoHint) status.set(videoHint, 'notice');
    else if (line) status.set(...line);
    if (!state.element.hidden) findRow.hidden = true;
    cover();
  }

  function hostName(url) {
    try { return url ? new URL(url).host : ''; } catch { return ''; }
  }

  pane.addEventListener('browser-command', event => {
    if (event.detail === 'address') focusAddress();
    else if (event.detail === 'fullscreen') toggleFull();
    else if (event.detail === 'find') showFindRow();
    else if (event.detail === 'reload') reload();
  });
  // The block's shortcuts while the header or the area around the page has focus. While the page has it, main sends
  // these keys to `key` above, or runs history and reload itself.
  function runShortcut(id) {
    const run = { address: focusAddress, find: showFindRow, reload, back: () => command('back'), forward: () => command('forward'), fullscreen: () => toggleFull() }[id?.slice('browser.'.length)];
    run?.();
    return Boolean(run);
  }
  pane.addEventListener('keydown', event => {
    const id = blockShortcut(event, 'browser');
    if (event.target === address && (id === 'browser.back' || id === 'browser.forward')) return;
    if (runShortcut(id)) event.preventDefault();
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
    // Another block or tab takes the monitor back; another app in front of JovTerm does not.
    deactivate() {
      if (!document.hidden) leaveFull();
    },
    suspend() {
      shown = false;
      if (!document.hidden) leaveFull();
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
