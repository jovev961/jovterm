'use strict';

// Windows notifications for blocks that need attention while out of sight. The renderer sends plain text
// only; the main process cleans and bounds it, shows the toast, and reports a click back by id so the
// renderer can bring that block forward. A bounded set of toasts is kept so their click handlers survive.
const maxShown = 20;

function notificationText(title, body) {
  if (typeof title !== 'string' || typeof body !== 'string') return null;
  const clean = (text, limit) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
  return { title: clean(title, 80) || 'JovTerm', body: clean(body, 240) };
}

function registerNotifications({ handle, send, getWindow, Notification }) {
  const shown = new Map();
  handle('notify:show', (id, title, body) => {
    const text = notificationText(title, body);
    if (!text || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || !Notification.isSupported()) return false;
    const toast = new Notification({ ...text, silent: false });
    toast.on('click', () => {
      const win = getWindow();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      send('notify:activate', id);
    });
    toast.on('close', () => { if (shown.get(id) === toast) shown.delete(id); });
    shown.set(id, toast);
    if (shown.size > maxShown) {
      const [oldest, previous] = shown.entries().next().value;
      shown.delete(oldest);
      previous.close();
    }
    toast.show();
    const win = getWindow();
    if (win && !win.isFocused()) win.flashFrame(true);
    return true;
  });
  return {
    stopAll() {
      for (const toast of shown.values()) toast.close();
      shown.clear();
    },
  };
}

module.exports = registerNotifications;
module.exports.notificationText = notificationText;
