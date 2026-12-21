'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCommandMark, formatDuration, createCommandMarks, maxCommands } = require('../src/renderer/core/terminal-marks');

// A small stand-in for an xterm Terminal: rows of text, a cursor at the end of the last row, and markers.
function fakeTerm() {
  const rows = [{ text: '', wrapped: false }];
  const markers = new Set();
  const buffer = {
    get baseY() { return 0; },
    get cursorY() { return rows.length - 1; },
    get cursorX() { return rows.at(-1).text.length; },
    viewportY: 0,
    getLine(index) {
      const row = rows[index];
      return row && {
        isWrapped: row.wrapped,
        translateToString(trim, start = 0, end) {
          const text = row.text.slice(start, end);
          return trim ? text.replace(/\s+$/, '') : text;
        },
      };
    },
  };
  const term = {
    buffer: { normal: buffer, active: buffer },
    selection: undefined,
    registerMarker(offset = 0) {
      const listeners = [];
      const marker = {
        line: rows.length - 1 + offset, isDisposed: false,
        onDispose: listener => listeners.push(listener),
        dispose() { if (marker.isDisposed) return; marker.isDisposed = true; markers.delete(marker); listeners.forEach(listener => listener()); },
      };
      markers.add(marker);
      return marker;
    },
    selectLines(start, end) { term.selection = [start, end]; },
    scrollToLine(line) { buffer.viewportY = line; },
    scrollToBottom() { buffer.viewportY = rows.length - 1; },
    print(text) { rows.at(-1).text += text; },
    newline(wrapped = false) { rows.push({ text: '', wrapped }); },
    markers,
    rows,
  };
  return term;
}

// Draws a prompt the way the shell hooks do: D for the last command, A, the prompt text, then B.
function prompt(term, marks, exit) {
  if (term.rows.at(-1).text) term.newline();
  marks.handle(exit === undefined ? 'D' : 'D;' + exit);
  marks.handle('A');
  term.print('PS C:\\work> ');
  marks.handle('B');
}

test('OSC 133 payloads parse to a kind and a bounded exit code', () => {
  assert.deepEqual(parseCommandMark('A'), { kind: 'A' });
  assert.deepEqual(parseCommandMark('B'), { kind: 'B' });
  assert.deepEqual(parseCommandMark('C'), { kind: 'C' });
  assert.deepEqual(parseCommandMark('D;0'), { kind: 'D', exit: 0 });
  assert.deepEqual(parseCommandMark('D;-1073741510'), { kind: 'D', exit: -1073741510 });
  assert.deepEqual(parseCommandMark('D'), { kind: 'D' });
  assert.deepEqual(parseCommandMark('D;x'), { kind: 'D' });
  assert.deepEqual(parseCommandMark('D;99999999999'), { kind: 'D' });
  assert.deepEqual(parseCommandMark('A;cl=m;aid=1'), { kind: 'A' });
  assert.equal(parseCommandMark('E;ls'), null);
  assert.equal(parseCommandMark(''), null);
});

test('durations read as seconds, minutes or hours', () => {
  assert.equal(formatDuration(4210), '4.2 s');
  assert.equal(formatDuration(65000), '65 s');
  assert.equal(formatDuration(180000), '3 min');
  assert.equal(formatDuration(3900000), '65 min');
  assert.equal(formatDuration(7500000), '2 h 5 min');
  assert.equal(formatDuration(undefined), '');
});

test('a command keeps its text, output and exit code', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command), directory: () => 'C:\\work' });
  assert.equal(marks.active, false);
  prompt(term, marks, 0);
  assert.equal(marks.active, true);
  term.print('git status');
  assert.equal(marks.enter(''), 'git status');
  assert.equal(marks.running, true);
  term.newline();
  term.print('On branch main');
  term.newline();
  term.print('nothing to commit, working tree clean ');
  prompt(term, marks, 1);
  assert.equal(finished.length, 1);
  const [command] = finished;
  assert.equal(command.text, 'git status');
  assert.equal(command.exit, 1);
  assert.equal(command.directory, 'C:\\work');
  assert.ok(command.duration >= 0);
  assert.equal(marks.output(command), 'On branch main\nnothing to commit, working tree clean');
  assert.equal(marks.last(), command);
  assert.equal(marks.select(command), true);
  assert.deepEqual(term.selection, [1, 2]);
});

test('a command spans its prompt to its last output row, and to the cursor while it runs', () => {
  const term = fakeTerm();
  const marks = createCommandMarks(term);
  prompt(term, marks, 0);
  assert.equal(marks.atPrompt, true);
  assert.equal(marks.current(), undefined, 'a waiting prompt is no command');
  term.print('build a very long');
  term.newline(true);
  term.print(' line');
  marks.enter('');
  assert.equal(marks.atPrompt, false);
  const running = marks.current();
  assert.deepEqual(marks.range(running), { first: 0, last: 1 });
  term.newline();
  term.print('one');
  term.newline();
  term.print('two');
  assert.deepEqual(marks.range(running), { first: 0, last: 3 });
  prompt(term, marks, 0);
  assert.equal(marks.current(), undefined);
  assert.deepEqual(marks.range(marks.last()), { first: 0, last: 3 });
  // No output: the rows of the command line alone.
  term.print('cd ..');
  marks.enter('');
  prompt(term, marks, 0);
  assert.deepEqual(marks.range(marks.last()), { first: 4, last: 4 });
  // Rows that were cleared take the range with them.
  marks.last().end.dispose();
  assert.equal(marks.range(marks.last()), undefined);
});

test('a prompt drawn above earlier commands forgets them: the screen was cleared row by row', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command) });
  for (const text of ['one', 'two', 'clear']) {
    prompt(term, marks, 0);
    term.print(text);
    marks.enter('');
    term.newline();
    if (text !== 'clear') term.print('out');
  }
  // ConPTY blanks each row and goes home; xterm keeps every marker where it was.
  term.rows.splice(0, term.rows.length, { text: '', wrapped: false });
  assert.equal(marks.range(marks.current()), undefined, 'the running command is below the cursor');
  prompt(term, marks, 0);
  assert.deepEqual(finished.map(command => command.text), ['one', 'two', 'clear'], 'clear still ends');
  assert.deepEqual(marks.commands(), []);
  assert.equal(term.markers.size, 2, 'only the new prompt and its input');
  term.print('next');
  marks.enter('');
  term.newline();
  term.print('out');
  prompt(term, marks, 0);
  assert.deepEqual(marks.commands().map(command => command.text), ['next']);
  assert.deepEqual(marks.range(marks.last()), { first: 0, last: 1 });
});

test('text typed with Enter in one keystroke (a paste) counts, and wrapped rows join', () => {
  const term = fakeTerm();
  const marks = createCommandMarks(term);
  prompt(term, marks, 0);
  term.print('echo aaaa');
  term.newline(true);
  term.print('bbbb');
  assert.equal(marks.enter(' && dir'), 'echo aaaabbbb && dir');
});

test('an empty Enter, or a prompt without D, never leaves a half command', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command) });
  prompt(term, marks, 0);
  assert.equal(marks.enter(''), '');
  prompt(term, marks, 0);
  assert.equal(finished.length, 0);
  term.print('dir');
  marks.enter('');
  term.newline();
  term.print('output');
  // A shell that sends no D (cmd sends D without a code; this one none at all) still ends the command at A.
  term.newline();
  marks.handle('A');
  assert.equal(finished.length, 1);
  assert.equal(finished[0].exit, undefined);
  assert.equal(marks.output(finished[0]), 'output');
});

test('C from the shell replaces the Enter guess for where output starts', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command) });
  prompt(term, marks, 0);
  term.print('ls');
  marks.enter('');
  term.newline();
  marks.handle('C');
  term.print('a.txt');
  prompt(term, marks, 0);
  assert.equal(marks.output(finished[0]), 'a.txt');
});

test('output without a final line break ends on the prompt row', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command) });
  prompt(term, marks, 0);
  term.print('printf x');
  marks.enter('');
  term.newline();
  term.print('x');
  marks.handle('D;0');
  assert.equal(marks.output(finished[0]), 'x');
});

test('previous and next jump between prompts and stop at the ends', () => {
  const term = fakeTerm();
  const marks = createCommandMarks(term);
  for (let i = 0; i < 3; i++) {
    prompt(term, marks, 0);
    term.print('cmd' + i);
    marks.enter('');
    term.newline();
    term.print('out' + i);
  }
  prompt(term, marks, 0);
  const prompts = marks.commands().map(command => command.prompt.line);
  assert.deepEqual(prompts, [0, 2, 4]);
  term.buffer.normal.viewportY = 5;
  assert.equal(marks.jump(-1), true);
  assert.equal(term.buffer.normal.viewportY, 4);
  assert.equal(marks.jump(-1), true);
  assert.equal(term.buffer.normal.viewportY, 2);
  assert.equal(marks.jump(-1), true);
  assert.equal(marks.jump(-1), false);
  assert.equal(term.buffer.normal.viewportY, 0);
  assert.equal(marks.jump(1), true);
  assert.equal(term.buffer.normal.viewportY, 2);
});

test('commands are bounded, forgotten with their scrollback, and released on dispose', () => {
  const term = fakeTerm();
  const decorations = [];
  const marks = createCommandMarks(term, {
    decorate: () => {
      const decoration = { disposed: false, dispose() { decoration.disposed = true; } };
      decorations.push(decoration);
      return decoration;
    },
  });
  for (let i = 0; i < maxCommands + 5; i++) {
    prompt(term, marks, 0);
    term.print('x');
    marks.enter('');
    term.newline();
  }
  prompt(term, marks, 0);
  assert.equal(marks.commands().length, maxCommands);
  assert.equal(decorations.filter(decoration => decoration.disposed).length, 5);
  // The oldest prompt leaving the scrollback takes its command with it.
  const oldest = marks.commands()[0];
  oldest.prompt.dispose();
  assert.equal(marks.commands().length, maxCommands - 1);
  assert.ok(!marks.commands().includes(oldest));
  marks.dispose();
  assert.equal(marks.commands().length, 0);
  assert.equal(term.markers.size, 0);
  assert.ok(decorations.every(decoration => decoration.disposed));
  // Marks after dispose do nothing.
  marks.handle('A');
  assert.equal(term.markers.size, 0);
});

test('after a resize rewraps lines, marks move back to the first row of their prompt', () => {
  const term = fakeTerm();
  const decorations = [];
  const finished = [];
  const marks = createCommandMarks(term, {
    finished: command => finished.push(command),
    decorate: command => { const decoration = { line: command.prompt.line, dispose() { decoration.disposed = true; } }; decorations.push(decoration); return decoration; },
  });
  prompt(term, marks, 0);
  term.print('echo one');
  marks.enter('');
  term.newline();
  term.print('one');
  prompt(term, marks, 0);
  const [command] = finished;
  assert.deepEqual([command.prompt.line, command.output.line, command.end.line], [0, 0, 2]);
  // A narrower terminal: the prompt and command now take rows 0-1, the output row 2, the next prompt row 3,
  // and xterm left the markers on continuation rows.
  term.rows.splice(0, term.rows.length,
    { text: 'PS C:\\work> ech', wrapped: false }, { text: 'o one', wrapped: true },
    { text: 'one', wrapped: false }, { text: 'PS C:\\work> ', wrapped: false });
  command.prompt.line = 1;
  command.output.line = 0;
  command.end.line = 3;
  marks.realign();
  assert.equal(command.prompt.line, 0);
  assert.equal(command.output.line, 1);
  assert.equal(command.end.line, 3);
  assert.equal(marks.output(command), 'one');
  assert.equal(marks.commands().length, 1, 'moving the prompt keeps the command');
  assert.equal(decorations.length, 2);
  assert.ok(decorations[0].disposed);
  assert.equal(decorations[1].line, 0);
  // The new prompt marker still forgets the command when it leaves the scrollback.
  command.prompt.dispose();
  assert.equal(marks.commands().length, 0);
});

test('a command typed before the next prompt is drawn starts at that prompt', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command), directory: () => 'C:\\next' });
  prompt(term, marks, 0);
  term.print('cd next');
  marks.enter('');
  term.newline();
  marks.handle('D;0');
  // Enter arrives after D and before A; the keystroke itself held only "s".
  assert.equal(marks.enter('s'), 's');
  marks.handle('A');
  term.print('PS C:\\next> ');
  marks.handle('B');
  assert.equal(marks.running, true);
  term.print('ls');
  term.newline();
  term.print('a.txt');
  prompt(term, marks, 0);
  assert.equal(finished.length, 2);
  assert.equal(finished[1].text, 'ls');
  assert.equal(finished[1].directory, 'C:\\next');
  assert.equal(marks.output(finished[1]), 'a.txt');
  assert.equal(marks.enter(''), '', 'an empty Enter at a drawn prompt starts nothing');
  assert.equal(marks.running, false);
});

test('an empty Enter typed ahead, and a prompt without B, behave', () => {
  const term = fakeTerm();
  const finished = [];
  const marks = createCommandMarks(term, { finished: command => finished.push(command) });
  prompt(term, marks, 0);
  term.print('x');
  marks.enter('');
  term.newline();
  marks.handle('D;0');
  marks.enter('');
  prompt(term, marks, 0);
  prompt(term, marks, 0);
  assert.deepEqual(finished.map(command => command.text), ['x']);
  // A prompt theme that drops B: the renderer's guess from the prompt row is used.
  term.newline();
  marks.handle('A');
  term.print('❯ ');
  term.print('git log');
  assert.equal(marks.enter('', 'git log'), 'git log');
});
