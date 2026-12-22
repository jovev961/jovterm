'use strict';
// File paths in terminal output: absolute and relative paths with the locations compilers, test runners and
// tools print after them (file:12, file:12:5, file(12,5), File "x.py", line 12). Ctrl+click (Cmd+click)
// shows what to do with one; renderer.js builds that menu. URLs are left to the web links addon.

// Characters that end an unquoted path. Spaces end it too, so a path with spaces must be quoted.
const pathStop = '\\s"\'`<>|*?:;,()\\[\\]{}';
const segment = '[^' + pathStop + '\\\\/]+';
const unquoted = new RegExp(
  '(?<=^|[\\s(\\[{=\'",>])' +
  '(' +
    // A path with at least one separator: C:\x, /x, ~/x, ./x, ../x, src/x, src/ (a folder)
    '(?:[A-Za-z]:[\\\\/]|~[\\\\/]|\\.{1,2}[\\\\/]|[\\\\/])?(?:' + segment + '[\\\\/])+(?:' + segment + ')?' +
    // or a bare file name with an extension, only when a line number follows
    '|' + segment + '\\.[A-Za-z][A-Za-z0-9]{0,7}(?=:\\d|\\(\\d)' +
  ')' +
  // :line, :line:column, (line), (line,column)
  '(?::(\\d{1,7})(?::(\\d{1,5}))?|\\((\\d{1,7})(?:[,:]\\s?(\\d{1,5}))?\\))?',
  'g');
// "path" or 'path', with Python's `, line 12` after it.
const quoted = /(["'])((?:[A-Za-z]:)?[^"'\r\n]{1,1024})\1(?:,\s*line\s+(\d{1,7}))?/g;
const url = /\b[a-z][\w+.-]*:\/\/\S+|\bwww\.\S+/gi;

function looksLikePath(value, withLine) {
  if (!/[A-Za-z]/.test(value)) return false;
  if (/^[A-Za-z]:[\\/]|^[\\/~]|^\.{1,2}[\\/]/.test(value)) return value.replace(/^[A-Za-z]:/, '').length > 1;
  // Relative: a file with an extension, a folder written with a trailing separator, or any path with a line.
  const name = value.split(/[\\/]/).at(-1);
  return withLine || /\.[A-Za-z0-9]{1,8}$/.test(name) || name === '';
}

function number(value) {
  return value === undefined ? undefined : Number(value);
}

// Returns [{ start, end, path, line, column }] for a line of text; `end` is exclusive.
function findPathLinks(text) {
  const links = [];
  if (typeof text !== 'string' || !text || text.length > 8192) return links;
  const taken = [...text.matchAll(url)].map(match => [match.index, match.index + match[0].length]);
  const free = (start, end) => !taken.some(([from, to]) => start < to && end > from);
  // Quotes matter only for a path with spaces, or Python's `File "x.py", line 12`; other quoted text is
  // read like the rest of the line, so "src/a.js:3" keeps its line number.
  for (const match of text.matchAll(quoted)) {
    let value = match[2];
    let line = number(match[3]);
    let column;
    if (line === undefined && !/\s/.test(value.trim())) continue;
    const location = line === undefined ? /:(\d{1,7})(?::(\d{1,5}))?$/.exec(value) : null;
    if (location) {
      value = value.slice(0, location.index);
      line = number(location[1]);
      column = number(location[2]);
    }
    if (value !== value.trim() || (!/[\\/]/.test(value) && line === undefined)) continue;
    if (!looksLikePath(value, line !== undefined) || !free(match.index, match.index + match[0].length)) continue;
    const start = match.index + 1;
    links.push({ start, end: start + match[2].length, path: value, line, column });
    taken.push([match.index, match.index + match[0].length]);
  }
  for (const match of text.matchAll(unquoted)) {
    let value = match[1];
    let end = match.index + match[0].length;
    const line = number(match[2] ?? match[4]);
    const column = number(match[3] ?? match[5]);
    // A sentence ending right after a path: "see src/a.js."
    if (line === undefined) {
      const trimmed = value.replace(/\.+$/, '');
      end -= value.length - trimmed.length;
      value = trimmed;
    }
    if (!value || !looksLikePath(value, line !== undefined) || !free(match.index, end)) continue;
    links.push({ start: match.index, end, path: value, line, column });
  }
  return links.sort((a, b) => a.start - b.start);
}

// The text of the logical line holding buffer row `row` (rows that wrapped are one line), with the cell of
// each character so links can name their range. Wide characters take two cells and one character.
function logicalLine(buffer, row, limit = 8192) {
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped && row - first < 64) first--;
  let text = '';
  const cells = [];
  for (let y = first; y < first + 128 && text.length < limit; y++) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      // One entry per UTF-16 unit, as matches count them: an emoji is two.
      for (let unit = 0; unit < chars.length; unit++) cells.push({ x: x + 1, y: y + 1 });
    }
  }
  const trimmed = text.replace(/\s+$/, '');
  return { text: trimmed, cells: cells.slice(0, trimmed.length) };
}

// A link provider for one terminal. `open(link, row, event)` runs on Ctrl+click (Cmd+click on macOS); `row` is
// the buffer row the link was clicked on, so the caller can tell which command printed it.
function pathLinkProvider(term, { open, enabled = () => true, primary = event => event.ctrlKey }) {
  return {
    provideLinks(y, callback) {
      if (!enabled()) return callback(undefined);
      const { text, cells } = logicalLine(term.buffer.active, y - 1);
      const links = findPathLinks(text)
        .filter(link => cells[link.start] && cells[link.end - 1])
        .map(link => {
          const start = cells[link.start];
          const end = cells[link.end - 1];
          return {
            range: { start, end },
            text: text.slice(link.start, link.end),
            decorations: { pointerCursor: true, underline: true },
            activate: event => { if (primary(event)) open(link, y - 1, event); },
          };
        })
        .filter(link => link.range.start.y <= y && link.range.end.y >= y);
      callback(links.length ? links : undefined);
    },
  };
}

// The command line that runs a program at `file` (an absolute path) in a shell of `profile`, quoted so the
// shell reads the whole path as one word and expands nothing in it; null when it cannot be quoted safely.
function runPathCommand(file, profile) {
  if (typeof file !== 'string' || !file || /[\x00-\x1f\x7f]/.test(file)) return null;
  if (profile === 'powershell' || profile === 'pwsh') {
    // PowerShell reads the typographic single quotes as quotes too, so each is doubled like '.
    return "& '" + file.replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote) + "'";
  }
  if (profile === 'cmd') {
    // cmd expands %NAME% even inside double quotes, and a file name cannot hold a double quote.
    if (/[%"]/.test(file)) return null;
    return /\.ps1$/i.test(file) ? 'powershell -File "' + file + '"' : '"' + file + '"';
  }
  if (profile === 'nu') return file.includes("'") ? null : "^'" + file + "'";
  // fish reads \' and \\ inside single quotes as escapes; the POSIX shells read nothing there.
  if (profile === 'fish') return "'" + file.replace(/[\\']/g, char => '\\' + char) + "'";
  if (['shell', 'bash', 'zsh'].includes(profile)) return "'" + file.replace(/'/g, "'\\''") + "'";
  return null;
}

if (typeof module !== 'undefined') module.exports = { findPathLinks, logicalLine, pathLinkProvider, runPathCommand };
