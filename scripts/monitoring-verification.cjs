const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
// main.js is loaded after the app is ready here, so the background media scheme is registered first.
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);
const { powershellPath } = require('../src/main/util');

// Covered windows report as hidden, which correctly suspends the widgets under test.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const modulePath = require.resolve('../src/main/metrics');
const register = require(modulePath);
let collector;
let helper;
require.cache[modulePath].exports = options => {
  helper = options.helper;
  collector = register(options);
  return collector;
};

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-monitoring-'));
  app.setPath('userData', userData);
  let confirmation = 0;
  let prompts = 0;
  dialog.showMessageBox = async (_, options) => {
    prompts++;
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: confirmation };
  };

  app.on('browser-window-created', (_, win) => {
    const js = source => win.webContents.executeJavaScript(source);
    async function until(condition, timeout = 15000) {
      const end = performance.now() + timeout;
      do {
        if (await condition()) return;
        await wait(50);
      } while (performance.now() < end);
      throw new Error('Timed out: ' + condition);
    }
    let fixture;
    win.webContents.once('did-finish-load', async () => {
      try {
        await until(() => js('activeSession()?.state === "running"'));
        fixture = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep -Seconds 180'], { windowsHide: true, stdio: 'ignore' });
        const exited = once(fixture, 'exit');
        await js(`openPalette(); $("command-query").value="add widget system monitor"; renderCommands(); $("command-list").querySelector("button").click()`);
        await js(`window.monitorPane = active.current; launchWidget('processes'); window.processPane = active.current;`);
        await until(() => js('Array.from(monitorPane.querySelectorAll(".monitor-section path")).some(path => path.getAttribute("d")) && processPane.querySelector(".process-row:not([hidden])")'));
        assert.equal(collector.stats().leases, 2);
        assert.ok(helper.pid());
        const firstHelper = helper.pid();
        await js(`focusPane(active, monitorPane); launchWidget('monitor'); window.duplicateMonitor = active.current;`);
        assert.equal(helper.pid(), firstHelper);
        await until(() => collector.stats().leases === 3);
        const before = collector.stats().queries.cpu;
        await wait(4700);
        assert.ok(collector.stats().queries.cpu - before >= 1 && collector.stats().queries.cpu - before <= 3);
        await js('closePane(active, duplicateMonitor)');
        assert.equal(await js('monitorPane.querySelectorAll(".monitor-section").length'), 4);
        await js(`monitorPane.querySelector('.pane-tools [data-icon="settings"]').click();
          const historySelect = monitorPane.querySelectorAll('.widget-panel select')[1];
          historySelect.value = '60'; historySelect.dispatchEvent(new Event('change'));
          for (const label of monitorPane.querySelectorAll('.widget-setting-group label')) {
            if (['CPU Cores', 'CPU Hardware', 'GPU'].includes(label.textContent)) label.querySelector('input').click();
          }`);
        await until(() => js('monitorPane.querySelector(".monitor-cores progress") && monitorPane.querySelectorAll(".monitor-section").length === 7'));
        await until(() => js('Array.from(monitorPane.querySelectorAll(".monitor-section h3")).some(title => title.textContent === "GPU" && !title.closest("section").textContent.includes("Collecting"))'));
        console.log('Monitor readings', await js('Array.from(monitorPane.querySelectorAll(".monitor-section")).map(section => [section.querySelector("h3").textContent, section.querySelector(".monitor-values").textContent, section.querySelector(".monitor-detail").textContent])'));
        assert.deepEqual(await js('workspaceWidgets.get(monitorPane).serialize().config.groups'), ['cpu', 'cores', 'hardware', 'memory', 'disk', 'network', 'gpu']);
        assert.equal(await js('workspaceWidgets.get(monitorPane).serialize().config.history'), 60);
        await js(`(() => {
          const disk = monitorPane.querySelector('select[aria-label="Disk history"]');
          if (disk.options.length < 2) return;
          disk.selectedIndex = 1;
          disk.dispatchEvent(new Event('change'));
        })()`);
        await until(() => js(`(() => {
          const disk = monitorPane.querySelector('select[aria-label="Disk history"]');
          return disk.options.length < 2 || (disk.closest('section').textContent.includes('Used') && disk.closest('section').querySelector('path').getAttribute('d'));
        })()`));
        await js(`(() => {
          const disk = monitorPane.querySelector('select[aria-label="Disk history"]');
          disk.value = '';
          disk.dispatchEvent(new Event('change'));
        })()`);
        await js(`monitorPane.querySelector('.pane-tools [data-icon="settings"]').click();
          processPane.querySelector('.pane-tools [data-icon="settings"]').click();
          const view = processPane.querySelectorAll('select')[1]; view.value='tree'; view.dispatchEvent(new Event('change'));
          processPane.querySelector('.pane-tools [data-icon="settings"]').click();`);
        assert.ok(await js('processPane.querySelectorAll(".process-row:not([hidden])").length < Number(processPane.querySelector(".process-table").getAttribute("aria-rowcount"))'));
        await until(() => js('Array.from(processPane.querySelectorAll(".process-row:not([hidden]) span:first-child")).some(cell => Number(cell.style.getPropertyValue("--process-depth")) > 0)'));
        await js(`const searchBox = processPane.querySelector('input'); searchBox.value = '${fixture.pid}'; searchBox.dispatchEvent(new Event('input'));`);
        await until(() => js(`Array.from(processPane.querySelectorAll('.process-row:not([hidden])')).some(row => row.children[1].textContent === '${fixture.pid}')`));
        await js(`Array.from(processPane.querySelectorAll('.process-row:not([hidden])')).find(row => row.children[1].textContent === '${fixture.pid}').click()`);
        assert.ok(await js('processPane.querySelector(".process-details").textContent.includes("Private memory")'));
        assert.equal(await js('processPane.querySelector(".process-details button").disabled'), false);
        await js('processPane.querySelector(".process-details button").click()');
        await until(() => prompts === 1);
        await until(() => js('!processPane.querySelector(".process-details button").disabled'));
        assert.equal(fixture.exitCode, null);
        confirmation = 1;
        await js('processPane.querySelector(".process-details button").click()');
        await until(() => fixture.exitCode !== null);
        await exited;
        assert.equal(prompts, 2);
        await js(`searchBox.value = ''; searchBox.dispatchEvent(new Event('input'));
          processPane.querySelector(".process-table").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
          focusPane(active, monitorPane); closePane(active, active.page.querySelector('[data-terminal]'));`);
        const repo = path.join(__dirname, '..');
        for (const theme of ['dark', 'light', 'midnight']) {
          for (const [size, width, height] of [['wide', 1200, 800], ['compact', 760, 530]]) {
            win.setSize(width, height);
            await js(`settings.theme = '${theme}'; applySettings()`);
            await wait(250);
            const image = await win.capturePage();
            assert.ok(!image.isEmpty());
            await fs.writeFile(path.join(repo, 'screenshots', 'wave', 'monitoring-' + theme + '-' + size + '.png'), image.toPNG());
          }
        }
        await js('setMaximized(active, monitorPane)');
        await until(() => collector.stats().leases === 1);
        assert.equal(helper.pid(), firstHelper);
        win.minimize();
        await until(() => collector.stats().leases === 0 && !collector.stats().running && !helper.running());
        assert.equal(collector.stats().timer, false);
        win.restore();
        await until(() => collector.stats().leases === 1);
        await js('closePane(active, monitorPane)');
        await until(() => collector.stats().leases === 1);
        await js('closePane(active, processPane)');
        await until(() => collector.stats().leases === 0 && !collector.stats().running && !helper.running());
        await js(`window.cpuOnly = addWidget(active, widgetRecord('monitor',
          widgetRegistry.get('monitor').validate({ groups: ['cpu'], interval: 1000 }), executionContext('local')));`);
        await until(() => js('Boolean(cpuOnly.querySelector(".monitor-section path")?.getAttribute("d"))'));
        assert.equal(collector.stats().leases, 1);
        assert.equal(helper.running(), false);
        await js('closePane(active, cpuOnly)');
        await until(() => collector.stats().leases === 0 && !collector.stats().timer);
        console.log('PASS monitoring metrics, shared cadence, process controls, themes, and disposal');
        win.close();
      } catch (error) {
        console.error(error);
        if (fixture?.exitCode === null) fixture.kill();
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
