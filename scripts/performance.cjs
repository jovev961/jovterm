const { app, ipcMain, protocol } = require('electron');
// main.js is loaded after the app is ready here, so the background media scheme is registered first.
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { promisify } = require('node:util');

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
  });
}

const entry = performance.now();
const execute = promisify(execFile);
const root = path.join(__dirname, '..');
const measureMonitoring = process.argv.includes('--monitoring');
let monitoringStats;
if (measureMonitoring) {
  const modulePath = require.resolve('../src/main/metrics');
  const registerMetrics = require(modulePath);
  require.cache[modulePath].exports = options => {
    const collector = registerMetrics(options);
    monitoringStats = collector.stats;
    return collector;
  };
}
const pty = require(path.join(root, 'node_modules', 'node-pty'));
const shellPids = new Set();
const messages = {};
const count = channel => { messages[channel] = (messages[channel] || 0) + 1; };
const spawn = pty.spawn;
// This entry point instruments the real app without adding observers to production.
pty.spawn = (...args) => {
  const session = spawn(...args);
  shellPids.add(session.pid);
  return session;
};
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => register(channel, (event, ...args) => {
  count(channel);
  return handler(event, ...args);
});

const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
let ancestryAvailable = true;
const mib = bytes => Math.round(bytes / 1048576 * 10) / 10;
const rounded = ms => Math.round(ms * 10) / 10;
const delta = (before, after) => Object.fromEntries(Object.entries(after).map(([key, value]) => [key, value - (before[key] || 0)]).filter(([, value]) => value));

async function processes() {
  const metrics = app.getAppMetrics();
  const types = new Map(metrics.map(({ pid, type }) => [pid, type]));
  const seeds = [...new Set([process.pid, ...types.keys(), ...shellPids])];
  const query = `
$seeds = @(${seeds.join(',')})
$tree = @()
try { $tree = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId -ErrorAction Stop) } catch { }
if (!$tree.Count) { 'ancestry unavailable' }
do {
  $new = @($tree | Where-Object { $_.ParentProcessId -in $seeds -and $_.ProcessId -notin $seeds } | ForEach-Object ProcessId)
  $seeds += $new
} while ($new.Count)
@(Get-Process -Id $seeds -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID } | ForEach-Object {
  [PSCustomObject]@{ pid=$_.Id; name=$_.ProcessName; cpu=$_.CPU; private=$_.PrivateMemorySize64; ws=$_.WorkingSet64 }
}) | ConvertTo-Json -Compress
`;
  const { stdout } = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 12000 });
  ancestryAvailable &&= !stdout.includes('ancestry unavailable');
  const rows = [JSON.parse(stdout.replace('ancestry unavailable', '').trim())].flat();
  return rows.map(row => ({ ...row, type: types.get(row.pid) || (shellPids.has(row.pid) ? 'Shell' : 'Descendant') }));
}

function memory(rows) {
  const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);
  return {
    processes: rows.length, privateMiB: mib(sum(rows, 'private')), workingSetMiB: mib(sum(rows, 'ws')),
    gpuProcessWorkingSetMiB: mib(sum(rows.filter(row => row.type === 'GPU'), 'ws')),
    shellProcesses: rows.filter(row => row.type === 'Shell').length,
    byType: Object.fromEntries([...new Set(rows.map(row => row.type))].map(type => {
      const group = rows.filter(row => row.type === type);
      return [type, { count: group.length, privateMiB: mib(sum(group, 'private')), workingSetMiB: mib(sum(group, 'ws')) }];
    })),
  };
}

async function sample(action = async () => {}) {
  const first = await processes();
  const start = performance.now();
  const beforeIpc = { ...messages };
  const result = await action();
  const ipc = delta(beforeIpc, messages);
  const mainTimerResources = process.getActiveResourcesInfo().filter(name => name === 'Timeout' || name === 'Immediate').length;
  const last = await processes();
  const elapsed = (performance.now() - start) / 1000;
  const prev = new Map(first.map(row => [row.pid, row.cpu]));
  const cpu = last.reduce((total, row) => total + Math.max(0, row.cpu - (prev.get(row.pid) || 0)), 0);
  return { ...memory(last), cpuPctOfOneCore: rounded(100 * cpu / elapsed), cpuWindowMs: rounded(elapsed * 1000), ipc, mainTimerResources, result };
}

async function run(win) {
  const js = code => win.webContents.executeJavaScript(code);
  const until = async (code, timeout = 12000) => {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      if (await js(code)) return;
      await wait(20);
    }
    console.error('Renderer state', await js('({ hidden: document.hidden, tabs: tabs.map(tab => tab.title), sessions: [...terminals.values()].map(session => session.state), error: $("status").textContent })'));
    throw new Error('Benchmark condition timed out: ' + code);
  };
  const stage = async (name, callback) => {
    const result = await callback();
    console.log(name, JSON.stringify(result));
    return result;
  };
  const ready = '(() => { const buffer = activeSession()?.term.buffer.active; return buffer && Array.from({length:buffer.length}, (_, i) => buffer.getLine(i)?.translateToString(true)).some(line => line?.trim()); })()';
  await until(ready);
  const startup = { ...await stage('startup', async () => ({
    mainEntryToFirstTerminalTextMs: rounded(performance.now() - entry), ipc: { ...messages },
  })), ...memory(await processes()) };
  const onePane = await stage('one pane idle', () => sample(() => wait(1400)));
  await js('$("profile").value = "cmd"');
  const send = async (command, marker) => {
    await js('focusPane(active, active.current)');
    const response = js(`new Promise((resolve, reject) => {
      const term = activeSession().term;
      const start = performance.now();
      let previous = start, largest = 0, frames = 0, frame;
      const tick = now => {
        largest = Math.max(largest, now - previous);
        previous = now;
        frames++;
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      const timeout = setTimeout(() => { subscription.dispose(); cancelAnimationFrame(frame); reject(new Error('Output marker timed out')); }, 18000);
      const subscription = term.onWriteParsed(() => {
        const buffer = term.buffer.active;
        for (let i = Math.max(0, buffer.length - 40); i < buffer.length; i++) {
          if (buffer.getLine(i)?.translateToString(true) !== ${JSON.stringify(marker)}) continue;
          subscription.dispose();
          clearTimeout(timeout);
          cancelAnimationFrame(frame);
          resolve({ elapsedMs: performance.now() - start, largestFrameGapMs: largest, frames, retainedLines: buffer.length });
          break;
        }
      });
    })`);
    await win.webContents.insertText(command);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    const result = await response;
    result.elapsedMs = rounded(result.elapsedMs);
    result.largestFrameGapMs = rounded(result.largestFrameGapMs);
    return result;
  };
  const inputLatencyMs = [];
  for (let i = 0; i < 7; i++) inputLatencyMs.push((await send("Write-Output ('JOV_INPUT_' + " + i + ')', 'JOV_INPUT_' + i)).elapsedMs);
  const addPanes = async (count, expectedTotal) => {
    await js(`for (let i = 0; i < ${count}; i++) { focusPane(active, active.page.querySelectorAll('.pane')[i % active.page.querySelectorAll('.pane').length]); splitActive(i % 2 ? 'vertical' : 'horizontal'); }`);
    await until(`terminals.size === ${expectedTotal} && [...terminals.values()].every(session => session.state === 'running')`);
    await wait(1200);
  };
  await addPanes(3, 4);
  const fourPanes = await stage('four foreground panes idle', () => sample(() => wait(1400)));
  await addPanes(4, 8);
  const eightPanes = await stage('eight foreground panes idle', () => sample(() => wait(1400)));
  await js('focusPane(active, active.page.querySelector(\'.pane\'))');
  const burst = await stage('5000 lines', () => sample(() => send("1..5000 | ForEach-Object { 'jov-012345678901234567890123456789-' + $_ }; Write-Output ('JOV_' + 'BURST')", 'JOV_BURST')));
  await js("while (active.page.querySelectorAll('.pane').length > 1) closePane(active, active.page.querySelectorAll('.pane')[1]);");
  await wait(1500);
  const beforeChurn = await processes();
  const churn = await stage('12 pane create/close cycles', () => sample(async () => {
    for (let i = 0; i < 12; i++) {
      await js('splitActive("horizontal")');
      await until('activeSession()?.state === "running"');
      await js('closePane(active, active.current)');
    }
    await wait(1500);
    assert.equal(await js('terminals.size'), 1);
  }));
  churn.privateDeltaMiB = rounded(churn.privateMiB - memory(beforeChurn).privateMiB);
  const workspace = await stage('restore four terminals, switch tabs', () => sample(async () => {
    const time = performance.now();
    await js(`(() => {
      const leaf = {profile:'cmd'};
      const split = {ratio:50,orientation:'horizontal',first:leaf,second:leaf};
      openWorkspace({layout:[{title:'Bench A',root:split},{title:'Bench B',root:split}]});
    })()`);
    await js('if (terminals.size < 5) activate(tabs[1], false)');
    await until('terminals.size === 5 && [...terminals.values()].every(session => session.state === "running")');
    const restoreMs = rounded(performance.now() - time);
    const timeSwitch = performance.now();
    await js('for(let i=0;i<30;i++) activate(tabs[1+i%2])');
    let frameTimeout;
    try {
      await Promise.race([
        js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'),
        new Promise((_, reject) => {
          frameTimeout = setTimeout(() => reject(new Error('No rendered frames while switching workspace tabs')), 5000);
        }),
      ]);
    } finally {
      clearTimeout(frameTimeout);
    }
    return { restoreMs, switchBatchToFrameMs: rounded(performance.now() - timeSwitch), switches: 30 };
  }));
  win.minimize();
  assert.equal(win.isMinimized(), true);
  await wait(500);
  const minimized = await stage('minimized with five terminals', () => sample(() => wait(1800)));
  win.restore();
  const cleanup = await stage('settled cleanup', async () => {
    await js('while(tabs.length > 1) closeTab(tabs.at(-1))');
    await wait(1800);
    const rows = await processes();
    return { ...memory(rows), rendererSessions: await js('terminals.size'), survivingClosedShells: Math.max(0, rows.filter(row => shellPids.has(row.pid)).length - 1) };
  });
  const env = { windows: os.release(), cpu: os.cpus()[0]?.model.trim(), logicalCores: os.cpus().length, ramGiB: rounded(os.totalmem() / 2 ** 30), arch: process.arch, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, hardwareAccelerationEnabled: app.isHardwareAccelerationEnabled(), ancestryAvailable };
  const monitoring = measureMonitoring ? await monitorStages() : undefined;
  return { env, startup, onePane, inputLatencyMs, fourPanes, eightPanes, burst, churn, workspace, minimized, cleanup, monitoring };

  async function monitorStages() {
    await wait(1800);
    const open = type => js(`(() => {
      const type = ${JSON.stringify(type)};
      const candidates = [...active.page.querySelectorAll('.pane:not([data-terminal])')].map(pane => ({
        pane, width: pane.clientWidth, height: pane.clientHeight,
      }));
      const largest = candidates.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!largest) {
        focusPane(active, active.page.querySelector('[data-terminal]'));
        launchWidget(type);
        return;
      }
      focusPane(active, largest.pane);
      const definition = widgetRegistry.get(type);
      addWidget(active, widgetRecord(type, definition.validate(), executionContext('local')),
        largest.width >= largest.height ? 'horizontal' : 'vertical');
    })()`);
    const close = () => js('for (const pane of [...active.page.querySelectorAll(".pane:not([data-terminal])")]) closePane(active, pane)');
    async function measured(name, action = () => wait(6800)) {
      const first = monitoringStats();
      const result = await sample(action);
      const stats = monitoringStats();
      const report = { ...result, queries: delta(first.queries, stats.queries), leases: stats.leases, collectorScheduled: stats.timer || stats.running };
      console.log(name, JSON.stringify(report));
      return report;
    }
    await open('monitor');
    await until('Array.from(active.page.querySelectorAll(".monitor-section path")).some(path => path.getAttribute("d"))');
    const system = await measured('terminal with system monitor');
    await close();
    await open('processes');
    await until('Boolean(active.page.querySelector(".process-row:not([hidden])"))');
    const processes = await measured('terminal with process manager');
    await open('monitor');
    await open('monitor');
    await open('processes');
    const multiple = await measured('four monitoring widgets');
    assert.equal(multiple.leases, 4);
    assert.ok(multiple.queries.cpu >= 1 && multiple.queries.cpu <= 5, 'CPU sampled once per cadence');
    assert.ok(multiple.queries.processes >= 1 && multiple.queries.processes <= 5, 'Processes sampled once per cadence');
    await js('focusPane(active, active.page.querySelector("[data-terminal]"))');
    const heavyOutput = await measured('5000 lines with monitoring', () => send(
      "1..5000 | ForEach-Object { 'jov-mon-012345678901234567890123456789-' + $_ }; Write-Output ('JOV_' + 'MONITOR')", 'JOV_MONITOR'));
    const sustainedOutput = await measured('20000 lines with monitoring', () => send(
      "1..20000 | ForEach-Object { 'jov-mon-012345678901234567890123456789-' + $_ }; Write-Output ('JOV_' + 'SUSTAINED')", 'JOV_SUSTAINED'));
    assert.ok(sustainedOutput.ipc['metrics:sample'] > 0, 'Samples must overlap the sustained output workload');
    await js('setMaximized(active, active.page.querySelector("[data-terminal]"))');
    await wait(1200);
    const hidden = await measured('monitoring widgets hidden', () => wait(3500));
    await js('setMaximized(active)');
    await close();
    const repeated = await measured('12 monitor open/close cycles', async () => {
      for (let i = 0; i < 12; i++) {
        await open(i % 2 ? 'monitor' : 'processes');
        await wait(60);
        await close();
      }
      await wait(1500);
    });
    const closed = await measured('monitoring widgets closed', () => wait(3500));
    for (const idle of [hidden, closed]) {
      assert.equal(idle.leases, 0);
      assert.equal(idle.collectorScheduled, false);
      assert.deepEqual(idle.queries, {});
      assert.ok(!idle.ipc['metrics:sample']);
    }
    return { system, processes, multiple, heavyOutput, sustainedOutput, hidden, repeated, closed };
  }
}

function checkInvariants(report) {
  assert.equal(report.cleanup.rendererSessions, 1);
  assert.equal(report.cleanup.survivingClosedShells, 0, 'Tracked shells survived settled cleanup');
  assert.equal(Object.hasOwn(report.onePane.ipc, 'term:data'), false);
  assert.equal(Object.hasOwn(report.minimized.ipc, 'term:data'), false);
  assert.ok(report.burst.result.retainedLines <= 4100);
}

function checkBudgets(report) {
  assert.ok(report.env.ancestryAvailable, 'Process ancestry is required for the process-tree budgets');
  const inputMedian = [...report.inputLatencyMs].sort((a, b) => a - b)[3];
  const limits = [
    ['startup to first output (ms)', report.startup.mainEntryToFirstTerminalTextMs, 2400],
    ['median interactive command (ms)', inputMedian, 130],
    ['one pane private memory (MiB)', report.onePane.privateMiB, 425],
    ['four panes private memory (MiB)', report.fourPanes.privateMiB, 520],
    ['eight panes private memory (MiB)', report.eightPanes.privateMiB, 650],
    ['one pane idle CPU (% of one core)', report.onePane.cpuPctOfOneCore, 5],
    ['minimized CPU (% of one core)', report.minimized.cpuPctOfOneCore, 5],
    ['burst output IPC messages', report.burst.ipc['term:data'], 1500],
    ['burst elapsed (ms)', report.burst.result.elapsedMs, 4000],
    ['largest sampled burst frame interval (ms)', report.burst.result.largestFrameGapMs, 80],
    ['post-churn private memory growth (MiB)', report.churn.privateDeltaMiB, 80],
    ['workspace restore (ms)', report.workspace.result.restoreMs, 600],
    ['30 tab switches to next frames (ms)', report.workspace.result.switchBatchToFrameMs, 500],
  ];
  const failures = limits.filter(([, value, ceiling]) => !Number.isFinite(value) || value > ceiling);
  assert.deepEqual(failures, [], 'Performance budgets exceeded (metric, observed, ceiling)');
  assert.equal(report.eightPanes.byType.Tab?.count, 1);
  assert.deepEqual(report.onePane.ipc, {}, 'Idle one-pane application has unexpected IPC');
  assert.deepEqual(report.minimized.ipc, {}, 'Minimized application has unexpected IPC');
  assert.equal(report.onePane.mainTimerResources, 0);
  assert.equal(report.minimized.mainTimerResources, 0);
  console.log('PASS performance budgets');
}

(async () => {
  if (process.platform !== 'win32') throw new Error('The current JovTerm benchmark supports Windows.');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-benchmark-'));
  app.setPath('userData', profile);
  app.on('browser-window-created', (_, win) => {
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel, ...args) => { count(channel); return send(channel, ...args); };
    win.webContents.once('did-finish-load', async () => {
      try {
        const report = await run(win);
        const index = process.argv.indexOf('--out');
        if (index >= 0) await fs.writeFile(path.resolve(process.argv[index + 1]), JSON.stringify(report, null, 2) + '\n');
        console.log(JSON.stringify(report));
        checkInvariants(report);
        if (process.argv.includes('--check')) checkBudgets(report);
      } catch (error) {
        console.error(error);
        app.exit(1);
        return;
      }
      win.close();
    });
  });
  require(path.join(root, 'src', 'main', 'app.js'));
})().catch(error => { console.error(error); app.exit(1); });
