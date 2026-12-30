'use strict';

// Windows for tabs taken out of the main window (src/renderer/core/detached.js). The main window's page opens and
// fills them, and its scripts keep running everything in them. Such a window is an empty page: no preload, no IPC
// (app.js accepts only the main window as sender), no navigation, and no windows of its own.
const tabWindowLimit = 8;
const tabWindowName = /^jovterm-tab-[0-9a-f-]{36}$/;

// The bounds asked for, moved and shrunk to lie on the display's work area.
function boundsOn(area, { x, y, width, height }) {
  const fit = { width: Math.min(width, area.width), height: Math.min(height, area.height) };
  return {
    ...fit,
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - fit.width))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - fit.height))),
  };
}

function createTabWindows({ getWindow, send, screen, mac = false, icon }) {
  const windows = new Set();
  let colors = { color: '#0d0e12', symbolColor: '#ecedf3' };

  function open({ url, frameName }) {
    if (url !== 'about:blank' || !tabWindowName.test(frameName) || windows.size >= tabWindowLimit) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        title: 'JovTerm', minWidth: 360, minHeight: 240, autoHideMenuBar: true, backgroundColor: colors.color, ...(icon ? { icon } : {}),
        ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
          : { titleBarStyle: 'hidden', titleBarOverlay: { ...colors, height: 40 } }),
        webPreferences: { preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false },
      },
    };
  }

  // While a tab is out, the main page works for a window that may be the only one in sight, so its timers must not
  // slow down when the main window is minimized. It is told instead, and rests its own blocks.
  function throttle() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(!windows.size);
    minimized(win.isMinimized());
  }
  function minimized(on) { send('window:minimized', on && windows.size > 0); }

  function add(child) {
    windows.add(child);
    const contents = child.webContents;
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const bounds = child.getBounds();
    child.setBounds(boundsOn(screen.getDisplayMatching(bounds).workArea, bounds));
    child.once('closed', () => { windows.delete(child); throttle(); });
    throttle();
  }

  return {
    // Connects one main window.
    watch(win) {
      win.webContents.on('did-create-window', add);
      win.on('minimize', () => minimized(true));
      win.on('restore', () => minimized(false));
      win.once('closed', () => { for (const child of windows) if (!child.isDestroyed()) child.destroy(); });
    },
    open,
    theme(color, symbolColor) {
      colors = { color, symbolColor };
      for (const child of windows) {
        if (!mac) child.setTitleBarOverlay({ ...colors, height: 40 });
        child.setBackgroundColor(color);
      }
    },
    // The window in use, so a native question opens over it.
    focused: () => [...windows].find(child => !child.isDestroyed() && child.isFocused()),
  };
}

module.exports = { createTabWindows, boundsOn };
