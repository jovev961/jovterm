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
