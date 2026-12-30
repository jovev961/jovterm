// Overview (docs/plans/UI-PLAN.md, slice 8): every open and saved workspace with its tabs, each tab drawn as a
// schematic of its blocks. Schematics come from layout trees only: no live pictures and no extra renderers.
// Ctrl+Shift+O (`overview.open` in shortcuts.js) opens it; choosing a tab goes to its workspace and tab.

const schematicLeafLimit = 64;

// A layout tree (live, pending or saved; untrusted) as a schematic: splits keep their orientation and ratio,
// leaves are described by `describe`. Bad nodes are dropped; a split with one good side becomes that side.
function layoutSchematic(node, describe, budget = { leaves: schematicLeafLimit }, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16 || budget.leaves <= 0) return null;
  if (node.first || node.second) {
    const first = layoutSchematic(node.first, describe, budget, depth + 1);
    const second = layoutSchematic(node.second, describe, budget, depth + 1);
    if (!first || !second) return first || second;
    const ratio = Number(node.ratio);
    return {
      split: node.orientation === 'vertical' ? 'vertical' : 'horizontal',
      ratio: Number.isFinite(ratio) ? Math.max(10, Math.min(90, ratio)) : 50,
      first, second,
    };
  }
  budget.leaves--;
  return { leaf: describe(node) };
}

function schematicLeaves(tree) {
  if (!tree) return 0;
  return tree.split ? schematicLeaves(tree.first) + schematicLeaves(tree.second) : 1;
}

// The title and icon a block shows in its header, from its saved record. Legacy records are terminals.
function overviewLeaf(record) {
  const type = typeof record.type === 'string' ? record.type : 'terminal';
  const definition = widgetRegistry.get(type);
  let heading;
  try {
    if (definition && (!record.type || definition.version === record.version)) {
      heading = definition.heading(definition.validate(record.type ? record.config : record));
    }
  } catch { heading = undefined; }
  const [title, symbol] = heading || [definition?.label || 'Block', 'stack'];
  return { id: typeof record.id === 'string' ? record.id : undefined, title: String(title).slice(0, 80), icon: symbol };
}

function drawSchematic(tree, states, current) {
  if (tree.split) {
    const box = document.createElement('div');
    box.className = 'overview-split ' + tree.split;
    const first = drawSchematic(tree.first, states, current);
    const second = drawSchematic(tree.second, states, current);
    first.style.flexGrow = tree.ratio;
    second.style.flexGrow = 100 - tree.ratio;
    box.append(first, second);
    return box;
  }
  const leaf = document.createElement('div');
  leaf.className = 'overview-leaf';
  const label = document.createElement('span');
  label.textContent = tree.leaf.title;
  leaf.append(icon(tree.leaf.icon), label);
  const run = tree.leaf.id && states?.get(tree.leaf.id);
  if (run) leaf.dataset.run = run;
  if (tree.leaf.id && tree.leaf.id === current) leaf.dataset.current = '';
  return leaf;
}

// One card per tab. `entry` holds the tab's title, layout root, current block id, block states and actions.
function overviewCard(entry, place, order) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'overview-card';
  card.style.setProperty('--i', String(order));
  const tree = layoutSchematic(entry.root, overviewLeaf);
  const picture = document.createElement('div');
  picture.className = 'overview-picture';
  picture.setAttribute('aria-hidden', 'true');
  if (tree) picture.append(drawSchematic(tree, entry.states, entry.current));
  const name = document.createElement('span');
  name.className = 'overview-name';
  const title = document.createElement('b');
  title.textContent = entry.title || 'Tab';
  const blocks = schematicLeaves(tree);
  const running = entry.states ? [...entry.states.values()].filter(state => state === 'running' || state === 'live').length : 0;
  const detail = document.createElement('small');
  detail.textContent = running ? (running === 1 ? '1 running' : running + ' running') : blocks === 1 ? '1 block' : blocks + ' blocks';
  if (running) detail.dataset.run = 'running';
  name.append(title, detail);
  const spoken = [entry.title || 'Tab', place, detail.textContent];
  if (entry.attention) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = entry.attention > 9 ? '9+' : String(entry.attention);
    name.insertBefore(badge, detail);
    spoken.push(entry.attention === 1 ? '1 block needs attention' : entry.attention + ' blocks need attention');
  }
  if (entry.failed) card.dataset.run = 'fail';
  if (entry.isCurrent) card.setAttribute('aria-current', 'true');
  card.setAttribute('aria-label', spoken.join(', '));
  card.append(picture, name);
  card.onclick = () => {
    $('overview').close();
    entry.open();
  };
  return card;
}

function liveTabEntry(item, tab) {
  const states = new Map();
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const id = workspaceWidgets.get(pane)?.record.id;
    if (id && pane.dataset.run) states.set(id, pane.dataset.run);
  }
  return {
    title: tab.title,
    root: tab.page.firstElementChild && captureLayout(tab.page.firstElementChild),
    current: workspaceWidgets.get(tab.current)?.record.id,
    states,
    attention: attentionCount(tab),
    failed: tab.label.parentElement.dataset.run === 'fail',
    isCurrent: item === space && tab === active,
    open() {
      enterSpace(item);
      if (tabs.includes(tab) && tab !== active) activate(tab);
      else if (tab.current) focusPane(tab, tab.current);
    },
  };
}

function layoutTabEntries(layout, open) {
  return (Array.isArray(layout) ? layout.slice(0, 64) : []).map((tab, index) => ({
    title: typeof tab?.title === 'string' ? tab.title.slice(0, 80) : undefined,
    root: tab?.root,
    current: tab?.current,
    open() {
      open();
      const target = tabs[index];
      if (target && target !== active) activate(target);
    },
  }));
}

function overviewSection(heading, symbol, color, note, entries, start) {
  const section = document.createElement('section');
  section.className = 'overview-space';
  section.dataset.color = color;
  const title = document.createElement('h3');
  const count = document.createElement('small');
  count.textContent = [entries.length === 1 ? '1 tab' : entries.length + ' tabs', note].filter(Boolean).join(' · ');
  title.append(icon(symbol), document.createTextNode(heading), count);
  const grid = document.createElement('div');
  grid.className = 'overview-tabs';
  grid.append(...entries.map((entry, index) => overviewCard(entry, heading, start + index)));
  section.append(title, grid);
  return section;
}

function renderOverview() {
  const sections = [];
  let order = 0;
  const add = (heading, symbol, color, note, entries) => {
    if (!entries.length) return;
    sections.push(overviewSection(heading, symbol, color, note, entries, order));
    order += entries.length;
  };
  for (const item of spaces) {
    const entries = item.pending
      ? layoutTabEntries(item.pending.layout, () => enterSpace(item))
      : (item === space ? tabs : item.tabs).map(tab => liveTabEntry(item, tab));
    add(item.name, item.icon, item.color, item === space ? 'current' : item.pending ? 'not opened yet' : '', entries);
  }
  for (const entry of workspaces) {
    if (spaces.some(item => item.id === entry.id)) continue;
    add(String(entry.name).slice(0, 48), Object.hasOwn(spaceIcons, entry.icon) ? entry.icon : 'stack',
      Object.hasOwn(spaceColors, entry.color) ? entry.color : 'accent', 'saved', layoutTabEntries(entry.layout, () => openSavedSpace(entry)));
  }
  $('overview-list').replaceChildren(...sections);
}

function openOverview() {
  const dialog = $('overview');
  if (dialog.open) return dialog.close();
  document.querySelectorAll(':popover-open').forEach(node => node.hidePopover());
  renderOverview();
  dialog.showModal();
  // The current workspace's heading comes into view with its cards; cards are still sliding in, so focus
  // without scrolling to them.
  const cards = [...dialog.querySelectorAll('.overview-card')];
  const target = cards.find(card => card.getAttribute('aria-current')) || cards[0];
  target?.closest('.overview-space').scrollIntoView({ block: 'start' });
  (target || dialog.querySelector('button')).focus({ preventScroll: true });
}

// Up and Down go to the closest card in the next row above or below, across workspaces.
function nearestCard(cards, from, direction) {
  const origin = from.getBoundingClientRect();
  let best;
  let score = Infinity;
  for (const card of cards) {
    const box = card.getBoundingClientRect();
    const distance = direction > 0 ? box.top - origin.bottom : origin.top - box.bottom;
    if (distance < -1) continue;
    const candidate = distance * 4 + Math.abs(box.left + box.width / 2 - origin.left - origin.width / 2);
    if (candidate < score) {
      best = card;
      score = candidate;
    }
  }
  return best;
}

function bindOverview() {
  const dialog = $('overview');
  $('overview-new').onclick = () => { dialog.close(); newSpace(); };
  dialog.addEventListener('keydown', event => {
    if (shortcutFor(event) === 'overview.open') {
      event.preventDefault();
      dialog.close();
      return;
    }
    const cards = [...dialog.querySelectorAll('.overview-card')];
    const index = cards.indexOf(focusedElement());
    if (index < 0) return;
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    let next;
    if (step) next = cards[Math.max(0, Math.min(cards.length - 1, index + step))];
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') next = nearestCard(cards, cards[index], event.key === 'ArrowDown' ? 1 : -1);
    else if (event.key === 'Home') next = cards[0];
    else if (event.key === 'End') next = cards.at(-1);
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  dialog.addEventListener('close', () => $('overview-list').replaceChildren());
}

if (typeof module !== 'undefined') module.exports = { layoutSchematic, schematicLeaves };
