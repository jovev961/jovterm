const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { effectLevels, effectLevel, placeTabPills, morphFrame, dockScale, setRunState, setRunLive, startRun, glideRow } = require('../src/renderer/core/motion.js');

test('the Effects level falls back to Full for anything unknown', () => {
  for (const level of effectLevels) assert.equal(effectLevel(level), level);
  for (const value of [undefined, null, '', 'FULL', 'none', 1, {}]) assert.equal(effectLevel(value), 'full');
});

test('the selection key goes to the tab in view, not to the hidden selected tab of another workspace', () => {
  const item = (offsetLeft, offsetWidth) => ({ offsetLeft, offsetWidth });
  const strip = items => {
    const placed = {};
    return { placed, style: { setProperty: (name, value) => { placed[name] = value; } }, hasAttribute: () => true, querySelector: () => items[0], querySelectorAll: () => items };
  };
  const strips = { 'space-tabs': strip([item(10, 90)]), tabs: strip([item(0, 0), item(120, 80)]) };
  const names = ['$', 'settings', 'getComputedStyle'];
  const saved = names.map(name => global[name]);
  Object.assign(global, { $: id => strips[id], settings: { effects: 'full' }, getComputedStyle: () => ({ getPropertyValue: () => '#ff0000' }) });
  try {
    placeTabPills();
    assert.deepEqual(strips.tabs.placed, { '--pill-x': '122px', '--pill-w': '76px', '--pill-rule': '#ff0000' });
    strips.tabs = strip([item(0, 0)]);
    placeTabPills();
    assert.deepEqual(strips.tabs.placed, { '--pill-w': '0px' });
  } finally {
    names.forEach((name, index) => { global[name] = saved[index]; });
  }
});

test('a layout morph keeps the old edge where a block grows and slides centre to centre where it shrinks', () => {
  const box = (left, top, width, height) => ({ left, top, width, height });
  assert.equal(morphFrame(box(0, 0, 800, 600), box(0, 0, 800, 600)), null);
  assert.equal(morphFrame(box(0, 0, 800, 600), box(0.4, 0.3, 800.5, 600)), null);
  // Split right: the block keeps its left edge and halves; it slides so its centre starts at the old centre.
  assert.deepEqual(morphFrame(box(0, 0, 800, 600), box(0, 0, 396, 600)), { transform: 'translate(202px, 0px)', cut: [0, 0] });
  // Its neighbour closes: the block grows to the right from its old left edge, revealed by the clip.
  assert.deepEqual(morphFrame(box(404, 0, 396, 600), box(0, 0, 800, 600)), { transform: 'translate(404px, 0px)', cut: [404, 0] });
  // Magnify: it grows on both axes from its old corner.
  assert.deepEqual(morphFrame(box(404, 300, 396, 300), box(20, 15, 760, 570)), { transform: 'translate(384px, 285px)', cut: [364, 270] });
});

test('dock magnification is largest under the pointer and fades to nothing at its reach', () => {
  assert.equal(dockScale(0), 1.32);
  assert.equal(dockScale(43), dockScale(-43));
  assert.ok(dockScale(20) > dockScale(43) && dockScale(43) > dockScale(80) && dockScale(80) > 1);
  assert.ok(dockScale(110) > 1);
  for (const distance of [120, 160, -400]) assert.equal(dockScale(distance), 1);
});

test('the row highlight goes behind the row under the pointer and nowhere else', () => {
  assert.equal(glideRow(0, 24, 3), 0);
  assert.equal(glideRow(23.9, 24, 3), 0);
  assert.equal(glideRow(24, 24, 3), 1);
  assert.equal(glideRow(71, 24, 3), 2);
  for (const offset of [-1, 72, 500]) assert.equal(glideRow(offset, 24, 3), -1);
  assert.equal(glideRow(0, 24, 0), -1);
});

// The page as far as the run light and the island use it, with a clock the test moves.
function runPage(t) {
  let now = 0;
  const element = () => ({
    dataset: {}, hidden: true, children: [], attributes: {},
    append(...nodes) { this.children.push(...nodes); }, prepend(node) { this.children.unshift(node); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; },
    addEventListener() {}, get childElementCount() { return this.children.length; },
  });
  const nodes = { island: element(), toasts: element() };
  const longRuns = [];
  const globals = {
    document: { createElement: element, hasFocus: () => true, visibilityState: 'visible' },
    $: id => nodes[id], icon: element, spaces: [], workspaceOf: () => undefined, active: {},
    settings: { notifyDesktop: true, effects: 'full', longCommand: 10 }, formatDuration: value => value / 1000 + ' s',
    raiseLongRun: (...args) => longRuns.push(args),
  };
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.assign(globalThis, globals);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => now);
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const pane = { dataset: {}, isConnected: true };
  const item = { dataset: {} };
  const tab = { title: 'Docker', label: { parentElement: item }, page: { querySelector: query => (query.includes('"' + pane.dataset.run + '"') ? pane : null) } };
  return {
    pane, tab, item, toasts: nodes.toasts, longRuns,
    pass(time) { now += time; t.mock.timers.tick(time); },
    island: () => (nodes.island.hidden ? undefined : [nodes.island.dataset.state, ...nodes.island.children.slice(1).map(node => node.textContent)]),
  };
}

test('a block with two jobs stays lit until the last one ends, whichever ends first', t => {
  const page = runPage(t);
  for (const [first, second] of [[0, 1], [1, 0]]) {
    const ends = ['Pulling redis:8', 'Building shop:dev'].map(label => startRun(page.tab, page.pane, label));
    page.pass(1500);
    assert.equal(page.island()[0], 'running');
    ends[first]('ok');
    assert.equal(page.pane.dataset.run, 'running');
    assert.equal(page.item.dataset.run, 'running');
    assert.deepEqual(page.island(), ['ok', ['Pulling redis:8', 'Building shop:dev'][first], 'done · 1.5 s']);
    // Its ending shows for a moment, then the island names the job that is left.
    page.pass(3000);
    assert.deepEqual(page.island().slice(0, 2), ['running', ['Pulling redis:8', 'Building shop:dev'][second]]);
    ends[second]('ok');
    assert.equal(page.pane.dataset.run, 'ok');
    assert.equal(page.item.dataset.run, undefined);
    page.pass(3000);
    assert.equal(page.pane.dataset.run, undefined);
    assert.equal(page.island(), undefined);
  }
});

test('an app that is ready keeps its block live until it stops, and gives the island to other work', t => {
  const page = runPage(t);
  setRunLive(page.tab, page.pane, { label: 'BillingApplication', took: '4 s' });
  assert.equal(page.pane.dataset.run, undefined, 'nothing runs');
  setRunState(page.tab, page.pane, 'running', { label: './gradlew bootRun' });
  page.pass(4000);
  setRunLive(page.tab, page.pane, { label: 'BillingApplication', took: '4 s' });
  assert.equal(page.pane.dataset.run, 'live');
  assert.equal(page.item.dataset.run, 'live');
  assert.deepEqual(page.island(), ['live', 'BillingApplication', '4 s']);
  const other = { dataset: {}, isConnected: true };
  setRunState({ title: 'Tests', page: page.tab.page }, other, 'running', { label: 'npm test' });
  page.pass(1500);
  assert.deepEqual(page.island().slice(0, 2), ['running', 'npm test']);
  setRunState({ title: 'Tests', page: page.tab.page }, other);
  assert.deepEqual(page.island(), ['live', 'BillingApplication', '4 s']);
  setRunState(page.tab, page.pane);
  assert.equal(page.pane.dataset.run, undefined);
  assert.equal(page.item.dataset.run, undefined);
  assert.equal(page.island(), undefined);
});

test('a cancelled job leaves no ending, and only the first end of a job counts', t => {
  const page = runPage(t);
  const cancel = startRun(page.tab, page.pane, 'Fetching');
  page.pass(1500);
  cancel();
  assert.equal(page.pane.dataset.run, undefined);
  assert.equal(page.item.dataset.run, undefined);
  assert.equal(page.island(), undefined);
  const next = startRun(page.tab, page.pane, 'Pushing');
  cancel('fail');
  assert.equal(page.pane.dataset.run, 'running');
  next('ok');
  next('fail');
  assert.equal(page.pane.dataset.run, 'ok');
  assert.equal(page.toasts.children.length, 0);
});

test('a failed job in another tab marks the tab and says how it ended', t => {
  const page = runPage(t);
  const end = startRun(page.tab, page.pane, 'Updating');
  page.pass(2000);
  end('fail', { outcome: 'stopped on conflicts' });
  assert.equal(page.item.dataset.run, 'fail');
  assert.deepEqual(page.island(), ['fail', 'Updating', 'stopped on conflicts · 2 s']);
  assert.equal(page.toasts.children[0].children[1].textContent, 'Updating stopped on conflicts');
  // A terminal command keeps its exit code.
  setRunState(page.tab, page.pane, 'running', { label: 'npm test' });
  page.pass(2000);
  setRunState(page.tab, page.pane, 'fail', { exit: 1 });
  assert.deepEqual(page.island(), ['fail', 'npm test', 'failed · exit 1 · 2 s']);
  setRunState(page.tab, page.pane, 'running', { label: 'npm test' });
  page.pass(2000);
  setRunState(page.tab, page.pane, 'ok', { exit: 0 });
  assert.deepEqual(page.island(), ['ok', 'npm test', 'passed · 2 s']);
});

test('a job tells once how it ended and how long it ran; a cancelled one says nothing', t => {
  const page = runPage(t);
  const run = (label, ...ending) => {
    const end = startRun(page.tab, page.pane, label);
    page.pass(12000);
    end(...ending);
    end('ok');
    return page.longRuns.splice(0).map(([tab, pane, ...rest]) => (assert.deepEqual([tab, pane], [page.tab, page.pane]), rest));
  };
  assert.deepEqual(run('Pulling redis:8', 'ok'), [['Pulling redis:8', 'finished', 12000]]);
  assert.deepEqual(run('Building shop:dev', 'fail'), [['Building shop:dev', 'failed', 12000]]);
  assert.deepEqual(run('Updating', 'fail', { outcome: 'stopped on conflicts' }), [['Updating', 'stopped on conflicts', 12000]]);
  assert.deepEqual(run('Pushing', undefined), []);
});

test('a long run raises attention from the time set in Settings, and never when that is off', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/core/attention.js'), 'utf8').match(/^function raiseLongRun[\s\S]*?\r?\n}/m)[0];
  const raised = [];
  const settings = { longCommand: 10 };
  const raise = Function('settings', 'raiseAttention', source + '; return raiseLongRun;')(settings, (tab, pane, kind, text) => raised.push(kind + ': ' + text));
  raise({}, {}, 'Pulling redis:8', 'finished', 9900);
  raise({}, {}, 'Pulling redis:8', 'finished', 10000);
  raise({}, {}, 'Building shop:dev', 'failed', 300000);
  settings.longCommand = 0;
  raise({}, {}, 'Pushing', 'finished', 900000);
  assert.deepEqual(raised, ['done: Pulling redis:8 finished after 10 s.', 'done: Building shop:dev failed after 5 min.']);
});

test('the widget bar sits in a dock wrapper and Settings has its Labels switch', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.match(html, /<nav id="widget-bar" class="widget-bar" aria-label="Widgets">\s*<div class="widget-dock">\s*<ul id="widget-items"><\/ul>/);
  assert.match(html, /<input id="widget-labels" name="widget-labels" type="checkbox" role="switch">/);
});

test('Settings offers every Effects level, and motion.js loads before the scripts that call it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const select = html.match(/<select id="effects"[^>]*>(.*?)<\/select>/s)[1];
  assert.deepEqual([...select.matchAll(/value="([^"]*)"/g)].map(match => match[1]), effectLevels);
  assert.ok(html.indexOf('core/motion.js') > 0 && html.indexOf('core/motion.js') < html.indexOf('core/renderer.js'));
});

test('the title bar has the activity island and the page a polite region for toasts', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<button id="island" class="island" type="button" hidden><\/button>/);
  assert.match(html, /<div id="toasts" class="app-toasts" aria-live="polite"><\/div>/);
});

test('every Signal style is behind the Effects setting', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
  const signal = css.slice(css.indexOf('/* Signal ('), css.indexOf('/* Command center and palette'));
  assert.ok(signal.length > 0 && signal.length < css.length);
  // Outside the gated blocks there are only tokens, registered properties, keyframes and the rows' positioning.
  const outside = signal.replace(/@media \(forced-colors: none\) \{[\s\S]*?\n\}\r?\n/g, block => {
    assert.match(block, /:root:not\(\[data-fx="off"\]\)|:root\[data-fx=/);
    return '';
  });
  assert.doesNotMatch(outside, /\.pane|\.tab-label|body|\.titlebar/);
  assert.match(signal, /:root:not\(\[data-fx="off"\]\)/);
});
