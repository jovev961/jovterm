// Signal effects (docs/plans/UI-PLAN.md): the Effects level, the selection pill that slides along the two
// tab rows, and the run light that shows a block's command running, passing or failing. Every style these
// drive is behind `data-fx` in style.css, so Effects: Off keeps the still interface.
const effectLevels = ['full', 'subtle', 'off'];

function effectLevel(value) {
  return effectLevels.includes(value) ? value : 'full';
}

function applyEffects() {
  document.documentElement.dataset.fx = settings.effects;
  for (const { cards } of terminals.values()) cards?.refresh();
  queueTabPills();
}

// One pill per tab row sits behind the selected item and slides when the selection changes. The row gets
// the item's place and color as custom properties; style.css draws and animates the pill.
let pillFrame = 0;
function placeTabPills() {
  pillFrame = 0;
  if (settings.effects === 'off') return;
  for (const strip of [$('space-tabs'), $('tabs')]) {
    // The tab row also holds the hidden tabs of the other workspaces, each with its own selected one.
    const item = [...strip.querySelectorAll(':scope > :has(> [aria-selected="true"])')].find(node => node.offsetWidth);
    if (!item) {
      strip.style.setProperty('--pill-w', '0px');
      continue;
    }
    strip.style.setProperty('--pill-x', item.offsetLeft + 2 + 'px');
    strip.style.setProperty('--pill-w', item.offsetWidth - 4 + 'px');
    strip.style.setProperty('--pill-rule', getComputedStyle(item).getPropertyValue('--rule').trim() || 'var(--accent)');
    // The first placement appears in place; later ones slide.
    if (!strip.hasAttribute('data-pill')) requestAnimationFrame(() => strip.setAttribute('data-pill', ''));
  }
}

function queueTabPills() {
  if (!pillFrame) pillFrame = requestAnimationFrame(placeTabPills);
}

// The rows live as long as the window, so these observers are never released. They fire only when tabs
// change (selection, name, color, order, count) or a row changes size.
function watchTabPills() {
  const changes = new MutationObserver(queueTabPills);
  const sizes = new ResizeObserver(queueTabPills);
  for (const strip of [$('space-tabs'), $('tabs')]) {
    changes.observe(strip, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-selected', 'hidden', 'data-background', 'data-color'] });
    sizes.observe(strip);
  }
  queueTabPills();
}

// Run light. `state` is 'running', 'live' (setRunLive), 'ok', 'fail' or nothing. An ending shows for a moment, then clears.
// `info` names the run: `label` (the command) when it starts, and when it ends `exit` (the code, if known) or
// `outcome` (other words than "passed" or "failed", such as "stopped on conflicts").
const runEndings = new WeakMap();
function setRunState(tab, pane, state, info = {}) {
  paintRun(tab, pane, state);
  trackRun(pane, tab, pane, state, info);
}

// The app a block's command started is ready: the light settles into the live state until the command ends.
// `info` has the app's `label` and how long it `took`, in words.
function setRunLive(tab, pane, info) {
  const entry = runs.get(pane);
  if (!entry || pane.dataset.run !== 'running') return;
  entry.live = info;
  paintRun(tab, pane, 'live');
  paintIsland();
}

// A job a block runs beside its other work: a Git push, an image pull. A block can have several at once, so
// each has its own entry in the island, and the block stays lit until the last one ends. Returns the function
// that ends the job: 'ok', 'fail', or nothing when it was cancelled or its block closed. Only the first call counts.
// A long job that ends out of sight also raises attention, after the in-app toast that may stand in for it.
const paneJobs = new WeakMap();
function startRun(tab, pane, label) {
  const job = {};
  const jobs = paneJobs.get(pane) || new Set();
  const since = performance.now();
  paneJobs.set(pane, jobs.add(job));
  paintRun(tab, pane, 'running');
  trackRun(job, tab, pane, 'running', { label });
  return (state, info = {}) => {
    if (!jobs.delete(job)) return;
    paintRun(tab, pane, jobs.size ? 'running' : state);
    trackRun(job, tab, pane, state, state === 'ok' ? { outcome: 'done', ...info } : info);
    if (state) raiseLongRun(tab, pane, label, state === 'ok' ? 'finished' : info.outcome || 'failed', performance.now() - since);
  };
}

function paintRun(tab, pane, state) {
  clearTimeout(runEndings.get(pane));
  runEndings.delete(pane);
  if (state) pane.dataset.run = state;
  else delete pane.dataset.run;
  if (state === 'ok' || state === 'fail') {
    runEndings.set(pane, setTimeout(() => {
      runEndings.delete(pane);
      if (pane.dataset.run === state) delete pane.dataset.run;
    }, 1800));
  }
  refreshTabRun(tab, state);
}

// A tab shows that one of its blocks is running, and keeps a failure that ended out of sight until the
// tab is opened.
function refreshTabRun(tab, ended) {
  const item = tab?.label?.parentElement;
  if (!item) return;
  if (tab === active) seenTabToasts(tab);
  if (tab.page.querySelector('.pane[data-run="running"]')) item.dataset.run = 'running';
  else if (ended === 'fail' && tab !== active) item.dataset.run = 'fail';
  else if (item.dataset.run === 'fail' && tab !== active) return;
  else if (tab.page.querySelector('.pane[data-run="live"]')) item.dataset.run = 'live';
  else delete item.dataset.run;
}

// Activity island: one pill in the title bar names the command or job running anywhere, where it runs and how many
// others run, and shows for a moment how it ended. A command shows only once it has run for a second, so
// quick commands never flicker. Clicking it brings the block forward. There is no clock: the island changes
// only when a run starts, ends or passes its first second. `runs` is keyed by the block for its own command
// and by the job for each job of a block.
const runs = new Map();
const islandDelay = 1000;
const islandEnding = 2800;
let islandShown;
let islandTimer = 0;

function trackRun(key, tab, pane, state, info) {
  const entry = runs.get(key);
  if (state === 'running') {
    runs.set(key, { key, tab, pane, label: String(info.label || tab.title).slice(0, 80), since: performance.now() });
    clearTimeout(islandTimer);
    islandTimer = setTimeout(paintIsland, islandDelay);
    return;
  }
  if (!entry) return;
  runs.delete(key);
  const duration = performance.now() - entry.since;
  if ((state === 'ok' || state === 'fail') && duration >= islandDelay) {
    paintIsland({ ...entry, state, ending: runEnding(state, info), duration });
    if (state === 'fail') failureToast(entry, info, duration);
  } else if (islandShown?.key === key) paintIsland();
}

// How a run ended, in words.
function runEnding(state, { exit, outcome }) {
  return outcome || (state === 'ok' ? 'passed' : 'failed' + (exit !== undefined ? ' · exit ' + exit : ''));
}

// The run to name: the newest that has passed its first second. An app that is live gives way to other work.
function islandRun() {
  const now = performance.now();
  let shown;
  for (const entry of runs.values()) {
    if (now - entry.since < islandDelay || !entry.pane.isConnected) continue;
    if (!shown || (entry.live ? shown.live && entry.since > shown.since : shown.live || entry.since > shown.since)) shown = entry;
  }
  return shown;
}

function runPlace(tab) {
  const home = workspaceOf(tab);
  return (spaces.length > 1 && home ? home.name + ' › ' : '') + tab.title;
}

function paintIsland(ending) {
  clearTimeout(islandTimer);
  islandTimer = 0;
  const node = $('island');
  const shown = ending || islandRun();
  islandShown = shown;
  if (!shown) {
    node.hidden = true;
    delete node.dataset.state;
    node.replaceChildren();
    node.removeAttribute('aria-label');
    // A run that has not passed its first second yet shows when it does.
    const waiting = [...runs.values()].reduce((first, entry) => Math.min(first, entry.since), Infinity);
    if (waiting < Infinity) islandTimer = setTimeout(paintIsland, Math.max(0, waiting + islandDelay - performance.now()));
    return;
  }
  const others = [...runs.values()].filter(entry => entry !== shown && entry.pane.isConnected).length;
  const state = shown.state || (shown.live ? 'live' : 'running');
  const more = others ? ' · +' + others : '';
  const detail = state === 'live' ? shown.live.took + more : state === 'running' ? runPlace(shown.tab) + more
    : shown.ending + ' · ' + formatDuration(shown.duration);
  const mark = state === 'running' || state === 'live' ? document.createElement('span') : icon(state === 'ok' ? 'check' : 'cross');
  if (state === 'running') mark.className = 'island-spinner';
  if (state === 'live') {
    mark.className = 'island-live';
    mark.textContent = 'Live';
  }
  const name = document.createElement('b');
  name.textContent = state === 'live' ? shown.live.label : shown.label;
  const place = document.createElement('span');
  place.textContent = detail;
  node.replaceChildren(mark, name, place);
  node.dataset.state = state;
  node.hidden = false;
  node.setAttribute('aria-label', name.textContent + ', ' + (state === 'live' ? 'live after ' + shown.live.took + ' in ' + runPlace(shown.tab) + (others ? ', and ' + others + ' more' : '') : state === 'running' ? 'running in ' + runPlace(shown.tab) + (others ? ', and ' + others + ' more' : '') : detail) + '. Show it.');
  if (ending) islandTimer = setTimeout(() => paintIsland(), islandEnding);
}

function revealIsland() {
  const pane = islandShown?.pane;
  if (pane?.isConnected) revealPane(pane);
}

// Toasts: an in-app notice when a command or job fails in a tab that is not in view while JovTerm has focus, once
// a tab until it is seen. They follow Settings › Terminal › Windows notifications. When the window is in the
// background, the Windows notification (attention.js) is the one that shows, so the same failure is not told twice.
const toastedTabs = new WeakSet();
const recentInAppToasts = new WeakMap();
const toastLife = 6000;

function failureToast(entry, { exit, outcome }, duration) {
  const { tab, pane, label } = entry;
  if (!settings.notifyDesktop || !document.hasFocus() || document.visibilityState !== 'visible') return;
  if (tab === active || toastedTabs.has(tab)) return;
  toastedTabs.add(tab);
  recentInAppToasts.set(pane, Date.now());
  showAppToast({
    symbol: 'warning', tone: 'danger', title: label + ' ' + (outcome || 'failed'),
    detail: runPlace(tab) + (exit !== undefined ? ' · exit ' + exit : '') + ' · ' + formatDuration(duration),
    actions: [['Show', () => { if (pane.isConnected) revealPane(pane); }, true], ['Dismiss']],
  });
}

// True when an in-app toast told of this block a moment ago, so a Windows notification would repeat it.
function toastedInApp(pane) {
  return document.hasFocus() && Date.now() - (recentInAppToasts.get(pane) || 0) < 2000;
}

function seenTabToasts(tab) {
  toastedTabs.delete(tab);
}

function showAppToast({ symbol, tone = 'accent', title, detail, actions = [] }) {
  const holder = $('toasts');
  while (holder.childElementCount >= 3) holder.lastElementChild.remove();
  const node = document.createElement('div');
  node.className = 'app-toast';
  node.setAttribute('role', 'status');
  node.dataset.tone = tone;
  const heading = document.createElement('b');
  heading.textContent = title;
  const text = document.createElement('small');
  text.textContent = detail;
  node.append(icon(symbol), heading, text);
  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    if (!node.isConnected || node.classList.contains('leaving')) return;
    node.classList.add('leaving');
    // Without motion there is no leaving animation, and the node goes at once.
    const motion = settings.effects !== 'off' && matchMedia('(prefers-reduced-motion: no-preference)').matches;
    if (motion) setTimeout(() => node.remove(), 220);
    else node.remove();
  };
  if (actions.length) {
    const row = document.createElement('div');
    row.className = 'app-toast-actions';
    for (const [label, action, primary] of actions) {
      const control = document.createElement('button');
      control.type = 'button';
      control.textContent = label;
      if (primary) control.className = 'primary';
      control.onclick = () => { action?.(); dismiss(); };
      row.append(control);
    }
    node.append(row);
  }
  // Pointing at a toast or focusing it keeps it; it leaves a few seconds after.
  const hold = () => clearTimeout(timer);
  const release = () => { clearTimeout(timer); timer = setTimeout(dismiss, toastLife / 2); };
  node.addEventListener('pointerenter', hold);
  node.addEventListener('pointerleave', release);
  node.addEventListener('focusin', hold);
  node.addEventListener('focusout', release);
  holder.prepend(node);
  timer = setTimeout(dismiss, toastLife);
  return node;
}

// Dock: the widget bar's items show a mark when a block of their type is open in the current tab (at every
// Effects level, it is information), and under Full their icons grow as the pointer passes along the bar.
// Only the icon is scaled, so no item moves and nothing is laid out again.
function markDockOpen() {
  const open = new Set();
  for (const pane of active?.page.querySelectorAll('.pane') || []) {
    const type = workspaceWidgets.get(pane)?.record.type;
    if (type) open.add(type);
  }
  for (const control of document.querySelectorAll('#widget-items button[data-widget-type]')) {
    control.toggleAttribute('data-open', open.has(control.dataset.widgetType));
  }
}

// The scale of an item whose centre is `distance` px from the pointer: largest under it, 1 beyond `reach`.
function dockScale(distance, peak = .32, reach = 120) {
  const near = Math.max(0, 1 - Math.abs(distance) / reach);
  return Math.round((1 + peak * near * near) * 1000) / 1000;
}

function watchDock() {
  const list = $('widget-items');
  let frame = 0;
  let pointer;
  const magnify = () => settings.effects === 'full' && matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches;
  const place = () => {
    frame = 0;
    const controls = list.querySelectorAll('button');
    if (pointer === undefined || !magnify()) {
      for (const control of controls) control.style.removeProperty('--dock-scale');
      return;
    }
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      control.style.setProperty('--dock-scale', String(dockScale(pointer - box.top - box.height / 2)));
    }
  };
  const queue = () => { frame ||= requestAnimationFrame(place); };
  list.addEventListener('pointermove', event => { pointer = event.clientY; queue(); });
  list.addEventListener('pointerleave', () => { pointer = undefined; queue(); });
  document.addEventListener('layout-changed', markDockOpen);
  markDockOpen();
}

// Row hover: one highlight behind the row under the pointer, which glides to the next row (style.css, behind
// Effects). It is placed from the pointer, not from a row, because lists reuse or rebuild their rows while they
// scroll. The highlight belongs to `canvas`, the element as tall as all rows; `count()` is the number of rows.
// `refresh` follows a change of the rows; `clear` takes the highlight away when the list is hidden.
function glideRow(offset, rowHeight, count) {
  const index = Math.floor(offset / rowHeight);
  return index >= 0 && index < count ? index : -1;
}

function glideHover(viewport, canvas, rowHeight, count) {
  let pointerY;
  function place(glide) {
    const index = pointerY === undefined ? -1 : glideRow(pointerY - canvas.getBoundingClientRect().top, rowHeight, count());
    canvas.toggleAttribute('data-glide', glide && index >= 0);
    canvas.style.setProperty('--glide-h', index < 0 ? '0px' : rowHeight + 'px');
    if (index >= 0) canvas.style.setProperty('--glide-y', index * rowHeight + 'px');
  }
  // Rows that move under a still pointer take the highlight along without a glide.
  const refresh = () => { if (pointerY !== undefined) place(false); };
  const clear = () => {
    pointerY = undefined;
    place(false);
  };
  viewport.setAttribute('data-glide-list', '');
  canvas.setAttribute('data-glide-row', '');
  viewport.addEventListener('pointermove', event => {
    const entered = pointerY === undefined;
    pointerY = event.clientY;
    place(!entered);
  });
  viewport.addEventListener('pointerleave', clear);
  viewport.addEventListener('pointercancel', clear);
  viewport.addEventListener('scroll', refresh, { passive: true });
  return { refresh, clear };
}

// Layout morph: when a block is split, closed, magnified, moved or swapped, each block glides from where it was.
// The change happens at once, so code after it sees the new layout and each shell is resized once; only a
// transform and a clip animate. Along an axis where a block grows it keeps its old edge and its new size is
// revealed; where it shrinks it slides centre to centre. A Browser block's page is a native view placed from
// the block's box, so it moves without the glide.
const morphTiming = { full: [420, '--spring'], subtle: [200, '--out'] };
let morphing = false;

function morphAllowed() {
  return settings.effects !== 'off' && !document.hidden
    && matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches;
}

// The first frame for a block that was at `from` and is now at `to`, or null when it did not move.
function morphFrame(from, to) {
  const axis = (start, size, oldStart, oldSize) => size > oldSize
    ? { shift: oldStart - start, cut: size - oldSize }
    : { shift: oldStart + oldSize / 2 - (start + size / 2), cut: 0 };
  const x = axis(to.left, to.width, from.left, from.width);
  const y = axis(to.top, to.height, from.top, from.height);
  if (Math.abs(x.shift) < 1 && Math.abs(y.shift) < 1 && x.cut < 1 && y.cut < 1) return null;
  return { transform: `translate(${Math.round(x.shift)}px, ${Math.round(y.shift)}px)`, cut: [Math.round(x.cut), Math.round(y.cut)] };
}

function morphLayout(tab, change) {
  if (morphing || !tab || tab !== active || !morphAllowed()) return change();
  const before = new Map();
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const box = pane.getBoundingClientRect();
    if (box.width && box.height) before.set(pane, box);
  }
  morphing = true;
  let result;
  try { result = change(); } finally { morphing = false; }
  if (!workspaceOf(tab) || tab !== active || tab.page.hidden) return result;
  const [duration, token] = morphTiming[settings.effects] || morphTiming.full;
  const easing = getComputedStyle(document.documentElement).getPropertyValue(token).trim() || 'ease-out';
  const panes = [...tab.page.querySelectorAll('.pane')].filter(pane => workspaceWidgets.get(pane)?.record.type !== 'browser');
  // A morph that is still running gives way; the next one starts from where the block is drawn now.
  for (const pane of panes) for (const animation of pane.getAnimations()) if (animation.id === 'morph') animation.cancel();
  for (const pane of panes) {
    const to = pane.getBoundingClientRect();
    if (!to.width || !to.height) continue;
    const from = before.get(pane);
    if (!from) {
      pane.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration, easing, id: 'morph' });
      continue;
    }
    const frame = morphFrame(from, to);
    if (!frame) continue;
    const round = getComputedStyle(pane).borderRadius;
    pane.animate([
      { transform: frame.transform, clipPath: `inset(0 ${frame.cut[0]}px ${frame.cut[1]}px 0 round ${round})` },
      { transform: 'none', clipPath: `inset(0 0 0 0 round ${round})` },
    ], { duration, easing, id: 'morph' });
  }
  return result;
}

if (typeof module !== 'undefined') module.exports = { effectLevels, effectLevel, placeTabPills, morphFrame, dockScale, setRunState, setRunLive, startRun, glideRow };
