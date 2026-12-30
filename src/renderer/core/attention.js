'use strict';

// Attention: a block that rang the bell, sent a terminal notification, finished a long command or job,
// started an app that is now ready, or exited while out of sight. It badges its tab and workspace until the block is seen, and shows a Windows
// notification when the window is in the background or the block is not on screen.
const attentionPanes = new Map();
const toastTargets = new Map();
const recentToasts = [];
const attentionKinds = ['notify', 'bell', 'exit', 'done', 'ready'];

function workspaceOf(tab) {
  return tabs.includes(tab) ? space : spaces.find(item => item.tabs.includes(tab));
}

function paneSeen(tab, pane) {
  const page = (tab.window || window).document;
  return page.hasFocus() && page.visibilityState === 'visible' && tab === active &&
    (!tab.maximized || tab.maximized === pane);
}

// `title` names the source (a command or the tab). `message` is what happened.
function raiseAttention(tab, pane, kind, message) {
  if (!attentionKinds.includes(kind) || !pane.isConnected || !workspaceOf(tab)) return;
  if (kind === 'bell' && !settings.notifyBell) return;
  if (paneSeen(tab, pane)) return;
  const previous = attentionPanes.get(pane);
  attentionPanes.set(pane, { tab, kind, message: String(message).slice(0, 240), count: (previous?.count || 0) + 1 });
  renderAttention();
  showToast(tab, pane, kind, message);
}

// A command or a job (a push, a pull, a build) that ran at least as long as Settings says. `ending` is how it
// ended, in words. A shorter one ends quietly.
function raiseLongRun(tab, pane, label, ending, elapsed) {
  if (!settings.longCommand || elapsed < settings.longCommand * 1000) return;
  const seconds = Math.round(elapsed / 1000);
  raiseAttention(tab, pane, 'done', label + ' ' + ending + ' after ' + (seconds < 120 ? seconds + ' s' : Math.round(seconds / 60) + ' min') + '.');
}

function showToast(tab, pane, kind, message) {
  if (!settings.notifyDesktop) return;
  // An in-app toast (motion.js) has just told of this block in the window in front.
  if (toastedInApp(pane)) return;
  const now = Date.now();
  while (recentToasts.length && now - recentToasts[0].time > 10000) recentToasts.shift();
  // At most six toasts in ten seconds, and one bell a block every ten seconds.
  if (recentToasts.length >= 6 || (kind === 'bell' && recentToasts.some(entry => entry.pane === pane && entry.kind === 'bell'))) return;
  recentToasts.push({ time: now, pane, kind });
  const workspace = workspaceOf(tab);
  const block = terminals.get(pane.dataset.id)?.name || pane.querySelector('.pane-title span')?.textContent || tab.title;
  const title = (spaces.length > 1 ? workspace.name + ' · ' : '') + (block === tab.title ? tab.title : tab.title + ' · ' + block);
  const id = crypto.randomUUID();
  toastTargets.set(id, pane);
  if (toastTargets.size > 50) toastTargets.delete(toastTargets.keys().next().value);
  window.jov.notify(id, title, message).catch(() => {});
}

// Clears what the user can see now: every block of the active tab, or only the magnified one.
function clearSeenAttention() {
  const page = (active?.window || window).document;
  if (!active || !page.hasFocus() || page.visibilityState !== 'visible') return;
  let changed = false;
  for (const [pane, entry] of attentionPanes) {
    if (entry.tab === active && (!active.maximized || active.maximized === pane)) {
      attentionPanes.delete(pane);
      changed = true;
    }
  }
  if (changed) renderAttention();
}

function attentionCount(tab) {
  let count = 0;
  for (const [pane, entry] of attentionPanes) if (entry.tab === tab && pane.isConnected) count++;
  return count;
}

function badge(holder, count, label) {
  let node = holder.querySelector(':scope > .badge');
  if (!count) { node?.remove(); return; }
  if (!node) {
    node = document.createElement('span');
    node.className = 'badge';
    holder.append(node);
  }
  node.textContent = count > 9 ? '9+' : String(count);
  node.setAttribute('aria-label', label);
}

// Badges show how many blocks need attention on each tab and in each workspace.
function renderAttention() {
  for (const pane of attentionPanes.keys()) if (!pane.isConnected) attentionPanes.delete(pane);
  for (const item of spaces) {
    let total = 0;
    for (const tab of item === space ? tabs : item.tabs) {
      const count = attentionCount(tab);
      total += count;
      badge(tab.label, count, count + (count === 1 ? ' block needs attention' : ' blocks need attention'));
      tab.label.parentElement.toggleAttribute('data-attention', Boolean(count));
    }
    const node = item.tabNode;
    if (node) {
      badge(node.querySelector('[role="tab"]'), total, total + (total === 1 ? ' block needs attention' : ' blocks need attention'));
      node.toggleAttribute('data-attention', Boolean(total));
    }
  }
}

function revealPane(pane) {
  for (const item of spaces) {
    const tab = (item === space ? tabs : item.tabs).find(candidate => candidate.page.contains(pane));
    if (!tab) continue;
    if (!tab.window) enterSpace(item);
    activate(tab, Boolean(tab.window));
    focusPane(tab, pane);
    clearSeenAttention();
    return;
  }
}

function initAttention() {
  window.addEventListener('focus', clearSeenAttention);
  document.addEventListener('visibilitychange', clearSeenAttention);
  window.jov.onNotificationClick(id => {
    const pane = toastTargets.get(id);
    toastTargets.delete(id);
    if (pane?.isConnected) requestAnimationFrame(() => revealPane(pane));
  });
}
