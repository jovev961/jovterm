'use strict';
// Command marks from shell integration (OSC 133, the FinalTerm sequences): A starts a prompt, B ends it
// where input begins, C starts a command's output and D;<exit> ends the command. JovTerm's own shell hooks
// print them (src/main/shells.js, shell-integration/); a remote shell or prompt that prints them works too.
// Any program can print these sequences, so marks only move the view and copy text already on screen.

const maxCommands = 1000;
const maxOutput = 4 * 1024 * 1024;

// Returns { kind, exit } for an OSC 133 payload, or null for anything else. Only D carries a value we use.
function parseCommandMark(value) {
  const [kind, code] = String(value).split(';');
  if (!['A', 'B', 'C', 'D'].includes(kind)) return null;
  if (kind !== 'D' || !/^-?\d{1,10}$/.test(code || '')) return { kind };
  const exit = Number(code);
  return Number.isSafeInteger(exit) && Math.abs(exit) <= 2 ** 32 ? { kind, exit } : { kind };
}

// "4.2 s", "3 min", "1 h 5 min"
function formatDuration(ms) {
  if (!(ms >= 0)) return '';
  if (ms < 10000) return (ms / 1000).toFixed(1) + ' s';
  const seconds = Math.round(ms / 1000);
  if (seconds < 120) return seconds + ' s';
  const minutes = Math.round(seconds / 60);
  return minutes < 120 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
}

// Text of buffer rows [start, end], joining rows that wrapped. `fromColumn` and `toColumn` cut the first
// and last row. Stops at `limit` characters.
function bufferText(buffer, start, end, fromColumn = 0, toColumn, limit = maxOutput) {
  let text = '';
  for (let row = start; row <= end && text.length < limit; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    const next = buffer.getLine(row + 1);
    const last = row === end;
    text += line.translateToString(!last || toColumn === undefined, row === start ? fromColumn : 0, last ? toColumn : undefined);
    if (!last && !next?.isWrapped) text += '\n';
  }
  return text.slice(0, limit).replace(/\s+$/, '');
}

// Tracks the commands of one terminal. `hooks.finished(command)` runs when a command ends;
// `hooks.decorate(command)` returns the decoration for its prompt, or nothing.
function createCommandMarks(term, hooks = {}) {
  const commands = [];
  let current;
  // Enter pressed after a command ended (D) and before the next prompt was drawn: the shell reads it at
  // that prompt, so the command starts there, at B.
  let ahead = false;
  let seen = false;
  let disposed = false;
  const buffer = () => term.buffer.normal;
  const inNormal = () => term.buffer.active === term.buffer.normal;
  const marker = () => (inNormal() ? term.registerMarker(0) : undefined);

  function drop(command) {
    for (const key of ['prompt', 'input', 'output', 'end']) command[key]?.dispose();
    command.decoration?.dispose();
  }
  // A command whose prompt leaves the scrollback is forgotten with it. A prompt marker replaced by
  // `realign` does not count.
  function watch(command) {
    const prompt = command.prompt;
    prompt.onDispose(() => {
      if (command.prompt !== prompt) return;
      const index = commands.indexOf(command);
      if (index >= 0) commands.splice(index, 1);
      drop(command);
    });
  }
  function remember(command) {
    commands.push(command);
    watch(command);
    while (commands.length > maxCommands) drop(commands.shift());
    command.decoration = hooks.decorate?.(command);
  }

  // The first and last buffer rows of the line that wraps through `row`.
  function lineStart(row) {
    while (row > 0 && buffer().getLine(row)?.isWrapped) row--;
    return row;
  }
  function lineEnd(row) {
    while (buffer().getLine(row + 1)?.isWrapped) row++;
    return row;
  }
  // A new marker on buffer row `line`; markers are placed relative to the cursor.
  function markerAt(line) {
    const active = buffer();
    return term.registerMarker(line - (active.baseY + active.cursorY));
  }
  function move(command, key, line) {
    const old = command[key];
    if (!old || old.isDisposed || old.line === line) return false;
    const next = markerAt(line);
    if (!next) return false;
    command[key] = next;
    if (key === 'prompt' && commands.includes(command)) watch(command);
    old.dispose();
    return true;
  }
  // When a resize rewraps lines, xterm can leave a marker on a continuation row of its line. Prompts and
  // ends belong on the first row of their line, and output that follows Enter starts after its last row.
  function realign() {
    if (disposed || !inNormal()) return;
    for (const command of [...commands, ...(current ? [current] : [])]) {
      if (command.prompt && !command.prompt.isDisposed && move(command, 'prompt', lineStart(command.prompt.line)) && commands.includes(command)) {
        command.decoration?.dispose();
        command.decoration = hooks.decorate?.(command);
      }
      if (command.end && !command.end.isDisposed && command.endColumn === 0) move(command, 'end', lineStart(command.end.line));
      if (command.outputAfter && command.output && !command.output.isDisposed) move(command, 'output', lineEnd(command.output.line));
    }
  }

  // Output starts on the row after the one Enter was pressed on, unless the shell marked it with C.
  function outputStart(command) {
    if (!command.output || command.output.isDisposed) return undefined;
    return command.output.line + (command.outputAfter ? 1 : 0);
  }
  function outputEnd(command) {
    if (!command.end || command.end.isDisposed) return undefined;
    return command.end.line - (command.endColumn > 0 ? 0 : 1);
  }

  // The buffer rows a command takes, prompt to last output row, or undefined once a part of it is gone. A
  // command that is still running reaches to the cursor.
  function range(command) {
    if (!command.prompt || command.prompt.isDisposed) return undefined;
    const first = command.prompt.line;
    const input = command.input && !command.input.isDisposed ? command.input.line : first;
    const last = command === current ? buffer().baseY + buffer().cursorY : outputEnd(command);
    // Above its own prompt: the screen was cleared under it.
    if (last === undefined || last < first) return undefined;
    return { first, last: Math.max(last, lineEnd(input)) };
  }

  function finish(exit) {
    const command = current;
    current = undefined;
    if (!command?.output || command.output.isDisposed) {
      if (command) drop(command);
      return;
    }
    // A command typed ahead has its text read from the prompt row now that the shell has echoed it.
    if (!command.text && command.input && !command.input.isDisposed) {
      command.text = bufferText(buffer(), command.input.line, lineEnd(command.input.line), command.inputColumn, undefined, 64 * 1024).trim();
    }
    if (!command.text) {
      drop(command);
      return;
    }
    // Output follows the last row of a command that wrapped.
    if (command.outputAfter) move(command, 'output', lineEnd(command.output.line));
    command.end = marker();
    command.endColumn = buffer().cursorX;
    command.exit = exit;
    command.duration = performance.now() - command.started;
    if (!command.end) {
      drop(command);
      return;
    }
    remember(command);
    hooks.finished?.(command);
  }

  // A new prompt is always below the commands before it. Any that sit at or below it were on rows since
  // cleared: ConPTY clears a screen by blanking each row, which leaves xterm's markers behind.
  function forgetFrom(line) {
    for (let index = commands.length - 1; index >= 0 && commands[index].prompt.line >= line; index--) drop(commands[index]);
  }

  function handle(value) {
    if (disposed) return true;
    const mark = parseCommandMark(value);
    if (!mark) return true;
    if (mark.kind === 'A') {
      seen = true;
      // A prompt with no D for the command before (a shell without exit codes, or one that was
      // interrupted) still closes that command.
      if (current?.output) finish(undefined);
      else if (current) drop(current);
      const prompt = marker();
      if (prompt) forgetFrom(prompt.line);
      current = prompt ? { prompt, directory: hooks.directory?.() } : undefined;
    } else if (mark.kind === 'B') {
      if (current && !current.output) {
        current.input?.dispose();
        current.input = marker();
        current.inputColumn = buffer().cursorX;
        if (ahead && current.input) {
          ahead = false;
          current.directory = hooks.directory?.() ?? current.directory;
          current.output = marker();
          current.outputAfter = true;
          current.started = performance.now();
        }
      }
    } else if (mark.kind === 'C') {
      if (current) {
        // C comes after Enter in zsh and fish, so it replaces the Enter guess.
        current.output?.dispose();
        current.output = marker();
        current.outputAfter = false;
        current.started ??= performance.now();
      }
    } else if (mark.kind === 'D') {
      if (current?.output) finish(mark.exit);
    }
    return true;
  }

  // Enter at a prompt. `typed` is what the same keystroke sent before Enter (a paste can arrive whole).
  // Returns the full command text, read from where the prompt ended.
  function enter(typed = '', fallback = '') {
    if (seen && !current && inNormal()) {
      ahead = true;
      return typed.replace(/[\x00-\x1f\x7f]/g, '').trim();
    }
    if (!seen || !current || current.output || !inNormal()) return undefined;
    const active = buffer();
    const row = active.baseY + active.cursorY;
    let text = fallback;
    if (current.input && !current.input.isDisposed && current.input.line <= row) {
      text = bufferText(active, current.input.line, row, current.inputColumn, Math.max(active.cursorX, current.input.line === row ? current.inputColumn : 0), 64 * 1024) + typed;
    }
    text = text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    if (!text) return '';
    current.text = text;
    // The folder is read now, not at A: shells report it (OSC 7, OSC 9;9) while drawing the prompt.
    current.directory = hooks.directory?.() ?? current.directory;
    current.output = marker();
    current.outputAfter = true;
    current.started = performance.now();
    return text;
  }

  function output(command) {
    const start = outputStart(command);
    const end = outputEnd(command);
    if (start === undefined || end === undefined || end < start) return '';
    return bufferText(buffer(), start, end);
  }

  function select(command) {
    const start = outputStart(command);
    const end = outputEnd(command);
    if (start === undefined || end === undefined || end < start) return false;
    term.selectLines(start, end);
    term.scrollToLine(Math.max(0, start - 1));
    return true;
  }

  // Scrolls so the previous or next prompt is at the top. Returns false when there is none.
  function jump(direction) {
    if (!inNormal()) return false;
    const lines = commands.map(command => command.prompt.line);
    if (current?.prompt && !current.prompt.isDisposed) lines.push(current.prompt.line);
    const top = term.buffer.active.viewportY;
    const target = direction < 0
      ? lines.filter(line => line < top).at(-1)
      : lines.find(line => line > top);
    if (target === undefined) {
      if (direction > 0) term.scrollToBottom();
      return false;
    }
    term.scrollToLine(target);
    return true;
  }

  return {
    handle,
    enter,
    realign,
    output,
    select,
    jump,
    get active() { return seen; },
    get running() { return Boolean(current?.output); },
    // A prompt is drawn and waits for a command.
    get atPrompt() { return Boolean(current && !current.output && inNormal()); },
    current: () => (current?.output ? current : undefined),
    range,
    last: () => commands.at(-1),
    // The folder the shell was in at the prompt before buffer row `row`, for paths that command printed.
    directoryAt(row) {
      if (current?.prompt && !current.prompt.isDisposed && current.prompt.line <= row) return current.directory;
      for (let index = commands.length - 1; index >= 0; index--) {
        if (commands[index].prompt.line <= row) return commands[index].directory;
      }
      return undefined;
    },
    commands: () => commands.slice(),
    dispose() {
      disposed = true;
      for (const command of commands.splice(0)) drop(command);
      if (current) drop(current);
      current = undefined;
    },
  };
}

if (typeof module !== 'undefined') module.exports = { parseCommandMark, formatDuration, bufferText, createCommandMarks, maxCommands };
