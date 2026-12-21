'use strict';

// Dockly link (src/main/dockly-link.js): Dockly on this computer lists the terminals of every open workspace and
// can bring one forward. The renderer answers only when main asks, so nothing runs while the link is off or
// while Dockly is not looking. The answer is plain metadata: names, folders, run state and attention, never
// terminal output. Main cleans and bounds it again before it leaves the app.
let docklyStatus = { enabled: false, error: null, lastRequest: null };

function docklyPane(tab, id) {
  return tab.page.querySelector('.pane[data-id="' + id + '"]');
}

function docklyWhere(session) {
  return session.container ? 'container' : session.remote ? 'ssh' : 'local';
}

// Tabs have no id of their own; Dockly gets one per tab for this run only (never saved), to group and focus by.
const docklyTabIds = new WeakMap();
function docklyTabId(tab) {
  let id = docklyTabIds.get(tab);
  if (!id) docklyTabIds.set(tab, id = crypto.randomUUID());
  return id;
}

function docklyState() {
  const workspaces = [];
  const list = [];
  for (const item of spaces) {
    const current = item === space;
    let attention = 0;
    const tabList = [];
    for (const tab of current ? tabs : item.tabs) {
      const tabId = docklyTabId(tab);
      let tabAttention = 0;
      for (const pane of tab.page.querySelectorAll('.pane[data-id]')) {
        const session = terminals.get(pane.dataset.id);
        if (!session) continue;
        const entry = attentionPanes.get(pane);
        if (entry) tabAttention++;
        list.push({
          id: session.id,
          tabId,
          workspace: item.name,
          tab: tab.title,
          name: session.name || pane.querySelector('.pane-title span')?.textContent || tab.title,
          directory: session.remote ? (session.remote.user ? session.remote.user + '@' : '') + session.remote.host : session.directory || '',
          where: docklyWhere(session),
          state: session.state,
          run: pane.dataset.run || null,
          label: runs.get(pane)?.label || '',
          attention: entry ? { kind: entry.kind, message: entry.message, count: entry.count } : null,
          current: current && tab === active && tab.current === pane,
        });
      }
      attention += tabAttention;
      tabList.push({ id: tabId, title: tab.title, current: current && tab === active, attention: tabAttention });
    }
    workspaces.push({ name: item.name, current, attention, tabs: tabList });
  }
  return { workspaces, terminals: list };
}

// A terminal id focuses that block; a tab id (from docklyTabId) switches to that tab as it was left.
function docklyFocus(id) {
  for (const item of spaces) {
    for (const tab of item === space ? tabs : item.tabs) {
      const pane = docklyPane(tab, id);
      if (pane) { requestAnimationFrame(() => revealPane(pane)); return; }
      if (docklyTabIds.get(tab) === id) {
        requestAnimationFrame(() => {
          enterSpace(item);
          activate(tab);
          clearSeenAttention();
        });
        return;
      }
    }
  }
}

const docklyTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function renderDockly() {
  const status = docklyStatus;
  $('dockly-link').checked = status.enabled;
  $('dockly-status').textContent = status.error ? 'Could not start: ' + status.error
    : !status.enabled ? 'Off.'
      : status.lastRequest ? 'On. Dockly last asked at ' + docklyTime.format(status.lastRequest) + '.'
        : 'On. Waiting for Dockly: add the JovTerm card to a page in Dockly\'s Settings.';
}

async function refreshDockly() {
  try { docklyStatus = await window.jov.docklyStatus(); renderDockly(); } catch (error) { report(error); }
}

function initDockly() {
  $('dockly-link').addEventListener('change', async event => {
    const on = event.target.checked;
    event.target.disabled = true;
    try { docklyStatus = await window.jov.docklyEnable(on); } catch (error) { report(error); }
    event.target.disabled = false;
    renderDockly();
  });
  // Settings shows when Dockly last asked; read it again whenever the Phone page is shown.
  document.querySelector('[data-settings="phone"]')?.addEventListener('click', refreshDockly);
  window.jov.onDocklyCollect(requestId => {
    let state = null;
    try { state = docklyState(); } catch {}
    window.jov.docklyCollectReply(requestId, state).catch(() => {});
  });
  window.jov.onDocklyFocus(id => {
    if (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)) docklyFocus(id);
  });
  refreshDockly();
}
