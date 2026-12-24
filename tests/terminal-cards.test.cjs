'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cardStatus, promptText, visibleCards, stickyCard, createCommandCards } = require('../src/renderer/core/terminal-cards');

const command = (first, last, more = {}) => ({ first, last, text: 'cmd ' + first, duration: 1500, exit: 0, ...more });
const range = item => (item.gone ? undefined : { first: item.first, last: item.last });
const rows = cards => cards.map(card => [card.first, card.last]);

test('a card reports running, passed, failed or just finished', () => {
  assert.deepEqual(cardStatus({}), { state: 'running', text: '' });
  assert.deepEqual(cardStatus({ duration: 1500, exit: 0 }), { state: 'ok', text: '1.5 s' });
  assert.deepEqual(cardStatus({ duration: 2600, exit: 1 }), { state: 'fail', text: 'exit 1 · 2.6 s' });
  assert.deepEqual(cardStatus({ duration: 2600, exit: -1073741510 }), { state: 'fail', text: 'exit -1073741510 · 2.6 s' });
  assert.deepEqual(cardStatus({ duration: 400 }), { state: 'done', text: '0.4 s' });
  // Nothing runs in a shell that has ended.
  assert.deepEqual(cardStatus({}, false), { state: 'done', text: '' });
  assert.equal(cardStatus({ duration: 400, exit: 1 }, false).state, 'fail');
});

test('only one line without control characters may go to the prompt', () => {
  assert.equal(promptText({ text: ' git status ' }), 'git status');
  assert.equal(promptText({ text: 'echo "naïve ❯"' }), 'echo "naïve ❯"');
  for (const text of ['a\nb', 'a\rb', 'rm x\r', 'a\x1b[201~b', 'a\x9bb', 'a\u2028b', '', undefined]) assert.equal(promptText({ text }), '', JSON.stringify(text));
  assert.equal(promptText(undefined), '');
});

test('the cards in view are clipped to the commands that touch the viewport', () => {
  const commands = [command(0, 4), command(5, 5), command(6, 40), command(41, 50), command(51, 52)];
  assert.deepEqual(rows(visibleCards(commands, range, 5, 10)), [[5, 5], [6, 40]]);
  assert.deepEqual(rows(visibleCards(commands, range, 20, 10)), [[6, 40]]);
  assert.deepEqual(rows(visibleCards(commands, range, 40, 20)), [[6, 40], [41, 50], [51, 52]]);
  assert.deepEqual(visibleCards(commands, range, 60, 20), []);
  assert.deepEqual(visibleCards([], range, 0, 20), []);
});

test('a card stops before the next one, and a command whose rows are gone has none', () => {
  assert.deepEqual(rows(visibleCards([command(0, 9), command(6, 12)], range, 0, 20)), [[0, 5], [6, 12]]);
  assert.deepEqual(rows(visibleCards([command(0, 3), command(4, 6, { gone: true }), command(7, 9)], range, 0, 20)), [[0, 3], [7, 9]]);
  // Two marks on one row: the newer one has it.
  assert.deepEqual(rows(visibleCards([command(5, 5), command(5, 8)], range, 0, 20)), [[5, 8]]);
});

test('the sticky line shows only when scrolled back inside a card with a row left to read', () => {
  const card = { command: {}, first: 6, last: 40 };
  assert.equal(stickyCard([card], 20, 50), card);
  assert.equal(stickyCard([card], 50, 50), undefined, 'never at the live bottom');
  assert.equal(stickyCard([card], 6, 50), undefined, 'its prompt is the top row');
  assert.equal(stickyCard([card], 40, 50), undefined, 'only its last row is left');
  assert.equal(stickyCard([], 20, 50), undefined);
});

// Just enough of a page and an xterm Terminal to follow one overlay through its life.
function stage(t) {
  const element = (tag, className = '', text = '') => {
    const node = {
      tag, className, textContent: text, children: [], dataset: {}, attributes: {}, listeners: {}, hidden: false, parent: null,
      style: { setProperty(name, value) { node.style[name] = value; } },
      append(...items) { for (const item of items) { item.parent = node; node.children.push(item); } },
      replaceChildren(...items) { node.children = []; node.append(...items); },
      remove() { if (node.parent) node.parent.children = node.parent.children.filter(item => item !== node); node.parent = null; },
      setAttribute(name, value) { node.attributes[name] = value; },
      toggleAttribute(name, on) { if (on) node.attributes[name] = ''; else delete node.attributes[name]; },
      addEventListener(name, listener) { node.listeners[name] = listener; },
      removeEventListener(name) { delete node.listeners[name]; },
      getBoundingClientRect: () => ({ top: 0 }),
    };
    return node;
  };
  const observers = [];
  const globals = {
    uiElement: element,
    icon: name => element('svg', name),
    ResizeObserver: class { constructor(callback) { this.callback = callback; observers.push(this); } observe() { this.live = true; } disconnect() { this.live = false; } },
  };
  for (const [name, value] of Object.entries(globals)) globalThis[name] = value;
  t.after(() => { for (const name of Object.keys(globals)) delete globalThis[name]; });
  const screen = element('div', 'xterm-screen');
  const lines = Array.from({ length: 60 }, () => '');
  const buffer = { type: 'normal', viewportY: 0, baseY: 40, getLine: row => ({ translateToString: (trim, from = 0) => lines[row].slice(from).trimEnd() }) };
  const listeners = new Set();
  const term = {
    cols: 80, rows: 20, element: { querySelector: () => screen }, buffer: { active: buffer },
    options: { theme: { background: '#16171c00', foreground: '#ecedf3', green: '#0f0', red: '#f00' }, fontFamily: 'mono', fontSize: 15 },
    onRender(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    scrollToLine(row) { buffer.viewportY = row; },
  };
  return { term, buffer, screen, lines, listeners, observers, render: () => listeners.forEach(listener => listener()), size: () => observers[0].callback([{ contentRect: { width: 800, height: 400 } }]) };
}

test('the overlay draws the cards in view, keeps off text, and is released on dispose', t => {
  const { term, buffer, screen, lines, listeners, observers, render, size } = stage(t);
  const commands = [command(0, 2), command(3, 30, { exit: 2 }), command(31, 45)];
  const running = command(46, 50, { duration: undefined, exit: undefined });
  let enabled = true;
  let quiet = false;
  const put = [];
  const marks = { commands: () => commands.slice(), current: () => running, range };
  const cards = createCommandCards(term, marks, { enabled: () => enabled, quiet: () => quiet, live: () => true, ready: item => item !== commands[1], copy() {}, put: item => put.push(item) });
  const [layer] = screen.children;
  const [sticky] = layer.children;
  const drawn = () => layer.children.slice(1);
  assert.equal(drawn().length, 0, 'nothing before the size is known');
  size();
  assert.deepEqual(drawn().map(node => [node.dataset.state, node.style.top, node.style.height]), [['ok', '0px', '60px'], ['fail', '60px', '340px']]);
  assert.equal(layer.style['--card-background'], '#16171c', 'the sticky line stays opaque over a background image');
  assert.equal(sticky.hidden, true);
  // Put at Prompt follows whether the command can go there.
  const tools = node => node.children[0].children;
  assert.equal(tools(drawn()[0])[1].disabled, false);
  assert.equal(tools(drawn()[1])[1].disabled, true);
  tools(drawn()[0])[1].onclick({ stopPropagation() {} });
  assert.deepEqual(put, [commands[0]]);
  // Text under the label's cells hides it.
  lines[0] = 'x'.repeat(78);
  render();
  assert.equal(drawn()[0].children[0].hidden, true);
  assert.equal(drawn()[1].children[0].hidden, false);
  // Pointing at a row marks its card.
  screen.listeners.mousemove({ clientY: 70 });
  assert.deepEqual(drawn().map(node => 'data-hover' in node.attributes), [false, true]);
  screen.listeners.mouseleave();
  assert.ok(drawn().every(node => !('data-hover' in node.attributes)));
  // Scrolled into the second command: one clipped card and its command in the top row.
  buffer.viewportY = 10;
  render();
  assert.deepEqual(drawn().map(node => [node.style.top, node.style.height, 'data-open' in node.attributes]), [['0px', '400px', true]]);
  assert.equal(sticky.hidden, false);
  assert.equal(sticky.children[1].textContent, 'cmd 3');
  quiet = true;
  render();
  assert.equal(sticky.hidden, true, 'not while Find is open');
  quiet = false;
  render();
  sticky.onclick();
  assert.equal(buffer.viewportY, 3);
  // The live bottom: the running command has no label, and gets its mark when it ends in view.
  buffer.viewportY = 40;
  render();
  assert.equal(sticky.hidden, true);
  const last = drawn().at(-1);
  assert.equal(last.dataset.state, 'running');
  assert.equal(last.children[0].hidden, true);
  Object.assign(running, { duration: 100, exit: 0 });
  marks.current = () => undefined;
  commands.push(running);
  render();
  assert.equal(drawn().at(-1), last);
  assert.equal(last.dataset.state, 'ok');
  assert.ok('data-ended' in last.attributes);
  // Full-screen programs and Effects off have no cards.
  buffer.type = 'alternate';
  render();
  assert.equal(drawn().length, 0);
  buffer.type = 'normal';
  render();
  assert.equal(drawn().length, 2);
  enabled = false;
  cards.refresh();
  assert.equal(drawn().length, 0);
  enabled = true;
  cards.refresh();
  cards.dispose();
  cards.dispose();
  assert.equal(screen.children.length, 0);
  assert.equal(listeners.size, 0);
  assert.deepEqual(screen.listeners, {});
  assert.equal(observers[0].live, false);
  size();
  assert.equal(drawn().length, 0, 'a late size report does nothing');
});

test('the cards load after the marks, and every card style is behind Effects and forced colours', () => {
  const renderer = path.join(__dirname, '..', 'src', 'renderer');
  const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
  const at = name => html.indexOf('core/' + name);
  assert.ok(at('terminal-marks.js') > 0 && at('terminal-marks.js') < at('terminal-cards.js') && at('terminal-cards.js') < at('renderer.js'));
  const css = fs.readFileSync(path.join(renderer, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const part = css.slice(css.indexOf('/* Command cards ('));
  const outside = part.replace(/@media \(forced-colors: none\) \{[\s\S]*?\n\}\n/, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  assert.equal(outside, '.command-cards { display: none; }');
  assert.match(part, /:root:not\(\[data-fx="off"\]\)/);
});
