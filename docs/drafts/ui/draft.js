'use strict';
// JovTerm UI draft: the app shell. Workspaces, tabs, the split tree, dock, palette, overview, look and toasts.

const root = document.documentElement;
const T = (type, extra = {}) => ({ id: uid(), type, ...extra });
const S = (dir, ratio, a, b) => ({ dir, ratio, a, b });

const state = {
  theme: 'dark', space: 0,
  spaces: [
    { name: 'jovterm', color: 'accent', icon: 'layers', tab: 0, tabs: [
      { name: 'dev', icon: 'terminal', tree: S('row', .56, T('terminal', { script: 'dev' }), S('col', .42, T('monitor'), T('git'))) },
      { name: 'tests', icon: 'command', tree: S('row', .52, T('terminal', { script: 'verify', title: 'verify', delay: 2500 }), S('col', .56, T('terminal', { script: 'logs', title: 'logs', prompt: { path: '~/code/shop', branch: 'develop' }, delay: 6000 }), T('files'))) },
      { name: 'new tab', icon: 'plus', tree: T('launchpad') },
    ] },
    { name: 'infra', color: 'teal', icon: 'host', tab: 0, tabs: [
      { name: 'cluster', icon: 'docker', tree: S('row', .54, T('docker'), S('col', .5, T('terminal', { script: 'ssh', title: 'edge-01', prompt: { path: 'deploy@edge-01:~' }, delay: 9000 }), T('monitor', { host: 'edge-01' }))) },
      { name: 'edge-02', icon: 'terminal', tree: T('terminal', { script: 'ssh', title: 'edge-02', prompt: { path: 'deploy@edge-02:~' }, delay: 14000 }) },
    ] },
    { name: 'docs', color: 'amber', icon: 'doc', tab: 0, tabs: [
      { name: 'write', icon: 'doc', tree: S('row', .34, T('files'), T('terminal', { script: 'plain', delay: 4000 })) },
    ] },
  ],
};
const space = () => state.spaces[state.space];
const tab = () => space().tabs[space().tab];
const leaves = (node, list = []) => { if (node.dir) { leaves(node.a, list); leaves(node.b, list); } else list.push(node); return list; };
const activeLeaf = () => leaves(tab().tree).find(leaf => leaf.id === tab().active) || leaves(tab().tree)[0];
const homeOf = owner => state.spaces.find(item => item.tabs.includes(owner));

// Layout changes morph: the browser animates every block from where it was to where it is.
function morph(change, kind = 'layout') {
  if (fx() === 'off' || !document.startViewTransition) { change(); return null; }
  root.dataset.vt = kind;
  const transition = document.startViewTransition(change);
  transition.finished.finally(() => { if (root.dataset.vt === kind) delete root.dataset.vt; });
  return transition;
}

// ---------- Blocks and the split tree ----------
const TOOLS = [['splitr', 'Split right'], ['splitd', 'Split below'], ['magnify', 'Magnify'], ['close', 'Close block']];
let magnified = null;

function blockFor(owner, leaf) {
  if (leaf.el) return leaf.el;
  leaf.tab = owner;
  const widget = WIDGETS[leaf.type];
  const title = el('span', { class: 'block-title' }), meta = el('span', { class: 'block-meta' }), extra = el('span', { class: 'block-extra' });
  const tools = el('span', { class: 'block-tools' }, TOOLS.map(([name, label]) => el('button', { type: 'button', 'data-act': name, title: label, 'aria-label': label, html: icon(name) })));
  const head = el('header', { class: 'block-head', html: icon(widget.icon) }, title, meta, extra, tools);
  const body = el('div', { class: 'block-body' });
  const block = leaf.el = el('section', { class: 'block', tabindex: '-1', 'data-type': leaf.type, style: `--vt: b-${leaf.id}` },
    el('i', { class: 'glow' }), head, body, el('i', { class: 'fx fx-on' }), el('i', { class: 'fx fx-spot' }), el('i', { class: 'fx fx-run' }));
  const ui = {
    title(text) { title.textContent = leaf.label = text; block.setAttribute('aria-label', text); },
    meta(text) { meta.textContent = leaf.detail = text; },
    extra,
  };
  body.append((widget.make || makeOther)(leaf, ui));
  block.addEventListener('pointerdown', () => focusLeaf(owner, leaf), true);
  tools.addEventListener('click', event => { const name = event.target.closest('button')?.dataset.act; if (name) act(name, leaf); });
  head.addEventListener('dblclick', event => { if (!event.target.closest('button')) toggleMagnify(leaf); });
  return block;
}

function build(owner, node) {
  if (!node.dir) return el('div', { class: 'slot' }, blockFor(owner, node));
  const a = build(owner, node.a), b = build(owner, node.b);
  const gutter = el('div', { class: 'gutter', role: 'separator', tabindex: '0', 'aria-label': 'Resize blocks', 'aria-orientation': node.dir === 'row' ? 'vertical' : 'horizontal' });
  const split = el('div', { class: 'split', 'data-dir': node.dir }, a, gutter, b);
  const size = ratio => { node.ratio = clamp(ratio, .15, .85); a.style.flexGrow = node.ratio; b.style.flexGrow = 1 - node.ratio; };
  size(node.ratio);
  gutter.addEventListener('pointerdown', event => {
    event.preventDefault();
    gutter.setPointerCapture(event.pointerId);
    gutter.classList.add('dragging');
    const box = split.getBoundingClientRect();
    const move = moved => size(node.dir === 'row' ? (moved.clientX - box.left) / box.width : (moved.clientY - box.top) / box.height);
    gutter.addEventListener('pointermove', move);
    gutter.addEventListener('pointerup', () => { gutter.removeEventListener('pointermove', move); gutter.classList.remove('dragging'); hooks(owner); }, { once: true });
  });
  gutter.addEventListener('keydown', event => {
    const step = { ArrowLeft: -.03, ArrowUp: -.03, ArrowRight: .03, ArrowDown: .03 }[event.key];
    if (step) { event.preventDefault(); size(node.ratio + step); }
  });
  return split;
}

const hooks = owner => leaves(owner.tree).forEach(leaf => leaf.onlayout?.());

function mount(owner) {
  owner.root ||= $('workspace').appendChild(el('div', { class: 'tab-root', hidden: true }));
  owner.root.replaceChildren(build(owner, owner.tree));
  const list = leaves(owner.tree);
  if (!list.some(leaf => leaf.id === owner.active)) owner.active = list[0].id;
  list.forEach((leaf, index) => { leaf.el.style.setProperty('--i', index); leaf.el.classList.toggle('active', leaf.id === owner.active); });
  hooks(owner);
  if (owner === tab()) { renderDock(); renderStatus(); }
}

function focusLeaf(owner, leaf) {
  owner.active = leaf.id;
  leaves(owner.tree).forEach(item => item.el?.classList.toggle('active', item === leaf));
  if (owner === tab()) renderStatus();
}

function swap(node, id, replace) {
  if (!node.dir) return node.id === id ? replace(node) : node;
  node.a = swap(node.a, id, replace);
  node.b = swap(node.b, id, replace);
  return node;
}
function prune(node, id) {
  if (!node.dir) return node.id === id ? null : node;
  const a = prune(node.a, id), b = prune(node.b, id);
  if (!a || !b) return a || b;
  node.a = a; node.b = b;
  return node;
}
function clearMagnify() {
  magnified?.el.classList.remove('magnified');
  magnified = null;
  document.body.classList.remove('magnify');
}
function toggleMagnify(leaf = activeLeaf()) {
  morph(() => {
    const on = magnified !== leaf;
    clearMagnify();
    if (on) { magnified = leaf; leaf.el.classList.add('magnified'); document.body.classList.add('magnify'); }
    leaf.onlayout?.();
  });
}
function act(name, leaf = activeLeaf()) {
  const owner = leaf.tab;
  if (name === 'magnify') return toggleMagnify(leaf);
  morph(() => {
    clearMagnify();
    if (name === 'close') {
      owner.tree = prune(owner.tree, leaf.id) || T('launchpad');
      leaf.dispose?.();
      mount(owner);
    } else {
      const fresh = T('terminal', { script: 'plain' });
      owner.tree = swap(owner.tree, leaf.id, node => S(name === 'splitr' ? 'row' : 'col', .5, node, fresh));
      owner.active = fresh.id;
      mount(owner);
    }
  });
}
function launch(type, extra) {
  const owner = tab(), target = activeLeaf(), fresh = T(type, extra);
  if (target.type === 'launchpad') return replaceLeaf(target, fresh);
  const box = target.el.getBoundingClientRect();
  morph(() => {
    clearMagnify();
    owner.tree = swap(owner.tree, target.id, node => S(box.width > box.height * 1.25 ? 'row' : 'col', .5, node, fresh));
    owner.active = fresh.id;
    mount(owner);
  });
}
function replaceLeaf(leaf, fresh) {
  const owner = leaf.tab;
  morph(() => {
    owner.tree = swap(owner.tree, leaf.id, () => fresh);
    owner.active = fresh.id;
    leaf.dispose?.();
    mount(owner);
    if (owner.name === 'new tab') { owner.name = fresh.label.toLowerCase(); owner.icon = WIDGETS[fresh.type].icon; renderChrome(); }
  });
}
bus.on('replace', ({ leaf, make }) => replaceLeaf(leaf, { id: uid(), ...make() }));

// ---------- Workspace and tab strips ----------
function paintTabState(item, kind) {
  if (!item.stateEl) return;
  const owners = kind === 'space' ? item.tabs : [item];
  const running = [...jobs].some(job => owners.includes(job.leaf.tab));
  const flash = kind === 'tab' && item.flash;
  item.stateEl.innerHTML = running ? '<i class="spin"></i>' : flash ? icon(flash === 'ok' ? 'check' : 'close', 'pop') : icon(item.icon);
  item.stateEl.style.color = running || !flash ? '' : flash === 'ok' ? 'var(--ok)' : 'var(--danger)';
  const badge = owners.reduce((sum, owner) => sum + (owner.badge || 0), 0);
  item.badgeEl.hidden = !badge;
  item.badgeEl.textContent = badge;
  placeInd(item.stateEl.closest('.strip'));
}
function placeInd(strip) {
  if (!strip) return;
  const on = strip.querySelector('[aria-selected="true"]'), ind = strip.querySelector('.ind');
  if (!on || !ind) return;
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
}
function renderStrip(strip, items, current, kind) {
  const ind = strip.querySelector('.ind') || strip.appendChild(el('i', { class: 'ind' }));
  for (const child of [...strip.children]) if (child !== ind) child.remove();
  items.forEach((item, index) => {
    const selected = index === current;
    item.stateEl = el('span', { class: 'tab-state' });
    item.badgeEl = el('span', { class: 'badge', hidden: true });
    const pick = () => kind === 'space' ? goTo(index, state.spaces[index].tab) : goTo(state.space, index);
    strip.append(el('div', { class: 'tab' + (kind === 'space' ? ' space' : ''), role: 'tab', tabindex: selected ? '0' : '-1', 'aria-selected': String(selected), 'data-color': kind === 'space' ? item.color : null,
      onclick(event) { if (event.target.closest('.tab-x')) (kind === 'space' ? closeSpace : closeTab)(index); else pick(); },
      onauxclick(event) { if (event.button === 1) (kind === 'space' ? closeSpace : closeTab)(index); },
      onkeydown(event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(); }
        const next = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (next) { event.preventDefault(); strip.querySelectorAll('.tab')[(index + next + items.length) % items.length].focus(); }
      } },
      item.stateEl, el('span', { text: item.name }), item.badgeEl,
      el('button', { class: 'tab-x', type: 'button', tabindex: '-1', 'aria-label': 'Close ' + item.name, html: icon('close') })));
    paintTabState(item, kind);
  });
  placeInd(strip);
}
function renderChrome() {
  root.dataset.color = space().color;
  renderStrip($('spaces'), state.spaces, state.space, 'space');
  renderStrip($('tabs'), space().tabs, space().tab, 'tab');
  renderDock();
  renderStatus();
}
function showTab(direction) {
  clearMagnify();
  const owner = tab();
  for (const item of state.spaces) for (const other of item.tabs) if (other.root) other.root.hidden = other !== owner;
  owner.badge = 0;
  owner.root.classList.remove('enter', 'enter-left', 'enter-right');
  void owner.root.offsetWidth;
  owner.root.classList.add('enter', ...(direction ? ['enter-' + direction] : []));
  clearTimeout(owner.timer);
  owner.timer = setTimeout(() => owner.root.classList.remove('enter', 'enter-left', 'enter-right'), 1200);
  hooks(owner);
  renderChrome();
}
function goTo(spaceIndex, tabIndex, leaf) {
  const direction = spaceIndex === state.space ? (tabIndex === space().tab ? null : '') : spaceIndex > state.space ? 'right' : 'left';
  state.space = spaceIndex;
  space().tab = tabIndex;
  if (direction !== null) showTab(direction);
  if (leaf) focusLeaf(tab(), leaf);
}
function addTab() {
  const owner = { name: 'new tab', icon: 'plus', tree: T('launchpad') };
  space().tabs.push(owner);
  mount(owner);
  goTo(state.space, space().tabs.length - 1);
}
function drop(owner) {
  leaves(owner.tree).forEach(leaf => leaf.dispose?.());
  owner.root?.remove();
}
function closeTab(index) {
  const here = space();
  drop(here.tabs[index]);
  here.tabs.splice(index, 1);
  if (!here.tabs.length) { here.tabs.push({ name: 'new tab', icon: 'plus', tree: T('launchpad') }); mount(here.tabs[0]); }
  here.tab = clamp(index < here.tab ? here.tab - 1 : here.tab, 0, here.tabs.length - 1);
  showTab('');
}
function closeSpace(index) {
  if (state.spaces.length === 1) return toast({ glyph: 'layers', title: 'One workspace has to stay', detail: 'Add another one before closing this.' });
  state.spaces[index].tabs.forEach(drop);
  state.spaces.splice(index, 1);
  state.space = clamp(index < state.space ? state.space - 1 : state.space, 0, state.spaces.length - 1);
  showTab('');
}
function addSpace() {
  const colors = ['violet', 'green', 'amber', 'teal', 'accent'];
  const fresh = { name: 'workspace ' + (state.spaces.length + 1), color: colors[state.spaces.length % colors.length], icon: 'layers', tab: 0, tabs: [{ name: 'new tab', icon: 'plus', tree: T('launchpad') }] };
  state.spaces.push(fresh);
  mount(fresh.tabs[0]);
  goTo(state.spaces.length - 1, 0);
}

// ---------- Dock ----------
const dockItems = [];
function buildDock() {
  const cap = $('dock-cap');
  for (const [type, widget] of Object.entries(WIDGETS)) {
    if (widget.hidden) continue;
    const item = el('button', { class: 'dock-item', type: 'button', 'data-type': type, 'data-tip': widget.name, 'aria-label': 'Open ' + widget.name, html: icon(widget.icon), onclick: () => launch(type, type === 'terminal' ? { script: 'plain' } : {}) });
    dockItems.push(item);
    cap.append(item);
  }
  cap.append(el('i', { class: 'dock-sep' }),
    el('button', { class: 'dock-item', type: 'button', 'data-tip': 'Command palette · Ctrl K', 'aria-label': 'Command palette', html: icon('palette'), onclick: openPalette }),
    el('button', { class: 'dock-item', type: 'button', 'data-tip': 'Overview · Alt O', 'aria-label': 'Overview', html: icon('grid'), onclick: openOverview }),
    el('button', { class: 'dock-item', type: 'button', 'data-tip': 'Look', 'aria-label': 'Look', popovertarget: 'look', html: icon('look') }));
  const all = [...cap.querySelectorAll('.dock-item')];
  cap.addEventListener('pointermove', event => {
    if (fx() !== 'full') return;
    for (const item of all) {
      const box = item.getBoundingClientRect();
      const distance = Math.abs(event.clientY - box.top - box.height / 2);
      item.style.setProperty('--s', (1 + .45 * Math.max(0, 1 - distance / 84) ** 2).toFixed(3));
    }
  });
  cap.addEventListener('pointerleave', () => all.forEach(item => item.style.setProperty('--s', 1)));
}
function renderDock() {
  const open = new Set(leaves(tab().tree).map(leaf => leaf.type));
  for (const item of dockItems) item.toggleAttribute('data-open', open.has(item.dataset.type));
}
function renderStatus() {
  const leaf = activeLeaf();
  $('status-info').replaceChildren(...[
    el('span', { class: 'item', html: icon(WIDGETS[leaf.type].icon) }, el('b', { text: leaf.label, style: 'color: var(--fg); font-weight: 600' })),
    leaf.detail && el('span', { class: 'item mono', text: leaf.detail, style: 'font-size: 11.5px' }),
    leaf.type === 'terminal' && el('span', { class: 'item', text: '132 × 38' }),
    leaf.type === 'terminal' && el('span', { class: 'item', text: 'UTF-8' })].filter(Boolean));
}

// ---------- Jobs: the run light, tab state, island and toasts ----------
const isle = { job: null, timer: 0 };
function paintIsland(job) {
  const node = $('island');
  if (!job) { node.dataset.state = 'idle'; isle.job = null; return; }
  if (isle.job !== job || node.dataset.state !== job.state) {
    const done = job.state !== 'running';
    node.innerHTML = (done ? icon(job.state === 'ok' ? 'check' : 'close', 'pop') : '<svg class="ring" viewBox="0 0 16 16"><circle class="track" cx="8" cy="8" r="6"/><circle class="bar" cx="8" cy="8" r="6"/></svg>') + '<b></b><span class="mono"></span>';
    node.style.color = done ? `var(--${job.state === 'ok' ? 'ok' : 'danger'})` : '';
    node.dataset.state = job.state;
    isle.job = job;
  }
  const where = homeOf(job.leaf.tab)?.name + ' › ' + job.leaf.tab.name;
  node.querySelector('b').textContent = job.label;
  node.querySelector('.mono').textContent = job.state === 'running' ? `${where} · ${Math.round(job.done / job.total * 100)}%${jobs.size > 1 ? ' · +' + (jobs.size - 1) : ''}` : `${job.state === 'ok' ? 'passed' : 'failed'} · ${job.time}`;
  node.querySelector('.bar')?.style.setProperty('stroke-dashoffset', 37.7 * (1 - job.done / job.total));
}
bus.on('job', job => {
  const owner = job.leaf.tab, visible = owner === tab(), block = job.leaf.el;
  if (job.state === 'running') {
    block.dataset.run = 'running';
    const shown = isle.job?.state === 'running' && jobs.has(isle.job) ? isle.job : null;
    if (!shown || shown === job || (visible && shown.leaf.tab !== tab())) { clearTimeout(isle.timer); paintIsland(job); }
  } else {
    block.dataset.run = job.state;
    setTimeout(() => { if (block.dataset.run === job.state) delete block.dataset.run; }, 2000);
    owner.flash = job.state;
    setTimeout(() => { owner.flash = null; paintTabState(owner, 'tab'); }, 2600);
    if (job.state === 'fail' && (!visible || job.forced)) {
      if (!visible) owner.badge = (owner.badge || 0) + 1;
      if (job.forced || owner.badge === 1) toast({ glyph: 'warn', tone: 'danger', title: job.label + ' failed', detail: `${homeOf(owner).name} › ${owner.name} · exit 1 · ${job.time}`,
        actions: [{ label: 'Show', primary: true, run: () => goTo(state.spaces.indexOf(homeOf(owner)), homeOf(owner).tabs.indexOf(owner), job.leaf) }, { label: 'Dismiss' }] });
    }
    if (isle.job === job || !isle.job || visible) {
      clearTimeout(isle.timer);
      paintIsland(job);
      isle.timer = setTimeout(() => paintIsland([...jobs][0] || null), 2800);
    }
  }
  if (job.painted !== job.state) {
    job.painted = job.state;
    paintTabState(owner, 'tab');
    paintTabState(homeOf(owner), 'space');
  }
});

function toast({ glyph = 'bolt', tone = 'accent', title, detail, actions = [] }) {
  const dismiss = () => { node.classList.add('out'); setTimeout(() => node.remove(), 260); };
  const node = el('div', { class: 'toast', role: 'status', style: `--tone: var(--${tone})`, html: icon(glyph) }, el('b', { text: title }), el('small', { text: detail }),
    actions.length && el('div', { class: 'acts' }, actions.map(action => el('button', { class: 'btn' + (action.primary ? ' primary' : ''), type: 'button', text: action.label, onclick() { action.run?.(); dismiss(); } }))));
  $('toasts').prepend(node);
  setTimeout(dismiss, 6000);
}

function failNext() {
  const leaf = [activeLeaf(), ...leaves(tab().tree)].find(item => item.type === 'terminal');
  if (!leaf) return toast({ glyph: 'terminal', title: 'No terminal in this tab', detail: 'Open one from the dock, then try again.' });
  leaf.term.failNext = true;
  leaf.term.wake?.();
}

// ---------- Look: theme, accent, effects ----------
const THEMES = [['dark', 'Graphite'], ['midnight', 'Midnight'], ['light', 'Porcelain']];
const ACCENTS = [['accent', 'Periwinkle'], ['teal', 'Teal'], ['violet', 'Violet'], ['ember', 'Ember']];
const LEVELS = ['full', 'subtle', 'off'];
let effects;
function setTheme(theme, x = innerWidth / 2, y = 60) {
  if (theme === state.theme) return;
  const apply = () => { state.theme = root.dataset.theme = theme; syncLook(); };
  const transition = morph(apply, 'theme');
  transition?.ready.then(() => {
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] }, { duration: 700, easing: 'cubic-bezier(.2, .8, .2, 1)', pseudoElement: '::view-transition-new(root)' });
  }).catch(() => {});
}
function setAccent(name) {
  if (name === 'accent') delete root.dataset.accent; else root.dataset.accent = name;
  syncLook();
}
function setFx(level) {
  root.dataset.fx = level;
  syncLook();
  requestAnimationFrame(() => { placeInd($('spaces')); placeInd($('tabs')); });
}
function syncLook() {
  for (const button of document.querySelectorAll('#look .theme')) {
    button.setAttribute('aria-pressed', String(button.dataset.pick === state.theme));
  }
  for (const button of document.querySelectorAll('#look .swatch')) {
    button.setAttribute('aria-pressed', String(button.dataset.pick === (root.dataset.accent || 'accent')));
    if (button.dataset.pick === 'accent') button.dataset.theme = state.theme;
  }
  effects.pick(LEVELS.indexOf(fx()));
  $('tour-fx').textContent = { full: 'Full', subtle: 'Subtle', off: 'Off' }[fx()];
}
function buildLook() {
  effects = segmented(['Full', 'Subtle', 'Off'], name => setFx(name.toLowerCase()));
  const section = (title, ...kids) => el('section', {}, el('h3', { text: title }), kids);
  $('look').append(
    section('Theme', el('div', { class: 'themes' }, THEMES.map(([id, name]) => el('button', { class: 'theme', type: 'button', 'data-pick': id, onclick: event => setTheme(id, event.clientX, event.clientY) }, el('i', { 'data-theme': id }), name)))),
    section('Accent', el('div', { class: 'swatches' }, ACCENTS.map(([id, name]) => el('button', { class: 'swatch', type: 'button', 'data-pick': id, title: name, 'aria-label': name, style: `--c: var(--${id})`, onclick: () => setAccent(id) })))),
    section('Effects', effects.seg, el('p', { text: 'Full adds ambient light, the run light and pointer light. Off is today\'s still UI, and what reduced motion gets.' })));
  $('look').addEventListener('toggle', () => requestAnimationFrame(effects.place));
}

// ---------- Command palette ----------
const pal = { scope: 'All', index: 0, shown: [], hi: null };
const esc = text => text.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
function actions() {
  const list = [];
  const add = (group, glyph, name, run, keys = '', detail = '') => list.push({ group, glyph, name, run, keys, detail });
  add('Blocks', 'splitr', 'Split Right', () => act('splitr'), 'Ctrl Shift D');
  add('Blocks', 'splitd', 'Split Below', () => act('splitd'), 'Ctrl Shift E');
  for (const [type, widget] of Object.entries(WIDGETS)) if (widget.make && !widget.hidden) add('Blocks', widget.icon, 'Open ' + widget.name, () => launch(type, type === 'terminal' ? { script: 'plain' } : {}));
  add('Blocks', 'magnify', 'Magnify Block', () => toggleMagnify(), 'Alt M');
  add('Blocks', 'close', 'Close Block', () => act('close'), 'Ctrl Shift W');
  add('Layout', 'grid', 'Overview', openOverview, 'Alt O');
  add('Layout', 'zen', 'Zen Mode', toggleZen, 'Alt Z');
  add('Layout', 'plus', 'New Tab', addTab, 'Ctrl Shift T');
  add('Layout', 'layers', 'New Workspace', addSpace);
  state.spaces.forEach((item, spaceIndex) => item.tabs.forEach((owner, tabIndex) => add('Go to', owner.icon, `${item.name} › ${owner.name}`, () => goTo(spaceIndex, tabIndex), '', [...jobs].some(job => job.leaf.tab === owner) ? 'running' : '')));
  for (const [id, name] of THEMES) add('Appearance', 'look', 'Theme: ' + name, () => setTheme(id), id === state.theme ? '' : '', id === state.theme ? 'current' : '');
  for (const [id, name] of ACCENTS) add('Appearance', 'look', 'Accent: ' + name, () => setAccent(id));
  for (const level of LEVELS) add('Appearance', 'bolt', 'Effects: ' + level[0].toUpperCase() + level.slice(1), () => setFx(level), '', level === fx() ? 'current' : '');
  add('Draft', 'warn', 'Fail the Next Command', failNext, '', 'shows the failure light');
  return list;
}
function score(text, query) {
  if (!query) return { points: 0, html: esc(text) };
  const lower = text.toLowerCase();
  let at = 0, html = '', points = 0, streak = 0;
  for (let i = 0; i < text.length; i++) {
    if (at < query.length && lower[i] === query[at]) {
      html += `<mark>${esc(text[i])}</mark>`;
      at++; streak++;
      points += 1 + streak * 2 + (i === 0 || ' ›:'.includes(text[i - 1]) ? 6 : 0);
    } else { html += esc(text[i]); streak = 0; }
  }
  return at === query.length ? { points, html } : null;
}
function renderPalette() {
  const query = $('pal-query').value.trim().toLowerCase(), list = $('pal-list');
  let rows = actions().filter(action => pal.scope === 'All' || action.group === pal.scope).map(action => ({ action, hit: score(action.name, query) })).filter(row => row.hit);
  if (query) rows.sort((a, b) => b.hit.points - a.hit.points);
  pal.shown = rows;
  list.replaceChildren();
  pal.hi = el('i', { class: 'glide' });
  list.append(pal.hi);
  let group = '';
  rows.forEach((row, index) => {
    if (!query && row.action.group !== group) list.append(el('div', { class: 'pal-group', text: group = row.action.group }));
    row.node = el('div', { class: 'pal-row', role: 'option', 'aria-selected': 'false', onpointermove: () => { if (pal.index !== index) selectRow(index, false); }, onclick: () => runRow(index) },
      el('span', { class: 'ico', html: icon(row.action.glyph) }), el('span', { class: 'name', html: row.hit.html }),
      row.action.detail && el('span', { class: 'detail', text: row.action.detail }), row.action.keys && row.action.keys.split(' ').map(key => el('kbd', { text: key })));
    list.append(row.node);
  });
  if (!rows.length) list.append(el('div', { class: 'pal-empty', text: 'Nothing matches. Try fewer letters.' }));
  $('pal-count').textContent = rows.length + (rows.length === 1 ? ' result' : ' results');
  selectRow(0, true);
}
function selectRow(index, reveal) {
  const rows = pal.shown;
  if (!rows.length) { pal.hi.style.opacity = 0; return; }
  pal.index = (index + rows.length) % rows.length;
  rows.forEach((row, i) => row.node.setAttribute('aria-selected', String(i === pal.index)));
  const node = rows[pal.index].node;
  if (reveal) node.scrollIntoView({ block: 'nearest' });
  pal.hi.style.cssText = `opacity: 1; height: ${node.offsetHeight}px; transform: translateY(${node.offsetTop}px)`;
}
function runRow(index) {
  const row = pal.shown[index];
  if (!row) return;
  $('palette').close();
  setTimeout(row.action.run, 90);
}
function openPalette() {
  if ($('palette').open) return;
  closeOverview();
  $('pal-query').value = '';
  pal.scope = 'All';
  $('palette').showModal();
  renderScopes();
  renderPalette();
  $('pal-query').focus();
}
function renderScopes() {
  $('pal-scopes').replaceChildren(...['All', 'Blocks', 'Layout', 'Go to', 'Appearance'].map(name => el('button', { type: 'button', text: name, tabindex: '-1', 'aria-pressed': String(name === pal.scope), onclick() { pal.scope = name; renderScopes(); renderPalette(); $('pal-query').focus(); } })));
}

// ---------- Overview ----------
function mini(node) {
  if (node.dir) {
    const a = mini(node.a), b = mini(node.b);
    a.style.flexGrow = node.ratio; b.style.flexGrow = 1 - node.ratio;
    return el('div', { class: 'split', 'data-dir': node.dir }, a, b);
  }
  const lines = { terminal: [38, 72, 54, 80, 30], monitor: [90, 90], git: [60, 82, 70, 76], docker: [70, 64, 78], files: [44, 52, 40, 60], launchpad: [30, 30] }[node.type] || [50, 70];
  return el('div', { class: 'ov-leaf', 'data-run': [...jobs].some(job => job.leaf === node) || null, html: icon(WIDGETS[node.type].icon) }, lines.map(width => el('u', { style: `width: ${width}%` })));
}
function openOverview() {
  clearMagnify();
  let order = 0;
  $('ov-grid').replaceChildren(...state.spaces.map((item, spaceIndex) => el('section', { class: 'ov-space', 'data-color': item.color },
    el('h2', { html: icon(item.icon) }, item.name, el('small', { text: item.tabs.length + (item.tabs.length === 1 ? ' tab' : ' tabs') })),
    el('div', { class: 'ov-tabs' }, item.tabs.map((owner, tabIndex) => {
      const running = [...jobs].filter(job => job.leaf.tab === owner).length, count = leaves(owner.tree).length;
      return el('button', { class: 'ov-card', type: 'button', style: `--i: ${order++}`, 'aria-current': String(spaceIndex === state.space && tabIndex === item.tab), onclick() { closeOverview(); goTo(spaceIndex, tabIndex); } },
        el('div', { class: 'ov-mini' }, mini(owner.tree)),
        el('div', { class: 'ov-name' }, owner.name, owner.badge ? el('span', { class: 'badge', text: owner.badge }) : null, el('small', { html: running ? '<i class="spin"></i>running' : count + (count === 1 ? ' block' : ' blocks') })));
    })))));
  document.body.classList.add('overview');
  $('overview').removeAttribute('aria-hidden');
  $('overview').querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
}
function closeOverview() {
  document.body.classList.remove('overview');
  $('overview').setAttribute('aria-hidden', 'true');
}

// ---------- Zen ----------
function toggleZen() {
  const on = document.body.classList.toggle('zen');
  $('zen-hint').classList.toggle('show', on);
  clearTimeout(toggleZen.timer);
  if (on) toggleZen.timer = setTimeout(() => $('zen-hint').classList.remove('show'), 2400);
  setTimeout(() => hooks(tab()), 520);
}

// ---------- Guided tour: one click plays the highlights ----------
const show = { on: false, step: 0, failed: null };
bus.on('job', job => { if (job.state === 'fail') show.failed?.(); });
function caption(text, label) {
  const node = $('caption');
  if (!text) { node.classList.remove('show'); return; }
  node.replaceChildren(el('b', { text: label || ++show.step + '/9' }), el('span', { class: 'swap', text }));
  node.classList.add('show');
  // Shown again so it stays above the palette, which opens in the top layer.
  if (node.matches(':popover-open')) node.hidePopover();
  node.showPopover();
}
function stopTour() {
  if (!show.on) return;
  show.on = false;
  caption(null);
  $('tour-play').querySelector('span').textContent = 'Play tour';
  if ($('palette').open) $('palette').close();
  closeOverview();
  if (magnified) toggleMagnify(magnified);
  if (document.body.classList.contains('zen')) toggleZen();
}
async function playTour() {
  if (show.on) return stopTour();
  show.on = true;
  show.step = 0;
  $('tour-play').querySelector('span').textContent = 'Stop';
  const pause = async ms => { await sleep(ms); if (!show.on) throw new Error('stopped'); };
  try {
    closeOverview();
    if (document.body.classList.contains('zen')) toggleZen();
    if (magnified) toggleMagnify(magnified);
    setFx('full');
    goTo(0, 0);
    caption('Light is information. A block\'s border runs while its command runs.');
    await pause(3600);
    openPalette();
    caption('One palette for actions, blocks, tabs and themes.');
    await pause(1000);
    for (const char of 'midn') { $('pal-query').value += char; renderPalette(); await pause(190); }
    await pause(800);
    runRow(0);
    await pause(600);
    caption('Themes arrive with a reveal, not a flash.');
    await pause(2400);
    setTheme('dark', innerWidth - 60, innerHeight - 60);
    await pause(1600);
    caption('Overview: every workspace and tab at a glance.');
    openOverview();
    await pause(2600);
    closeOverview();
    goTo(1, 0);
    caption('Each workspace brings its own light.');
    await pause(2800);
    goTo(0, 0);
    await pause(1100);
    caption('Blocks morph into place when the layout changes.');
    focusLeaf(tab(), leaves(tab().tree).find(leaf => leaf.type === 'git') || activeLeaf());
    launch('docker');
    await pause(1900);
    const added = activeLeaf(), terminal = leaves(tab().tree).find(leaf => leaf.type === 'terminal');
    caption('Magnify lifts one block. The rest keep their place.');
    toggleMagnify(terminal || added);
    await pause(2100);
    if (magnified) toggleMagnify(magnified);
    await pause(900);
    if (added.type === 'docker') act('close', added);
    await pause(900);
    caption('A failed command turns its block red and tells you once.');
    if (terminal) focusLeaf(tab(), terminal);
    failNext();
    await Promise.race([new Promise(resolve => { show.failed = resolve; }), pause(16000)]);
    await pause(3000);
    caption('Zen: the chrome steps away and the blocks take the window.');
    toggleZen();
    await pause(2600);
    toggleZen();
    await pause(900);
    caption('That was Signal. Now try it yourself.', '✓');
    await pause(3200);
  } catch { /* stopped by the user */ }
  stopTour();
}

// The command center hints at what it can do.
const HINTS = ['Search, run or jump to anything', 'Try “midnight” to change the theme', 'Try “docker” to open a block', 'Try “infra” to jump to a workspace'];
let hintAt = 0;
setInterval(() => {
  if (fx() === 'off' || document.hidden) return;
  const text = $('cc').querySelector('span');
  text.textContent = HINTS[++hintAt % HINTS.length];
  text.classList.remove('swap');
  void text.offsetWidth;
  text.classList.add('swap');
}, 5200);

// ---------- Wiring ----------
function boot() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) root.dataset.fx = 'off';
  for (const node of document.querySelectorAll('[data-icon]')) node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon));
  for (const bar of document.querySelectorAll('.titlebar, .tab-strip')) [...bar.children].forEach((child, index) => child.style.setProperty('--i', index));
  buildDock();
  buildLook();
  for (const item of state.spaces) item.tabs.forEach(mount);
  showTab('');
  syncLook();
  setTimeout(() => document.body.classList.remove('boot'), 1900);

  $('space-add').onclick = addSpace;
  $('tab-add').onclick = addTab;
  $('cc').onclick = openPalette;
  $('overview-open').onclick = openOverview;
  $('zen-toggle').onclick = toggleZen;
  $('scrim').onclick = () => magnified && toggleMagnify(magnified);
  $('island').onclick = () => { const job = isle.job; if (job) goTo(state.spaces.indexOf(homeOf(job.leaf.tab)), homeOf(job.leaf.tab).tabs.indexOf(job.leaf.tab), job.leaf); };
  $('overview').onclick = event => { if (!event.target.closest('.ov-card')) closeOverview(); };
  $('palette').onclick = event => { if (event.target === $('palette')) $('palette').close(); };
  $('pal-query').oninput = renderPalette;
  $('pal-query').onkeydown = event => {
    const scopes = ['All', 'Blocks', 'Layout', 'Go to', 'Appearance'];
    if (event.key === 'ArrowDown') { event.preventDefault(); selectRow(pal.index + 1, true); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); selectRow(pal.index - 1, true); }
    else if (event.key === 'Enter') { event.preventDefault(); runRow(pal.index); }
    else if (event.key === 'Tab') { event.preventDefault(); pal.scope = scopes[(scopes.indexOf(pal.scope) + (event.shiftKey ? -1 : 1) + scopes.length) % scopes.length]; renderScopes(); renderPalette(); }
  };
  const tour = { play: playTour, palette: openPalette, overview: openOverview, magnify: () => toggleMagnify(), zen: toggleZen, fail: failNext,
    theme: event => setTheme(THEMES[(THEMES.findIndex(([id]) => id === state.theme) + 1) % THEMES.length][0], event?.clientX, event?.clientY),
    fx: () => setFx(LEVELS[(LEVELS.indexOf(fx()) + 1) % LEVELS.length]) };
  for (const button of document.querySelectorAll('[data-tour]')) button.onclick = event => tour[button.dataset.tour](event);

  $('workspace').addEventListener('pointermove', event => {
    const block = event.target.closest?.('.block');
    if (!block || fx() !== 'full') return;
    const box = block.getBoundingClientRect();
    block.style.setProperty('--mx', event.clientX - box.left + 'px');
    block.style.setProperty('--my', event.clientY - box.top + 'px');
  });
  addEventListener('pointerdown', event => { if (show.on && event.isTrusted && !event.target.closest?.('#tour-play')) stopTour(); }, true);
  addEventListener('resize', () => { placeInd($('spaces')); placeInd($('tabs')); hooks(tab()); });
  document.fonts?.ready.then(() => { placeInd($('spaces')); placeInd($('tabs')); hooks(tab()); });
  addEventListener('keydown', event => {
    const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    if (mod && (key === 'k' || (event.shiftKey && key === 'p'))) { event.preventDefault(); openPalette(); return; }
    if (show.on && event.key === 'Escape') { event.preventDefault(); stopTour(); return; }
    if ($('palette').open) return;
    if (event.key === 'Escape') {
      if (document.body.classList.contains('overview')) closeOverview();
      else if (magnified) toggleMagnify(magnified);
      else if (document.body.classList.contains('zen')) toggleZen();
    } else if (event.altKey && !mod) {
      const run = { o: () => document.body.classList.contains('overview') ? closeOverview() : openOverview(), m: () => toggleMagnify(), z: toggleZen, t: () => tour.theme() }[key];
      if (run) { event.preventDefault(); run(); }
      else if (/^[1-9]$/.test(key) && space().tabs[key - 1]) { event.preventDefault(); goTo(state.space, key - 1); }
    }
  });
}
boot();
