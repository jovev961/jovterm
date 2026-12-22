// Verifies the Network block. On this PC it reads real sockets and adapters through the shared PowerShell
// helper: nothing samples before the block is shown, a listener started here appears with its process,
// End Process asks natively and ends it, JovTerm's own sockets cannot be ended, ping and port checks run
// and can be cancelled, hidden blocks stop sampling and closing releases the helper. On an SSH host (a
// scripted host inside this process, as in remote-verification.cjs) it reads /proc/net through the shared
// metrics reader, ends a socket's owner, and pings and tests a port with one quoted ssh command each.
// Captures in three themes and two sizes go to screenshots/network.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const sshModule = require('../src/main/ssh-exec');
const { metricsProbe, readerCommand } = require('../src/main/remote-metrics');
const { probeMarker } = sshModule;

// The scripted Linux host: one listener owned by the SSH user, one connection owned by someone else.
const host = { owner: true, nc: true, pings: [] };
const launched = [];
function procReply(op, args) {
  if (op === 'sockets') {
    const tables = [
      'jovterm-file tcp',
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 00000000:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000   999        0 5001 1',
      '   1: 0F02000A:0016 0202000A:D431 01 00000000:00000000 02:000A7D2B 00000000     0        0 5002 4',
      '   2: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5003 1',
      'jovterm-file tcp6', 'jovterm-file udp',
      '   0: 00000000:0044 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 5004 2',
      'jovterm-file udp6',
    ].join('\n');
    const owners = host.owner ? 'O 4201 5003\nS 1000 4201 (node) S 1 4201 4201 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 52200 10 2\n' : '';
    return tables + '\njovterm-split\n' + owners;
  }
  if (op === 'ifaces') {
    return ['    lo: 10 1 0 0 0 0 0 0 10 1 0 0 0 0 0 0\n  eth0: ' + Date.now() % 100000 * 900 + ' 1 0 0 0 0 0 0 ' + Date.now() % 100000 * 300 + ' 1 0 0 0 0 0 0\n',
      '1: lo    inet 127.0.0.1/8 scope host lo\n2: eth0    inet 10.0.2.15/24 brd 10.0.2.255 scope global eth0\n2: eth0    inet6 fe80::a00:27ff:feaa:bbcc/64 scope link\n',
      'default via 10.0.2.2 dev eth0 proto dhcp\n',
      '/sys/class/net/eth0/operstate:up\n/sys/class/net/eth0/address:08:00:27:aa:bb:cc\n/sys/class/net/eth0/speed:1000\n/sys/class/net/eth0/type:1\n/sys/class/net/lo/type:772\n',
      'nameserver 10.0.2.3\n'].join('jovterm-split\n');
  }
  if (op === 'end') {
    if (args[0] === '4201' && args[1] === '52200' && host.owner) { host.owner = false; return 'ok\n'; }
    return 'stale\n';
  }
  return '';
}

function launch(args) {
  launched.push(args);
  const command = args.at(-1);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let input = '';
  let closed = false;
  const close = code => { if (closed) return; closed = true; setImmediate(() => child.emit('close', code)); };
  const out = text => setImmediate(() => { if (!closed) child.stdout.emit('data', Buffer.from(text)); });
  child.kill = () => close(null);
  child.stdin = Object.assign(new EventEmitter(), {
    write(text) {
      input += text;
      let end;
      while ((end = input.indexOf('\n')) >= 0) {
        const [op, id, ...rest] = input.slice(0, end).split(' ');
        input = input.slice(end + 1);
        out(procReply(op, rest) + 'jovterm-end ' + id + '\n');
      }
    },
    end() {},
  });
  setImmediate(() => {
    if (command === metricsProbe.command) {
      out(probeMarker + '\n/home/deploy\n1000\nproc 100 4096\n');
      return setTimeout(() => close(0), 5);
    }
    if (command === readerCommand) return out('jovterm-ready\n');
    if (command.includes('exec ping -n -c 4 -W 1 -- ')) {
      host.pings.push(command);
      [0.41, 0.38, 0.52, 0.47].forEach((ms, i) => setTimeout(() => out('64 bytes from 10.0.2.2: icmp_seq=' + (i + 1) + ' ttl=64 time=' + ms + ' ms\n'), 40 * (i + 1)));
      return setTimeout(() => close(0), 220);
    }
    if (command.includes('nc -z -w 3 ')) {
      host.pings.push(command);
      out(host.nc ? 'jovterm-open\n' : 'jovterm-notool\n');
      return setTimeout(() => close(0), 5);
    }
    child.stderr.emit('data', Buffer.from('fake host: unexpected command ' + command));
    close(127);
  });
  return child;
}

const execPath = require.resolve('../src/main/ssh-exec');
require.cache[execPath].exports = { ...sshModule, createSshExec: options => sshModule.createSshExec({ ...options, launch }) };
let monitoring;
let network;
for (const [name, set] of [['../src/main/metrics', value => { monitoring = value; }], ['../src/main/network', value => { network = value; }]]) {
  const file = require.resolve(name);
  const register = require(file);
  require.cache[file].exports = Object.assign((...args) => { const value = register(...args); set(value); return value; }, register);
}

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-network-'));
  app.setPath('userData', userData);
  const shots = path.join(__dirname, '..', 'screenshots', 'network');
  await fs.mkdir(shots, { recursive: true });
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: 1 };
  };

  // A server in this process (JovTerm's own, so protected) with one open connection, and a fixture
  // listener in a separate process that the block may end.
  const server = net.createServer(socket => socket.on('error', () => {}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const serverPort = server.address().port;
  const client = net.connect(serverPort, '127.0.0.1');
  client.on('error', () => {});
  const fixture = spawn(process.execPath, ['-e', 'const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => console.log(s.address().port)); setTimeout(() => {}, 180000);'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  const fixturePort = Number(String((await once(fixture.stdout, 'data'))[0]).trim());
  const fixtureExit = once(fixture, 'exit');

  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source).catch(error => { throw new Error(error.message + ' | ' + String(source).slice(0, 300)); });
    async function until(expression, label = expression, timeout = 20000) {
      const end = performance.now() + timeout;
      do {
        if (typeof expression === 'function' ? await expression() : await js(expression)) return;
        await wait(50);
      } while (performance.now() < end);
      assert.fail('Timed out: ' + label);
    }
    const shot = async name => {
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const rows = pane => js(`[...${pane}.querySelectorAll('.network-table .process-row:not([hidden])')].map(row => [...row.children].filter(cell => !cell.hidden).map(cell => cell.textContent))`);
    const search = (pane, text) => js(`(() => { const input = ${pane}.querySelector('input[name="network-search"]'); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input')); })()`);
    const clickRow = (pane, text) => js(`[...${pane}.querySelectorAll('.network-table .process-row:not([hidden])')].find(row => row.textContent.includes(${JSON.stringify(text)})).click()`);
    const view = (pane, name) => js(`${pane}.querySelector('.ui-segmented button[data-value="${name}"]').click()`);
    const probe = (pane, hostName, port, kind) => js(`(() => {
      const pane = ${pane};
      if (pane.querySelector('.network-probe').hidden) pane.querySelector('.pane-tools [data-icon="pulse"]').click();
      pane.querySelector('input[name="network-probe-host"]').value = ${JSON.stringify(hostName)};
      pane.querySelector('input[name="network-probe-port"]').value = ${JSON.stringify(port)};
      [...pane.querySelectorAll('.network-probe button')].find(node => node.textContent === ${JSON.stringify(kind)}).click();
    })()`);
    const results = pane => js(`${pane}.querySelector('.network-probe-results').textContent`);
    const sampled = () => monitoring.stats().queries.sockets ?? 0;
    const remote = { id: 'p1', name: 'build-box', host: 'build.example', user: 'deploy', port: 2222 };

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until('activeSession()?.state === "running"');
        // Nothing samples sockets before a Network block is shown.
        assert.equal(sampled(), 0);
        assert.equal(monitoring.stats().leases, 0);

        // Ports: the fixture's listener appears with its process; JovTerm's own listener cannot be ended.
        await js(`launchWidget('network'); window.netPane = active.page.querySelector('.pane.network-block'); 0`);
        await until(async () => (await rows('netPane')).length > 0, 'listening ports');
        assert.match(await js('netPane.querySelector(".pane-meta").textContent'), /^\d+ listening$/);
        // The row highlight goes behind the row under the pointer and leaves with it.
        assert.deepEqual(await js(`(() => {
          const view = netPane.querySelector('.process-viewport');
          const highlight = view.querySelector('.process-spacer');
          view.dispatchEvent(new PointerEvent('pointermove', { clientY: highlight.getBoundingClientRect().top + 14 }));
          const shown = [highlight.style.getPropertyValue('--glide-y'), highlight.style.getPropertyValue('--glide-h')];
          view.dispatchEvent(new PointerEvent('pointerleave'));
          return [...shown, highlight.style.getPropertyValue('--glide-h')];
        })()`), ['0px', '28px', '0px']);
        await search('netPane', String(fixturePort));
        // Rows repaint a frame after the search filters them; click only once the filtered rows are drawn.
        await until(async () => {
          const shown = await rows('netPane');
          return shown.length && shown.every(row => row.join(' ').includes(String(fixturePort))) &&
            shown.some(row => row[1] === '127.0.0.1:' + fixturePort && row[3] === String(fixture.pid));
        }, 'fixture listener with PID');
        await clickRow('netPane', '127.0.0.1:' + fixturePort);
        assert.match(await js('netPane.querySelector(".network-details .monitor-detail").textContent'), new RegExp('TCP · 127\\.0\\.0\\.1:' + fixturePort + ' · Listening · .* · PID ' + fixture.pid));
        assert.equal(await js('netPane.querySelector(".network-details button.danger").disabled'), false);
        await shot('network-ports-selected');
        await js(`[...netPane.querySelectorAll('.network-details button')].find(node => node.textContent === 'End Process…').click()`);
        await until(() => prompts.length === 1, 'end confirmation');
        assert.match(prompts[0], new RegExp('PID ' + fixture.pid));
        await Promise.race([fixtureExit, wait(5000).then(() => assert.fail('fixture did not end'))]);
        await until(`netPane.querySelector('.widget-status').textContent.startsWith('Ended ')`, 'ended notice');
        await search('netPane', String(serverPort));
        await until(async () => (await rows('netPane')).some(row => row[1] === '127.0.0.1:' + serverPort), 'own listener');
        await clickRow('netPane', '127.0.0.1:' + serverPort);
        assert.equal(await js('netPane.querySelector(".network-details button.danger").disabled'), true);
        assert.match(await js('netPane.querySelector(".network-details .monitor-detail").textContent'), /End unavailable/);
        await search('netPane', '');

        // Connections: the open connection to our server shows both ends and its state.
        await view('netPane', 'connections');
        await search('netPane', String(serverPort));
        await until(async () => (await rows('netPane')).some(row => row[2] === '127.0.0.1:' + serverPort && row[3] === 'Established'), 'established connection');
        assert.match(await js('netPane.querySelector(".pane-meta").textContent'), /connections · \d+ established/);
        await shot('network-connections');
        // Protocol and Loopback settings filter the list and persist in the layout.
        await js(`netPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js(`(() => { const input = netPane.querySelector('.widget-panel input[name="loopback"]'); input.checked = false; input.dispatchEvent(new Event('change')); })()`);
        await until(async () => !(await rows('netPane')).some(row => row[2] === '127.0.0.1:' + serverPort), 'loopback hidden');
        await shot('network-settings');
        await search('netPane', '');
        await js(`(() => { const input = netPane.querySelector('.widget-panel input[name="loopback"]'); input.checked = true; input.dispatchEvent(new Event('change')); })()`);
        await js(`netPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        assert.equal(await js('netPane.querySelector(".widget-panel").hidden'), true);
        assert.deepEqual(await js('workspaceWidgets.get(netPane).serialize().config'), { interval: 3000, view: 'connections', protocol: 'all', loopback: true });

        // Interfaces: adapters with addresses, and only the interfaces field is sampled now.
        await js(`netPane.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Digit3', altKey: true, bubbles: true }))`);
        await until('netPane.querySelector(".network-adapter h3")', 'adapters');
        assert.match(await js('netPane.querySelector(".pane-meta").textContent'), /^\d+ up · \d+ inactive$/);
        const socketsBefore = sampled();
        await wait(3500);
        assert.equal(sampled(), socketsBefore);
        await shot('network-interfaces');

        // Reachability: an open port, a closed one, ping on loopback, and Cancel.
        await probe('netPane', '127.0.0.1', String(serverPort), 'Test Port');
        await until(async () => (await results('netPane')).includes('Port ' + serverPort + ' is open'), 'open port');
        const closedPort = await new Promise(resolve => { const probeServer = net.createServer(); probeServer.listen(0, '127.0.0.1', () => { const { port } = probeServer.address(); probeServer.close(() => resolve(port)); }); });
        await probe('netPane', '127.0.0.1', String(closedPort), 'Test Port');
        await until(async () => (await results('netPane')).includes('is not reachable · connection refused'), 'refused port');
        await probe('netPane', '127.0.0.1', '', 'Ping');
        await until(async () => (await results('netPane')).includes('4 of 4 replied'), 'loopback ping', 30000);
        await shot('network-probe');
        await probe('netPane', '192.0.2.1', '', 'Ping');
        await until(`!netPane.querySelector('.network-probe button:nth-of-type(3)').hidden`, 'cancel shown');
        await until(() => network.stats().running === 1, 'probe running');
        await js(`[...netPane.querySelectorAll('.network-probe button')].find(node => node.textContent === 'Cancel').click()`);
        await until(async () => (await results('netPane')).includes('Cancelled.'), 'cancelled');
        assert.equal(network.stats().running, 0);

        // Hidden blocks stop sampling; showing the block again resumes.
        await js(`window.netTab = active; addTab(); 0`);
        await until(() => monitoring.stats().leases === 0, 'lease released while hidden');
        await js('activate(netTab)');
        await until(() => monitoring.stats().leases === 1, 'lease resumed');

        // Themes and sizes.
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, netPane)');
        await view('netPane', 'ports');
        await until(async () => (await rows('netPane')).length > 0, 'ports again');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          for (const [label, width, height, mode] of [['wide', 1280, 800, 'ports'], ['compact', 460, 520, 'connections']]) {
            win.setSize(width, height);
            await view('netPane', mode);
            await shot('network-' + name + '-' + label);
          }
          await view('netPane', 'interfaces');
          await shot('network-' + name + '-interfaces-compact');
        }
        await theme('dark');
        win.setSize(1360, 860);

        // Closing releases the lease and stops the helper.
        await js('closePane(active, netPane)');
        await until(() => monitoring.stats().leases === 0, 'lease released on close');

        // SSH host: /proc/net through the shared reader, a hidden owner, ending the user's own process, ping and port test.
        await js(`sshProfiles.push(${JSON.stringify(remote)}); window.sshNet = addWidget(active, monitoringRecord('network', { remote: ${JSON.stringify(remote)} })); 0`);
        await until(async () => (await rows('sshNet')).length === 3, 'remote ports');
        assert.equal(await js(`sshNet.querySelector('.connection-chip').textContent`), 'build-box');
        assert.deepEqual(await rows('sshNet'), [['UDP', '0.0.0.0:68', '—', '—'], ['TCP', '127.0.0.1:3000', 'node', '4201'], ['TCP', '0.0.0.0:5432', '—', '—']]);
        await clickRow('sshNet', '0.0.0.0:5432');
        assert.match(await js('sshNet.querySelector(".network-details .monitor-detail").textContent'), /Owner hidden/);
        await clickRow('sshNet', '127.0.0.1:3000');
        await shot('network-ssh-ports');
        await js(`[...sshNet.querySelectorAll('.network-details button')].find(node => node.textContent === 'End Process…').click()`);
        await until(() => prompts.length === 2, 'remote end confirmation');
        assert.equal(prompts[1], 'End node on build-box (PID 4201)?');
        await until(`sshNet.querySelector('.widget-status').textContent === 'Ended node (PID 4201).'`, 'remote ended');
        await view('sshNet', 'connections');
        await until(async () => (await rows('sshNet')).some(row => row[1] === '10.0.2.15:22' && row[2] === '10.0.2.2:54321'), 'remote connection');
        await view('sshNet', 'interfaces');
        await until(`[...sshNet.querySelectorAll('.network-adapter h3')].map(node => node.textContent).join() === 'lo,eth0'`, 'remote adapters');
        assert.match(await js('sshNet.querySelectorAll(".network-adapter")[1].textContent'), /10\.0\.2\.15\/24.*Gateway10\.0\.2\.2.*DNS10\.0\.2\.3.*MAC08:00:27:AA:BB:CC/);
        await probe('sshNet', 'db.internal', '', 'Ping');
        await until(async () => (await results('sshNet')).includes('4 of 4 replied'), 'remote ping');
        assert.match(host.pings[0], /exec ping -n -c 4 -W 1 -- 'db\.internal' 2>&1$/);
        await probe('sshNet', 'db.internal', '5432', 'Test Port');
        await until(async () => (await results('sshNet')).includes('Port 5432 is open'), 'remote port');
        assert.match(host.pings[1], /nc -z -w 3 'db\.internal' 5432/);
        host.nc = false;
        await probe('sshNet', 'db.internal', '5432', 'Test Port');
        await until(async () => (await results('sshNet')).includes('needs nc'), 'missing nc');
        await shot('network-ssh-interfaces');
        await js('closePane(active, sshNet)');
        await until(() => monitoring.remoteStats().hosts === 0, 'remote collector released');
        assert.ok(launched.filter(args => args.at(-1) === readerCommand).length >= 1);
        console.log('PASS network ports, end process, protected sockets, connections, settings, interfaces, probes, cancel, hidden, themes, ssh');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('status:', await js('window.netPane ? netPane.querySelector(".widget-status")?.textContent : ""').catch(String));
        console.error('rows:', JSON.stringify(await rows('netPane').catch(String)).slice(0, 1500), 'server port', serverPort);
        console.error('view:', await js('workspaceWidgets.get(netPane)?.serialize().config').catch(String));
        app.exit(1);
      } finally {
        fixture.kill();
        client.destroy();
        server.close();
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
