'use strict';

// Browser block: one WebContentsView per open block, laid over the block's area of the window. Pages run
// in their own persistent partition with no preload, sandboxed and context-isolated, so they cannot reach
// window.jov, the app's own storage or the jov-media scheme. Views are created only when a block opens a
// page and only while the Browser block setting is on; closing a block closes its web contents.
const partition = 'persist:jov-browser';
const maxViews = 8;
const commands = new Set(['back', 'forward', 'reload', 'stop', 'focus', 'devtools']);
// Only writing to the clipboard from a user gesture is allowed; camera, location, notifications, devices,
// fullscreen and the rest are refused.
const allowedPermissions = new Set(['clipboard-sanitized-write']);
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

function webUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 8192) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
}

// JovTerm's own chords keep working while a page has focus: they go to the window instead of the page.
// The app modifier is Cmd on macOS and Ctrl elsewhere, as in the renderer (`primaryKey`); Ctrl+Tab is Ctrl on
// every platform. Shift with C, V and F stays with the page (copy, paste, find in page tools).
const forwardedCodes = /^(Key[PJBNOGSRMDETW]|Digit[1-9]|Arrow(Left|Right|Up|Down))$/;

function primaryHeld(input, platform) {
  return platform === 'darwin' ? Boolean(input.meta) && !input.control : Boolean(input.control) && !input.meta;
}

// The app modifier with L goes to the block's address field.
function forwardedKey(input, platform = process.platform) {
  if (input?.type !== 'keyDown' || input.alt) return null;
  if (input.code === 'Tab' && input.control && !input.meta) return { code: 'Tab', shift: Boolean(input.shift) };
  if (!primaryHeld(input, platform)) return null;
  if (input.code === 'KeyL' && !input.shift) return { code: 'KeyL', shift: false };
  if (input.shift && forwardedCodes.test(input.code)) return { code: input.code, shift: true };
  return null;
}

// The usual browser keys inside the page: Alt+Left and Alt+Right for history, F5 and the app modifier with R to
// reload (Ctrl+R, or Cmd+R on macOS).
function pageKey(input, platform = process.platform) {
  if (input?.type !== 'keyDown') return null;
  const plain = !input.control && !input.meta && !input.shift;
  if (input.alt && plain && input.code === 'ArrowLeft') return 'back';
  if (input.alt && plain && input.code === 'ArrowRight') return 'forward';
  if (input.alt || input.shift) return null;
  if (input.code === 'F5' && !input.control && !input.meta) return 'reload';
  if (input.code === 'KeyR' && primaryHeld(input, platform)) return 'reload';
  return null;
}

function bounds(value, limit) {
  const numbers = ['x', 'y', 'width', 'height'].map(key => Number(value?.[key]));
  if (numbers.some(number => !Number.isFinite(number))) return null;
  const [x, y, width, height] = numbers.map(Math.round);
  const left = Math.max(0, Math.min(x, limit.width));
  const top = Math.max(0, Math.min(y, limit.height));
  return {
    x: left, y: top,
    width: Math.max(0, Math.min(width - (left - x), limit.width - left)),
    height: Math.max(0, Math.min(height - (top - y), limit.height - top)),
  };
}

const zoomFactor = value => {
  const factor = Number(value);
  return Number.isFinite(factor) && factor >= 0.25 && factor <= 5 ? factor : 1;
};

function registerBrowser({ handle, send, getWindow, createView, getSession, openExternal, confirm }) {
  const views = new Map();
  let enabled = false;
  let hardened;

  function prepareSession() {
    if (hardened) return hardened;
    hardened = getSession(partition);
    hardened.setPermissionRequestHandler((_contents, permission, callback) => callback(allowedPermissions.has(permission)));
    hardened.setPermissionCheckHandler((_contents, permission) => allowedPermissions.has(permission));
    hardened.setDevicePermissionHandler?.(() => false);
    hardened.on('will-download', (event, item, contents) => {
      event.preventDefault();
      item?.cancel?.();
      const entry = [...views.values()].find(view => view.contents === contents);
      if (entry) state(entry, { notice: 'Downloads are not supported in Browser blocks. Open the page in your browser to download.' });
    });
    return hardened;
  }

  function state(entry, extra = {}) {
    const { contents } = entry;
    if (contents.isDestroyed()) return;
    const history = contents.navigationHistory;
    const url = contents.getURL();
    send('browser:state', entry.id, {
      url: webUrl(url) ? url : '', title: contents.getTitle().slice(0, 300), loading: contents.isLoading(),
      canGoBack: Boolean(history?.canGoBack()), canGoForward: Boolean(history?.canGoForward()),
      error: entry.error || '', ...extra,
    });
  }

  function close(id) {
    const entry = views.get(id);
    if (!entry) return;
    views.delete(id);
    try { getWindow()?.contentView.removeChildView(entry.view); } catch {}
    if (!entry.contents.isDestroyed()) entry.contents.close();
  }

  function stopAll() {
    for (const id of [...views.keys()]) close(id);
  }

  handle('browser:enable', on => {
    enabled = on === true;
    if (!enabled) stopAll();
  });

  handle('browser:open', (id, url, options) => {
    if (!isId(id) || views.has(id)) throw new Error('Invalid browser block.');
    if (!enabled) throw new Error('Browser blocks are turned off in Settings.');
    if (views.size >= maxViews) throw new Error('At most ' + maxViews + ' Browser blocks can be open.');
    const href = url === '' ? '' : webUrl(url);
    if (href === null) throw new Error('Only http and https addresses can open.');
    const win = getWindow();
    if (!win) throw new Error('The window is closed.');
    prepareSession();
    const view = createView({
      webPreferences: {
        partition, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
        webviewTag: false, spellcheck: false, safeDialogs: true, navigateOnDragDrop: false,
        autoplayPolicy: 'document-user-activation-required',
      },
    });
    const contents = view.webContents;
    const entry = { id, view, contents, error: '' };
    views.set(id, entry);
    if (/^#[0-9a-f]{6}$/i.test(options?.background)) view.setBackgroundColor(options.background);
    view.setVisible(false);
    win.contentView.addChildView(view);
    contents.setZoomFactor(zoomFactor(options?.zoom));

    const block = (event, target) => { if (!webUrl(target)) event.preventDefault(); };
    contents.on('will-navigate', (event, target) => block(event, event.url ?? target));
    contents.on('will-redirect', (event, target) => block(event, event.url ?? target));
    contents.on('will-frame-navigate', event => { if (!webUrl(event.url)) event.preventDefault(); });
    // No new windows. A link meant for a new tab opens in this block; Ctrl and middle-click open the system browser.
    contents.setWindowOpenHandler(({ url: target, disposition }) => {
      const next = webUrl(target);
      if (next && disposition === 'background-tab') openExternal(next).catch(() => {});
      else if (next) contents.loadURL(next).catch(() => {});
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    // Closing a block never waits on a page's "Leave site?" prompt.
    contents.on('will-prevent-unload', event => event.preventDefault());
    contents.on('did-start-loading', () => { entry.error = ''; state(entry); });
    contents.on('did-stop-loading', () => state(entry));
    contents.on('did-navigate', () => state(entry));
    contents.on('did-navigate-in-page', () => state(entry));
    contents.on('page-title-updated', () => state(entry));
    contents.on('did-fail-load', (_event, code, description, target, mainFrame) => {
      // -3 is a load replaced by another one, such as a quick second navigation.
      if (!mainFrame || code === -3) return;
      entry.error = (description || 'The page could not load') + (webUrl(target) ? ' (' + target + ')' : '');
      state(entry);
    });
    contents.on('render-process-gone', (_event, details) => {
      if (details?.reason === 'clean-exit') return;
      entry.error = 'The page stopped working.';
      state(entry);
    });
    contents.on('focus', () => send('browser:focus', id));
    contents.on('before-input-event', (event, input) => {
      const action = pageKey(input);
      if (action) {
        event.preventDefault();
        run(entry, action);
        return;
      }
      const key = forwardedKey(input);
      if (!key) return;
      event.preventDefault();
      getWindow()?.webContents.focus();
      send('browser:key', id, key.code, key.shift);
    });
    if (href) contents.loadURL(href).catch(() => {});
    return true;
  });

  handle('browser:navigate', (id, url) => {
    const entry = views.get(id);
    const href = webUrl(url);
    if (!entry || !href) throw new Error('Only http and https addresses can open.');
    entry.error = '';
    entry.contents.loadURL(href).catch(() => {});
  });

  handle('browser:bounds', (id, rectangle) => {
    const entry = views.get(id);
    const win = getWindow();
    if (!entry || !win) return;
    const [width, height] = win.getContentSize();
    const next = bounds(rectangle, { width, height });
    if (next) entry.view.setBounds(next);
  });

  handle('browser:show', (id, visible) => {
    views.get(id)?.view.setVisible(visible === true);
  });

  handle('browser:zoom', (id, factor) => {
    views.get(id)?.contents.setZoomFactor(zoomFactor(factor));
  });

  handle('browser:command', (id, command) => {
    const entry = views.get(id);
    if (entry && commands.has(command)) run(entry, command);
  });

  function run(entry, command) {
    const { contents } = entry;
    const history = contents.navigationHistory;
    if (command === 'back' && history.canGoBack()) history.goBack();
    else if (command === 'forward' && history.canGoForward()) history.goForward();
    else if (command === 'reload') { entry.error = ''; contents.reload(); }
    else if (command === 'stop') contents.stop();
    else if (command === 'focus') contents.focus();
    else if (command === 'devtools') contents.openDevTools({ mode: 'detach' });
  }

  // A picture of the page, shown in its place while app menus and dialogs cover the block.
  handle('browser:snapshot', async id => {
    const entry = views.get(id);
    if (!entry || entry.contents.isDestroyed()) return null;
    const image = await entry.contents.capturePage();
    return image.isEmpty() ? null : 'data:image/jpeg;base64,' + image.toJPEG(85).toString('base64');
  });

  handle('browser:clear-data', async () => {
    if (!await confirm('browser-clear-data', 'browsing data')) return false;
    const browsing = prepareSession();
    await browsing.clearStorageData();
    await browsing.clearCache();
    return true;
  });

  handle('browser:close', id => close(id));

  return { stopAll, stats: () => ({ views: views.size, enabled }) };
}

module.exports = registerBrowser;
module.exports.webUrl = webUrl;
module.exports.forwardedKey = forwardedKey;
module.exports.pageKey = pageKey;
module.exports.bounds = bounds;
module.exports.partition = partition;
