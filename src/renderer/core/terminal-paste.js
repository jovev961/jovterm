'use strict';
// Paste check: a shell without bracketed paste runs every pasted line as soon as it arrives, and a trailing
// line break runs even a single command before it can be read. JovTerm's own paste paths (Ctrl+Shift+V,
// right-click paste, the Edit menu's Paste on macOS) show such text in a sheet first. Programs that turn on
// bracketed paste handle pastes themselves and are not asked.

const pastePreviewLines = 200;
const pastePreviewColumns = 400;

function pasteNeedsCheck(text, bracketed) {
  return !bracketed && typeof text === 'string' && /[\r\n]/.test(text);
}

function pasteLines(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
}

// Control characters other than tab as visible symbols (U+2400 block, ␡ for DEL), so hidden escapes show.
function visibleControls(line) {
  return line.replace(/[\x00-\x08\x0a-\x1f\x7f]/g, char => char === '\x7f' ? '\u2421' : String.fromCharCode(0x2400 + char.charCodeAt(0)));
}

// { lines: [{ text, control }], more, count, trailing }: at most 200 lines of 400 characters for display.
function pastePreview(text) {
  const all = pasteLines(text);
  const lines = all.slice(0, pastePreviewLines).map(line => {
    const cut = line.length > pastePreviewColumns ? line.slice(0, pastePreviewColumns) + '…' : line;
    return { text: visibleControls(cut), control: /[\x00-\x08\x0a-\x1f\x7f]/.test(line) };
  });
  return { lines, count: all.length, more: Math.max(0, all.length - pastePreviewLines), trailing: /[\r\n]$/.test(text) };
}

// One line for the shell: continuation characters at the end of a line go, lines join with one space,
// empty lines and trailing line breaks are dropped.
function joinPastedLines(text, continuation = '\\') {
  return pasteLines(text)
    .map(line => {
      const trimmed = line.trimEnd();
      return trimmed.endsWith(continuation) ? trimmed.slice(0, -continuation.length).trimEnd() : trimmed;
    })
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ');
}

// The line-continuation character of the shell a session runs.
function continuationFor(session) {
  if (session?.remote || session?.container) return '\\';
  if (session?.profile === 'powershell' || session?.profile === 'pwsh') return '`';
  if (session?.profile === 'cmd') return '^';
  return '\\';
}

let pasteResolve;

function closePasteSheet(choice) {
  const resolve = pasteResolve;
  pasteResolve = undefined;
  if ($('paste-dialog').open) $('paste-dialog').close();
  resolve?.(choice);
}

// Resolves to 'paste', 'line' or undefined (cancelled). `blocks` counts the blocks of a group typing together.
function askPaste(text, shellName, blocks = 1) {
  const preview = pastePreview(text);
  const dialog = $('paste-dialog');
  const into = blocks > 1 ? ' into ' + blocks + ' blocks' : '';
  $('paste-heading').textContent = preview.count === 1 ? 'Paste and run this line' + into + '?' : 'Paste ' + preview.count + ' lines' + into + '?';
  const runs = blocks > 1 ? 'The shells in these blocks run ' : shellName + ' runs ';
  $('paste-description').textContent = runs + (preview.trailing || preview.count > 1 ? 'each line' : 'the line') + ' as a command when it is pasted.';
  const rows = preview.lines.map((line, index) => {
    const row = document.createElement('span');
    row.className = 'paste-line';
    const number = document.createElement('span');
    number.className = 'paste-number';
    number.textContent = String(index + 1);
    const content = document.createElement('span');
    content.textContent = line.text || ' ';
    if (line.control) content.className = 'paste-control';
    row.append(number, content);
    return row;
  });
  $('paste-lines').replaceChildren(...rows);
  // A single line with its line break can still be pasted without running it.
  $('paste-line').textContent = preview.count === 1 ? 'Paste Without Running' : 'Paste as One Line';
  $('paste-more').hidden = !preview.more;
  $('paste-more').textContent = '… and ' + preview.more + (preview.more === 1 ? ' more line' : ' more lines');
  $('paste-status').textContent = preview.lines.some(line => line.control) ? 'Contains control characters.' : 'Turn off in Settings → Terminal.';
  $('paste-status').toggleAttribute('data-error', preview.lines.some(line => line.control));
  return new Promise(resolve => {
    pasteResolve = resolve;
    dialog.showModal();
    $('paste-confirm').focus();
  });
}

// Pastes into a shell session, asking first when the shell would run the lines. In a group of blocks typing
// together the paste goes to all of them, so it asks when any of their programs lacks bracketed paste.
async function pasteIntoSession(session, text, signal) {
  const term = session?.term;
  if (!term || !text) return;
  const sessions = broadcastSessions(session);
  const paste = value => {
    // A paste counts as typed input, so a group copies it to its other blocks.
    session.typedAt = performance.now();
    term.paste(value);
  };
  if (!settings.pasteCheck || !pasteNeedsCheck(text, sessions.every(item => item.term.modes.bracketedPasteMode))) {
    paste(text);
    return;
  }
  if (pasteResolve) return;
  const shellName = session.container?.name || session.remote?.name || profileNames[session.profile] || 'This shell';
  const choice = await askPaste(text, shellName, sessions.length);
  if (!choice || signal?.aborted || !term.element?.isConnected) return;
  paste(choice === 'line' ? joinPastedLines(text, continuationFor(session)) : text);
  term.focus();
}

function initPaste() {
  const dialog = $('paste-dialog');
  $('paste-confirm').onclick = () => closePasteSheet('paste');
  $('paste-line').onclick = () => closePasteSheet('line');
  // Escape, a click outside, and the Close and Cancel buttons all cancel.
  dialog.addEventListener('close', () => closePasteSheet());
}

if (typeof module !== 'undefined') module.exports = { pasteNeedsCheck, pastePreview, joinPastedLines, continuationFor, pastePreviewLines, pastePreviewColumns };
