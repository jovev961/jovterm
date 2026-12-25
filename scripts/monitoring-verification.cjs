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
        // Cards: the reading beside its unit, the area and line, and the dot on the newest sample.
        await until(() => js('monitorPane.querySelector(\'[data-group="cpu"] .monitor-area\').getAttribute("d")'));
        const card = await js(`(() => {
          const cpu = monitorPane.querySelector('[data-group="cpu"]');
          const plot = cpu.querySelector('.monitor-plot').getBoundingClientRect();
          const dot = cpu.querySelector('.monitor-head i').getBoundingClientRect();
          return { value: cpu.querySelector('.monitor-values').textContent, line: cpu.querySelector('.monitor-line').getAttribute('d'),
            bars: cpu.querySelectorAll('.monitor-bars i').length, inside: dot.left + dot.width / 2 - plot.right,
            below: dot.top + dot.height / 2 >= plot.top && dot.top + dot.height / 2 <= plot.bottom, fill: cpu.parentElement.scrollHeight >= cpu.parentElement.clientHeight };
        })()`);
        assert.match(card.value, /^[\d.,]+% Utilization$/);
        assert.match(card.line, /^M/);
        assert.equal(card.bars, os.cpus().length > 24 ? 0 : os.cpus().length);
        assert.ok(Math.abs(card.inside) <= 1 && card.below && card.fill, JSON.stringify(card));
        // A new sample glides once and the chart is still afterwards; Effects: Off never moves it.
        const moving = `monitorPane.querySelector('.monitor-sections').getAnimations({ subtree: true }).filter(item => !(item instanceof CSSTransition)).length`;
        await js(`settings.effects = 'full'; applySettings()`);
        await until(() => js(moving + ' > 0'));
        await until(() => js(moving + ' === 0'), 3000);
        await js(`settings.effects = 'off'; applySettings()`);
        await wait(700);
        for (let i = 0; i < 50; i++) {
          assert.equal(await js(moving), 0);
          await wait(50);
        }
        await js(`settings.effects = 'full'; applySettings()`);
        // Process Manager: one highlight follows the pointer from row to row and leaves with it.
        const hover = async (type, row) => js(`(() => {
          const view = processPane.querySelector('.process-viewport');
          const highlight = processPane.querySelector('.process-spacer');
          view.dispatchEvent(new PointerEvent('${type}', { clientY: highlight.getBoundingClientRect().top + ${row} * 28 + 14 }));
          return [highlight.style.getPropertyValue('--glide-y'), highlight.style.getPropertyValue('--glide-h'), highlight.hasAttribute('data-glide')];
        })()`);
        assert.deepEqual(await hover('pointermove', 1), ['28px', '28px', false]);
        assert.deepEqual(await hover('pointermove', 3), ['84px', '28px', true]);
        assert.equal((await hover('pointerleave', 3))[1], '0px');
        await js(`(() => {
          const disk = monitorPane.querySelector('select[aria-label="Disk history"]');
          if (disk.options.length < 2) return;
          disk.selectedIndex = 1;
          disk.dispatchEvent(new Event('change'));
        })()`);
        await until(() => js(`(() => {
          const disk = monitorPane.querySelector('select[aria-label="Disk history"]');
          return disk.options.length < 2 || (disk.closest('section').textContent.includes('Used') && disk.closest('section').querySelector('.monitor-line').getAttribute('d'));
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
        // Effects: Off keeps the cards without the light, and a narrow block stacks them.
        const shot = async name => {
          await wait(900);
          await fs.writeFile(path.join(repo, 'screenshots', 'ui-signal', name + '.png'), (await win.capturePage()).toPNG());
        };
        await js(`settings.theme = 'dark'; settings.effects = 'off'; applySettings()`);
        win.setSize(1200, 800);
        await shot('monitor-effects-off');
        await js(`settings.effects = 'full'; applySettings()`);
        win.setSize(660, 700);
        await shot('monitor-narrow');
        win.setSize(1200, 800);
        await js('setMaximized(active, monitorPane)');
        for (const [theme, name] of [['dark', 'graphite'], ['light', 'porcelain'], ['midnight', 'midnight']]) {
          await js(`settings.theme = '${theme}'; applySettings()`);
          await shot('monitor-' + name);
        }
        // The settings panel: space between the rows, and Metrics under a plain label.
        await js(`settings.theme = 'dark'; applySettings();
          if (!monitorPane.querySelector('.widget-panel:not([hidden])')) monitorPane.querySelector('.pane-tools [data-icon="settings"]').click();
          monitorPane.querySelector('.widget-panel select').focus()`);
        assert.deepEqual(await js(`(() => { const panel = monitorPane.querySelector('.widget-panel');
          return [getComputedStyle(panel.querySelector('legend')).textTransform, getComputedStyle(panel.querySelectorAll('.widget-setting')[1]).borderTopWidth]; })()`), ['none', '0px']);
        await shot('monitor-settings');
        await js(`monitorPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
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
