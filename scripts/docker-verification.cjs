// Verifies the Docker block against a scripted Docker CLI: listing, Compose groups, search, actions with
// native confirmation, logs, Open Shell, Compose project actions, resource usage, Pull Image, engine-off
// and missing-CLI states, lease, events-reader and stats-reader lifecycle, and captures in all three
// themes into screenshots/docker.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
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
const volumes = [
  ['shop_pgdata', 'local', ['db']], ['shop_uploads', 'local', ['web']], ['redis-data', 'local', ['redis']], ['scratch', 'local', []],
].map(([name, driver, users]) => ({ name, driver, users, compose: name.startsWith('shop_') ? 'shop' : '' }));
const networks = [
  ['bridge', 'bridge', '172.17.0.0/16', ['redis']], ['host', 'host', '', []], ['none', 'null', '', []],
  ['shop_default', 'bridge', '172.18.0.0/16', ['web', 'db']], ['lab', 'bridge', '10.42.0.0/24', []],
].map(([name, driver, subnet, attached]) => ({ id: hex('net' + name), name, driver, subnet, attached }));
const logs = Array.from({ length: 40 }, (_, i) =>
  '2026-12-09T09:' + String(10 + Math.floor(i / 4)).padStart(2, '0') + ':' + String((i * 13) % 60).padStart(2, '0') + '.' + String(100 + i * 7).padStart(9, '0') +
  'Z 172.18.0.1 - - "GET /' + ['', 'api/cart', 'static/app.js', 'health'][i % 4] + ' HTTP/1.1" ' + [200, 200, 304, 200][i % 4] + ' ' + (612 + i * 31)).join('\n');

const { containerArchive, containerReply, sampleTree } = require('./container-tree.cjs');
const tree = sampleTree();
let mode = 'ok';
// Contexts the New Docker Context sheet made in this run.
const madeContexts = [];
const reader = { children: [], spawned: 0, stats: [], pulls: [], builds: [], copies: [], hold: false };
const ran = [];
const fake = {
  which: async () => mode === 'nodocker' ? null : 'C:\\fake\\docker.exe',
  run: async (file, args, options = {}) => {
    ran.push(args.join(' '));
    // Docker contexts: `lab-tls` reaches the same scripted engine; `gone` does not exist.
    if (args[0] === '--context') {
      if (args[1] === 'gone') throw Object.assign(new Error('exit 1'), { stderr: 'context "gone" does not exist' });
      args = args.slice(2);
    }
    if (args[0] === 'context' && args[1] === 'create') {
      if (madeContexts.some(row => row.Name === args.at(-1))) throw Object.assign(new Error('exit 1'), { stderr: 'context "' + args.at(-1) + '" already exists' });
      madeContexts.push({ Name: args.at(-1), Current: false, DockerEndpoint: /host=([^,]*)/.exec(args.at(-2))[1] });
      return { stdout: args.at(-1) + '\n', stderr: '' };
    }
    if (args[0] === 'context') {
      return { stdout: [{ Name: 'default', Current: true, DockerEndpoint: 'npipe:////./pipe/docker_engine' },
        { Name: 'lab-tls', Current: false, Description: 'Lab engine', DockerEndpoint: 'tcp://10.0.0.5:2376' }, ...madeContexts].map(row => JSON.stringify(row)).join('\n'), stderr: '' };
    }
    if (mode === 'nodaemon') throw Object.assign(new Error('exit 1'), { stderr: 'error during connect: this error may indicate that the docker daemon is not running' });
    const [verb] = args;
    const target = args.at(-1);
    const row = containers.find(item => item.id === target);
    if (verb === 'ps') {
      return { stdout: containers.map(item => JSON.stringify({ ID: item.id, Names: item.name, Image: item.image, State: item.state, Status: item.status,
        Ports: item.ports, RunningFor: item.created, Command: '"' + item.command + '"',
        Mounts: volumes.filter(volume => volume.users.includes(item.name)).map(volume => volume.name).join(','),
        Labels: item.compose ? 'com.docker.compose.project=' + item.compose + ',com.docker.compose.service=' + item.name +
          ',com.docker.compose.project.working_dir=/srv/shop,com.docker.compose.project.config_files=/srv/shop/compose.yml' : '' })).join('\n') + '\n', stderr: '' };
    }
    if (verb === 'compose') {
      const [, , project, ...rest] = args;
      const members = containers.filter(item => item.compose === project);
      const action = rest.at(-1) === '-d' ? 'up' : rest.at(-1);
      if (action === 'down') for (const item of members) containers.splice(containers.indexOf(item), 1);
      else for (const item of members) [item.state, item.status] = action === 'stop' ? ['exited', 'Exited (0) 1 second ago'] : ['running', 'Up 1 second'];
      return { stdout: '', stderr: '' };
    }
    if (verb === 'volume') {
      const [, sub] = args;
      if (sub === 'ls') return { stdout: volumes.map(item => JSON.stringify({ Name: item.name, Driver: item.driver, Scope: 'local',
        Mountpoint: '/var/lib/docker/volumes/' + item.name + '/_data', Labels: item.compose ? 'com.docker.compose.project=' + item.compose : '' })).join('\n'), stderr: '' };
      if (sub === 'create') volumes.push({ name: target, driver: 'local', users: [], compose: '' });
      else if (sub === 'rm') volumes.splice(volumes.findIndex(item => item.name === target), 1);
      else if (sub === 'prune') {
        for (const item of volumes.filter(item => !item.users.length)) volumes.splice(volumes.indexOf(item), 1);
        return { stdout: 'Deleted Volumes:\nscratch\n\nTotal reclaimed space: 12.5MB\n', stderr: '' };
      } else throw new Error('Unexpected docker ' + args.join(' '));
      return { stdout: target + '\n', stderr: '' };
    }
    if (verb === 'network') {
      const [, sub] = args;
      if (sub === 'ls') return { stdout: networks.map(item => JSON.stringify({ ID: item.id, Name: item.name, Driver: item.driver, Scope: 'local', Internal: 'false' })).join('\n'), stderr: '' };
      if (sub === 'inspect') {
        return { stdout: networks.filter(item => args.includes(item.id)).map(item => JSON.stringify({ Id: item.id, Name: item.name,
          IPAM: { Config: item.subnet ? [{ Subnet: item.subnet, Gateway: item.subnet.replace(/0\/\d+$/, '1') }] : [] },
          Containers: Object.fromEntries(item.attached.map((name, i) => [hex(name), { Name: name, IPv4Address: item.subnet.replace(/0\/(\d+)$/, (i + 2) + '/$1') }])) })).join('\n'), stderr: '' };
      }
      if (sub === 'create') {
        const subnet = args.includes('--subnet') ? args[args.indexOf('--subnet') + 1] : '172.19.0.0/16';
        networks.push({ id: hex('net' + target), name: target, driver: args[args.indexOf('--driver') + 1], subnet, attached: [] });
      } else if (sub === 'rm') networks.splice(networks.findIndex(item => item.name === target), 1);
      else throw new Error('Unexpected docker ' + args.join(' '));
      return { stdout: target + '\n', stderr: '' };
    }
    if (verb === 'system') return { stdout: JSON.stringify({ Volumes: volumes.map((item, i) => ({ Name: item.name, Size: [182, 41, 7, 12][i % 4] + '.5MB' })) }), stderr: '' };
    if (verb === 'images') return { stdout: images.map(item => JSON.stringify({ ID: item.id, Repository: item.repository, Tag: item.tag, Size: item.size, CreatedSince: item.created })).join('\n'), stderr: '' };
    if (verb === 'exec') {
      if (args[1] === '-i') args = ['exec', ...args.slice(2)];
      const owner = containers.find(item => item.name === args[1]);
      const fail = stderr => { throw Object.assign(new Error('exit 1'), { stderr }); };
      if (!owner) fail('Error response from daemon: No such container: ' + args[1]);
      if (owner.state !== 'running') fail('Error response from daemon: container ' + owner.id + ' is not running');
      if (owner.name === 'redis') fail('OCI runtime exec failed: exec failed: unable to start container process: exec: "sh": executable file not found in $PATH');
      const reply = containerReply(tree, args, options.input);
      if (reply) return { stdout: args[6] === 'read' ? reply : reply.toString(), stderr: '' };
    }
    if (verb === 'logs') return { stdout: row?.name === 'worker' ? '' : logs, stderr: '' };
    const states = { start: ['running', 'Up 1 second'], restart: ['running', 'Up 1 second'], unpause: ['running', 'Up 5 minutes'],
      stop: ['exited', 'Exited (0) 1 second ago'], pause: ['paused', 'Up 3 hours (Paused)'] };
    if (states[verb] && row) [row.state, row.status] = states[verb];
    else if (verb === 'rm') containers.splice(containers.indexOf(row), 1);
    else if (verb === 'rmi') images.splice(images.findIndex(item => item.repository + ':' + item.tag === target), 1);
    else throw new Error('Unexpected docker ' + args.join(' '));
    return { stdout: target + '\n', stderr: '' };
  },
  spawn: (file, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.args = args;
    child.killed = false;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null)); };
    if (args[0] === '--context') args = args.slice(2);
    if (args[0] === 'cp') {
      child.stdout = new PassThrough();
      child.stdout.once('end', () => child.emit('close', 0));
      reader.copies.push(child);
      const bytes = containerArchive(tree, args);
      // A held copy stops halfway, for Cancel.
      if (reader.hold) child.stdout.write(bytes.subarray(0, 600));
      else child.stdout.end(bytes);
      return child;
    }
    if (args[0] === 'pull') {
      reader.pulls.push(child);
      return child;
    }
    if (args[0] === 'build') {
      reader.builds.push(child);
      return child;
    }
    if (args[0] === 'stats') {
      reader.stats.push(child);
      if (mode !== 'ok') setTimeout(() => child.emit('exit', 1), 30);
      return child;
    }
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
  // Build Image picks this folder through the native picker, which grants it.
  const buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-docker-build-'));
  await fs.writeFile(path.join(buildDir, 'Dockerfile'), 'FROM alpine:3.20\nRUN make\n');
  dialog.showOpenDialog = async (_, { title }) => ({ canceled: false, filePaths: [/Certificate|Key/.test(title || '') ? path.join(buildDir, 'ca.pem') : buildDir] });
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

        // The row highlight follows the pointer behind the rows, and scrolls with them.
        const hover = (type, row) => js(`(() => {
          const view = dockerPane.querySelector('.docker-viewport');
          const highlight = dockerPane.querySelector('.docker-spacer');
          view.dispatchEvent(new PointerEvent('${type}', { clientY: highlight.getBoundingClientRect().top + ${row} * 28 + 14 }));
          return [highlight.style.getPropertyValue('--glide-y'), highlight.style.getPropertyValue('--glide-h'), highlight.hasAttribute('data-glide')];
        })()`);
        assert.deepEqual(await hover('pointermove', 1), ['28px', '28px', false]);
        assert.deepEqual(await hover('pointermove', 4), ['112px', '28px', true]);
        assert.equal((await hover('pointermove', 7))[1], '0px');
        assert.equal((await hover('pointerleave', 4))[1], '0px');

        // Compose groups fold; search filters; hidden stopped containers say so.
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"] .docker-chevron').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
        await until(async () => (await rows()).length === 4);
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"] .docker-chevron').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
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
        assert.deepEqual(await js('Array.from(dockerPane.querySelectorAll(".docker-actions button")).map(node => node.textContent)'), ['Stop', 'Restart', 'Pause', 'Remove…', 'Open Shell', 'Browse Files', 'New Command…']);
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

        // Resource usage: one stats reader for the visible block; rows fill the CPU and Memory columns.
        assert.deepEqual([docker.stats().usageLeases, docker.stats().usageReaders], [1, 1]);
        assert.deepEqual(reader.stats.at(-1).args, ['stats', '--format', '{{json .}}']);
        const usageRow = (name, cpu, mem) => JSON.stringify({ ID: hex(name).slice(0, 12), Name: name, CPUPerc: cpu, MemUsage: mem + ' / 7.6GiB', MemPerc: '0.31%', NetIO: '1.2kB / 648B', BlockIO: '4.1MB / 0B', PIDs: '5' });
        reader.stats.at(-1).stdout.emit('data', '\x1b[2J\x1b[H' + [usageRow('web', '1.50%', '24.1MiB'), usageRow('db', '12.25%', '310MiB'), usageRow('worker', '0.00%', '41MiB')].join('\n') + '\n');
        await until(async () => (await rows()).some(row => row.includes('web') && row.includes('1.5%') && row.includes('24.1MiB')));
        assert.match(await js('dockerPane.querySelector(".docker-header").textContent'), /CPU.*Memory/);
        assert.match((await rows())[0], /shop.*3 of 3 running · 14% · 375MiB/);
        await click('web');
        await until(() => js('!dockerPane.querySelector(".docker-usage").hidden'));
        assert.match(await js('dockerPane.querySelector(".docker-usage").textContent'), /CPU.*1\.5%.*Memory.*24\.1MiB \/ 7\.6GiB.*Network.*1\.2kB/s);

        // Compose: the project row opens the project with its folder and files; actions run on the whole project.
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"]').click()`);
        await until(() => js('dockerPane.querySelector(".docker-detail-head strong").textContent === "shop"'));
        assert.equal(await rows().then(list => list.length), 6);
        assert.match(await js('dockerPane.querySelector(".docker-facts").textContent'), /Folder\/srv\/shop.*Filecompose\.yml.*Containers/s);
        assert.deepEqual(await js('Array.from(dockerPane.querySelectorAll(".docker-actions:not([hidden]) button")).filter(node => !node.closest("[hidden]")).map(node => node.textContent)'), ['Stop', 'Restart', 'Up', 'Down…']);
        await shot('docker-compose');
        await action('Stop');
        await until(() => js('dockerPane.querySelector(".pane-meta").textContent === "0 running · 5 total"'));
        assert.ok(ran.includes('compose -p shop stop'));
        assert.match(await js('dockerPane.querySelector(".widget-status").textContent'), /Stopped project shop\./);
        await action('Down…');
        await until(() => prompts.at(-1) === 'Stop and remove the Compose project shop?');
        await wait(200);
        assert.equal(containers.length, 5);
        await action('Up');
        await until(() => js('dockerPane.querySelector(".pane-meta").textContent === "3 running · 5 total"'));
        assert.ok(ran.includes('compose -p shop --project-directory /srv/shop -f /srv/shop/compose.yml up -d'));

        // Images view (Alt+2), removal by tag.
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', altKey: true }))`);
        await until(async () => (await rows()).length === 7);
        assert.equal(await js('dockerPane.querySelector(".pane-meta").textContent'), '7 images');
        await click('busybox:1.36');
        await shot('docker-images');
        // The images view holds no usage lease.
        await until(() => docker.stats().usageLeases === 0 && docker.stats().usageReaders === 0);
        answer = 1;
        await action('Remove…');
        await until(async () => (await rows()).length === 6);
        assert.equal(prompts.at(-1), 'Remove the image busybox:1.36?');
        answer = 0;

        // The run light, the tab and the activity island follow a pull or build.
        const run = () => js('[dockerPane.dataset.run, active.label.parentElement.dataset.run]');
        const island = () => js('$("island").hidden ? "" : $("island").dataset.state + " " + $("island").querySelector("b").textContent');
        // Compose Up, a moment ago, may still show its ending.
        await until(async () => (await run()).every(state => state === undefined));

        // Pull Image: progress in the bar, Cancel stops the CLI, success lists the image.
        await js(`[...dockerPane.querySelectorAll('.pane-tools button')].find(node => node.getAttribute('aria-label') === 'Pull Image…').click()`);
        await until(() => js('!dockerPane.querySelector(".docker-pull").hidden && document.activeElement === dockerPane.querySelector(".docker-pull input")'));
        await js(`dockerPane.querySelector('.docker-pull input').value = 'redis:8'; dockerPane.querySelector('.docker-pull').requestSubmit()`);
        await until(() => reader.pulls.length === 1);
        assert.deepEqual(reader.pulls[0].args, ['pull', 'redis:8']);
        assert.deepEqual(await run(), ['running', 'running']);
        await until(async () => await island() === 'running Pulling redis:8');
        await js(`[...dockerPane.querySelectorAll('.docker-pull button')].find(node => node.textContent === 'Cancel').click()`);
        await until(() => js('dockerPane.querySelector(".docker-pull-note").textContent === "Cancelled."'));
        assert.equal(reader.pulls[0].killed, true);
        assert.deepEqual([await run(), await island()], [[undefined, undefined], '']);
        await js(`dockerPane.querySelector('.docker-pull input').value = 'alpine:3.20'; dockerPane.querySelector('.docker-pull').requestSubmit()`);
        await until(() => reader.pulls.length === 2);
        reader.pulls[1].stdout.emit('data', '3.20: Pulling from library/alpine\n9a1b2c3d4e5f: Downloading [=====>    ]  1.2MB/3.6MB\n');
        await until(() => js('dockerPane.querySelector(".docker-pull-note").textContent.includes("Downloading")'));
        // While it pulls, the bar shows a quiet Cancel in place of Pull.
        assert.deepEqual(await js(`[...dockerPane.querySelectorAll('.docker-pull:not(.docker-build, .docker-create) > button:not([data-icon], [hidden])')].map(node => node.textContent + ':' + node.className)`), ['Cancel:quiet']);
        await shot('docker-pull');
        images.push({ id: 'sha256:' + hex('alpine3.20'), repository: 'alpine', tag: '3.20', size: '7.8MB', created: 'Less than a second ago' });
        reader.pulls[1].emit('exit', 0);
        await until(async () => (await rows()).length === 7);
        assert.match(await js('dockerPane.querySelector(".widget-status").textContent'), /Pulled alpine:3\.20\./);
        assert.equal(await js('dockerPane.querySelector(".docker-detail-head strong").textContent'), 'alpine:3.20');
        await js(`dockerPane.querySelector('.docker-pull input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(() => js('dockerPane.querySelector(".docker-pull").hidden'));
        assert.equal(docker.stats().jobs, 0);

        // Build Image: Browse grants the folder, progress streams, a failure shows the end of the log, success lists the image.
        await js(`[...dockerPane.querySelectorAll('.pane-tools button')].find(node => node.getAttribute('aria-label') === 'Build Image…').click()`);
        await until(() => js('!dockerPane.querySelector(".docker-build").hidden'));
        await js(`Array.from(dockerPane.querySelectorAll('.docker-build button')).find(node => node.textContent === 'Browse…').click()`);
        const realBuild = await fs.realpath(buildDir);
        await until(() => js(`dockerPane.querySelector('.docker-build input[name="docker-build-dir"]').value === ${JSON.stringify(realBuild)}`));
        await js(`dockerPane.querySelector('.docker-build input[name="docker-build-tag"]').value = 'shop-web:dev';
          dockerPane.querySelector('.docker-build [data-icon="options"]').click();
          dockerPane.querySelector('.docker-build textarea').value = 'NODE_ENV=production';
          dockerPane.querySelector('.docker-build').requestSubmit()`);
        await until(() => reader.builds.length === 1);
        assert.deepEqual(reader.builds[0].args, ['build', '--progress=plain', '-t', 'shop-web:dev', '--build-arg', 'NODE_ENV=production', realBuild]);
        reader.builds[0].stderr.emit('data', '#4 [2/2] RUN make\n#4 0.412 make: *** No rule to make target.  Stop.\n#4 ERROR: process "/bin/sh -c make" did not complete successfully: exit code: 2\n');
        await until(() => js('dockerPane.querySelector(".docker-build-note").textContent.includes("ERROR")'));
        reader.builds[0].emit('exit', 1);
        await until(() => js('dockerPane.querySelector(".docker-build-note").textContent.startsWith("The build failed: #4 ERROR")'));
        assert.equal((await run())[0], 'fail');
        assert.match(await js('dockerPane.querySelector(".docker-build-log").textContent'), /No rule to make target/);
        assert.equal(await js('dockerPane.querySelector(".docker-build-log").hidden'), false);
        await shot('docker-build-failed');
        await js(`dockerPane.querySelector('.docker-build').requestSubmit()`);
        await until(() => reader.builds.length === 2);
        reader.builds[1].stderr.emit('data', '#7 exporting to image\n#7 naming to docker.io/library/shop-web:dev done\n');
        images.push({ id: 'sha256:' + hex('shop-webdev'), repository: 'shop-web', tag: 'dev', size: '232MB', created: 'Less than a second ago' });
        reader.builds[1].emit('exit', 0);
        await until(() => js('dockerPane.querySelector(".docker-detail-head strong").textContent === "shop-web:dev"'));
        assert.match(await js('dockerPane.querySelector(".widget-status").textContent'), /Built shop-web:dev\./);
        assert.deepEqual(await js('[workspaceWidgets.get(dockerPane).serialize().config.buildDir, workspaceWidgets.get(dockerPane).serialize().config.buildTag]'), [realBuild, 'shop-web:dev']);
        assert.equal(await js('JSON.stringify(workspaceWidgets.get(dockerPane).serialize()).includes("NODE_ENV")'), false);
        await shot('docker-build');
        // A pull that ends while a build runs leaves the block lit; the cancelled build then puts it out.
        await js(`dockerPane.querySelector('.docker-build').requestSubmit()`);
        await until(() => reader.builds.length === 3);
        await js(`dockerPane.dispatchEvent(new CustomEvent('docker-command', { detail: 'pull' }));
          dockerPane.querySelector('.docker-pull input').value = 'busybox:1'; dockerPane.querySelector('.docker-pull').requestSubmit()`);
        await until(() => reader.pulls.length === 3);
        reader.pulls[2].emit('exit', 0);
        await until(() => js('dockerPane.querySelector(".docker-pull-note").textContent === "Pulled busybox:1."'));
        assert.deepEqual(await run(), ['running', 'running']);
        await js(`dockerPane.querySelector('.docker-pull input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        // Cancel stops the CLI.
        await js(`Array.from(dockerPane.querySelectorAll('.docker-build button')).find(node => node.textContent === 'Cancel').click()`);
        await until(() => js('dockerPane.querySelector(".docker-build-note").textContent === "Cancelled."'));
        assert.equal(reader.builds[2].killed, true);
        assert.deepEqual(await run(), [undefined, undefined]);
        assert.equal(docker.stats().jobs, 0);
        await js(`dockerPane.querySelector('.docker-build input[name="docker-build-tag"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(() => js('dockerPane.querySelector(".docker-build").hidden'));

        // Volumes view (Alt+3): users from docker ps mounts, sizes on request, create, removal asks first.
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Digit3', altKey: true }))`);
        await until(async () => (await rows()).length === 4);
        assert.match((await rows()).at(-1), /scratch.*Unused/);
        await click('shop_pgdata');
        assert.match(await js('dockerPane.querySelector(".docker-facts").textContent'), /Used bydb.*Composeshop/s);
        assert.ok(!ran.some(line => line.startsWith('system df')));
        await js(`Array.from(dockerPane.querySelectorAll('.docker-facts button')).find(node => node.textContent === 'Measure').click()`);
        await until(() => js('dockerPane.querySelector(".docker-facts").textContent.includes("182.5MB")'));
        await shot('docker-volumes');
        await js(`[...dockerPane.querySelectorAll('.pane-tools button')].find(node => node.getAttribute('aria-label') === 'New Volume…').click()`);
        await until(() => js('!dockerPane.querySelector(".docker-create").hidden && document.activeElement === dockerPane.querySelector(".docker-create input")'));
        assert.equal(await js('dockerPane.querySelector(".docker-create select").hidden'), true);
        await js(`dockerPane.querySelector('.docker-create input').value = 'cache'; dockerPane.querySelector('.docker-create').requestSubmit()`);
        await until(async () => (await rows()).length === 5);
        assert.ok(ran.includes('volume create cache'));
        assert.equal(await js('dockerPane.querySelector(".docker-create").hidden'), true);
        assert.equal(await js('dockerPane.querySelector(".docker-detail-head strong").textContent'), 'cache');
        await action('Remove…');
        await until(() => prompts.at(-1) === 'Remove the volume cache?');
        await wait(200);
        assert.equal(volumes.length, 5);
        // Prune from the settings panel asks, then reports the reclaimed space.
        answer = 1;
        await js(`dockerPane.querySelector('.pane-tools [data-icon="settings"]').click();
          Array.from(dockerPane.querySelectorAll('.widget-panel button')).find(node => node.textContent === 'Prune Volumes…').click()`);
        await until(() => prompts.at(-1) === 'Remove every unused volume on this PC?');
        await until(async () => (await rows()).length === 3);
        assert.match(await js('dockerPane.querySelector(".widget-status").textContent'), /Total reclaimed space: 12\.5MB/);
        answer = 0;

        // Networks view (Alt+4): subnets and attached containers; Docker's own networks cannot be removed.
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '4', code: 'Digit4', altKey: true }))`);
        await until(async () => (await rows()).length === 5);
        assert.match((await rows())[0], /lab.*10\.42\.0\.0\/24/);
        await click('shop_default');
        assert.match(await js('dockerPane.querySelector(".docker-facts").textContent'), /Gateway172\.18\.0\.1.*web \(172\.18\.0\.2\/16\)/s);
        await shot('docker-networks');
        await click('host');
        assert.match(await js('dockerPane.querySelector(".docker-actions").textContent'), /cannot be removed/);
        const before = prompts.length;
        await js(`dockerPane.querySelector('.docker-table').focus(); dockerPane.querySelector('.docker-table').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))`);
        await wait(200);
        assert.equal(prompts.length, before);
        await js(`[...dockerPane.querySelectorAll('.pane-tools button')].find(node => node.getAttribute('aria-label') === 'New Network…').click()`);
        await until(() => js('!dockerPane.querySelector(".docker-create select").hidden'));
        await js(`dockerPane.querySelector('.docker-create input').value = 'backend'; dockerPane.querySelector('.docker-create input[name="docker-subnet"]').value = 'not-a-subnet';
          dockerPane.querySelector('.docker-create').requestSubmit()`);
        await until(() => js('dockerPane.querySelector(".docker-create .docker-pull-note").textContent.includes("Enter a subnet")'));
        await js(`dockerPane.querySelector('.docker-create input[name="docker-subnet"]').value = '10.50.0.0/24'; dockerPane.querySelector('.docker-create').requestSubmit()`);
        await until(async () => (await rows()).length === 6);
        assert.ok(ran.includes('network create --driver bridge --subnet 10.50.0.0/24 backend'));
        answer = 1;
        await action('Remove…');
        await until(async () => (await rows()).length === 5);
        assert.equal(prompts.at(-1), 'Remove the network backend?');
        answer = 0;
        for (const name of ['light', 'midnight', 'dark']) {
          await theme(name);
          await shot('docker-networks-' + name);
        }
        win.setSize(700, 560);
        await shot('docker-networks-compact');
        win.setSize(1280, 800);
        await js(`dockerPane.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true }))`);
        await until(async () => (await rows()).length === 6);
        await until(() => docker.stats().usageLeases === 1 && docker.stats().usageReaders === 1);

        // Settings persist through serialize; stopped containers can be hidden.
        await js(`dockerPane.querySelector('.pane-tools [data-icon="settings"]').click();
          dockerPane.querySelector('.widget-panel input[role="switch"]').click();`);
        await until(async () => (await rows()).length === 5);
        assert.deepEqual(await js(`[...dockerPane.querySelectorAll('.widget-panel button')].filter(node => node.textContent.startsWith('Prune')).map(node => node.className)`), ['danger', 'danger', 'danger']);
        await shot('docker-settings');
        assert.deepEqual(await js('workspaceWidgets.get(dockerPane).serialize().config'),
          { view: 'containers', showStopped: false, groupCompose: true, stats: true, shell: 'sh', tail: 300, buildDir: realBuild, buildTag: 'shop-web:dev' });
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

        // Ctrl+click on a printed path opens it in the same container, after a look inside it.
        // Clicks the start of the last place that shows `needle`; a longer path goes on in the next row.
        const printed = async (text, needle = text.slice(0, 8)) => {
          await until(() => js(`!document.getAnimations().some(animation => animation.id === 'morph')`));
          const point = await js(`(async () => {
            const term = terminals.get(shellPane.dataset.id).term;
            await new Promise(done => term.write('\\r\\n' + ${JSON.stringify(text)} + '\\r\\n', done));
            term.scrollToBottom();
            await new Promise(done => setTimeout(done, 200));
            const buffer = term.buffer.active;
            for (let y = buffer.length - 1; y >= 0; y--) {
              const x = buffer.getLine(y).translateToString(true).indexOf(${JSON.stringify(needle)});
              if (x < 0) continue;
              const screen = shellPane.querySelector('.xterm-screen').getBoundingClientRect();
              return { x: Math.round(screen.left + (x + 2.5) * screen.width / term.cols), y: Math.round(screen.top + (y - buffer.viewportY + 0.5) * screen.height / term.rows) };
            }
          })()`);
          assert.ok(point, 'printed: ' + needle);
          const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
          win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x - 3, y: point.y });
          await wait(100);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y, modifiers });
          await wait(300);
          win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers });
          win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers });
        };
        // This engine has no such container, so the shell ends; until then the console can redraw over a written line.
        await until(() => js('!["running", "Starting"].includes(terminals.get(shellPane.dataset.id).state)'));
        const pathMenu = () => js('Array.from(document.querySelectorAll("#widget-menu:popover-open button"), node => node.textContent)');
        const choose = text => js(`Array.from(document.querySelectorAll("#widget-menu button")).find(node => node.textContent === ${JSON.stringify(text)}).click()`);
        await printed('/srv/app/server.js:3:1');
        await until(async () => (await pathMenu()).length > 0);
        assert.deepEqual(await pathMenu(), ['Open in File Viewer', 'Copy Path']);
        await shot('container-path-menu');
        await choose('Open in File Viewer');
        await until(() => js('(window.pathViewer = active.page.querySelector(".pane.viewer-block")) && fileEditorFor(pathViewer)?.value().includes("listen(8080)")'));
        assert.deepEqual(await js('JSON.parse(JSON.stringify(workspaceWidgets.get(pathViewer).record.context))'), { kind: 'container', reference: 'web' });
        await js('closePane(active, pathViewer); focusPane(active, shellPane); 0');
        await printed('/srv/app/logs/');
        await until(async () => (await pathMenu()).includes('Open in JovTerm'));
        await choose('Open in JovTerm');
        await until(() => js('(window.pathFiles = active.page.querySelector(".pane.explorer-block")) && pathFiles.querySelectorAll(".file-row").length > 1'));
        assert.equal(await js('workspaceWidgets.get(pathFiles).record.config.container.id'), 'web');
        await js('closePane(active, pathFiles); focusPane(active, shellPane); 0');
        // A path that is not there, and a relative one, say why nothing opens.
        await printed('/srv/app/gone.js:1');
        await until(() => js('$("status").textContent.includes("/srv/app/gone.js")'));
        await printed('src/app.js:12:3');
        await until(() => js('$("status").textContent.includes("Only absolute paths open from a container shell")'));
        assert.deepEqual(await pathMenu(), []);

        // New Command… opens the saved-command dialog with this container; saving keeps it, and the block runs docker exec.
        await js('focusPane(active, dockerPane)');
        await click('web');
        await js(`Array.from(dockerPane.querySelectorAll('.docker-shell button')).find(node => node.textContent === 'New Command…').click()`);
        await until(() => js('$("saved-command-dialog").open'));
        assert.deepEqual(await js('[$("saved-command-container").value, $("saved-command-container-shell").value, $("saved-command-host").value, $("saved-command-shell-row").hidden, $("saved-command-delete").disabled]'),
          ['web', 'bash', '', true, true]);
        await js(`$("saved-command-text").value = 'npm run migrate'; $("saved-command-form").requestSubmit()`);
        await until(() => js('savedCommands.some(entry => entry.container?.id === "web")'));
        await shot('docker-new-command');
        assert.deepEqual(await js('JSON.parse(JSON.stringify(savedCommands.find(entry => entry.container).container))'), { id: 'web', name: 'web', shell: 'bash' });
        assert.deepEqual(await js('JSON.parse(JSON.stringify(commandContext(commandConfig(savedCommands.find(entry => entry.container)))))'), { kind: 'container', reference: 'web' });
        await js('$("saved-command-dialog").close()');
        await shot('docker-shell');
        await js('closePane(active, shellPane)');

        // Browse Files: the container's working folder beside the block, view only.
        const reads = () => ran.filter(line => line.startsWith('exec ')).length;
        await js('focusPane(active, dockerPane)');
        await click('web');
        await js(`Array.from(dockerPane.querySelectorAll('.docker-shell button')).find(node => node.textContent === 'Browse Files').click()`);
        await until(() => js('(window.filesPane = active.page.querySelector(".pane.explorer-block"))?.querySelectorAll(".file-row").length > 5'));
        const names = () => js('Array.from(filesPane.querySelectorAll(".file-label"), node => node.textContent)');
        const pathOf = () => js('filesPane.querySelector(".explorer-path").textContent');
        const row = name => `Array.from(filesPane.querySelectorAll('.file-row')).find(node => node.querySelector('.file-label').textContent === ${JSON.stringify(name)})`;
        const openRow = name => js(row(name) + '.dispatchEvent(new MouseEvent("dblclick"))');
        assert.equal(await pathOf(), '/srv/app');
        assert.ok((await names()).includes('server.js'));
        assert.deepEqual(await js('JSON.parse(JSON.stringify(workspaceWidgets.get(filesPane).record.context))'), { kind: 'container', reference: 'web' });
        assert.deepEqual(await js('JSON.parse(JSON.stringify(workspaceWidgets.get(filesPane).serialize().config.container))'), { id: 'web', name: 'web' });
        assert.equal(await js('filesPane.querySelector(".explorer-connection").textContent'), 'web');
        assert.equal(await js(`${row('server.js')}.draggable`), true);
        await js(`${row('server.js')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 700, clientY: 300 }))`);
        assert.deepEqual(await js('Array.from(document.querySelectorAll("#widget-menu button"), node => node.textContent)'), ['Open in File Viewer', 'Open in New Block', 'Copy Path', 'New File', 'New Folder', 'Rename', 'Copy', 'Delete…']);
        await js('$("widget-menu").hidePopover()');
        // A link opens as what it points to; a folder that is not there leaves the list.
        await openRow('current');
        await until(async () => await pathOf() === '/srv/app/current');
        await js(`filesPane.querySelector('[data-icon="back"]').click()`);
        await until(async () => await pathOf() === '/srv/app');
        await js(`filesPane.querySelector('.explorer-path').click(); filesPane.querySelector('[name="folder-path"]').value = '/nope'; filesPane.querySelector('[name="folder-path"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
        await until(() => js('/No folder named \\/nope/.test(filesPane.textContent)'));
        assert.equal(await pathOf(), '/srv/app');
        // A file opens in a Viewer of the same container.
        await openRow('server.js');
        await until(() => js('(window.viewPane = active.page.querySelector(".pane.viewer-block")) && fileEditorFor(viewPane)?.value().includes("listen(8080)")'));
        assert.equal(await js('viewPane.querySelector(".pane-title").title'), 'web:/srv/app/server.js');
        assert.deepEqual(await js(`Array.from(viewPane.querySelectorAll('.pane-tools button:not([hidden])'), node => node.getAttribute('aria-label')).filter(label => /Save|Open file|Annotate|Quick/.test(label)).length`), 1);
        assert.doesNotMatch(await js('viewPane.textContent'), /Read only/);
        // Saving says whether the change outlives the container, and never overwrites a file that changed in it.
        const saveText = async text => {
          await js(`(() => { const editor = fileEditorFor(viewPane).editor; editor.executeEdits('test', [{ range: editor.getModel().getFullModelRange(), text: ${JSON.stringify(text)} }]); })()`);
          await js(`Array.from(viewPane.querySelectorAll('.pane-tools button')).find(node => /^Save/.test(node.getAttribute('aria-label'))).click()`);
        };
        await saveText('listen(8080) // edited\n');
        await until(() => js('/The change is lost when web is created again/.test(viewPane.textContent)'));
        assert.equal(String(tree.srv.app['server.js']), 'listen(8080) // edited\n');
        assert.equal(ran.at(-1).startsWith('exec -i web sh -c ') || ran.some(line => line.startsWith('exec -i web sh -c ')), true);
        await shot('container-file-saved');
        tree.srv.app['server.js'] = 'changed inside, listen(8080)\n';
        await saveText('listen(8080) // mine\n');
        await until(() => js('/changed in the container/.test(viewPane.textContent)'));
        assert.equal(String(tree.srv.app['server.js']), 'changed inside, listen(8080)\n');
        assert.equal(await js('fileEditorFor(viewPane).value()'), 'listen(8080) // mine\n');
        await shot('container-file-changed');
        answer = 1;
        await js('closePane(active, viewPane); 0');
        await until(() => js('!active.page.querySelector(".pane.viewer-block")'));
        await openRow('server.js');
        await until(() => js('(window.viewPane = active.page.querySelector(".pane.viewer-block")) && fileEditorFor(viewPane)?.value().includes("changed inside")'));
        await openRow('package.json');
        await until(() => js('fileEditorFor(viewPane).value().includes("shop")'));
        assert.equal(await js('active.page.querySelectorAll(".pane.viewer-block").length'), 1);
        for (const name of ['light', 'midnight', 'dark']) { await theme(name); await shot('container-files-' + name); }
        // Nothing is read while the tab is hidden, and showing it again reads afresh.
        const readsShown = reads();
        await js('window.filesTab = active; addTab(); 0');
        await wait(400);
        assert.equal(reads(), readsShown);
        await js('activate(filesTab)');
        await until(() => reads() > readsShown);
        await until(() => js('filesPane.querySelectorAll(".file-row").length > 5'));
        await js('closeTab(tabs.find(tab => tab !== filesTab)); 0');
        // New File, Rename and Delete…, which asks natively and names the container.
        const chooseAction = async (name, text) => {
          await js(`${row(name)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 700, clientY: 300 }))`);
          await js(`Array.from(document.querySelectorAll("#widget-menu button")).find(node => node.textContent.startsWith(${JSON.stringify(text)})).click()`);
        };
        const typeName = async name => {
          await until(() => js('Boolean(document.querySelector("dialog[open] input"))'));
          await js(`(() => { const dialog = document.querySelector('dialog[open]'); dialog.querySelector('input').value = ${JSON.stringify(name)}; dialog.querySelector('form').requestSubmit(); })()`);
          await until(() => js('!document.querySelector("dialog[open]")'));
        };
        await chooseAction('server.js', 'New File');
        await typeName('notes.txt');
        await until(async () => (await names()).includes('notes.txt'));
        await chooseAction('notes.txt', 'Rename');
        await typeName('package.json');
        await until(() => js('/already exists/.test(filesPane.textContent)'));
        await chooseAction('notes.txt', 'Rename');
        await typeName('todo.txt');
        await until(async () => (await names()).includes('todo.txt'));
        answer = 0;
        const deletes = prompts.length;
        await chooseAction('todo.txt', 'Delete…');
        await until(() => prompts.length > deletes);
        assert.equal(prompts.at(-1), 'Permanently delete “/srv/app/todo.txt” in web?');
        assert.ok('todo.txt' in tree.srv.app);
        answer = 1;
        await chooseAction('todo.txt', 'Delete…');
        await until(async () => !(await names()).includes('todo.txt'));
        assert.equal('todo.txt' in tree.srv.app, false);
        // Copies to a granted folder on this PC: from the menu, with Copy and Paste, by dragging, with Cancel.
        const here = await fs.mkdtemp(path.join(await fs.realpath(buildDir), 'from-container-'));
        const local = name => fs.readFile(path.join(here, name), 'utf8').catch(() => undefined);
        const fileRow = (pane, name) => `Array.from(${pane}.querySelectorAll('.file-row')).find(node => node.querySelector('.file-label')?.textContent === '${name}')`;
        const rowMenu = async (pane, name) => {
          await js(`${fileRow(pane, name)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 700, clientY: 300 }))`);
          return js('Array.from(document.querySelectorAll("#widget-menu:popover-open button"), node => node.firstElementChild.nextElementSibling?.textContent || node.textContent)');
        };
        const pick = text => js(`(() => { const rows = Array.from(document.querySelectorAll("#widget-menu button")); (rows.find(node => node.textContent === ${JSON.stringify(text)}) || rows.find(node => node.textContent.startsWith(${JSON.stringify(text)}))).click(); })()`);
        await js(`window.herePane = addWidget(active, explorerRecord({ directory: ${JSON.stringify(here)} }), 'horizontal'); 0`);
        await until(() => js('Boolean(explorerPanes.get(herePane)?.open)'));
        const offered = await rowMenu('filesPane', 'server.js');
        assert.ok(offered.some(text => text.startsWith('Download to This PC')) && offered.includes('Copy'), offered.join(' | '));
        assert.equal(offered.some(text => /Cut|Paste|Show in|Open With|Terminal|Git/.test(text)), false, offered.join(' | '));
        await shot('container-copy-menu');
        await pick('Download to This PC');
        await until(async () => (await local('server.js'))?.includes('listen(8080)'));
        await until(() => js(`Boolean(${fileRow('herePane', 'server.js')})`));
        // The same file again asks first; Cancel in the question skips it.
        const askedBefore = prompts.length;
        await fs.writeFile(path.join(here, 'server.js'), 'mine');
        answer = 0;
        await rowMenu('filesPane', 'server.js');
        await pick('Download to This PC');
        await until(() => prompts.length > askedBefore);
        assert.equal(prompts.at(-1), 'Replace server.js?');
        await until(() => js('!herePane.querySelector(".widget-status-action")'));
        assert.equal(await local('server.js'), 'mine');
        // Copy a folder here, Paste Here there; the links inside are left out and counted.
        await rowMenu('filesPane', 'public');
        await pick('Copy');
        await js(`herePane.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 500 }))`);
        await pick('Paste Here');
        await until(async () => (await fs.readdir(path.join(here, 'public')).catch(() => [])).length > 0);
        await until(() => js(`Boolean(${fileRow('herePane', 'public')})`));
        // Nothing is dropped into a container.
        const drop = (from, name, to) => js(`(() => { const data = new DataTransfer(); const send = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
          const row = ${fileRow(from, name)}; send(row, 'dragstart'); const taken = !send(${to}.querySelector('.file-scroll'), 'dragover'); if (taken) send(${to}.querySelector('.file-scroll'), 'drop'); send(row, 'dragend'); return taken; })()`);
        assert.equal(await drop('herePane', 'server.js', 'filesPane'), false);
        assert.equal(await drop('filesPane', 'package.json', 'herePane'), true);
        await until(async () => (await local('package.json'))?.includes('shop'));
        // Cancel stops the CLI and leaves nothing behind.
        await until(() => js('!herePane.querySelector(".widget-status-action")'));
        reader.hold = true;
        await drop('filesPane', 'README.md', 'herePane');
        await until(() => js('herePane.querySelector(".widget-status-action")?.textContent === "Cancel"'));
        await until(async () => await local('README.md') !== undefined);
        await shot('container-copy-running');
        await js('herePane.querySelector(".widget-status-action").click()');
        await until(() => js('/The copy was cancelled/.test(herePane.textContent)'));
        await until(async () => await local('README.md') === undefined);
        assert.equal(reader.copies.at(-1).killed, true);
        reader.hold = false;
        await js('closePane(active, herePane); focusPane(active, filesPane); 0');
        // Stopped, without a shell, gone: each says so in place of the list.
        const state = () => js('filesPane.querySelector(".widget-state:not([hidden])")?.textContent || ""');
        containers.find(item => item.name === 'web').state = 'exited';
        await js(`filesPane.querySelector('[data-icon="refresh"]').click()`);
        await until(() => js('/is not running/.test(filesPane.textContent)'));
        await js(`filesPane.querySelector('.explorer-path').click(); filesPane.querySelector('[name="folder-path"]').value = '/etc'; filesPane.querySelector('[name="folder-path"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
        await until(async () => /Container is not running.*Retry/.test(await state()));
        await shot('container-files-stopped');
        containers.find(item => item.name === 'web').state = 'running';
        await js(`Array.from(filesPane.querySelectorAll('.widget-state button')).find(node => node.textContent === 'Retry').click()`);
        await until(async () => await pathOf() === '/srv/app');
        const redis = containers.find(item => item.name === 'redis');
        const redisState = redis.state;
        redis.state = 'running';
        for (const [name, title] of [['redis', /No shell in this container/], ['nobody', /Container not found/]]) {
          await js(`replaceWidget(active, filesPane, explorerRecord({ container: { id: '${name}' } })); window.filesPane = active.page.querySelector('.pane.explorer-block'); 0`);
          await until(async () => title.test(await state()));
        }
        redis.state = redisState;
        await js('closePane(active, viewPane); closePane(active, filesPane); 0');
        await until(() => js('active.page.querySelectorAll(".pane").length === 2'));

        // Docker contexts: the connection menu lists them; a context block reads through `--context` and its own readers.
        await js(`dockerPane.querySelector('.pane-tools [data-icon="laptop"]').click()`);
        await until(() => js('Array.from(document.querySelectorAll("#widget-menu button")).some(node => node.textContent.includes("lab-tls"))'));
        assert.match(await js('$("widget-menu").textContent'), /lab-tls.*tcp:\/\/10\.0\.0\.5:2376/s);
        assert.doesNotMatch(await js('$("widget-menu").textContent'), /default/);
        await shot('docker-context-menu');
        // New Docker Context…: the note follows the address, the certificates come from the native picker, a mistake is
        // told at its field, and the block moves to the new context.
        const sheet = 'document.querySelector("dialog[open]")';
        const fill = (name, value) => js(`(() => { const field = ${sheet}.querySelector('[name="docker-context-${name}"]'); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input')); })()`);
        const note = () => js(`${sheet}.querySelector('[id$="-note"]').textContent`);
        await js(`Array.from(document.querySelectorAll("#widget-menu button")).find(node => node.textContent === "New Docker Context…").click()`);
        await until(() => js(`${sheet}?.querySelector('h2').textContent === 'New Docker context'`));
        assert.deepEqual(await js(`[document.activeElement.name, ${sheet}.querySelectorAll('.field-row').length, Array.from(${sheet}.querySelectorAll('.field-row')).filter(node => node.offsetParent).length]`), ['docker-context-name', 3, 0]);
        await js(`${sheet}.querySelector('form').requestSubmit()`);
        assert.equal(await js(`${sheet}.querySelector('output').textContent`), 'Enter a name.');
        await fill('name', 'lab-new');
        await fill('address', 'ssh://me:secret@build-box');
        assert.match(await note(), /SSH keys and agent/);
        await js(`${sheet}.querySelector('form').requestSubmit()`);
        await until(() => js(`/password out/.test(${sheet}.querySelector('output').textContent)`));
        assert.deepEqual(await js(`[document.activeElement.name, document.activeElement.getAttribute('aria-invalid')]`), ['docker-context-address', 'true']);
        await shot('docker-context-new-error');
        await fill('address', 'tcp://build-box:2376');
        assert.match(await note(), /not encrypted/);
        await js(`Array.from(${sheet}.querySelectorAll('.field-row button')).find(node => node.textContent === 'Browse…').click()`);
        await until(async () => /uses TLS/.test(await note()));
        for (const name of ['light', 'midnight', 'dark']) {
          await theme(name);
          await shot('docker-context-new-' + name);
        }
        await js(`${sheet}.querySelector('form').requestSubmit()`);
        await until(() => js('active.page.querySelector(".pane.docker-block .connection-chip")?.textContent === "lab-new"'));
        assert.equal(ran.find(line => line.startsWith('context create')), 'context create --docker host=tcp://build-box:2376,ca=' + path.join(buildDir, 'ca.pem') + ' lab-new');
        assert.equal(await js('JSON.stringify(localStorage).includes("ca.pem")'), false);
        await js(`active.page.querySelector('.pane.docker-block .connection-chip').click()`);
        await until(() => js('$("widget-menu").textContent.includes("lab-new")'));
        await js(`Array.from(document.querySelectorAll("#widget-menu button")).find(node => node.textContent.includes("lab-tls")).click()`);
        await until(() => js('active.page.querySelector(".pane.docker-block .connection-chip")?.textContent === "lab-tls"'));
        await js('window.contextPane = active.page.querySelector(".pane.docker-block"); 0');
        await until(() => js('contextPane.querySelectorAll(".docker-row:not([hidden])").length > 0'));
        assert.ok(ran.includes('--context lab-tls ps -a --no-trunc --format {{json .}}'));
        await until(() => reader.children.some(child => child.args[0] === '--context' && child.args[2] === 'events' && !child.killed));
        assert.equal(await js('contextPane.querySelector(".pane-title > span").textContent'), 'Docker · lab-tls');
        assert.deepEqual(await js('workspaceWidgets.get(contextPane).serialize().config.context'), 'lab-tls');
        await js(`Array.from(contextPane.querySelectorAll('.docker-row:not([hidden])')).find(row => row.textContent.includes('web')).click()`);
        // New Command… on a context: Run on lists the CLI's contexts, and the saved command names its own.
        await js(`Array.from(contextPane.querySelectorAll('.docker-shell button')).find(node => node.textContent === 'New Command…').click()`);
        await until(() => js('$("saved-command-dialog").open && $("saved-command-host").querySelectorAll("optgroup option").length === 2'));
        assert.deepEqual(await js('[$("saved-command-host").value, $("saved-command-container").value, $("saved-command-shell-row").hidden, ...Array.from($("saved-command-host").querySelectorAll("optgroup option"), node => node.textContent)]'),
          ['context:lab-tls', 'web', true, 'lab-tls', 'lab-new']);
        // A window behind another one gets no focus events.
        await js('$("saved-command-container").focus(); if (!document.hasFocus()) $("saved-command-container").dispatchEvent(new Event("focus")); void 0');
        await until(() => js('$("saved-command-containers").children.length > 0'));
        await js(`$("saved-command-text").value = 'npm run seed'; $("saved-command-container").value = ''; $("saved-command-form").requestSubmit()`);
        assert.match(await js('$("saved-command-container").validationMessage'), /Enter the container/);
        await shot('docker-context-command-error');
        await js(`$("saved-command-container").value = 'web'; $("saved-command-container").dispatchEvent(new Event('input')); $("saved-command-form").requestSubmit()`);
        await until(() => js('savedCommands.some(entry => entry.container?.context === "lab-tls")'));
        assert.equal(await js('commandContext(commandConfig(savedCommands.find(entry => entry.container?.context))).reference'), 'lab-tls/web');
        await shot('docker-context-command');
        await js('$("saved-command-dialog").close()');
        await js(`Array.from(contextPane.querySelectorAll('.docker-shell button')).find(node => node.textContent === 'Open Shell').click()`);
        await until(() => js('workspaceWidgets.get(active.current)?.record.context?.kind === "container"'));
        assert.equal(await js('workspaceWidgets.get(active.current).serialize().config.container.context'), 'lab-tls');
        assert.equal(await js('workspaceWidgets.get(active.current).record.context.reference'), 'lab-tls/' + hex('web'));
        await js('closePane(active, active.current)');
        await shot('docker-context');
        // A context that no longer exists says so and offers This PC.
        await js('window.gonePane = openDockerWidget(active, null, null, "gone"); 0');
        await until(() => js('gonePane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Docker context gone not found")'));
        await shot('docker-context-missing');
        await js(`Array.from(gonePane.querySelectorAll('.widget-state button')).find(node => node.textContent === 'Use This PC').click()`);
        await until(() => js('!gonePane.isConnected'));
        await js('closePane(active, active.current)');
        // Back to This PC for the rest.
        await js(`focusPane(active, contextPane); contextPane.querySelector('.connection-chip').click()`);
        await until(() => js('Array.from(document.querySelectorAll("#widget-menu button")).some(node => node.textContent.includes("This PC"))'));
        await js(`Array.from(document.querySelectorAll("#widget-menu button")).find(node => node.textContent.includes("This PC")).click()`);
        await until(() => js('!contextPane.isConnected && active.page.querySelector(".pane.docker-block") && !active.page.querySelector(".pane.docker-block .connection-chip")'));
        await js('window.dockerPane = active.page.querySelector(".pane.docker-block"); 0');
        await until(async () => (await rows()).length > 0);
        await until(() => !reader.children.some(child => child.args[0] === '--context' && !child.killed));

        // Themes, wide and compact.
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, dockerPane)');
        await click('db');
        reader.stats.at(-1).stdout.emit('data', [usageRow('web', '1.50%', '24.1MiB'), usageRow('db', '12.25%', '310MiB'), usageRow('worker', '0.00%', '41MiB')].join('\n') + '\n');
        await until(() => js('!dockerPane.querySelector(".docker-usage").hidden'));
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
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess && docker.stats().usageReaders === 0);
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
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess && docker.stats().usageLeases === 0 && docker.stats().usageReaders === 0);
        for (let round = 0; round < 6; round++) {
          await js(`window.roundPane = openDockerWidget(active); 0`);
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".docker-row:not([hidden])").length > 0'));
          await js('closePane(active, roundPane)');
        }
        await until(() => docker.stats().leases === 0 && !docker.stats().eventsProcess && docker.stats().usageLeases === 0 && docker.stats().usageReaders === 0);

        // A missing CLI shows its own state and starts no reader.
        mode = 'nodocker';
        await js(`window.missingPane = openDockerWidget(active); 0`);
        await until(() => js('missingPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Docker CLI not found")'));
        await shot('docker-missing');
        assert.equal(docker.stats().eventsProcess, false);
        await js('closePane(active, missingPane)');
        await until(() => docker.stats().leases === 0);
        console.log('PASS docker listing, compose groups and project actions, usage, pull, build, volumes, contexts, networks, prune, actions, confirmations, logs, shell, states, themes, leases');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.dockerPane ? [dockerPane.querySelector(".widget-state")?.textContent, dockerPane.querySelector(".widget-status")?.textContent, dockerPane.querySelectorAll(".docker-row:not([hidden])").length] : "none"').catch(String));
        console.error('docker calls:', ran.slice(-8));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
