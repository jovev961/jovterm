'use strict';
// Keyboard hints (docs/plans/TERMINAL-PLAN.md, T6): one shortcut labels the URLs, paths, hashes, addresses and
// numbers on the screen of a terminal. Typing a label copies its text; with Shift it opens. Printed text is only
// copied or handed to the checked ways of opening a link or a path, never run.

// In the page terminal-links.js is loaded first and shares its globals; the tests load it as a module.
const hintLinks = typeof module === 'undefined' ? { findPathLinks, logicalLine } : require('./terminal-links');

const hintUrl = /\bhttps?:\/\/[^\s"'<>`|\\^{}]+/gi;
const hintUuid = /(?<!\w)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?!\w)/gi;
const hintIpv4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5}|\/\d{1,2})?(?!\w|\.\d)/g;
const hintIpv6 = /(?<![\w:.])(?:\[[0-9a-f:.]{2,45}\](?::\d{1,5})?|[0-9a-f:.]{2,45}(?:%\w{1,16})?(?:\/\d{1,3})?)(?!\w)/gi;
const hintHash = /(?<!\w)[0-9a-f]{7,64}(?!\w)/gi;
// Not a part of a date, a decimal or a version.
const hintNumber = /(?<![\w.,/-])\d{4,20}(?!\w|[.,:/-]\d)/g;

// A URL without the punctuation of the sentence around it; a closing bracket stays when the URL opened it.
function trimUrl(value) {
  for (;;) {
    const last = value.at(-1);
    const opening = { ')': '(', ']': '[' }[last];
    if (/[.,;:!?*]/.test(last) || (opening && value.split(last).length > value.split(opening).length)) value = value.slice(0, -1);
    else return value;
  }
}

function isIpv6(value) {
  const address = value.replace(/\]:\d+$/, ']').replace(/^\[|\]$/g, '').replace(/[%/].*$/, '');
  if (address.split(':').length < 3 || !/[0-9a-f]/i.test(value)) return false;
  try { return Boolean(new URL('http://[' + address + ']/')); } catch { return false; }
}

// The items of a line as [{ start, end, text, kind, link }], in order; `end` is exclusive and `link` is a path's
// entry from findPathLinks. Where two kinds match the same text the earlier one below wins.
function findHints(text) {
  const hints = [];
  if (typeof text !== 'string' || !text || text.length > 8192) return hints;
  const add = (kind, start, value, link) => {
    const end = start + value.length;
    if (value && !hints.some(item => start < item.end && end > item.start)) hints.push({ start, end, text: value, kind, ...(link ? { link } : {}) });
  };
  for (const match of text.matchAll(hintUrl)) {
    const value = trimUrl(match[0]);
    if (!/^https?:\/\/$/i.test(value)) add('url', match.index, value);
  }
  for (const link of hintLinks.findPathLinks(text)) add('path', link.start, text.slice(link.start, link.end), link);
  for (const match of text.matchAll(hintUuid)) add('id', match.index, match[0]);
  for (const match of text.matchAll(hintIpv4)) {
    if (match[0].split(/[:/]/)[0].split('.').every(part => Number(part) < 256)) add('address', match.index, match[0]);
  }
  for (const match of text.matchAll(hintIpv6)) {
    const value = match[0].replace(/\.+$|(?<!:):$/, '');
    if (isIpv6(value)) add('address', match.index, value);
  }
  for (const match of text.matchAll(hintHash)) if (/\d/.test(match[0]) && /[a-f]/i.test(match[0])) add('hash', match.index, match[0]);
  for (const match of text.matchAll(hintNumber)) add('number', match.index, match[0]);
  return hints.sort((a, b) => a.start - b.start);
}

// Labels in the order they are given out, the easiest keys first. All have the same length, so none is the start
// of another.
const hintKeys = 'fjdkslaghrueiwoqptyvncmxzb';
function hintLabels(count) {
  if (count <= hintKeys.length) return [...hintKeys].slice(0, Math.max(0, count));
  return Array.from({ length: Math.min(count, hintKeys.length ** 2) }, (_, index) => hintKeys[Math.floor(index / hintKeys.length)] + hintKeys[index % hintKeys.length]);
}

// The items with cells inside the viewport [top, top + rows), top to bottom. `row` is the buffer row an item starts
// on, and `spans` its visible pieces as { row, column, width } in cells of the viewport.
function screenHints(buffer, top, rows) {
  const found = [];
  for (let y = top; y < top + rows; y++) {
    if (y > top && buffer.getLine(y)?.isWrapped) continue;
    const { text, cells } = hintLinks.logicalLine(buffer, y);
    for (const hint of findHints(text)) {
      const spans = [];
      for (const cell of cells.slice(hint.start, hint.end)) {
        const row = cell.y - 1 - top;
        if (row < 0 || row >= rows) continue;
        let span = spans.at(-1);
        if (span?.row !== row) spans.push(span = { row, column: cell.x - 1, width: 0 });
        span.width = cell.x - 1 + (buffer.getLine(cell.y - 1).getCell(cell.x - 1).getWidth() || 1) - span.column;
      }
      if (spans.length) found.push({ ...hint, row: cells[hint.start].y - 1, spans });
    }
  }
  return found;
}

// The label of each text on screen: the lowest item gets the first label, and a text shown twice has one.
function labelHints(hints) {
  const texts = [...new Set(hints.map(hint => hint.text).reverse())];
  const labels = hintLabels(texts.length);
  return new Map(texts.slice(0, labels.length).map((text, index) => [text, labels[index]]));
}

// The parts below run in the window only. One terminal at a time shows its hints.

let openHints;

// `session` is the shell's session; a Serial block has none.
function startHints(term, session) {
  endHints();
  if (!term) return report(new Error('Choose a terminal block first.'), true);
  const scan = () => screenHints(term.buffer.active, term.buffer.active.viewportY, term.rows);
  const labels = labelHints(scan());
  if (!labels.size) {
    term.focus();
    return report(new Error('No links, paths, hashes, addresses or numbers on this screen.'), true);
  }
  const screen = term.element.querySelector('.xterm-screen');
  const style = getComputedStyle(screen);
  const size = { width: parseFloat(style.width), height: parseFloat(style.height) };
  const cell = { width: size.width / term.cols, height: size.height / term.rows };
  const layer = uiElement('div', 'terminal-hints');
  const marks = uiElement('div');
  // The layer takes the focus, so neither keys nor an input method reach the program.
  layer.tabIndex = -1;
  layer.setAttribute('role', 'application');
  layer.setAttribute('aria-label', (labels.size === 1 ? '1 label' : labels.size + ' labels') + ' on this terminal. Type a label to copy it, with Shift to open it. Escape closes.');
  const help = uiElement('div', 'hint-help', 'Type a label to copy · Shift opens · Esc');
  help.setAttribute('aria-hidden', 'true');
  help.hidden = size.width < 380;
  layer.style.fontFamily = term.options.fontFamily;
  layer.style.fontSize = term.options.fontSize + 'px';
  layer.append(marks, help);
  screen.append(layer);
  const state = openHints = { term, session, layer, labels, typed: '', shown: [], drawn: '' };

  // New output or scrolling moves the items; a text keeps its label for as long as it is on screen.
  state.draw = () => {
    state.shown = scan().filter(hint => labels.has(hint.text));
    if (!state.shown.length) return endHints();
    const drawn = state.typed + JSON.stringify(state.shown.map(hint => [hint.text, hint.spans]));
    if (drawn === state.drawn) return;
    state.drawn = drawn;
    const nodes = [];
    for (const hint of state.shown) {
      const label = labels.get(hint.text);
      if (!label.startsWith(state.typed)) continue;
      hint.spans.forEach((span, index) => {
        const box = uiElement('span', 'hint-box');
        box.style.cssText = 'left:' + span.column * cell.width + 'px;top:' + span.row * cell.height + 'px;width:' + span.width * cell.width + 'px;height:' + cell.height + 'px';
        if (!index) {
          const chip = uiElement('span', 'hint-label');
          chip.append(uiElement('span', 'hint-typed', state.typed), label.slice(state.typed.length));
          box.append(chip);
        }
        nodes.push(box);
      });
    }
    marks.replaceChildren(...nodes);
    // The help line moves to the bottom when it would cover an item at the top.
    help.toggleAttribute('data-low', state.shown.some(hint => hint.spans.some(span => span.row * cell.height < 32 && (span.column + span.width) * cell.width > size.width - 240)));
  };
  const close = () => endHints();
  const rendered = term.onRender(state.draw);
  const resized = term.onResize(close);
  layer.addEventListener('focusout', close);
  window.addEventListener('pointerdown', close, true);
  state.release = () => {
    rendered.dispose();
    resized.dispose();
    layer.removeEventListener('focusout', close);
    window.removeEventListener('pointerdown', close, true);
  };
  state.draw();
  layer.focus({ preventScroll: true });
}

// Closes the hints, of one terminal when `term` is given. The terminal gets the focus back if the hints had it.
function endHints(term) {
  const state = openHints;
  if (!state || (term && state.term !== term)) return;
  openHints = undefined;
  state.release();
  const focused = document.activeElement === state.layer;
  state.layer.remove();
  if (focused && !term) state.term.focus();
}

function pickHint(state, label, open) {
  // The lowest of several equal texts, whose folder is the most recent.
  const hint = state.shown.findLast(item => state.labels.get(item.text) === label);
  if (!hint) return;
  const { term, session } = state;
  const box = term.element.querySelector('.xterm-screen').getBoundingClientRect();
  const span = hint.spans[0];
  const point = { clientX: box.left + span.column * box.width / term.cols, clientY: box.top + (span.row + 1) * box.height / term.rows };
  endHints();
  if (open && hint.kind === 'url') return window.jov.openLink(hint.text).catch(report);
  if (open && hint.kind === 'path' && session && !session.container) return openTerminalPath(session.tab, session, session.id, hint.link, hint.row, point);
  window.jov.writeClipboard(hint.text)
    .then(() => report(new Error('Copied ' + (hint.text.length > 80 ? hint.text.slice(0, 79) + '…' : hint.text)), true)).catch(report);
}

// The window's key handler asks here first. 'taken': the hints used the key. 'closed': a shortcut closed them and
// still runs, as if pressed in the terminal. Undefined: no hints are open.
function hintKey(event) {
  const state = openHints;
  if (!state) return undefined;
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph'].includes(event.key)) return 'taken';
  if ((event.ctrlKey || event.altKey || event.metaKey) && shortcutFor(event) !== 'terminal.hints') {
    endHints();
    return 'closed';
  }
  event.preventDefault();
  event.stopPropagation();
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : '';
  if (event.ctrlKey || event.altKey || event.metaKey) {
    if (!event.repeat) endHints();
  } else if (letter) {
    if (event.repeat) return 'taken';
    const typed = state.typed + letter;
    const matches = state.shown.map(hint => state.labels.get(hint.text)).filter(label => label.startsWith(typed));
    if (matches.includes(typed)) pickHint(state, typed, event.shiftKey);
    else if (matches.length) {
      state.typed = typed;
      state.draw();
    }
  } else if (event.code === 'Backspace' && state.typed) {
    state.typed = state.typed.slice(0, -1);
    state.draw();
  } else endHints();
  return 'taken';
}

if (typeof module !== 'undefined') module.exports = { findHints, hintLabels, screenHints, labelHints };
