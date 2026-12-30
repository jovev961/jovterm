'use strict';
// JovTerm on a phone: pair once with the code from the desktop, list the terminals the user shared, watch one
// over Server-Sent Events and, when it is shared as "Can type", send keystrokes. The terminal keeps the
// desktop's size; the desktop owns resizing. Everything shown comes from the terminal stream or plain text.
const $ = id => document.getElementById(id);
const palettes = {
  dark: {
    background: '#16171c', foreground: '#ecedf3', cursor: '#bdc6ff', selectionBackground: '#bdc6ff55',
    black: '#15181a', red: '#eb8e87', green: '#a6c990', yellow: '#e6bf82', blue: '#9abaf0', magenta: '#c6a8e3', cyan: '#8bcac6', white: '#ced4d1',
    brightBlack: '#828d91', brightRed: '#eb8e87', brightGreen: '#a6c990', brightYellow: '#e6bf82', brightBlue: '#9abaf0', brightMagenta: '#c6a8e3', brightCyan: '#8bcac6', brightWhite: '#ffffff',
  },
  light: {
    background: '#f9f9fc', foreground: '#252937', cursor: '#444e98', selectionBackground: '#444e9844',
    black: '#282d2c', red: '#a1302b', green: '#386226', yellow: '#73531b', blue: '#2c5490', magenta: '#75418d', cyan: '#256b6b', white: '#5a625f',
    brightBlack: '#646d68', brightRed: '#a1302b', brightGreen: '#386226', brightYellow: '#73531b', brightBlue: '#2c5490', brightMagenta: '#75418d', brightCyan: '#256b6b', brightWhite: '#202824',
  },
};
const scheme = matchMedia('(prefers-color-scheme: light)');
const keySequences = { esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D' };

let term;
let stream;
let current;
let mode = 'read';
let ctrl = false;
let fontSize = Number(localStorage.getItem('fontSize')) || 11;
let sending = Promise.resolve();
let listTimer;
let retryTimer;
let hiddenAt = 0;
// The terminal the page showed last. Closing the page and coming back opens it again while it is still shared.
let resume = localStorage.getItem('terminal');

function message(text, tone) {
  $('message').textContent = text;
  if (tone) $('message').dataset.tone = tone;
  else delete $('message').dataset.tone;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options, credentials: 'same-origin', cache: 'no-store',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), 'X-JovTerm': '1', ...options.headers },
  });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.error || 'The computer did not answer.'), { status: response.status });
  return body;
}

// The pairing code arrives in the address's fragment, which never reaches a server log; it is removed at once.
async function pairFromAddress() {
  const code = /^#pair=([\w-]{20,64})$/.exec(location.hash)?.[1];
  if (!code) return;
  history.replaceState(null, '', '/');
  message('Pairing…');
  try {
    const result = await api('/api/pair', { method: 'POST', body: JSON.stringify({ code }) });
    message('Paired as ' + result.name + '.');
  } catch (error) {
    // An old link opened again on a phone that is already paired.
    if (await api('/api/sessions').catch(() => null)) return;
    message(error.message, 'error');
    throw error;
  }
}

function showList() {
  current = undefined;
  clearTimeout(retryTimer);
  stream?.close();
  stream = undefined;
  term?.dispose();
  term = undefined;
  $('latest').hidden = true;
  applyLook(null);
  $('terminal-view').hidden = true;
  $('list-view').hidden = false;
  $('keys').hidden = true;
  document.body.classList.remove('in-terminal');
  $('back').hidden = $('view').hidden = $('badge').hidden = true;
  showViewTools(false);
  setImmersive(false);
  $('title').textContent = 'Shared terminals';
  document.title = 'JovTerm';
  loadList();
}

async function loadList() {
  clearTimeout(listTimer);
  if (current) return;
  try {
    const { device, shares } = await api('/api/sessions');
    if (current) return;
    const last = shares.find(share => share.id === resume);
    resume = null;
    if (last) return openShare(last);
    const items = shares.map(share => {
      const item = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      const name = document.createElement('strong');
      name.textContent = share.title;
      const detail = document.createElement('small');
      detail.textContent = (share.mode === 'type' ? 'Can type' : 'Read only') + ' · ' + share.cols + ' × ' + share.rows + (share.directory ? ' · ' + share.directory : '');
      open.append(name, detail);
      open.onclick = () => openShare(share);
      item.append(open);
      return item;
    });
    $('shares').replaceChildren(...items);
    message(shares.length ? device + ' · tap a terminal to open it.' : 'Nothing is shared yet. On the computer, choose Share to Phone in a terminal\'s header.');
  } catch (error) {
    $('shares').replaceChildren();
    message(error.status === 401 ? 'This device is not paired. On the computer, open Settings → Phone → Pair a Phone and scan the code.' : error.message, 'error');
    if (error.status === 401) return;
  }
  if (document.visibilityState === 'visible') listTimer = setTimeout(loadList, 8000);
}

// The desktop's look for this terminal: its colors, and its background image or video behind a terminal fill
// as see-through as on the desktop. Without one from the desktop, the phone's light or dark palette.
let look = null;
function terminalTheme() {
  const base = look?.theme?.foreground ? { ...palettes.dark, ...look.theme } : palettes[scheme.matches ? 'light' : 'dark'];
  return look?.media && backgroundMode !== 'off' ? { ...base, background: '#00000000' } : base;
}

// How the phone shows the desktop's background: readable (blurred, a strong fill), as on the desktop, or off.
const backgroundModes = { readable: 'Readable', desktop: 'As on Mac', off: 'Off' };
let backgroundMode = Object.hasOwn(backgroundModes, localStorage.getItem('background')) ? localStorage.getItem('background') : 'readable';

function applyLook(next = look) {
  const previous = $('backdrop').dataset.source || '';
  look = next && typeof next === 'object' ? next : null;
  $('bg-mode').hidden = !look?.media;
  $('bg-mode').textContent = 'Background: ' + backgroundModes[backgroundMode];
  const media = backgroundMode === 'off' ? null : look?.media || null;
  const view = $('terminal-view');
  const backdrop = $('backdrop');
  view.classList.toggle('with-look', Boolean(look?.theme?.foreground));
  view.classList.toggle('with-backdrop', Boolean(media));
  view.dataset.bg = backgroundMode;
  view.style.setProperty('--look-bg', (look?.theme?.background || palettes.dark.background).slice(0, 7));
  const opacity = look?.opacity ?? 100;
  view.style.setProperty('--look-alpha', (backgroundMode === 'readable' ? Math.max(opacity, 85) : opacity) + '%');
  view.style.setProperty('--look-dim', (look?.dim ?? 0) + '%');
  view.style.setProperty('--look-chrome', look?.chrome || '#0d0e12');
  backdrop.dataset.fit = look?.fit || 'cover';
  backdrop.dataset.rotate = String(look?.rotate || 0);
  backdrop.hidden = !media;
  if ((media || '') !== previous) {
    backdrop.dataset.source = media || '';
    if (!media) backdrop.replaceChildren();
    else if (look.kind === 'video') {
      const video = document.createElement('video');
      Object.assign(video, { muted: true, loop: true, playsInline: true, autoplay: true, preload: 'auto' });
      video.setAttribute('playsinline', '');
      video.setAttribute('muted', '');
      video.src = media;
      backdrop.replaceChildren(video);
      video.play().catch(() => {});
    } else {
      const image = document.createElement('div');
      image.style.backgroundImage = 'url("' + media + '")';
      backdrop.replaceChildren(image);
    }
  }
  if (term) {
    term.options.theme = terminalTheme();
    setWidths();
  }
}

// Wide characters take the cells the desktop gives them (Unicode 11 unless turned off there).
function setWidths() {
  const version = look?.unicode === '6' ? '6' : '11';
  if (term && term.unicode.activeVersion !== version) term.unicode.activeVersion = version;
}

// A background video plays only while the page is visible.
document.addEventListener('visibilitychange', () => {
  const video = $('backdrop').querySelector('video');
  if (video) document.visibilityState === 'visible' ? video.play().catch(() => {}) : video.pause();
});

function setMode(value) {
  mode = value === 'type' ? 'type' : 'read';
  $('badge').textContent = mode === 'type' ? 'Can type' : 'Read only';
  $('badge').dataset.mode = mode;
  $('badge').hidden = false;
  $('keys').hidden = mode !== 'type';
  if (term) term.options.disableStdin = mode !== 'type';
}

function state(text) {
  $('state').textContent = text || '';
  $('state').hidden = !text;
}

function send(data) {
  if (mode !== 'type' || !current) return;
  const id = current.id;
  // In order, one request at a time; a failure is shown and later keys still go.
  sending = sending.then(() => api('/api/input/' + id, { method: 'POST', body: JSON.stringify({ data }) }))
    .then(() => { if ($('state').dataset.input) { delete $('state').dataset.input; state(''); } })
    .catch(error => { $('state').dataset.input = '1'; state(error.message); });
}

function openShare(share) {
  clearTimeout(listTimer);
  current = share;
  localStorage.setItem('terminal', share.id);
  $('list-view').hidden = true;
  $('terminal-view').hidden = false;
  document.body.classList.add('in-terminal');
  $('back').hidden = $('view').hidden = false;
  $('title').textContent = share.title;
  document.title = share.title + ' · JovTerm';
  term = new Terminal({
    cols: share.cols, rows: share.rows, fontSize, scrollback: 2000, cursorBlink: false,
    fontFamily: 'ui-monospace, Menlo, "JovTerm Symbols", monospace', theme: terminalTheme(), disableStdin: true, allowTransparency: true,
    // Unicode widths are a proposed xterm API.
    allowProposedApi: true,
  });
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  setWidths();
  term.open($('screen'));
  $('screen').scrollTop = 0;
  term.onScroll(updateLatest);
  term.onWriteParsed(() => { updateLatest(); followCursor(); });
  term.onResize(() => requestAnimationFrame(followCursor));
  document.fonts.load('12px "JovTerm Symbols"').then(() => { if (term) term.refresh(0, term.rows - 1); }).catch(() => {});
  term.onData(data => {
    if (ctrl && data.length === 1 && /[a-z@[\\\]^_ ]/i.test(data)) {
      data = String.fromCharCode(data.toUpperCase().charCodeAt(0) & 31);
      setCtrl(false);
    }
    send(data);
  });
  setMode(share.mode);
  state('Connecting…');
  connect(share);
}

function endTerminal(text) {
  clearTimeout(retryTimer);
  stream?.close();
  localStorage.removeItem('terminal');
  state(text);
  $('keys').hidden = true;
  if (term) term.options.disableStdin = true;
}

// Streams the terminal; the server starts every stream with a fresh snapshot, so connecting again loses nothing.
function connect(share) {
  clearTimeout(retryTimer);
  stream?.close();
  stream = new EventSource('/api/attach/' + share.id);
  const parse = event => { try { return JSON.parse(event.data); } catch { return null; } };
  stream.addEventListener('hello', event => {
    const hello = parse(event);
    if (!hello) return;
    setMode(hello.mode);
    applyLook(hello.look);
    term.resize(hello.cols, hello.rows);
  });
  stream.addEventListener('snapshot', event => {
    const snapshot = parse(event);
    if (!snapshot) return;
    term.reset();
    if (snapshot.cols && snapshot.rows) term.resize(snapshot.cols, snapshot.rows);
    term.write(snapshot.screen || '');
    state('');
  });
  stream.addEventListener('data', event => {
    const data = parse(event);
    if (typeof data === 'string') term.write(data);
  });
  stream.addEventListener('resize', event => {
    const size = parse(event);
    if (size) term.resize(size.cols, size.rows);
  });
  stream.addEventListener('mode', event => setMode(parse(event)?.mode));
  stream.addEventListener('look', event => applyLook(parse(event)));
  stream.addEventListener('end', event => {
    const reason = parse(event)?.reason;
    endTerminal(reason === 'closed' ? 'This terminal closed on the computer.' : 'The computer stopped sharing this terminal.');
  });
  // EventSource reconnects by itself after a dropped connection, but gives up after an error answer, such as
  // Tailscale's while the computer sleeps. Then the page keeps trying.
  stream.onerror = () => {
    state('Reconnecting…');
    if (stream?.readyState === EventSource.CLOSED) retryTimer = setTimeout(() => reconnect(share), 3000);
  };
}

async function reconnect(share) {
  clearTimeout(retryTimer);
  // A page out of sight waits; it tries again as soon as it is seen.
  if (current !== share || document.visibilityState !== 'visible') return;
  try {
    const { shares } = await api('/api/sessions');
    if (current !== share) return;
    if (shares.some(entry => entry.id === share.id)) connect(share);
    else endTerminal('The computer stopped sharing this terminal.');
  } catch (error) {
    if (current !== share) return;
    if (error.status === 401) endTerminal('This device is not paired any more. On the computer, open Settings → Phone → Pair a Phone and scan the code.');
    else retryTimer = setTimeout(() => reconnect(share), 3000);
  }
}

function setCtrl(on) {
  ctrl = on;
  document.querySelector('[data-key="ctrl"]').setAttribute('aria-pressed', String(on));
}

const minimumSize = 5;
const maximumSize = 28;
let zoomTimer;

function setFontSize(value, announce) {
  fontSize = Math.round(Math.max(minimumSize, Math.min(maximumSize, value)) * 2) / 2;
  localStorage.setItem('fontSize', String(fontSize));
  if (term) term.options.fontSize = fontSize;
  $('size').textContent = fontSize + ' pt';
  if (announce) {
    $('zoom-level').textContent = fontSize + ' pt';
    $('zoom-level').hidden = false;
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => { $('zoom-level').hidden = true; }, 700);
  }
}

function zoom(step) { setFontSize(fontSize + step, true); }

// The text size at which the desktop's columns fill the phone's width.
// Character widths do not scale exactly with the size, so it measures again and steps down until it fits.
// A terminal too wide even at the smallest size keeps that size and pans.
function fitWidth(tries = 6) {
  const screen = term?.element?.querySelector('.xterm-screen');
  if (!screen?.clientWidth) return;
  const available = $('screen').clientWidth - 12;
  const next = Math.floor(fontSize * available / screen.clientWidth * 2) / 2;
  setFontSize(screen.clientWidth > available ? Math.min(next, fontSize - 0.5) : next, true);
  if (tries > 1 && fontSize > minimumSize) {
    requestAnimationFrame(() => {
      const measured = term?.element?.querySelector('.xterm-screen');
      if (measured && measured.clientWidth > available) fitWidth(tries - 1);
    });
  }
}

function showViewTools(open) {
  $('view-tools').hidden = !open;
  $('view').setAttribute('aria-expanded', String(open));
}

// iPadOS can put the page in true full screen; iPhone Safari cannot, so there the page hides its own bars, and
// opening JovTerm from the Home Screen also removes Safari's.
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function setImmersive(on) {
  document.body.classList.toggle('immersive', on);
  $('exit-full').hidden = !on;
  $('fullscreen').textContent = on ? 'Exit full screen' : 'Full screen';
  if (!on && fullscreenElement()) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
}

function enterFullscreen() {
  showViewTools(false);
  setImmersive(true);
  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  if (request && (document.fullscreenEnabled || document.webkitFullscreenEnabled)) {
    Promise.resolve(request.call(root)).catch(() => {});
  } else if (!navigator.standalone && !localStorage.getItem('homeTip')) {
    localStorage.setItem('homeTip', '1');
    state('Tip: Share → Add to Home Screen opens JovTerm without Safari\'s bars.');
    setTimeout(() => { if ($('state').textContent.startsWith('Tip:')) state(''); }, 5000);
  }
}

for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(name, () => { if (!fullscreenElement() && document.body.classList.contains('immersive')) setImmersive(false); });
}

// Touch scrolling. iOS sends touches, and xterm.js scrolls its history only for the wheel, so a vertical swipe
// scrolls the history here, with momentum; a horizontal one is left to the page, which pans across a terminal
// wider than the phone. Full-screen programs (vim, less, htop) have no history: in a "Can type" share a swipe
// sends arrow keys there instead, as desktop terminals do for the wheel.
const touch = { active: false, axis: null, x: 0, y: 0, rest: 0, velocity: 0, time: 0, frame: 0 };

function lineHeight() {
  const screen = term?.element?.querySelector('.xterm-screen');
  return screen && term.rows ? screen.clientHeight / term.rows : 16;
}

function scrollBy(lines) {
  if (!term || !lines) return;
  if (term.buffer.active.type === 'alternate') {
    if (mode === 'type') send((lines < 0 ? '\x1b[A' : '\x1b[B').repeat(Math.min(Math.abs(lines), 5)));
    return;
  }
  term.scrollLines(lines);
}

// The terminal keeps the desktop's rows, often more than the phone shows, so the page scrolls over them too.
// One swipe moves through both, in order: older history above the rows, the rows, then the live end. A positive
// distance moves toward newer lines (down).
function panBy(pixels) {
  if (!term || !pixels) return;
  const screen = $('screen');
  const buffer = term.buffer.active;
  const roomBelow = screen.scrollHeight - screen.clientHeight - screen.scrollTop;
  if (pixels > 0) {
    // Newer: history first, back to the live end, then down over the rows.
    if (buffer.type === 'normal' && buffer.viewportY < buffer.baseY) touch.rest += pixels;
    else if (roomBelow > 0) { screen.scrollTop += Math.min(pixels, roomBelow); return; }
    else if (buffer.type === 'alternate') touch.rest += pixels;
    else return;
  } else {
    // Older: up over the rows first, then into the history.
    if (screen.scrollTop > 0) { screen.scrollTop -= Math.min(-pixels, screen.scrollTop); return; }
    touch.rest += pixels;
  }
  const lines = Math.trunc(touch.rest / lineHeight());
  if (lines) { touch.rest -= lines * lineHeight(); scrollBy(lines); }
}

// Keeps the cursor row on screen while the view is at the live end, so the command line stays in sight.
function followCursor() {
  const buffer = term?.buffer.active;
  if (!buffer || touch.active || touch.frame || buffer.viewportY < buffer.baseY) return;
  const screen = $('screen');
  const height = lineHeight();
  const top = 6 + buffer.cursorY * height;
  if (top + height > screen.scrollTop + screen.clientHeight) screen.scrollTop = top + height + 6 - screen.clientHeight;
  else if (top < screen.scrollTop) screen.scrollTop = Math.max(0, top - 6);
}

function glide() {
  touch.velocity *= 0.94;
  if (Math.abs(touch.velocity) < 0.02 || !term) { touch.frame = 0; return; }
  panBy(touch.velocity * 16);
  touch.frame = requestAnimationFrame(glide);
}

// Two fingers change the text size instead of zooming the whole page.
const pinch = { active: false, distance: 0, size: 0 };
const spread = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

$('screen').addEventListener('touchstart', event => {
  if (event.touches.length === 2) {
    touch.active = false;
    cancelAnimationFrame(touch.frame);
    Object.assign(pinch, { active: true, distance: spread(event.touches), size: fontSize });
    return;
  }
  if (event.touches.length !== 1) { touch.active = false; return; }
  cancelAnimationFrame(touch.frame);
  touch.frame = 0;
  Object.assign(touch, { active: true, axis: null, x: event.touches[0].clientX, y: event.touches[0].clientY, rest: 0, velocity: 0, time: event.timeStamp });
}, { passive: true });

$('screen').addEventListener('touchmove', event => {
  if (pinch.active && event.touches.length === 2) {
    event.preventDefault();
    const size = pinch.size * spread(event.touches) / pinch.distance;
    if (Math.abs(size - fontSize) >= 0.5) setFontSize(size, true);
    return;
  }
  if (!touch.active || event.touches.length !== 1) return;
  const { clientX, clientY } = event.touches[0];
  const dx = clientX - touch.x;
  const dy = clientY - touch.y;
  touch.axis ??= Math.abs(dy) > 6 || Math.abs(dx) > 6 ? (Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x') : null;
  if (touch.axis !== 'y') return;
  event.preventDefault();
  // Dragging down shows older lines, like any list on iOS.
  const elapsed = Math.max(1, event.timeStamp - touch.time);
  touch.velocity = 0.8 * (-dy / elapsed) + 0.2 * touch.velocity;
  touch.time = event.timeStamp;
  touch.x = clientX;
  touch.y = clientY;
  panBy(-dy);
}, { passive: false });

$('screen').addEventListener('touchend', event => {
  if (event.touches.length < 2) pinch.active = false;
  if (touch.active && touch.axis === 'y' && Math.abs(touch.velocity) > 0.1) touch.frame = requestAnimationFrame(glide);
  touch.active = false;
}, { passive: true });

function updateLatest() {
  const buffer = term?.buffer.active;
  $('latest').hidden = !buffer || buffer.type === 'alternate' || buffer.viewportY >= buffer.baseY;
}

$('latest').onclick = () => { cancelAnimationFrame(touch.frame); touch.frame = 0; term?.scrollToBottom(); updateLatest(); followCursor(); };
$('back').onclick = () => { localStorage.removeItem('terminal'); showList(); };
$('smaller').onclick = () => zoom(-1);
$('larger').onclick = () => zoom(1);
$('fit').onclick = fitWidth;
// The iOS keyboard covers the page without resizing it; the page takes the visible height instead.
if (window.visualViewport) {
  const fitViewport = () => {
    document.body.style.height = visualViewport.height + 'px';
    window.scrollTo(0, 0);
    requestAnimationFrame(followCursor);
  };
  visualViewport.addEventListener('resize', fitViewport);
  visualViewport.addEventListener('scroll', () => window.scrollTo(0, 0));
}
$('bg-mode').onclick = () => {
  const names = Object.keys(backgroundModes);
  backgroundMode = names[(names.indexOf(backgroundMode) + 1) % names.length];
  localStorage.setItem('background', backgroundMode);
  applyLook();
};
$('view').onclick = () => showViewTools($('view-tools').hidden);
$('fullscreen').onclick = () => (document.body.classList.contains('immersive') ? setImmersive(false) : enterFullscreen());
$('exit-full').onclick = () => setImmersive(false);
// Safari's own pinch zoom of the page would fight the terminal's.
for (const name of ['gesturestart', 'gesturechange']) $('screen').addEventListener(name, event => event.preventDefault());
setFontSize(fontSize);
$('keys').addEventListener('click', event => {
  const key = event.target.closest('button')?.dataset.key;
  if (!key || !term) return;
  if (key === 'ctrl') setCtrl(!ctrl);
  else if (key === 'keyboard') term.focus();
  else send(keySequences[key] ?? key);
});
scheme.addEventListener('change', () => { if (term) term.options.theme = terminalTheme(); });
// Back in sight: the list is read again. A terminal's stream may have died unnoticed while the phone slept, so after
// a while away it is opened again.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
  if (!current) loadList();
  else if (localStorage.getItem('terminal') === current.id && (stream?.readyState !== EventSource.OPEN || Date.now() - hiddenAt > 15000)) reconnect(current);
});

pairFromAddress().then(showList, () => {});
