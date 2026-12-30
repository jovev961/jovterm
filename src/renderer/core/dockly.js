'use strict';

// Dockly link (src/main/dockly-link.js): Dockly on this computer lists the terminals of every open workspace and
// can bring one forward. The renderer answers only when main asks, so nothing runs while the link is off or
// while Dockly is not looking. The list is plain metadata: names, folders, run state and attention, never
// terminal output. With their own switches (checked in main) Dockly may also read the last lines of one
// terminal, run an exited shell or finished block again, and open a Claude block (claude.js). Main cleans and
// bounds every answer again before it leaves the app.
let docklyStatus = { enabled: false, tail: false, actions: false, error: null, lastRequest: null };
// States after which the block's Run or Restart button may be pressed from Dockly. A restored block that
// waits for Run ('Ready') or an SSH block waiting to connect ('Disconnected') is left to the desk.
const docklyRestartable = ['Exited', 'Finished', 'Failed', 'Stopped'];

function docklyPane(tab, id) {
  return tab.page.querySelector('.pane[data-id="' + id + '"]');
}

function docklyWhere(session) {
  return session.container ? 'container' : session.remote ? 'ssh' : 'local';
}

function docklyKind(pane) {
  const type = workspaceWidgets.get(pane)?.record.type;
  return type === 'claude' ? 'claude' : type === 'command' ? 'command' : 'shell';
}

function docklyCanRestart(pane, session) {
  const control = pane.querySelector('.pane-restart');
  return Boolean(control && !control.hidden && docklyRestartable.includes(session.state));
}

function docklyFindPane(id) {
  for (const item of spaces) {
    for (const tab of item === space ? tabs : item.tabs) {
      const pane = docklyPane(tab, id);
      if (pane) return pane;
    }
  }
  return null;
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
          // Dockly knows a live app as a running one.
          run: (pane.dataset.run === 'live' ? 'running' : pane.dataset.run) || null,
          label: runs.get(pane)?.label || '',
          attention: entry ? { kind: entry.kind, message: entry.message, count: entry.count } : null,
          current: current && tab === active && tab.current === pane,
          kind: docklyKind(pane),
          claudeSession: session.claudeSession,
          since: ['running', 'live'].includes(pane.dataset.run) && runs.get(pane) ? (performance.now() - runs.get(pane).since) / 1000 : null,
          canRestart: docklyCanRestart(pane, session),
        });
      }
      attention += tabAttention;
      tabList.push({ id: tabId, title: tab.title, current: current && tab === active, attention: tabAttention });
    }
    workspaces.push({ id: item.id, name: item.name, project: projects.find(entry => entry.id === item.project)?.name || '', current, attention, tabs: tabList });
  }
  // Main drops the targets unless Dockly may start Claude.
  const named = id => projects.find(entry => entry.id === id)?.name || '';
  return { workspaces, terminals: list, targets: claudeTargets(), bookmarks: bookmarks.map(entry => ({ id: entry.id, name: entry.name, url: entry.url, project: named(entry.project) })) };
}

// The last lines a terminal shows, as plain text: from the last row with text back up to 20 rows.
function docklyTail(id) {
  const session = terminals.get(id);
  if (!session || !docklyFindPane(id)) return null;
  const buffer = session.term.buffer.active;
  let end = buffer.length - 1;
  while (end > 0 && !buffer.getLine(end)?.translateToString(true).trim()) end--;
  const lines = [];
  for (let row = Math.max(0, end - 19); row <= end; row++) lines.push(buffer.getLine(row)?.translateToString(true) || '');
  return lines;
}

// Presses the block's own Run or Restart button, as runBlock does for the focused block.
function docklyRestart(id) {
  const pane = docklyFindPane(id);
  const session = terminals.get(id);
  if (!pane || !session || !docklyCanRestart(pane, session)) return false;
  pane.querySelector('.pane-restart').click();
  return true;
}

function docklyAnswer(kind, payload) {
  if (kind === 'state') return docklyState();
  if (kind === 'tail') return docklyTail(payload);
  if (kind === 'restart') return docklyRestart(payload);
  if (kind === 'bookmark') {
    const entry = bookmarks.find(item => item.id === payload);
    if (!entry) return false;
    requestAnimationFrame(() => openBookmark(entry));
    return true;
  }
  if (kind === 'claude') {
    try { return { id: openClaude(payload) }; } catch (error) { return { error: error.message }; }
  }
  return null;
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
  for (const [id, key] of [['dockly-tail', 'tail'], ['dockly-actions', 'actions']]) {
    $(id).checked = status[key];
    $(id).disabled = !status.enabled;
  }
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
  for (const [id, key] of [['dockly-tail', 'tail'], ['dockly-actions', 'actions']]) {
    $(id).addEventListener('change', async event => {
      event.target.disabled = true;
      try { docklyStatus = await window.jov.docklyOption(key, event.target.checked); } catch (error) { report(error); }
      renderDockly();
    });
  }
  // Settings shows when Dockly last asked; read it again whenever the Phone page is shown.
  document.querySelector('[data-settings="phone"]')?.addEventListener('click', refreshDockly);
  window.jov.onDocklyAsk((requestId, kind, payload) => {
    let answer = null;
    try { answer = docklyAnswer(kind, payload); } catch {}
    window.jov.docklyAnswer(requestId, answer).catch(() => {});
  });
  window.jov.onDocklyFocus(id => {
    if (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)) docklyFocus(id);
  });
  refreshDockly();
}
