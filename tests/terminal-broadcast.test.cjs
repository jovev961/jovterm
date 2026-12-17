'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isTerminalReply, unwrapBracketedPaste } = require('../src/renderer/core/terminal-broadcast');

test('terminal replies are recognised', () => {
  const replies = [
    '\x1b[<0;12;5M', '\x1b[<0;12;5m', '\x1b[<64;1;1M', // SGR mouse
    '\x1b[M !!', // X10 mouse
    '\x1b[32;10;4M', // urxvt mouse
    '\x1b[I', '\x1b[O', // focus
    '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[=0c', // device attributes
    '\x1b[?2004;1$y', '\x1b[4;2$y', // mode reports
    '\x1b[?5;10R', // DECXCPR
    '\x1b[0n', // status report
    '\x1b[8;24;80t', // window size report
    '\x1b]11;rgb:1e1e/1e1e/1e1e\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', // OSC colour replies
    '\x1bP>|xterm.js(6.0.0)\x1b\\', '\x1bP1$r0m\x1b\\', // DCS replies
  ];
  for (const reply of replies) assert.equal(isTerminalReply(reply), true, JSON.stringify(reply));
});

test('typed keys and text are not replies', () => {
  const typed = [
    'a', 'ls -la', '\r', '\x7f', '\x03', '\t', '\x1b',
    '\x1b[A', '\x1bOA', '\x1b[1;5C', '\x1b[3~', '\x1b[15~', // arrows, Delete, F5
    '\x1b[1;2R', '\x1b[1;5R', // Shift+F3 and Ctrl+F3 look like a cursor position report
    '\x1b]', '\x1bP', '\x1b_', // Alt+], Alt+P, Alt+_
    '\x1bx', '\x1b.', // Alt+letter
    '\x1b[Z', // Shift+Tab
    '\x1b[200~echo hi\x1b[201~', // a bracketed paste
    '\u4f60\u597d', // composed text
  ];
  for (const value of typed) assert.equal(isTerminalReply(value), false, JSON.stringify(value));
  assert.equal(isTerminalReply(undefined), false);
});

test('bracketed pastes unwrap', () => {
  assert.equal(unwrapBracketedPaste('\x1b[200~echo one\recho two\x1b[201~'), 'echo one\recho two');
  assert.equal(unwrapBracketedPaste('\x1b[200~\x1b[201~'), '');
  assert.equal(unwrapBracketedPaste('echo one\r'), undefined);
  assert.equal(unwrapBracketedPaste('\x1b[200~unterminated'), undefined);
  assert.equal(unwrapBracketedPaste(undefined), undefined);
});
