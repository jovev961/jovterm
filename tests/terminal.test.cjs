'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { powershellPath } = require('../src/main/util');
const registerTerminals = require('../src/main/terminal');

// node-pty queues a resize until the first output. A command can exit before that, and the queued
// call then throws outside any handler, which Electron shows as a blocking error dialog.
test('resizing a command that exits immediately does not raise an uncaught exception', { skip: process.platform !== 'win32', timeout: 60000 }, async () => {
  const errors = [];
  const onError = error => errors.push(error.message);
  process.on('uncaughtException', onError);
  const handlers = {};
  const waiting = new Map();
  const terminals = registerTerminals({
    handle: (name, action) => { handlers[name] = action; },
    send: (channel, id, value) => { if (channel === 'term:exit') waiting.get(id)?.(value); },
  });
  try {
    const codes = await Promise.all(Array.from({ length: 12 }, async () => {
      const id = randomUUID();
      const exited = new Promise(resolve => waiting.set(id, resolve));
      await handlers['term:start'](id, { profile: 'cmd', command: 'exit /b 3', cols: 80, rows: 24 });
      handlers['term:resize'](id, 100, 30);
      // Block this thread so the process ends before its first output is read.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      return exited;
    }));
    assert.deepEqual(errors, []);
    assert.deepEqual(codes, Array(12).fill(3));

    // Exited sessions must not leave their worker thread or console host behind.
    await wait(2500);
    assert.equal(process.getActiveResourcesInfo().includes('MessagePort'), false);
    const query = `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='conhost.exe'").Count`;
    assert.equal(execFileSync(powershellPath(), ['-NoProfile', '-Command', query], { encoding: 'utf8' }).trim(), '0');
  } finally {
    terminals.stopAll();
    process.off('uncaughtException', onError);
  }
});

// PowerShell holds back table output briefly, and an exit statement after the command discards it.
test('a PowerShell command prints its objects and keeps its exit code', { skip: process.platform !== 'win32', timeout: 60000 }, async () => {
  const handlers = {};
  let output = '';
  let finish;
  const terminals = registerTerminals({
    handle: (name, action) => { handlers[name] = action; },
    send: (channel, id, value) => { if (channel === 'term:data') output += value; else finish(value); },
  });
  try {
    for (const [command, code] of [['pwd', 0], ['pwd; cmd /c exit 7', 7], ['pwd; Get-Item jov-missing-item', 1]]) {
      output = '';
      const exited = new Promise(resolve => { finish = resolve; });
      await handlers['term:start'](randomUUID(), { profile: 'powershell', command, cols: 80, rows: 24, directory: process.cwd() });
      assert.equal(await exited, code, command);
      assert.match(output, /Path[\s\S]*----/, command);
    }
  } finally {
    terminals.stopAll();
  }
});

// Command marks (OSC 133): PowerShell reports each command's exit code, cmd marks its prompt without one.
test('PowerShell and cmd shells mark their prompts and commands', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  const handlers = {};
  const output = new Map();
  const terminals = registerTerminals({
    handle: (name, action) => { handlers[name] = action; },
    send: (channel, id, value) => { if (channel === 'term:data') output.set(id, (output.get(id) || '') + value); },
  });
  const until = async (id, text) => {
    for (let i = 0; i < 300 && !(output.get(id) || '').includes(text); i++) await wait(100);
    return output.get(id) || '';
  };
  try {
    const shell = randomUUID();
    await handlers['term:start'](shell, { profile: 'powershell', cols: 120, rows: 30, directory: process.cwd() });
    const first = await until(shell, '\x1b]133;B\x07');
    assert.match(first, /\x1b\]133;A\x07[\s\S]*\x1b\]9;9;[^\x07]+\x07[\s\S]*\x1b\]133;B\x07/);
    // Runs one command and returns what the shell printed up to the end of its next prompt.
    const run = async line => {
      output.set(shell, '');
      handlers['term:input'](shell, line + '\r');
      await until(shell, '133;D;');
      return until(shell, '\x1b]133;B\x07');
    };
    assert.match(await run('cmd /c exit 7'), /\x1b\]133;D;7\x07\x1b\]133;A\x07/);
    // $LASTEXITCODE is still 7 from the program before; a failed cmdlet reports 1.
    assert.ok((await run('Get-Item jov-missing-item')).includes('\x1b]133;D;1\x07'), 'a failed cmdlet ends with exit 1');
    const kept = await run('$LASTEXITCODE');
    assert.ok(kept.includes('\x1b]133;D;0\x07'));
    // ConPTY may put colour resets before the value.
    assert.match(kept.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), /\n7\r?\n/, 'the prompt keeps $LASTEXITCODE');
    handlers['term:close'](shell);

    const cmd = randomUUID();
    await handlers['term:start'](cmd, { profile: 'cmd', cols: 120, rows: 30, directory: process.cwd() });
    const prompt = await until(cmd, '\x1b]133;B');
    assert.match(prompt, /\x1b\]133;D\x1b\\\x1b\]133;A\x1b\\\x1b\]9;9;[^\x1b]+\x1b\\[^\x1b]*>\x1b\]133;B\x1b\\/);
    handlers['term:close'](cmd);
  } finally {
    terminals.stopAll();
  }
});
