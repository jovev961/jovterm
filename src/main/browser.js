'use strict';

// Browser block: one WebContentsView per open block, laid over the block's area of the window. Pages run
// in their own persistent partition with no preload, sandboxed and context-isolated, so they cannot reach
// window.jov, the app's own storage or the jov-media scheme. Views are created only when a block opens a
// page and only while the Browser block setting is on; closing a block closes its web contents and its
// pop-up windows.
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const partition = 'persist:jov-browser';
const maxViews = 8;
// Sign-in pop-ups (window.open with window features) per block. A pop-up cannot open further windows.
const maxPopups = 2;
// Downloads running at once across every block, and finished ones kept for Show in Folder.
const maxDownloads = 4;
const keptDownloads = 20;
const maxFind = 256;
const commands = new Set(['back', 'forward', 'reload', 'stop', 'focus', 'devtools']);
// Only writing to the clipboard from a user gesture is allowed, and full screen for a block's own page (see
// `permitted`); camera, location, notifications, devices and the rest are refused.
const allowedPermissions = new Set(['clipboard-sanitized-write']);
// The isolated world in which this process ends a page's full screen, out of reach of the page's own scripts.
const exitWorld = 1000;
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

function webUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 8192) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
}

// JovTerm's own chords keep working while a page has focus: they go to the window instead of the page. The
// renderer names them (`browser:shortcuts`), because the user can change them (src/renderer/core/shortcuts.js).
// A chord is text such as `Mod+Shift+KeyP`; `Mod` is Cmd on macOS and Ctrl elsewhere.
const chordText = /^(?=.*(?:Mod|Ctrl|Alt)\+|(?:Shift\+)?F\d)(?:Mod\+)?(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?[A-Z][A-Za-z0-9]{0,19}$/;
const maxChords = 200;

function chordSet(values) {
  if (!Array.isArray(values)) return new Set();
  return new Set(values.slice(0, maxChords).filter(value => typeof value === 'string' && value.length <= 60 && chordText.test(value)));
}

function inputChord(input, platform) {
  const darwin = platform === 'darwin';
  if (input.meta && !darwin) return null;
  const held = { Mod: darwin ? input.meta : input.control, Ctrl: darwin && input.control, Alt: input.alt, Shift: input.shift };
  return [...Object.keys(held).filter(name => held[name]), input.code].join('+');
}

function primaryHeld(input, platform) {
  return platform === 'darwin' ? Boolean(input.meta) && !input.control : Boolean(input.control) && !input.meta;
}

// The chord to hand to the window, or null. Besides the app's own, the app modifier with L goes to the block's
// address field and with F to its find row.
function forwardedKey(input, chords, platform = process.platform) {
  if (input?.type !== 'keyDown') return null;
  const chord = inputChord(input, platform);
  return chord && (chords.has(chord) || chord === 'Mod+KeyL' || chord === 'Mod+KeyF') ? chord : null;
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

function plainEscape(input) {
  return input?.type === 'keyDown' && input.code === 'Escape' && !input.control && !input.meta && !input.alt && !input.shift;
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

// A pop-up's title bar starts with its host, so the page cannot hide where it is.
function popupTitle(url, title) {
  const href = webUrl(url);
  if (!href) return 'Sign-in window';
  const host = new URL(href).host;
  const text = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return text && text !== url && text !== href && text !== host ? host + ' — ' + text : host;
}

// A download's name for the block's status line and the save dialog: no folders, no reserved characters.
function downloadName(value) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 200);
  return name || 'download';
}

function registerBrowser({ handle, send, getWindow, createView, getSession, openExternal, confirm, downloadsFolder = () => '', showItem = () => {}, windowIcon }) {
  const views = new Map();
  const downloads = new Map();
  let enabled = false;
  let appChords = new Set();
  let hardened;
  // One download's save dialog at a time; a page cannot stack them.
  let choosing = false;
  // The block that has the whole monitor, and whether the window went full screen for it.
  let full = null;
  let windowOwned = false;

  // A page's own full screen stays inside its block (`disableHtmlFullscreenWindowResize`), so it cannot imitate the
  // desktop. Chromium asks for a click in the page first. Pop-ups have no block around them and stay refused.
  function permitted(contents, permission) {
    if (permission === 'fullscreen') return [...views.values()].some(entry => entry.contents === contents);
    return allowedPermissions.has(permission);
  }

  function prepareSession() {
    if (hardened) return hardened;
    hardened = getSession(partition);
    hardened.setPermissionRequestHandler((contents, permission, callback) => callback(permitted(contents, permission)));
    hardened.setPermissionCheckHandler((contents, permission) => permitted(contents, permission));
    hardened.setDevicePermissionHandler?.(() => false);
    hardened.on('will-download', (event, item, contents) => {
      const entry = ownerOf(contents);
      const running = [...downloads.values()].filter(record => record.item).length;
      if (!entry || choosing || running >= maxDownloads) {
        event.preventDefault();
        item?.cancel?.();
        if (entry) state(entry, { notice: choosing ? 'A download was refused while another one waits for a place to save.' : 'At most ' + maxDownloads + ' downloads can run at once.' });
        return;
      }
      startDownload(entry, item);
    });
    return hardened;
  }

  function ownerOf(contents) {
    for (const entry of views.values()) {
      if (entry.contents === contents) return entry;
      for (const popup of entry.popups) if (popup.contents === contents) return entry;
    }
    return null;
  }

  // No save path is set, so Electron asks where to save; choosing nothing cancels the download. The block
  // hears of a download only by id once it has a place: saved paths stay in this process.
  function startDownload(entry, item) {
    const record = { id: randomUUID(), block: entry.id, item, name: downloadName(item.getFilename?.()), file: '', state: 'choosing', reported: false, sentAt: 0 };
    downloads.set(record.id, record);
    choosing = true;
    const folder = downloadsFolder();
    item.setSaveDialogOptions?.({ title: 'Save Download', defaultPath: folder ? path.join(folder, record.name) : record.name });
    item.on('updated', () => {
      if (record.state === 'choosing') {
        choosing = false;
        record.state = 'progressing';
        record.name = downloadName(path.basename(item.getSavePath?.() || '') || record.name);
      }
      report(record, false);
    });
    item.once('done', (_event, done) => {
      const unchosen = record.state === 'choosing';
      if (unchosen) choosing = false;
      record.state = done === 'completed' ? 'completed' : done === 'cancelled' ? 'cancelled' : 'failed';
      if (record.state === 'completed') {
        record.file = item.getSavePath?.() || '';
        record.name = downloadName(path.basename(record.file) || record.name);
      }
      // Cancelling the save dialog is the person's own choice, so the block does not report it.
      if (unchosen && record.state === 'cancelled') downloads.delete(record.id);
      else report(record, true);
      record.item = null;
      prune();
    });
  }

  function report(record, force) {
    const now = Date.now();
    if (!force && record.reported && now - record.sentAt < 250) return;
    record.reported = true;
    record.sentAt = now;
    const { item } = record;
    send('browser:download', record.block, {
      id: record.id, name: record.name, state: record.state,
      received: Math.max(0, Number(item?.getReceivedBytes?.()) || 0), total: Math.max(0, Number(item?.getTotalBytes?.()) || 0),
    });
  }

  function prune() {
    const finished = [...downloads.values()].filter(record => !record.item);
    for (const record of finished.slice(0, Math.max(0, finished.length - keptDownloads))) downloads.delete(record.id);
  }

  // Navigation stays on http(s); a page cannot attach webviews or hold its window open with an unload prompt.
  function guard(contents) {
    const block = (event, target) => { if (!webUrl(target)) event.preventDefault(); };
    contents.on('will-navigate', (event, target) => block(event, event.url ?? target));
    contents.on('will-redirect', (event, target) => block(event, event.url ?? target));
    contents.on('will-frame-navigate', event => { if (!webUrl(event.url)) event.preventDefault(); });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('will-prevent-unload', event => event.preventDefault());
  }

  const preferences = () => ({
    partition, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    webviewTag: false, spellcheck: false, safeDialogs: true, navigateOnDragDrop: false,
    autoplayPolicy: 'document-user-activation-required', disableHtmlFullscreenWindowResize: true,
  });

  // A sign-in pop-up: a small window above JovTerm's, in the same partition with the same limits, so the
  // page that opened it keeps its window.opener link. It closes with its block.
  function popupOptions() {
    return {
      parent: getWindow(), show: true, autoHideMenuBar: true, minimizable: false, fullscreenable: false,
      // Sign-in pages expect the web's usual white canvas, whatever the app's theme.
      backgroundColor: '#ffffff', ...(windowIcon ? { icon: windowIcon } : {}),
      webPreferences: preferences(),
    };
  }

  function adoptPopup(entry, child) {
    const contents = child.webContents;
    const popup = { window: child, contents };
    entry.popups.add(popup);
    guard(contents);
    contents.setWindowOpenHandler(({ url: target, disposition }) => {
      const next = webUrl(target);
      if (next && disposition === 'background-tab') openExternal(next).catch(() => {});
      else if (next) contents.loadURL(next).catch(() => {});
      return { action: 'deny' };
    });
    const title = () => { if (!child.isDestroyed()) child.setTitle(popupTitle(contents.getURL(), contents.getTitle())); };
    contents.on('page-title-updated', event => { event.preventDefault(); title(); });
    contents.on('did-navigate', title);
    contents.on('did-navigate-in-page', title);
    contents.on('before-input-event', (event, input) => {
      if (input?.type === 'keyDown' && primaryHeld(input, process.platform) && !input.shift && !input.alt && input.code === 'KeyW') {
        event.preventDefault();
        child.close();
      }
    });
    child.on('closed', () => entry.popups.delete(popup));
    title();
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

  // Gives a block the whole monitor or takes it back. The block learns of every change through its state, also
  // of one that the system or another block caused.
  function setFull(entry, on) {
    const win = getWindow();
    if (on === (full === entry) || (on && !win)) return;
    if (!on) {
      full = null;
      state(entry, { full: false });
      if (windowOwned) win?.setFullScreen(false);
      return;
    }
    const previous = full;
    full = entry;
    if (previous) state(previous, { full: false });
    if (!win.isFullScreen()) {
      windowOwned = true;
      win.setFullScreen(true);
    }
    state(entry, { full: true });
  }

  // The window entered or left full screen, by us or by the system. macOS animates both and ignores a change in
  // between, so an exit asked for while the window was still entering is done here.
  function windowFullscreen(on) {
    if (on) {
      if (windowOwned && !full) getWindow()?.setFullScreen(false);
      return;
    }
    windowOwned = false;
    const entry = full;
    full = null;
    if (entry) state(entry, { full: false });
  }

  function setVideo(entry, on) {
    if (entry.video === on) return;
    entry.video = on;
    state(entry, { video: on });
  }

  function close(id) {
    const entry = views.get(id);
    if (!entry) return;
    setFull(entry, false);
    views.delete(id);
    for (const popup of entry.popups) if (!popup.window.isDestroyed()) popup.window.destroy();
    entry.popups.clear();
    try { getWindow()?.contentView.removeChildView(entry.view); } catch {}
    if (!entry.contents.isDestroyed()) entry.contents.close();
  }

  // Downloads outlive their block, so closing one does not lose a file; turning Browser blocks off,
  // reloading the window and quitting cancel them.
  function stopAll() {
    for (const id of [...views.keys()]) close(id);
    for (const record of downloads.values()) record.item?.cancel();
    downloads.clear();
    choosing = false;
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
    const view = createView({ webPreferences: preferences() });
    const contents = view.webContents;
    const background = /^#[0-9a-f]{6}$/i.test(options?.background) ? options.background : '';
    const entry = { id, view, contents, error: '', background, popups: new Set(), video: false };
    views.set(id, entry);
    if (background) view.setBackgroundColor(background);
    view.setVisible(false);
    win.contentView.addChildView(view);
    contents.setZoomFactor(zoomFactor(options?.zoom));

    // Closing a block never waits on a page's "Leave site?" prompt.
    guard(contents);
    // window.open with window features (a sign-in pop-up) gets a small window. A link meant for a new tab
    // opens in this block; Ctrl and middle-click open the system browser.
    contents.setWindowOpenHandler(({ url: target, disposition }) => {
      const next = webUrl(target);
      if (disposition === 'new-window' && (next || target === 'about:blank')) {
        if (entry.popups.size < maxPopups && getWindow()) return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
        state(entry, { notice: 'Close the open pop-up window before the page opens another.' });
        return { action: 'deny' };
      }
      if (next && disposition === 'background-tab') openExternal(next).catch(() => {});
      else if (next) contents.loadURL(next).catch(() => {});
      return { action: 'deny' };
    });
    contents.on('did-create-window', child => adoptPopup(entry, child));
    contents.on('found-in-page', (_event, result) => {
      send('browser:found', id, { active: Math.max(0, Number(result?.activeMatchOrdinal) || 0), matches: Math.max(0, Number(result?.matches) || 0) });
    });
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
      setVideo(entry, false);
      state(entry);
    });
    contents.on('enter-html-full-screen', () => setVideo(entry, true));
    contents.on('leave-html-full-screen', () => setVideo(entry, false));
    contents.on('focus', () => send('browser:focus', id));
    contents.on('before-input-event', (event, input) => {
      // Escape always leaves full screen, the page's own first; otherwise the page keeps it.
      if (plainEscape(input) && (entry.video || full === entry)) {
        event.preventDefault();
        if (entry.video) contents.executeJavaScriptInIsolatedWorld(exitWorld, [{ code: 'document.exitFullscreen()' }]).catch(() => {});
        else setFull(entry, false);
        return;
      }
      const chord = forwardedKey(input, appChords);
      if (chord) {
        event.preventDefault();
        getWindow()?.webContents.focus();
        send('browser:key', id, chord);
        return;
      }
      const action = pageKey(input);
      if (!action) return;
      event.preventDefault();
      run(entry, action);
    });
    if (href) contents.loadURL(href).catch(() => {});
    return true;
  });

  handle('browser:shortcuts', chords => { appChords = chordSet(chords); });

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

  handle('browser:fullscreen', (id, on) => {
    const entry = views.get(id);
    if (entry) setFull(entry, on === true);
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

  // Find in page: `start` begins a search for new text; later requests step through its matches.
  handle('browser:find', (id, text, options) => {
    const entry = views.get(id);
    if (!entry || entry.contents.isDestroyed() || typeof text !== 'string' || !text || text.length > maxFind) return;
    entry.contents.findInPage(text, { forward: options?.forward !== false, findNext: options?.start === true });
  });

  handle('browser:find-stop', id => {
    const entry = views.get(id);
    if (entry && !entry.contents.isDestroyed()) entry.contents.stopFindInPage('keepSelection');
  });

  handle('browser:download-cancel', (id, downloadId) => {
    const record = downloads.get(downloadId);
    if (record && record.block === id) record.item?.cancel();
  });

  // Shows a finished download's file, which the person chose in the save dialog, in its folder. Downloads
  // are never opened from the block.
  handle('browser:download-show', (id, downloadId) => {
    const record = downloads.get(downloadId);
    if (!record || record.block !== id || record.state !== 'completed' || !record.file) return false;
    showItem(record.file);
    return true;
  });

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

  return {
    stopAll, windowFullscreen,
    stats: () => ({
      views: views.size, enabled,
      popups: [...views.values()].reduce((sum, entry) => sum + entry.popups.size, 0),
      downloads: [...downloads.values()].filter(record => record.item).length,
    }),
  };
}

module.exports = registerBrowser;
module.exports.webUrl = webUrl;
module.exports.forwardedKey = forwardedKey;
module.exports.chordSet = chordSet;
module.exports.pageKey = pageKey;
module.exports.bounds = bounds;
module.exports.partition = partition;
module.exports.popupTitle = popupTitle;
module.exports.downloadName = downloadName;
