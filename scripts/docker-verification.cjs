// Verifies the Docker block against a scripted Docker CLI: listing, Compose groups, search, actions with
// native confirmation, logs, Open Shell, engine-off and missing-CLI states, lease and events-reader
// lifecycle, and captures in all three themes into screenshots/docker.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const hex = name => crypto.createHash('sha256').update(name).digest('hex');
const containers = [
  ['web', 'nginx:1.27', 'running', 'Up 3 hours', '0.0.0.0:8080->80/tcp', 'shop', 'nginx -g daemon off;'],
  ['db', 'postgres:16', 'running', 'Up 3 hours (healthy)', '5432/tcp', 'shop', 'docker-entrypoint.sh postgres'],
  ['worker', 'shop-worker:latest', 'exited', 'Exited (0) 2 hours ago', '', 'shop', 'node worker.js'],
  ['redis', 'redis:7-alpine', 'running', 'Up 2 days', '0.0.0.0:6379->6379/tcp', null, 'docker-entrypoint.sh redis-server'],
  ['cache-warm', 'busybox:1.36', 'paused', 'Up 5 minutes (Paused)', '', null, 'sh -c "while true; do sleep 1; done"'],
  ['old-build', 'node:22-slim', 'exited', 'Exited (1) 4 days ago', '', null, 'npm run build'],
].map(([name, image, state, status, ports, compose, command]) => ({ id: hex(name), name, image, state, status, ports, compose, command,
  created: { web: '3 hours ago', db: '3 hours ago', worker: '3 hours ago', redis: '2 days ago', 'cache-warm': '6 minutes ago' }[name] || '4 days ago' }));
const images = [
  ['nginx', '1.27', '192MB', '2 weeks ago'], ['postgres', '16', '438MB', '3 weeks ago'], ['redis', '7-alpine', '41MB', '5 weeks ago'],
  ['node', '22-slim', '220MB', '6 days ago'], ['shop-worker', 'latest', '231MB', '2 hours ago'], ['busybox', '1.36', '4.3MB', '8 months ago'],
  ['<none>', '<none>', '231MB', '3 days ago'],
].map(([repository, tag, size, created]) => ({ id: 'sha256:' + hex(repository + tag), repository, tag, size, created }));
const logs = Array.from({ length: 40 }, (_, i) =>
  '2026-12-09T09:' + String(10 + Math.floor(i / 4)).padStart(2, '0') + ':' + String((i * 13) % 60).padStart(2, '0') + '.' + String(100 + i * 7).padStart(9, '0') +
  'Z 172.18.0.1 - - "GET /' + ['', 'api/cart', 'static/app.js', 'health'][i % 4] + ' HTTP/1.1" ' + [200, 200, 304, 200][i % 4] + ' ' + (612 + i * 31)).join('\n');

let mode = 'ok';
const reader = { children: [], spawned: 0 };
const ran = [];
const fake = {
  which: async () => mode === 'nodocker' ? null : 'C:\\fake\\docker.exe',
  run: async (file, args) => {
    ran.push(args.join(' '));
    if (mode === 'nodaemon') throw Object.assign(new Error('exit 1'), { stderr: 'error during connect: this error may indicate that the docker daemon is not running' });
    const [verb] = args;
    const target = args.at(-1);
    const row = containers.find(item => item.id === target);
    if (verb === 'ps') {
      return { stdout: containers.map(item => JSON.stringify({ ID: item.id, Names: item.name, Image: item.image, State: item.state, Status: item.status,
        Ports: item.ports, RunningFor: item.created, Command: '"' + item.command + '"',
        Labels: item.compose ? 'com.docker.compose.project=' + item.compose + ',com.docker.compose.service=' + item.name : '' })).join('\n') + '\n', stderr: '' };
    }
    if (verb === 'images') return { stdout: images.map(item => JSON.stringify({ ID: item.id, Repository: item.repository, Tag: item.tag, Size: item.size, CreatedSince: item.created })).join('\n'), stderr: '' };
    if (verb === 'logs') return { stdout: row?.name === 'worker' ? '' : logs, stderr: '' };
    const states = { start: ['running', 'Up 1 second'], restart: ['running', 'Up 1 second'], unpause: ['running', 'Up 5 minutes'],
      stop: ['exited', 'Exited (0) 1 second ago'], pause: ['paused', 'Up 3 hours (Paused)'] };
    if (states[verb] && row) [row.state, row.status] = states[verb];
    else if (verb === 'rm') containers.splice(containers.indexOf(row), 1);
    else if (verb === 'rmi') images.splice(images.findIndex(item => item.repository + ':' + item.tag === target), 1);
    else throw new Error('Unexpected docker ' + args.join(' '));
    return { stdout: target + '\n', stderr: '' };
  },
  spawn: () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('exit', null));
    reader.children.push(child);
    reader.spawned++;
    if (mode !== 'ok') setTimeout(() => child.emit('exit', 1), 30);
    return child;
  },
};

const modulePath = require.resolve('../src/main/docker');
const register = require(modulePath);
let docker;
require.cache[modulePath].exports = options => {
  docker = register({ ...options, tools: fake });
  return docker;
};

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-docker-'));
  app.setPath('userData', userData);
  const shots = path.join(__dirname, '..', 'screenshots', 'docker');
  await fs.mkdir(shots, { recursive: true });
  let answer = 0;
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: answer };
  };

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
    const rows = () => js('Array.from(dockerPane.querySelectorAll(".docker-row:not([hidden])")).map(row => row.textContent)');
    const click = text => js(`Array.from(dockerPane.querySelectorAll('.docker-row:not([hidden])')).find(row => row.textContent.includes(${JSON.stringify(text)})).click()`);
    const action = label => js(`Array.from(dockerPane.querySelectorAll('.docker-actions button')).find(node => node.textContent === ${JSON.stringify(label)}).click()`);

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        // Nothing runs before a block is shown.
        assert.deepEqual([docker.stats().leases, docker.stats().eventsProcess], [0, false]);
        assert.equal(ran.length, 0);
        await js(`openPalette(); $("command-query").value = "docker show containers"; renderCommands(); $("command-list").querySelector("button").click()`);
        await js('window.dockerPane = active.page.querySelector(".pane.docker-block"); 0');
        await until(() => js('dockerPane.querySelectorAll(".docker-row:not([hidden])").length === 7'));
        assert.deepEqual([docker.stats().leases, docker.stats().eventsProcess], [1, true]);
        const listed = await rows();
        assert.match(listed[0], /shop.*2 of 3 running/);
        assert.match(listed[1], /db/);
        assert.match(listed[2], /web/);
        assert.match(listed[3], /worker/);
        assert.match(listed[4], /redis/);
        assert.match(listed[5], /cache-warm/);
        assert.match(listed[6], /old-build/);
        assert.equal(await js('dockerPane.querySelector(".pane-meta").textContent'), '3 running · 6 total');

        // Compose groups fold; search filters; hidden stopped containers say so.
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"]').click()`);
        await until(async () => (await rows()).length === 4);
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"]').click()`);
        await js(`const box = dockerPane.querySelector('.pane-search input'); box.value = '6379'; box.dispatchEvent(new Event('input'));`);
        await until(async () => (await rows()).length === 1);
        await js(`box.value = 'nothing-like-this'; box.dispatchEvent(new Event('input'));`);
        assert.match(await js('dockerPane.querySelector(".widget-state").textContent'), /No matching containers/);
        await js(`dockerPane.querySelector('.widget-state button').click()`);
        await until(async () => (await rows()).length === 7);

        // Details, logs, actions.
        await click('web');
        await until(() => js('dockerPane.querySelector(".docker-log-text").textContent.includes("GET /api/cart")'));
        assert.match(await js('dockerPane.querySelector(".docker-facts").textContent'), /nginx:1\.27.*0\.0\.0\.0:8080->80\/tcp/s);
        assert.deepEqual(await js('Array.from(dockerPane.querySelectorAll(".docker-actions button")).map(node => node.textContent)'), ['Stop', 'Restart', 'Pause', 'Remove…', 'Open Shell']);
        assert.ok(ran.includes('logs --tail 300 --timestamps ' + hex('web')));
        await shot('docker-dark-wide');
        await action('Pause');
        await until(() => js('dockerPane.querySelector(".docker-detail-state").textContent.includes("Paused")'));
        assert.match(await js('dockerPane.querySelector(".widget-status").textContent'), /Paused web\./);
        await action('Resume');
        await until(() => js('!dockerPane.querySelector(".docker-detail-state").textContent.includes("Paused")'));
        await click('worker');
        await until(() => js('dockerPane.querySelector(".docker-logs-note").textContent === "No output yet"'));
        assert.equal(await js('dockerPane.querySelector(".docker-shell").hidden'), true);
        await action('Start');
        await until(() => js('dockerPane.querySelector(".pane-meta").textContent === "4 running · 6 total"'));

        // Removal asks in main with Cancel focused; Delete reaches the same confirmation.
        await click('old-build');
        await action('Remove…');
        await until(() => prompts.length === 1);
        assert.equal(prompts[0], 'Remove the container old-build?');
        await wait(200);
        assert.equal(containers.length, 6);
        answer = 1;
        await js(`dockerPane.querySelector('.docker-table').focus(); dockerPane.querySelector('.docker-table').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))`);
        await until(() => containers.length === 5);
        await until(async () => (await rows()).length === 6);
        assert.equal(await js('dockerPane.querySelector(".docker-details").hidden'), true);
        answer = 0;

        // An event from the engine refreshes the list.
        Object.assign(containers.find(item => item.name === 'redis'), { state: 'exited', status: 'Exited (137) 1 second ago' });
        reader.children.at(-1).stdout.emit('data', 'container\n');
        await until(() => js('dockerPane.querySelector(".pane-meta").textContent === "3 running · 5 total"'));

        // Images view (Alt+2), removal by tag.
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '2', altKey: true }))`);
        await until(async () => (await rows()).length === 7);
        assert.equal(await js('dockerPane.querySelector(".pane-meta").textContent'), '7 images');
        await click('busybox:1.36');
        await shot('docker-images');
        answer = 1;
        await action('Remove…');
        await until(async () => (await rows()).length === 6);
        assert.equal(prompts.at(-1), 'Remove the image busybox:1.36?');
        answer = 0;
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '1', altKey: true }))`);
        await until(async () => (await rows()).length === 6);

        // Settings persist through serialize; stopped containers can be hidden.
        await js(`dockerPane.querySelector('.pane-tools [data-icon="settings"]').click();
          dockerPane.querySelector('.widget-panel input[role="switch"]').click();`);
        await until(async () => (await rows()).length === 5);
        await shot('docker-settings');
        assert.deepEqual(await js('workspaceWidgets.get(dockerPane).serialize().config'),
          { view: 'containers', showStopped: false, groupCompose: true, shell: 'sh', tail: 300 });
        await js(`dockerPane.querySelector('.widget-panel input[role="switch"]').click(); dockerPane.querySelector('.pane-tools [data-icon="settings"]').click();`);

        // Open Shell splits a container terminal beside the block; it is a container context, not local.
        await click('web');
        await js(`dockerPane.querySelector('.docker-shell select').value = 'bash'; dockerPane.querySelector('.docker-shell select').dispatchEvent(new Event('change'));
          Array.from(dockerPane.querySelectorAll('.docker-shell button')).find(node => node.textContent === 'Open Shell').click();`);
        await until(() => js('active.current !== dockerPane && workspaceWidgets.get(active.current)?.record.context?.kind === "container"'));
        assert.deepEqual(await js('workspaceWidgets.get(active.current).serialize().config.container'), { id: hex('web'), name: 'web', shell: 'bash' });
        assert.equal(await js('active.current.querySelector(".pane-title > span").textContent'), 'web');
        assert.equal(await js(`terminalConfig({ container: { id: '-x', shell: 'sh' } }).container`), undefined);
        assert.equal(await js(`terminalConfig({ container: { id: 'abc', shell: 'cmd' } }).container`), undefined);
        await js('window.shellPane = active.current; 0');
        await shot('docker-shell');
        await js('closePane(active, shellPane)');

        // Themes, wide and compact.
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, dockerPane)');
        await click('db');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('docker-' + name + '-wide');
          win.setSize(700, 560);
          await shot('docker-' + name + '-compact');
        }
        await theme('dark');
        win.setSize(1280, 800);

        // Hidden tabs release the lease and stop the reader; showing the block takes it back.
        await js('window.dockerTab = active; addTab(); 0');
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess);
        await js('activate(dockerTab)');
        await until(() => docker.stats().leases === 1 && docker.stats().eventsProcess);
        win.minimize();
        await until(() => docker.stats().leases === 0);
        win.restore();
        // A reader stopped on purpose starts again at once.
        await until(() => docker.stats().leases === 1 && docker.stats().eventsProcess);

        // The engine stops: the reader exits, the block shows it, Retry recovers and resubscribes.
        mode = 'nodaemon';
        reader.children.at(-1).emit('exit', 1);
        await until(() => js('dockerPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Docker engine is not running")'));
        assert.equal(await js('dockerPane.querySelector(".pane-meta").textContent'), '');
        await shot('docker-engine-off');
        mode = 'ok';
        await wait(3000);
        const spawned = reader.spawned;
        await js(`dockerPane.querySelector('.widget-state button').click()`);
        await until(async () => (await rows()).length === 6);
        await until(() => reader.spawned === spawned + 1 && docker.stats().eventsProcess);

        // Close, and repeated open/close (some before the first reply) leave nothing behind.
        await js('closePane(active, dockerPane)');
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess);
        for (let round = 0; round < 6; round++) {
          await js(`window.roundPane = openDockerWidget(active); 0`);
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".docker-row:not([hidden])").length > 0'));
          await js('closePane(active, roundPane)');
        }
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess);

        // A missing CLI shows its own state and starts no reader.
        mode = 'nodocker';
        await js(`window.missingPane = openDockerWidget(active); 0`);
        await until(() => js('missingPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Docker CLI not found")'));
        await shot('docker-missing');
        assert.equal(docker.stats().eventsProcess, false);
        await js('closePane(active, missingPane)');
        await until(() => docker.stats().leases === 0);
        console.log('PASS docker listing, compose groups, actions, confirmations, logs, shell, states, themes, leases');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.dockerPane ? [dockerPane.querySelector(".widget-state")?.textContent, dockerPane.querySelector(".widget-status")?.textContent, dockerPane.querySelectorAll(".docker-row:not([hidden])").length] : "none"').catch(String));
        console.error('docker calls:', ran.slice(-8));
        app.exit(1);
      }
    });
  });
  require('../main.js');
})().catch(error => { console.error(error); app.exit(1); });
