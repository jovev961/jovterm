// Verifies the Serial block against a scripted serial bridge: no ports, port listing, explicit Connect,
// typed input with line endings, output while hidden, device loss, open failures, close while opening,
// restored settings that do not connect, and captures in all three themes into screenshots/serial.
// No COM port is opened; the bridge process and the port listing are replaced in the real service.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let portList = '';
let listRequests = 0;
const bridges = [];
const received = [];
// Ports that refuse to open, and how long a port takes to open.
const refused = new Set(['COM9']);
let openDelay = 60;

const helper = {
  users: 0,
  acquire() { this.users++; },
  release() { this.users--; },
  request: async command => {
    assert.equal(command, 'serial');
    listRequests++;
    return portList;
  },
};

// A pretend device: prints a banner with bare LF line ends, echoes what it gets, and answers OK to a CR.
function spawn(_file, _args, options) {
  const [port] = options.env.JOVTERM_SERIAL.split(',');
  const child = new EventEmitter();
  child.port = port;
  child.config = options.env.JOVTERM_SERIAL;
  child.exitCode = null;
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  const exit = code => {
    if (child.exitCode !== null) return;
    child.exitCode = code ?? 1;
    child.emit('exit', code);
  };
  child.exit = exit;
  child.kill = () => setImmediate(() => exit(null));
  child.send = text => child.stdout.emit('data', 'D' + Buffer.from(text).toString('base64') + '\n');
  child.stdin = Object.assign(new EventEmitter(), {
    write(line) {
      const bytes = Buffer.from(line.trim(), 'base64');
      received.push({ port, text: bytes.toString() });
      child.send(bytes.toString());
      if (bytes.includes(13)) child.send('\nOK\n');
    },
    end: () => setTimeout(() => exit(0), 20),
  });
  bridges.push(child);
  setTimeout(() => {
    if (child.exitCode !== null) return;
    if (refused.has(port)) {
      child.stdout.emit('data', 'EException calling "Open" with "0" argument(s): "Access to the port \'' + port + '\' is denied."\r\n');
      return exit(3);
    }
    child.stdout.emit('data', 'OPEN\r\n');
    child.send('JovBoard 1.2 ready\nboot: ok\n');
  }, openDelay);
  return child;
}

const modulePath = require.resolve('../src/main/serial');
const register = require(modulePath);
let serial;
require.cache[modulePath].exports = options => {
  serial = register({ ...options, helper, spawn });
  return serial;
};

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-serial-'));
  app.setPath('userData', userData);
  const shots = path.join(__dirname, '..', 'screenshots', 'serial');
  await fs.mkdir(shots, { recursive: true });

  app.on('browser-window-created', (_, win) => {
    const js = source => win.webContents.executeJavaScript(source);
    async function until(condition, timeout = 10000) {
      const end = performance.now() + timeout;
      do {
        if (await condition()) return;
        await wait(40);
      } while (performance.now() < end);
      throw new Error('Timed out: ' + condition);
    }
    const shot = async name => {
      await wait(250);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const text = pane => js(`(() => { const buffer = widgetTerminals.get(${pane}.dataset.id).term.buffer.active; const lines = [];
      for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i).translateToString(true)); return lines.join('\\n').trim(); })()`);
    const status = pane => js(`${pane}.querySelector('.widget-status').textContent`);
    const stateText = pane => js(`${pane}.querySelector('.widget-state:not([hidden])')?.textContent || ''`);
    const type = (pane, value) => js(`widgetTerminals.get(${pane}.dataset.id).term.input(${JSON.stringify(value)}, true)`);
    const connections = () => serial.stats().connections;

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        // Nothing lists or opens ports before a Serial block is shown.
        assert.deepEqual([listRequests, bridges.length, connections()], [0, 0, 0]);

        // Outside Windows the block is not offered, and one restored from a Windows layout explains why
        // without listing or opening anything.
        if (process.platform !== 'win32') {
          assert.equal(await js(`widgetBarItems().has('serial')`), false);
          assert.equal(await js(`$('command-query').value = 'Serial'; paletteMode = 'all'; commandResults().filter(([title]) => /Serial/.test(title)).length`), 0);
          await js(`window.serialPane = addWidget(active, widgetRecord('serial', serialConfig(), executionContext('local'))); 0`);
          await until(async () => (await stateText('serialPane')).includes('Windows only'));
          await shot('serial-unavailable');
          assert.deepEqual([listRequests, bridges.length, connections()], [0, 0, 0]);
          await js('closePane(active, serialPane)');
          console.log('PASS serial on ' + process.platform + ': not offered, restored block explains, nothing listed or opened');
          win.close();
          return;
        }

        // No ports: the block says so and offers Refresh.
        await js(`launchWidget('serial'); window.serialPane = active.page.querySelector('.pane.serial-block'); 0`);
        await until(async () => (await stateText('serialPane')).includes('No serial ports'));
        assert.equal(listRequests, 1);
        assert.equal(helper.users, 0);
        assert.equal(await js(`serialPane.querySelector('.pane-restart').disabled`), true);
        await shot('serial-no-ports');

        // Ports appear; the first is chosen, and nothing opens until Connect.
        portList = 'COM4\tUSB Serial Device (COM4)\x1eCOM3\tArduino Uno (COM3)\x1eCOM9\tBluetooth link (COM9)';
        await js(`serialPane.querySelector('.widget-state button').click()`);
        await until(async () => (await stateText('serialPane')).includes('Not connected'));
        assert.deepEqual(await js(`Array.from(serialPane.querySelector('.serial-port').options, option => option.text)`),
          ['COM3 · Arduino Uno', 'COM4 · USB Serial Device', 'COM9 · Bluetooth link']);
        assert.equal(await js(`serialPane.querySelector('.serial-port').value`), 'COM3');
        assert.match(await status('serialPane'), /COM3 · 115200 8N1 · not connected/);
        assert.equal(bridges.length, 0);
        await shot('serial-ready');

        // Connect opens the port with the chosen settings; the banner's bare LFs start new lines.
        await js(`serialPane.querySelector('.serial-baud').value = '9600'; serialPane.querySelector('.serial-baud').dispatchEvent(new Event('change'))`);
        await js(`serialPane.querySelector('.pane-restart').click()`);
        await until(() => connections() === 1);
        await until(async () => (await status('serialPane')).includes('connected') && !(await status('serialPane')).includes('not'));
        assert.equal(bridges[0].config, 'COM3,9600,8,None,One,None,1');
        await until(async () => (await text('serialPane')).startsWith('JovBoard 1.2 ready\nboot: ok'));
        assert.equal(await js(`serialPane.querySelector('.serial-port').disabled`), true);
        assert.equal(await js(`serialPane.querySelector('.pane-restart').hidden`), true);

        // Enter sends CR by default, CR LF when chosen; local echo shows typed text.
        await type('serialPane', 'AT\r');
        await until(() => received.some(item => item.text === 'AT\r'));
        await until(async () => (await text('serialPane')).includes('OK'));
        await js(`serialPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js(`const select = serialPane.querySelector('.widget-panel select[name="enter-sends"]'); select.value = 'crlf'; select.dispatchEvent(new Event('change'))`);
        await shot('serial-settings');
        await js(`serialPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await type('serialPane', 'ATI\r');
        await until(() => received.some(item => item.text === 'ATI\r\n'));

        // Hidden blocks keep the connection and keep receiving.
        await js('window.serialTab = active; addTab(); 0');
        await wait(200);
        bridges[0].send('while hidden\n');
        await wait(100);
        assert.equal(connections(), 1);
        await js('activate(serialTab)');
        await until(async () => (await text('serialPane')).includes('while hidden'));

        // Themes, wide and compact, while connected.
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, serialPane)');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('serial-' + name + '-wide');
          win.setSize(560, 480);
          await shot('serial-' + name + '-compact');
        }
        assert.equal(await js(`widgetTerminals.get(serialPane.dataset.id).term.options.theme.background`), await js('terminalTheme.background'));
        await theme('dark');
        win.setSize(1280, 800);

        // The device goes away: the block says so and offers Connect again.
        bridges[0].stdout.emit('data', 'EThe port is closed.\r\n');
        bridges[0].exit(4);
        await until(async () => (await status('serialPane')).includes('COM3 disconnected. The port is closed.'));
        assert.equal(connections(), 0);
        assert.equal(await js(`serialPane.querySelector('.pane-restart').hidden`), false);
        await shot('serial-disconnected');

        // Disconnect from the header ends the bridge.
        await js(`serialPane.querySelector('.pane-restart').click()`);
        await until(() => connections() === 1);
        await js(`serialPane.querySelector('[data-icon="unplug"]').click()`);
        await until(() => connections() === 0);
        await until(() => bridges[1].exitCode !== null);

        // A refused port shows why in a fresh block.
        await js(`launchWidget('serial'); window.refusedPane = active.current; 0`);
        await until(async () => (await stateText('refusedPane')).includes('Not connected'));
        await js(`refusedPane.querySelector('.serial-port').value = 'COM9'; refusedPane.querySelector('.serial-port').dispatchEvent(new Event('change'));
          refusedPane.querySelector('.pane-restart').click()`);
        await until(async () => (await stateText('refusedPane')).includes("Access to the port 'COM9' is denied."));
        assert.equal(connections(), 0);
        await shot('serial-refused');

        // Restored settings come back, and the port stays closed until Connect.
        const saved = await js('workspaceWidgets.get(serialPane).serialize().config');
        assert.deepEqual(saved, { port: 'COM3', baud: 9600, dataBits: 8, parity: 'None', stopBits: 1, flow: 'None', dtr: true, enter: 'crlf', echo: false, lfNewline: true });
        assert.deepEqual(await js(`serialConfig({ port: 'COM3;x', baud: 1e9, dataBits: 9, parity: 'X', enter: 'nope', echo: 'yes' })`),
          { port: '', baud: 115200, dataBits: 8, parity: 'None', stopBits: 1, flow: 'None', dtr: true, enter: 'cr', echo: false, lfNewline: true });
        const opened = bridges.length;
        await js(`window.restoredPane = replaceWidget(active, refusedPane, widgetRecord('serial', serialConfig(${JSON.stringify(saved)}), executionContext('local'))); 0`);
        await until(async () => (await stateText('restoredPane')).includes('COM3 · 9600 8N1'));
        assert.equal(bridges.length, opened);

        // Closing while a port opens lets it go.
        openDelay = 400;
        await js(`restoredPane.querySelector('.pane-restart').click()`);
        await until(() => connections() === 1);
        await js('closePane(active, restoredPane)');
        await until(() => connections() === 0);
        await wait(500);
        assert.equal(connections(), 0);
        // Ctrl+Shift+R is the block's Connect; it reports when already connected.
        await js(`focusPane(active, serialPane); serialPane.querySelector('.pane-restart').click()`);
        await until(() => connections() === 1);
        const before = bridges.length;
        await js('runBlock()');
        assert.equal(bridges.length, before);
        await js('closePane(active, serialPane)');
        await until(() => connections() === 0 && bridges.every(child => child.exitCode !== null));
        assert.equal(await js('widgetTerminals.size'), 0);
        console.log('PASS serial listing, explicit connect, input, line endings, hidden output, device loss, refusal, restore, close while opening, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.serialPane ? [serialPane.querySelector(".widget-state")?.textContent, serialPane.querySelector(".widget-status")?.textContent] : "none"').catch(String));
        console.error('received:', received.slice(-6));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
