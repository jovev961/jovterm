'use strict';
// Type in several blocks (broadcast input): terminal blocks of one tab form a group, and what is typed in
// any of them goes to the others too. The group lives on the tab (`tab.broadcast`, a Set of pane ids), is
// never saved with the layout and never spans tabs. Only typed input is copied: keys, IME composition and
// pastes. Mouse and focus reports and the terminal's answers to queries belong to the screen they came from.

// Input counts as typed when it arrives this soon after a key, composition or paste event on the block.
// xterm sends composed text from a zero-delay timer after compositionend, so the window allows for that.
const broadcastTypedWindow = 150;

// Data xterm sends by itself rather than from a key: mouse reports (SGR, urxvt and X10), focus in and out,
// device attributes, mode and status reports, window reports, and OSC, DCS and APC replies. Alt+] and
// Alt+P send only two characters, so string replies must be longer and end in BEL or ST. A cursor position
// report without `?` looks like a modified F3 (`ESC [1;2R`) and is left to the typed-input window.
function isTerminalReply(data) {
  if (typeof data !== 'string' || data.length < 3 || data[0] !== '\x1b') return false;
  return /^\x1b\[<\d+;\d+;\d+[Mm]$/.test(data)
    || /^\x1b\[M[\s\S]{3}$/.test(data)
    || /^\x1b\[\d+;\d+;\d+M$/.test(data)
    || /^\x1b\[[IO]$/.test(data)
    || /^\x1b\[[?>=][\d;]*c$/.test(data)
    || /^\x1b\[\??[\d;]+\$y$/.test(data)
    || /^\x1b\[\?[\d;]+R$/.test(data)
    || /^\x1b\[\d*n$/.test(data)
    || /^\x1b\[\d+(?:;\d+)*t$/.test(data)
    || (data.length > 3 && /^\x1b[\]P_^]/.test(data) && /(?:\x07|\x1b\\)$/.test(data));
}

// The text of a bracketed paste, or undefined for anything else.
function unwrapBracketedPaste(data) {
  const start = '\x1b[200~';
  const end = '\x1b[201~';
  if (typeof data !== 'string' || !data.startsWith(start) || !data.endsWith(end) || data.length < start.length + end.length) return undefined;
  return data.slice(start.length, -end.length);
}

if (typeof module !== 'undefined') module.exports = { isTerminalReply, unwrapBracketedPaste, broadcastTypedWindow };

// True while input is being copied into other blocks, so their own input handlers do not copy it again.
let broadcastForwarding = false;

// Terminal blocks of a tab, in layout order. Serial blocks are not shell sessions and stay out.
function broadcastCandidates(tab) {
  return [...tab.page.querySelectorAll('.pane')].filter(pane => terminals.has(pane.dataset.id));
}

function broadcastGroup(tab) {
  return tab?.broadcast?.size >= 2 ? tab.broadcast : undefined;
}

// The sessions that receive a paste into `session`: its group, or the session alone.
function broadcastSessions(session) {
  const group = broadcastGroup(session?.tab);
  if (!group?.has(session.id)) return [session];
  return [...group].map(id => terminals.get(id)).filter(Boolean);
}

function setBroadcast(tab, ids) {
  const allowed = new Set(broadcastCandidates(tab).map(pane => pane.dataset.id));
  const chosen = new Set(ids.filter(id => allowed.has(id)));
  if (chosen.size < 2) return stopBroadcast(tab);
  const started = !broadcastGroup(tab);
  tab.broadcast = chosen;
  renderBroadcast(tab);
  report('Typing in ' + chosen.size + ' blocks' + (started ? '. Stop from a block header or press ' + shortcutLabel('Ctrl+Shift+I') + '.' : '.'), true);
}

// `quiet` when the group ends because its blocks closed, rather than by the user's choice.
function stopBroadcast(tab = active, quiet = false) {
  if (!tab?.broadcast) return;
  delete tab.broadcast;
  renderBroadcast(tab);
  if (!quiet) report('Stopped typing in several blocks.', true);
}

// A closed or replaced block leaves its group; one block alone is no group.
function leaveBroadcast(tab, id) {
  if (!tab?.broadcast?.delete(id)) return;
  if (tab.broadcast.size < 2) stopBroadcast(tab, true);
  else renderBroadcast(tab);
}

// Marks the chosen blocks: an accent rule along the header and a header tool that stops the group.
function renderBroadcast(tab) {
  const group = broadcastGroup(tab);
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const member = Boolean(group?.has(pane.dataset.id));
    pane.toggleAttribute('data-broadcast', member);
    let tool = pane.querySelector('.broadcast-tool');
    if (!member) {
      tool?.remove();
      continue;
    }
    if (!tool) {
      tool = toolButton('broadcast', 'Typing in several blocks', () => stopBroadcast(tab), true);
      tool.classList.add('broadcast-tool');
      tool.dataset.overflowOrder = '8';
      paneTools(pane).prepend(tool);
    }
    const label = 'Typing in ' + group.size + ' blocks. Click to stop.';
    tool.dataset.tooltip = label;
    tool.setAttribute('aria-label', label);
  }
  if (tab === active) renderBroadcastStatus();
}

function renderBroadcastStatus() {
  const status = $('broadcast-status');
  const group = broadcastGroup(active);
  status.hidden = !group;
  if (!group) return;
  status.replaceChildren(icon('broadcast'), document.createTextNode('Typing in ' + group.size + ' blocks'));
  status.title = 'Choose blocks or stop (' + shortcutLabel('Ctrl+Shift+I') + ')';
}

// Called from each terminal's input handler. Keys and pastes in a member go to every other member through
// that block's own terminal, so its command tracking, marks and start state apply as if typed there.
function forwardInput(session, data) {
  if (broadcastForwarding) return;
  const group = broadcastGroup(session.tab);
  if (!group?.has(session.id)) return;
  if (performance.now() - (session.typedAt ?? -Infinity) > broadcastTypedWindow || isTerminalReply(data)) return;
  // A paste is bracketed for the program in this block; each other block brackets it only if its own
  // program asks for that.
  const pasted = unwrapBracketedPaste(data);
  broadcastForwarding = true;
  try {
    for (const id of group) {
      const target = id !== session.id && terminals.get(id);
      if (!target) continue;
      if (pasted !== undefined) target.term.paste(pasted);
      else target.term.input(data, true);
    }
  } finally {
    broadcastForwarding = false;
  }
}

// Marks input on a terminal block as typed. Listeners capture on the block's host, ahead of xterm.
function watchTypedInput(host, session) {
  const typed = () => { session.typedAt = performance.now(); };
  for (const type of ['keydown', 'keypress', 'input', 'compositionend', 'paste']) host.addEventListener(type, typed, true);
}

let broadcastTab;

// The sheet lists the tab's terminal blocks; the focused block and current members start checked.
function openBroadcastSheet(tab = active) {
  if (!tab) return;
  const panes = broadcastCandidates(tab);
  if (panes.length < 2) {
    report('Open at least two terminal blocks in this tab to type in several at once.');
    return;
  }
  broadcastTab = tab;
  const group = broadcastGroup(tab);
  const rows = panes.map(pane => {
    const session = terminals.get(pane.dataset.id);
    const row = uiElement('label', 'broadcast-row');
    const box = uiElement('input');
    box.type = 'checkbox';
    box.name = 'broadcast-block';
    box.value = pane.dataset.id;
    box.checked = group ? group.has(pane.dataset.id) : true;
    const name = pane.querySelector('.pane-title > span')?.textContent || 'Terminal';
    const where = session.remote ? (session.remote.user ? session.remote.user + '@' : '') + session.remote.host
      : session.container ? session.container.name : session.directory || '';
    const text = uiElement('span', 'broadcast-name');
    text.append(uiElement('span', '', name));
    if (where) text.append(uiElement('small', '', where));
    const state = session.state !== 'running' ? uiElement('span', 'broadcast-state', session.state) : '';
    row.append(box, icon(session.icon || (session.remote ? 'remote' : session.container ? 'docker' : session.profile)), text);
    if (state) row.append(state);
    if (pane === tab.current) row.dataset.current = '';
    return row;
  });
  $('broadcast-list').replaceChildren(...rows);
  $('broadcast-stop').hidden = !group;
  $('broadcast-confirm').textContent = group ? 'Update' : 'Start';
  updateBroadcastSheet();
  $('broadcast-dialog').showModal();
  ($('broadcast-list').querySelector('[data-current] input') || $('broadcast-list').querySelector('input'))?.focus();
}

function chosenBroadcastIds() {
  return [...$('broadcast-list').querySelectorAll('input:checked')].map(box => box.value);
}

function updateBroadcastSheet() {
  const count = chosenBroadcastIds().length;
  $('broadcast-confirm').disabled = count < 2;
  $('broadcast-status-text').textContent = count < 2 ? 'Choose at least two blocks.' : count + ' blocks chosen.';
}

// The palette, the tab and block menus and Ctrl+Shift+I open the sheet; with a group running in the
// focused block's tab the same chord stops it.
function toggleBroadcast(tab = active) {
  if (broadcastGroup(tab)) stopBroadcast(tab);
  else openBroadcastSheet(tab);
}

function initBroadcast() {
  $('broadcast-list').addEventListener('change', updateBroadcastSheet);
  $('broadcast-confirm').onclick = () => {
    const tab = broadcastTab;
    const ids = chosenBroadcastIds();
    $('broadcast-dialog').close();
    if (tab && tabs.includes(tab)) setBroadcast(tab, ids);
    if (tab?.current) terminals.get(tab.current.dataset.id)?.term.focus();
  };
  $('broadcast-stop').onclick = () => {
    $('broadcast-dialog').close();
    if (broadcastTab) stopBroadcast(broadcastTab);
  };
  $('broadcast-dialog').addEventListener('close', () => { broadcastTab = undefined; });
  $('broadcast-status').onclick = () => openBroadcastSheet();
}
