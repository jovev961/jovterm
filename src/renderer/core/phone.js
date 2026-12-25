'use strict';

// Phone access (src/main/share.js): Settings → Phone, the Share to Phone header tool on terminals, and the
// screen snapshots a phone receives when it opens a shared terminal. Nothing is shared until the user turns
// phone access on and then shares a terminal from its header.
let phoneStatus = { enabled: false, devices: [], shares: [], activity: [] };
const phoneSerializers = new Map();
const phoneTools = new Map();
let phoneExpiry;

const phoneModes = { off: 'Not shared', read: 'Read only', type: 'Can type' };

function phoneShareOf(id) {
  return phoneStatus.shares.find(share => share.id === id);
}

// The header tool of one terminal. It stays hidden while phone access is off.
function phoneShareTool(tab, pane, session, id) {
  const tool = toolButton('phone', 'Share to Phone', () => showPhoneShareMenu(tab, pane, session, id, tool), false);
  tool.classList.add('phone-tool');
  phoneTools.set(id, { tool, tab, pane, session });
  updatePhoneTool(id);
  return tool;
}

function forgetPhoneTool(id) {
  phoneTools.delete(id);
  phoneSerializers.delete(id);
}

function updatePhoneTool(id) {
  const entry = phoneTools.get(id);
  if (!entry) return;
  const share = phoneShareOf(id);
  entry.tool.hidden = !phoneStatus.enabled;
  entry.tool.setAttribute('aria-pressed', String(Boolean(share)));
  entry.tool.dataset.phone = share?.mode || '';
  const watching = share?.viewers ? ' · ' + share.viewers + ' watching' : '';
  const label = share ? 'Shared to phone: ' + phoneModes[share.mode] + watching : 'Share to Phone';
  entry.tool.dataset.tooltip = label;
  entry.tool.setAttribute('aria-label', label);
}

function showPhoneShareMenu(tab, pane, session, id, anchor) {
  const current = phoneShareOf(id)?.mode || 'off';
  const rows = Object.entries(phoneModes).map(([mode, label]) => {
    const row = actionRow(mode === 'off' ? 'close' : mode === 'read' ? 'eye' : 'edit', label, () => setPhoneShare(tab, pane, session, id, mode),
      mode === 'type' ? 'Paired phones can type into this terminal' : mode === 'read' ? 'Paired phones can watch' : '');
    if (mode === current) row.setAttribute('aria-current', 'true');
    return row;
  });
  rows.push(actionRow('settings', 'Phone Settings…', () => openPhoneSettings()));
  const box = anchor.getBoundingClientRect();
  showMenu($('widget-menu'), rows, box.left, box.bottom + 2);
}

// What the phone shows behind the terminal: the tab's own background or the default one, as the desktop
// fits, turns and dims it, the terminal fill's opacity, and the terminal colors (opaque; the phone applies
// the opacity itself).
function phoneLook(tab) {
  const media = tab.media === 'none' ? '' : tab.media || settings.backgroundMedia || '';
  const theme = { ...terminalTheme, background: String(terminalTheme.background || '').slice(0, 7) };
  return {
    media, fit: settings.backgroundFit, rotate: Number(settings.mediaRotation[media]) || 0,
    dim: settings.backgroundDim, opacity: settings.backgroundOpacity, theme,
    chrome: getComputedStyle(document.documentElement).getPropertyValue('--chrome').trim(),
    unicode: settings.unicode11 ? '11' : '6',
  };
}

function phoneDetails(tab, pane, session) {
  const title = session.name || pane.querySelector('.pane-title span')?.textContent || tab.title;
  return { title, directory: session.directory || '', look: phoneLook(tab) };
}

async function setPhoneShare(tab, pane, session, id, mode) {
  try {
    const details = phoneDetails(tab, pane, session);
    phoneStatus = await window.jov.shareSet(id, mode, details);
    const entry = phoneTools.get(id);
    if (entry) entry.sentLook = JSON.stringify(details.look);
    renderPhone();
  } catch (error) {
    report(error);
  }
}

// Background, opacity or theme changed on the desktop: shared terminals whose look changed send it again.
let phoneLookTimer;
function queuePhoneLook() {
  if (!phoneStatus.shares?.length) return;
  clearTimeout(phoneLookTimer);
  phoneLookTimer = setTimeout(() => {
    for (const share of phoneStatus.shares) {
      const entry = phoneTools.get(share.id);
      if (!entry) continue;
      const look = JSON.stringify(phoneLook(entry.tab));
      if (look !== entry.sentLook) setPhoneShare(entry.tab, entry.pane, entry.session, share.id, share.mode);
    }
  }, 250);
}

// The phone gets the screen and the last 500 lines as the desktop's xterm shows them, after every write the
// desktop received before the request, so the live output that follows continues exactly where it ends.
function replyPhoneSnapshot(id, requestId) {
  const session = terminals.get(id);
  if (!session?.term) {
    window.jov.shareSnapshotReply(requestId, null).catch(() => {});
    return;
  }
  let serializer = phoneSerializers.get(id);
  if (!serializer) {
    serializer = new SerializeAddon.SerializeAddon();
    session.term.loadAddon(serializer);
    phoneSerializers.set(id, serializer);
  }
  session.term.write('', () => {
    let screen = null;
    try { screen = serializer.serialize({ scrollback: 500 }); } catch {}
    window.jov.shareSnapshotReply(requestId, screen && screen.length <= 4 * 1024 * 1024 ? screen : null).catch(() => {});
  });
}

function openPhoneSettings() {
  openSettings('phone');
}

function drawPhoneCode(matrix) {
  const canvas = $('phone-qr');
  const quiet = 4;
  const size = matrix.length + quiet * 2;
  const scale = Math.max(2, Math.floor(232 / size));
  canvas.width = canvas.height = size * scale;
  const context = canvas.getContext('2d');
  // A QR code needs dark modules on a light field in every theme.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000000';
  matrix.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '1') context.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  });
}

async function pairPhone() {
  try {
    const code = await window.jov.sharePair();
    drawPhoneCode(code.matrix);
    $('phone-url').textContent = code.url;
    $('phone-code-note').textContent = code.local
      ? 'Tailscale is not publishing yet, so this address works only in a browser on this computer.'
      : 'Scan with the Camera app on your iPhone or iPad, then open the link. Add it to the Home Screen from the Share menu.';
    $('phone-code').hidden = false;
    clearInterval(phoneExpiry);
    const tick = () => {
      const left = Math.max(0, Math.round((code.expires - Date.now()) / 1000));
      $('phone-expiry').textContent = left ? 'Valid for ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ', once.' : 'Expired. Pair again for a new code.';
      if (!left) { clearInterval(phoneExpiry); $('phone-qr').classList.add('expired'); }
    };
    $('phone-qr').classList.remove('expired');
    tick();
    phoneExpiry = setInterval(tick, 1000);
  } catch (error) {
    report(error);
  }
}

function hidePhoneCode() {
  clearInterval(phoneExpiry);
  $('phone-code').hidden = true;
}

const phoneTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const phoneActivityText = { paired: 'paired', watching: 'opened', left: 'closed', revoked: 'was revoked' };

function tailscaleText(state) {
  if (!phoneStatus.enabled) return 'Off. Turn on phone access to publish shared terminals to your tailnet.';
  if (!state) return 'Checking…';
  if (state.state === 'running') return 'Published at ' + state.url + ' for ' + (state.login || 'your login') + ' only.';
  if (state.state === 'missing') return 'Tailscale is not installed. Install it on this computer and your phone, sign in to both, then Check Again.';
  return state.error || 'Tailscale is not running.';
}

function renderPhone() {
  const status = phoneStatus;
  document.documentElement.toggleAttribute('data-phone', status.enabled);
  $('phone-access').checked = status.enabled;
  $('phone-tailscale').textContent = tailscaleText(status.tailscale);
  $('phone-pair').disabled = $('phone-refresh').disabled = !status.enabled;
  $('phone-serve').hidden = status.tailscale?.state !== 'needs-serve';
  if (!status.enabled) hidePhoneCode();
  $('phone-devices').replaceChildren(...(status.devices.length ? status.devices.map(device => {
    const row = uiElement('li', 'setting-row');
    const label = uiElement('span', '', device.name);
    label.append(uiElement('small', '', 'Paired at ' + phoneTime.format(device.paired) + (device.watching ? ' · watching now' : ' · last seen ' + phoneTime.format(device.lastSeen))));
    const revoke = Object.assign(button('Revoke', async () => {
      try { phoneStatus = await window.jov.shareRevoke(device.id); renderPhone(); } catch (error) { report(error); }
    }), { className: 'danger' });
    const controls = uiElement('span', 'setting-controls');
    controls.append(revoke);
    row.append(label, controls);
    return row;
  }) : [uiElement('li', 'phone-empty', 'No paired devices. Pairing ends when JovTerm quits.')]));
  $('phone-activity').replaceChildren(...(status.activity.length ? status.activity.map(entry => {
    const line = uiElement('li', 'phone-event', phoneTime.format(entry.time) + '  ' + entry.device + ' ' + phoneActivityText[entry.kind] + (entry.title ? ' ' + entry.title : ''));
    return line;
  }) : [uiElement('li', 'phone-empty', 'Nothing yet.')]));
  for (const id of phoneTools.keys()) updatePhoneTool(id);
}

async function refreshPhone() {
  try { phoneStatus = await window.jov.shareStatus(); renderPhone(); } catch (error) { report(error); }
}

function initPhone() {
  $('phone-access').addEventListener('change', async event => {
    const on = event.target.checked;
    event.target.disabled = true;
    try { phoneStatus = await window.jov.shareEnable(on); } catch (error) { report(error); await refreshPhone(); }
    event.target.disabled = false;
    renderPhone();
  });
  $('phone-pair').onclick = pairPhone;
  $('phone-serve').onclick = () => window.jov.shareOpenServeLink().catch(report);
  $('phone-refresh').onclick = async () => {
    try { phoneStatus = await window.jov.shareRefresh(); renderPhone(); } catch (error) { report(error); }
  };
  $('preferences').addEventListener('close', hidePhoneCode);
  window.jov.onShareChanged(refreshPhone);
  window.jov.onShareSnapshot(replyPhoneSnapshot);
  window.jov.onShareActivity((id, kind) => {
    const entry = phoneTools.get(id);
    if (kind === 'viewers') refreshPhone();
    if (kind === 'typing' && entry) {
      entry.tool.classList.add('phone-typing');
      clearTimeout(entry.typingTimer);
      entry.typingTimer = setTimeout(() => entry.tool.classList.remove('phone-typing'), 2500);
    }
  });
  refreshPhone();
}
