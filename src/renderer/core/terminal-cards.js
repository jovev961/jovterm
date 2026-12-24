'use strict';
// Command cards (docs/plans/UI-PLAN.md, slice 11): each command of a terminal drawn as a card over its rows,
// from the marks in terminal-marks.js. xterm hides a decoration once its first row leaves the viewport, so
// the cards are one overlay per terminal that holds only the commands in view. The text grid stays as it is.
// The styles sit behind the Effects setting; with Effects off nothing is drawn and the short marks stay.

const cardPrompt = '❯';
// In the page terminal-marks.js is loaded first and shares its globals; the tests load it as a module.
const cardTime = typeof module === 'undefined' ? formatDuration : require('./terminal-marks').formatDuration;

// { state, text } of a command: running, ok, fail, or done when the shell reported no exit code. Nothing runs in
// a shell that has ended (`live` false), so its last command is done too.
function cardStatus(command, live = true) {
  if (command.duration === undefined) return { state: live ? 'running' : 'done', text: '' };
  const time = cardTime(command.duration);
  if (command.exit === undefined) return { state: 'done', text: time };
  return command.exit === 0 ? { state: 'ok', text: time } : { state: 'fail', text: ['exit ' + command.exit, time].filter(Boolean).join(' · ') };
}

// The text Put at Prompt may type, or '' when it must not: a shell without bracketed paste runs every line
// break it reads, and nothing here may run a command.
function promptText(command) {
  const text = String(command?.text || '');
  return /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text) ? '' : text.trim();
}

// The commands with rows inside the viewport [top, top + rows), oldest first, as { command, first, last }.
// `range(command)` gives a command's buffer rows. A command never reaches into the one after it.
function visibleCards(commands, range, top, rows) {
  const cards = [];
  let next = Infinity;
  for (let index = commands.length - 1; index >= 0; index--) {
    const at = range(commands[index]);
    if (!at) continue;
    const last = Math.min(at.last, next - 1);
    if (last < at.first) continue;
    next = at.first;
    if (at.first >= top + rows) continue;
    if (last < top) break;
    cards.unshift({ command: commands[index], first: at.first, last });
  }
  return cards;
}

// The card whose command line belongs in the top row: its prompt is above the view and at least one row of
// it stays readable under the line. Never at the live bottom, where the shell is still writing.
function stickyCard(cards, top, base) {
  const card = cards[0];
  return card && top < base && card.first < top && card.last > top ? card : undefined;
}

// `hooks`: enabled(), quiet() (no sticky line, while Find is open), live() (the shell has not
// ended), ready(command), copy(command), put(command).
function createCommandCards(term, marks, hooks) {
  const screen = term.element.querySelector('.xterm-screen');
  const layer = uiElement('div', 'command-cards');
  const sticky = uiElement('button', 'command-sticky');
  const cards = new Map();
  let cell;
  let pointer;
  let look = '';
  let stuck;
  let disposed = false;
  sticky.type = 'button';
  sticky.tabIndex = -1;
  sticky.hidden = true;
  layer.append(sticky);
  screen.append(layer);

  // The controls leave focus, and the selection, with the terminal.
  const hold = event => { event.preventDefault(); event.stopPropagation(); };
  sticky.onmousedown = hold;
  sticky.onclick = () => { if (stuck) term.scrollToLine(stuck.first); };

  function tool(symbol, label, action) {
    const node = uiElement('button', 'command-tool');
    node.type = 'button';
    node.tabIndex = -1;
    node.dataset.tooltip = label;
    node.setAttribute('aria-label', label);
    node.append(icon(symbol));
    node.onmousedown = hold;
    node.onclick = event => { event.stopPropagation(); action(); };
    return node;
  }

  function fillStatus(node, { state, text }) {
    const parts = [uiElement('span', '', text)];
    if (state === 'ok' || state === 'fail') parts.unshift(icon(state === 'ok' ? 'check' : 'close'));
    node.replaceChildren(...parts);
  }

  function build(command) {
    const node = uiElement('div', 'command-card');
    const head = uiElement('div', 'command-head');
    const status = uiElement('span', 'command-status');
    const put = tool('terminal', 'Put at Prompt', () => hooks.put(command));
    head.append(tool('copy', 'Copy Command and Output', () => hooks.copy(command)), put, status);
    node.append(head);
    return { node, head, status, put, seen: {} };
  }

  // Writes only what changed since the last frame.
  function set(item, key, value, write) {
    if (item.seen[key] === value) return;
    write(value, item.seen[key]);
    item.seen[key] = value;
  }

  // The label needs its cells of the prompt row blank, so it never covers a long command or a right prompt.
  function hasRoom(row, status) {
    const width = status.text.length * 7 + 80;
    const from = term.cols - Math.ceil(width / cell.width);
    return from > 0 && !term.buffer.active.getLine(row)?.translateToString(true, from);
  }

  // The terminal's own colours, which a terminal colour scheme can set apart from the theme's.
  function applyLook() {
    const { theme = {}, fontFamily, fontSize } = term.options;
    const value = [theme.background, theme.foreground, theme.green, theme.red, fontFamily, fontSize].join('|');
    if (value === look) return;
    look = value;
    const colour = { background: String(theme.background || '').slice(0, 7), foreground: theme.foreground, ok: theme.green, danger: theme.red };
    for (const [name, one] of Object.entries(colour)) layer.style.setProperty('--card-' + name, one || '');
    sticky.style.fontFamily = fontFamily;
    sticky.style.fontSize = fontSize + 'px';
  }

  function clear() {
    for (const { node } of cards.values()) node.remove();
    cards.clear();
    sticky.hidden = true;
    stuck = undefined;
  }

  function refresh() {
    if (disposed) return;
    const buffer = term.buffer.active;
    if (!cell || !hooks.enabled() || buffer.type === 'alternate') return clear();
    applyLook();
    const top = buffer.viewportY;
    const running = marks.current();
    const commands = marks.commands();
    if (running) commands.push(running);
    const shown = visibleCards(commands, marks.range, top, term.rows);
    const keep = new Set(shown.map(card => card.command));
    for (const [command, item] of cards) {
      if (keep.has(command)) continue;
      item.node.remove();
      cards.delete(command);
    }
    for (const { command, first, last } of shown) {
      let item = cards.get(command);
      if (!item) {
        item = build(command);
        cards.set(command, item);
        layer.append(item.node);
      }
      const { node, head, put } = item;
      const from = Math.max(first, top);
      const to = Math.min(last, top + term.rows - 1);
      const status = cardStatus(command, hooks.live());
      set(item, 'top', (from - top) * cell.height, value => { node.style.top = value + 'px'; });
      set(item, 'height', (to - from + 1) * cell.height, value => { node.style.height = value + 'px'; });
      set(item, 'row', cell.height, value => { head.style.height = value + 'px'; });
      set(item, 'state', status.state, (value, before) => {
        node.dataset.state = value;
        // Only a command that ended in view gets the end mark's motion; scrolling back to it does not.
        node.toggleAttribute('data-ended', before === 'running');
        fillStatus(item.status, status);
      });
      set(item, 'open', last > to, value => node.toggleAttribute('data-open', value));
      set(item, 'head', status.state !== 'running' && first >= top && hasRoom(first, status), value => { head.hidden = !value; });
      set(item, 'hover', pointer !== undefined && pointer + top >= first && pointer + top <= last, value => node.toggleAttribute('data-hover', value));
      set(item, 'ready', Boolean(hooks.ready(command)), value => { put.disabled = !value; });
    }
    stick(hooks.quiet() ? undefined : stickyCard(shown, top, buffer.baseY));
  }

  function stick(card) {
    sticky.hidden = !card;
    if (!card) {
      stuck = undefined;
      return;
    }
    const status = cardStatus(card.command, hooks.live());
    if (stuck?.command !== card.command || stuck.state !== status.state) {
      const text = uiElement('span', 'command-sticky-text', card.command.text || '');
      const state = uiElement('span', 'command-status');
      fillStatus(state, status);
      sticky.dataset.state = status.state;
      sticky.setAttribute('aria-label', 'Scroll to ' + (card.command.text || 'the command').slice(0, 120));
      sticky.replaceChildren(uiElement('span', 'command-sigil', cardPrompt), text, state);
    }
    sticky.style.height = cell.height + 'px';
    stuck = { command: card.command, first: card.first, state: status.state };
  }

  function point(row) {
    if (row === pointer) return;
    pointer = row;
    refresh();
  }
  const move = event => { if (cell) point(Math.floor((event.clientY - screen.getBoundingClientRect().top) / cell.height)); };
  const leave = () => point(undefined);
  screen.addEventListener('mousemove', move, { passive: true });
  screen.addEventListener('mouseleave', leave);

  // The screen element is exactly rows × cell, so its size gives the cell without measuring in a frame.
  const observer = new ResizeObserver(entries => {
    const { width, height } = entries.at(-1).contentRect;
    cell = width && height ? { width: width / term.cols, height: height / term.rows } : undefined;
    refresh();
  });
  observer.observe(screen);
  // xterm reports each frame it draws, so cards move with the text and nothing runs while it is still.
  const rendered = term.onRender(refresh);

  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      rendered.dispose();
      screen.removeEventListener('mousemove', move);
      screen.removeEventListener('mouseleave', leave);
      clear();
      layer.remove();
    },
  };
}

if (typeof module !== 'undefined') module.exports = { cardStatus, promptText, visibleCards, stickyCard, createCommandCards };
