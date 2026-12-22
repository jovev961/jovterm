'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeLaunch, claudeSpec, claudeTranscriptExists } = require('../src/main/claude-launch');

const id = '0f4c2a8e-6b1d-4c3e-9a7f-2d5e8b1c4a90';

test('a new block starts its own session with the chosen options and first message', () => {
  const [exe, args] = claudeLaunch('/usr/local/bin/claude', { sessionId: id, model: 'opus', effort: 'high', mode: 'plan', name: 'api: fix', prompt: 'Fix the tests' }, 'linux');
  assert.equal(exe, '/usr/local/bin/claude');
  assert.deepEqual(args, ['--session-id', id, '--model', 'opus', '--effort', 'high', '--permission-mode', 'plan', '--name', 'api fix', 'Fix the tests']);
});

test('running again resumes the conversation without a name or first message', () => {
  const [, args] = claudeLaunch('C:\\Users\\me\\.local\\bin\\claude.exe', { sessionId: id, name: 'x', prompt: 'again', resume: true }, 'win32');
  assert.deepEqual(args, ['--resume', id]);
});

test('a first message is one argument, never an option, with control characters removed', () => {
  const [, args] = claudeLaunch('/bin/claude', { sessionId: id, prompt: '--dangerously-skip-permissions\nrm -rf ~' }, 'darwin');
  assert.deepEqual(args, ['--session-id', id, ' --dangerously-skip-permissions rm -rf ~']);
});

test('only known efforts, permission modes and model names pass', () => {
  assert.throws(() => claudeSpec({ sessionId: id, mode: 'bypassPermissions' }), /permission mode/);
  assert.throws(() => claudeSpec({ sessionId: id, effort: 'huge' }), /effort/);
  assert.throws(() => claudeSpec({ sessionId: id, model: 'opus --dangerously' }), /model/);
  assert.throws(() => claudeSpec({ sessionId: 'not-a-uuid' }), /session id/);
  assert.equal(claudeSpec({ sessionId: id, model: 'claude-opus-5-5[1m]' }).model, 'claude-opus-5-5[1m]');
});

test('a Windows command script runs through cmd and refuses text cmd would read', () => {
  const [exe, line] = claudeLaunch('C:\\npm\\claude.cmd', { sessionId: id, prompt: 'hello there' }, 'win32', 'C:\\Windows');
  assert.equal(exe, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(line, '/d /s /c ""C:\\npm\\claude.cmd" "--session-id" "' + id + '" "hello there""');
  for (const text of ['say "hi"', '100%', 'a & b', 'a | b', 'x > y', 'wow!']) {
    assert.throws(() => claudeLaunch('C:\\npm\\claude.cmd', { sessionId: id, prompt: text }, 'win32'), /command script/);
  }
  // Elsewhere the same text is a plain argument.
  assert.equal(claudeLaunch('/bin/claude', { sessionId: id, prompt: 'a & b' }, 'linux')[1].at(-1), 'a & b');
});

test('without Claude Code installed the launch says so', () => {
  assert.throws(() => claudeLaunch(null, { sessionId: id }, 'linux'), /not found/);
});

test('a transcript is found in any project folder of the Claude home', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-claude-'));
  try {
    assert.equal(await claudeTranscriptExists(id, home), false);
    fs.mkdirSync(path.join(home, 'projects', 'D--work-api'), { recursive: true });
    assert.equal(await claudeTranscriptExists(id, home), false);
    fs.writeFileSync(path.join(home, 'projects', 'D--work-api', id + '.jsonl'), '{}\n');
    assert.equal(await claudeTranscriptExists(id, home), true);
    assert.equal(await claudeTranscriptExists('../' + id, home), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
