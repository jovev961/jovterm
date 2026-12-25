// Drives the Docker block, System Monitor and Process Manager on an SSH host against a scripted host that
// runs inside this process: ssh-exec's `launch` returns fake children that answer the probes, quoted
// `docker` commands, `docker events` and the /proc reader. It checks the connection menu, remote listings
// and actions with native confirmation, a container shell's ssh command, one events reader and one metrics
// reader shared by blocks on the same host, ending a process, missing tools, lease release, and captures in
// three themes into screenshots/ssh-remote.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const sshModule = require('../src/main/ssh-exec');
const { metricsProbe, readerCommand } = require('../src/main/remote-metrics');
const { probeMarker, dockerProbe } = sshModule;
const { containerArchive, containerReply, sampleTree } = require('./container-tree.cjs');
const tree = sampleTree();

// The scripted host.
const host = {
  docker: true,
  proc: true,
  containers: [
    { id: 'a1b2c3d4e5f6', name: 'api', image: 'shop-api:2.4', state: 'running', status: 'Up 2 days', ports: '0.0.0.0:3000->3000/tcp', compose: 'shop' },
    { id: 'b2c3d4e5f6a1', name: 'postgres', image: 'postgres:16', state: 'running', status: 'Up 2 days (healthy)', ports: '5432/tcp', compose: 'shop' },
    { id: 'c3d4e5f6a1b2', name: 'migrate', image: 'shop-api:2.4', state: 'exited', status: 'Exited (0) 2 days ago', ports: '', compose: 'shop' },
    { id: 'd4e5f6a1b2c3', name: 'grafana', image: 'grafana/grafana:11', state: 'running', status: 'Up 5 hours', ports: '0.0.0.0:3001->3000/tcp', compose: null },
  ],
  images: [['shop-api', '2.4', '312MB'], ['postgres', '16', '438MB'], ['grafana/grafana', '11', '471MB']],
  processes: [
    [1, 'systemd', 0, 0, 1], [812, 'sshd', 1, 0, 900], [1490, 'dockerd', 1, 0, 1200], [2210, 'containerd-shim', 1490, 0, 1900],
    [3011, 'node', 2210, 1000, 4100], [3020, 'postgres', 2210, 999, 4150], [4100, 'bash', 812, 1000, 52000], [4188, 'npm run dev', 4100, 1000, 52100],
    [4201, 'node (watch)', 4188, 1000, 52200],
  ],
  tick: 0,
  events: new Set(),
  stats: new Set(),
};
const launched = [];
const ran = [];
let sshExec;
let docker;
let monitoring;

function changed() {
  for (const child of host.events) child.stdout.emit('data', Buffer.from('container\n'));
}

// Words of a command ssh-exec built: every word single-quoted, `'\''` for a quote inside.
function words(text) {
  const result = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === ' ') { index++; continue; }
    let word = '';
    while (index < text.length && text[index] !== ' ') {
      if (text.startsWith("'\\''", index)) { word += "'"; index += 4; continue; }
      if (text[index] !== "'") throw new Error('fake host: unquoted word in ' + text);
      const end = text.indexOf("'", index + 1);
      word += text.slice(index + 1, end);
      index = end + 1;
    }
    result.push(word);
  }
  return result;
}

function dockerReply(args) {
  const [verb] = args;
  const row = host.containers.find(item => item.id === args.at(-1));
  if (verb === 'ps') {
    return host.containers.map(item => JSON.stringify({ ID: item.id, Names: item.name, Image: item.image, State: item.state, Status: item.status, Ports: item.ports,
      RunningFor: '2 days ago', Command: '"node server.js"', Labels: item.compose ? 'com.docker.compose.project=' + item.compose : '' })).join('\n') + '\n';
  }
  if (verb === 'images') return host.images.map(([repository, tag, size]) => JSON.stringify({ ID: 'sha256:' + repository.length + tag, Repository: repository, Tag: tag, Size: size, CreatedSince: '3 weeks ago' })).join('\n');
  if (verb === 'logs') return Array.from({ length: 12 }, (_, i) => '2026-12-11T08:0' + (i % 10) + ':00.000000000Z GET /api/orders 200 ' + (20 + i) + 'ms').join('\n');
  if (verb === 'stop' && row) { [row.state, row.status] = ['exited', 'Exited (0) 1 second ago']; changed(); return row.id; }
  if (verb === 'start' && row) { [row.state, row.status] = ['running', 'Up 1 second']; changed(); return row.id; }
  if (verb === 'rm' && row) { host.containers.splice(host.containers.indexOf(row), 1); changed(); return row.id; }
  if (verb === 'compose' && args[1] === '-p') {
    for (const item of host.containers.filter(value => value.compose === args[2])) [item.state, item.status] = args.at(-1) === 'stop' ? ['exited', 'Exited (0) 1 second ago'] : ['running', 'Up 1 second'];
    changed();
    return '';
  }
  throw new Error('fake host: unexpected docker ' + args.join(' '));
}

function procReply(op, args) {
  const t = ++host.tick;
  if (op === 'cpu') return ['cpu  0 0 0 0', ...Array.from({ length: 4 }, (_, core) => 'cpu' + core + ' ' + [t * (20 + core * 9), 0, t * 7, t * (73 - core * 9), 0, 0, 0, 0].join(' '))].join('\n') + '\n';
  if (op === 'mem') return 'MemTotal: 16318264 kB\nMemFree: 2110000 kB\nMemAvailable: 9120000 kB\nSwapTotal: 4194300 kB\nSwapFree: 3900000 kB\n';
  if (op === 'disk') {
    return '   8 0 sda 100 0 ' + t * 2400 + ' 0 50 0 ' + t * 9100 + ' 0 0 0 0\n   8 1 sda1 100 0 1 0 50 0 1 0 0 0 0\n' +
      'jovterm-split\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 102687672 61203304 36225628 63% /\n/dev/sdb1 491134192 210000000 256134192 46% /srv/data\n';
  }
  if (op === 'net') return '  eth0: ' + t * 180000 + ' 1 0 0 0 0 0 0 ' + t * 42000 + ' 1 0 0 0 0 0 0\n    lo: 9 1 0 0 0 0 0 0 9 1 0 0 0 0 0 0\n';
  if (op === 'hw') return 'cpu MHz\t\t: 3192.004\njovterm-split\n48000\n53000\n';
  if (op === 'procs') {
    const stat = ([pid, name, ppid, , start], index) => [pid, '(' + name + ')', 'S', ppid, ...Array(9).fill(0), t * (index + 1) * 3, t, ...Array(6).fill(0), start, 0, 4000 + index * 2100, ...Array(20).fill(0)].join(' ');
    return 'btime 1796800000\n4\njovterm-split\n' + host.processes.map(stat).join('\n') + '\njovterm-split\n' +
      host.processes.map(([pid, , , uid]) => '/proc/' + pid + '/status:Uid:\t' + uid + '\t' + uid + '\t' + uid + '\t' + uid).join('\n') + '\n';
  }
  if (op === 'end') {
    const index = host.processes.findIndex(([pid, , , , start]) => String(pid) === args[0] && String(start) === args[1]);
    if (index < 0) return 'stale\n';
    host.processes.splice(index, 1);
    return 'ok\n';
  }
  return '';
}

// One ssh process on the scripted host.
function launch(args) {
  launched.push(args);
  const command = args.at(-1);
  const child = new EventEmitter();
  child.stdout = Object.assign(new EventEmitter(), { pause() {}, resume() {} });
  child.stderr = new EventEmitter();
  let input = '';
  let sent = Buffer.alloc(0);
  let closed = false;
  const close = code => { if (closed) return; closed = true; host.events.delete(child); host.stats.delete(child); setImmediate(() => child.emit('close', code)); };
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
    end(data) { if (data) sent = Buffer.from(data); },
  });
  setImmediate(() => {
    if (command === dockerProbe.command) {
      out(probeMarker + '\n/home/deploy\n1000\n' + (host.docker ? 'docker' : 'none') + '\n');
      return setTimeout(() => close(0), 5);
    }
    if (command === metricsProbe.command) {
      out(probeMarker + '\n/home/deploy\n1000\n' + (host.proc ? 'proc 100 4096' : 'none') + '\n');
      return setTimeout(() => close(0), 5);
    }
    if (command === readerCommand) return out('jovterm-ready\n');
    let list = [];
    try { if (command.startsWith('exec ')) list = ['exec', ...words(command.slice(5))]; } catch {}
    if (list[0] !== 'exec' || list[1] !== 'env' || list[2] !== 'LC_ALL=C' || list[3] !== 'docker') {
      child.stderr.emit('data', Buffer.from('fake host: unexpected command ' + command));
      return close(127);
    }
    const dockerArgs = list.slice(4);
    ran.push(dockerArgs.join(' '));
    if (dockerArgs[0] === 'events') { host.events.add(child); return; }
    if (dockerArgs[0] === 'stats') {
      // Like the real CLI, a frame about every second.
      host.stats.add(child);
      const frame = () => out(host.containers.filter(item => item.state === 'running').map((item, index) => JSON.stringify({ ID: item.id, Name: item.name, CPUPerc: (index + 2.5) + '%', MemUsage: (64 + index * 32) + 'MiB / 15.5GiB', MemPerc: '0.4%', NetIO: '2MB / 1MB', BlockIO: '0B / 0B', PIDs: '7' })).join('\n') + '\n');
      frame();
      const timer = setInterval(frame, 500);
      child.once('close', () => clearInterval(timer));
      return;
    }
    const files = containerReply(tree, dockerArgs, sent) || containerArchive(tree, dockerArgs);
    if (files) { child.stdout.emit('data', files); setTimeout(() => close(0), 5); return; }
    try { out(dockerReply(dockerArgs)); setTimeout(() => close(0), 5); } catch (error) { child.stderr.emit('data', Buffer.from(error.message)); close(1); }
  });
  return child;
}

const execPath = require.resolve('../src/main/ssh-exec');
require.cache[execPath].exports = { ...sshModule, createSshExec: options => (sshExec = sshModule.createSshExec({ ...options, launch })) };
for (const [name, set] of [['../src/main/docker', value => { docker = value; }], ['../src/main/metrics', value => { monitoring = value; }]]) {
  const file = require.resolve(name);
  const register = require(file);
  require.cache[file].exports = Object.assign((...args) => { const value = register(...args); set(value); return value; }, register);
}

let profile;
(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-remote-'));
  app.setPath('userData', profile);
  const shots = path.join(__dirname, '..', 'screenshots', 'ssh-remote');
  await fs.mkdir(shots, { recursive: true });
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: 1 };
  };

  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source).catch(error => { throw new Error(error.message + ' | ' + String(source).slice(0, 300)); });
    async function until(expression, label = expression, timeout = 15000) {
      const end = performance.now() + timeout;
      do {
        if (typeof expression === 'function' ? await expression() : await js(expression)) return;
        await wait(40);
      } while (performance.now() < end);
      assert.fail('Timed out: ' + label);
    }
    const shot = async name => {
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const menuItems = () => js(`[...document.querySelectorAll('#widget-menu button')].map(node => node.textContent)`);
    const menuClick = label => js(`[...document.querySelectorAll('#widget-menu button')].find(node => node.textContent.startsWith(${JSON.stringify(label)})).click()`);
    const dockerRows = () => js('[...dockerPane.querySelectorAll(".docker-row:not([hidden])")].map(row => row.textContent)');
    const remote = { id: 'p1', name: 'build-box', host: 'build.example', user: 'deploy', port: 2222 };
    const key = 'deploy@build.example:2222';

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1360, 860);
        await until('activeSession()?.state === "running"');
        await js(`sshProfiles.push(${JSON.stringify(remote)}); 0`);

        // Docker: a local block switches to the profile through its connection tool; nothing runs on the host before.
        await js(`window.dockerPane = addWidget(active, dockerRecord({})); 0`);
        await js(`dockerPane.querySelector('.pane-tools [data-icon="laptop"]')?.click() ?? [...dockerPane.querySelectorAll('.pane-tools button')].find(node => node.getAttribute('aria-label') === 'Connection: This PC').click()`);
        await until(`document.querySelector('#widget-menu').matches(':popover-open')`, 'connection menu');
        assert.deepEqual((await menuItems()).slice(0, 2).map(label => label.split(/(?=deploy@)/)[0]), ['This PC', 'build-box']);
        await menuClick('build-box');
        await until(`(window.dockerPane = active.page.querySelector('.pane.docker-block')) && workspaceWidgets.get(dockerPane)?.record.context.kind === 'ssh'`, 'replaced Docker block');
        assert.equal(await js('workspaceWidgets.get(dockerPane).record.context.reference'), key);
        await until(async () => (await dockerRows()).length === 5, 'remote containers');
        assert.match(await js(`dockerPane.querySelector('.pane-title').textContent`), /Docker · build-box/);
        assert.equal(await js(`dockerPane.querySelector('.connection-chip').textContent`), 'build-box');
        assert.equal(await js('dockerPane.querySelector(".pane-meta").textContent'), '3 running · 4 total');
        const dockerProbeLaunch = launched.find(args => args.at(-1) === dockerProbe.command);
        assert.ok(dockerProbeLaunch.includes('ForwardAgent=no'));
        assert.deepEqual(dockerProbeLaunch.slice(-7, -1), ['-p', '2222', '-l', 'deploy', '--', 'build.example']);
        await until(() => host.events.size === 1, 'one remote events reader');

        // Actions run on the host; another process's change arrives through the events reader.
        await js(`[...dockerPane.querySelectorAll('.docker-row:not([hidden])')].find(row => row.textContent.includes('grafana')).click()`);
        await until(`dockerPane.querySelector('.docker-log-text').textContent.includes('GET /api/orders')`, 'remote logs');
        assert.ok(ran.some(line => line.startsWith('logs --tail 300 --timestamps d4e5f6a1b2c3')), ran.join('\n'));
        await shot('docker-graphite');
        await js(`[...dockerPane.querySelectorAll('.docker-actions button')].find(node => node.textContent === 'Stop').click()`);
        await until(`dockerPane.querySelector('.pane-meta').textContent === '2 running · 4 total'`, 'stopped on host');
        host.containers.find(item => item.name === 'migrate').state = 'running';
        changed();
        await until(`dockerPane.querySelector('.pane-meta').textContent === '3 running · 4 total'`, 'external change through events');
        await js(`[...dockerPane.querySelectorAll('.docker-row:not([hidden])')].find(row => row.textContent.includes('grafana')).click()`);
        await js(`[...dockerPane.querySelectorAll('.docker-actions button')].find(node => node.textContent === 'Remove…').click()`);
        await until(() => prompts.length === 1, 'remove confirmation');
        assert.equal(prompts[0], 'Remove the container grafana on build-box?');
        await until(`dockerPane.querySelector('.pane-meta').textContent === '3 running · 3 total'`, 'removed on host');

        // Usage arrives through one stats stream on the host; Compose actions run there too.
        await until(() => host.stats.size === 1 && docker.stats().usageReaders === 1, 'one remote stats reader');
        await until(`[...dockerPane.querySelectorAll('.docker-row:not([hidden])')].some(row => row.textContent.includes('api') && row.textContent.includes('2.5%') && row.textContent.includes('64MiB'))`, 'remote usage');
        await js(`dockerPane.querySelector('.docker-row[data-kind="group"]').click()`);
        await until(`dockerPane.querySelector('.docker-detail-head strong').textContent === 'shop'`, 'project details');
        await js(`[...dockerPane.querySelectorAll('.docker-actions button')].find(node => node.textContent === 'Stop').click()`);
        await until(`dockerPane.querySelector('.pane-meta').textContent === '0 running · 3 total'`, 'compose stop on host');
        assert.ok(ran.includes('compose -p shop stop'), ran.join('\n'));
        await js(`[...dockerPane.querySelectorAll('.docker-actions button')].find(node => node.textContent === 'Start').click()`);
        await until(`dockerPane.querySelector('.pane-meta').textContent === '3 running · 3 total'`, 'compose start on host');

        // Open Shell runs docker exec through ssh on the host, in a terminal beside the block.
        await js(`[...dockerPane.querySelectorAll('.docker-row:not([hidden])')].find(row => row.textContent.includes('api')).click()`);
        await js(`[...dockerPane.querySelectorAll('button')].find(node => node.textContent === 'Open Shell').click()`);
        await until(`[...active.page.querySelectorAll('.pane-title')].some(node => node.textContent.includes('api · build-box'))`, 'container shell pane');
        const shellRecord = await js(`(() => { const pane = [...active.page.querySelectorAll('.pane')].find(node => node.querySelector('.pane-title')?.textContent.includes('api · build-box')); return workspaceWidgets.get(pane).record; })()`);
        assert.deepEqual([shellRecord.context.kind, shellRecord.config.remote.host, shellRecord.config.container.id], ['container', 'build.example', 'a1b2c3d4e5f6']);
        await js(`(() => { const pane = [...active.page.querySelectorAll('.pane')].find(node => node.querySelector('.pane-title')?.textContent.includes('api · build-box')); closePane(active, pane); })()`);

        // System Monitor and Process Manager on the same host share one reader.
        await js(`window.monitorPane = addWidget(active, monitoringRecord('monitor', { remote: ${JSON.stringify(remote)}, groups: ['cpu', 'cores', 'hardware', 'memory', 'disk', 'network', 'gpu'] })); 0`);
        await js(`window.processPane = addWidget(active, monitoringRecord('processes', { remote: ${JSON.stringify(remote)} })); 0`);
        await until(`processPane.querySelectorAll('.process-row:not([hidden])').length === 9`, 'remote processes');
        await until(`[...monitorPane.querySelectorAll('.monitor-section')].every(section => !section.textContent.includes('Collecting'))`, 'remote metrics', 20000);
        const monitorText = await js(`[...monitorPane.querySelectorAll('.monitor-section')].map(section => section.textContent).join(' | ')`);
        assert.match(monitorText, /15\.6 GiB RAM/);
        assert.match(monitorText, /\/srv\/data/);
        assert.match(monitorText, /3,?192 MHz/);
        assert.match(monitorText, /53 °C/);
        assert.match(monitorText, /No GPU engine counters/);
        assert.deepEqual(monitoring.remoteStats(), { hosts: 1, blocks: 2, subscriptions: 2, readers: 1 });
        assert.equal(launched.filter(args => args.at(-1) === readerCommand).length, 1);
        assert.match(await js(`monitorPane.querySelector('.pane-title').textContent`), /System Monitor · build-box/);

        // Ending: only the user's own processes; the confirmation names the host.
        await js(`(() => { const box = processPane.querySelector('.pane-search input'); box.value = '4201'; box.dispatchEvent(new Event('input')); })()`);
        await until(`processPane.querySelectorAll('.process-row:not([hidden])').length === 1`, 'search by pid');
        await js(`processPane.querySelector('.process-row:not([hidden])').click()`);
        assert.match(await js(`processPane.querySelector('.process-details').textContent`), /User 1000.*Started/);
        await js(`[...processPane.querySelectorAll('button')].find(node => node.textContent === 'End Process…').click()`);
        await until(() => prompts.length === 2, 'end confirmation');
        assert.equal(prompts[1], 'End node (watch) on build-box (PID 4201)?');
        await until(() => !host.processes.some(([pid]) => pid === 4201), 'ended on host');
        await js(`(() => { const box = processPane.querySelector('.pane-search input'); box.value = 'dockerd'; box.dispatchEvent(new Event('input')); })()`);
        await until(`processPane.querySelectorAll('.process-row:not([hidden])').length === 1`, 'root process');
        await js(`processPane.querySelector('.process-row:not([hidden])').click()`);
        assert.equal(await js(`[...processPane.querySelectorAll('button')].find(node => node.textContent === 'End Process…').disabled`), true);
        await js(`(() => { const box = processPane.querySelector('.pane-search input'); box.value = ''; box.dispatchEvent(new Event('input')); })()`);

        for (const name of ['graphite', 'porcelain', 'midnight']) {
          await theme(name === 'graphite' ? 'dark' : name === 'porcelain' ? 'light' : 'midnight');
          await wait(400);
          await shot('remote-blocks-' + name);
        }
        await theme('dark');

        // Files in a container on the host: the Docker lease's connection, each word quoted for the host's shell.
        await js(`addWidget(active, explorerRecord({ showHidden: true, remote: ${JSON.stringify(remote)}, container: { id: 'web' } })); window.filesPane = active.page.querySelector('.pane.explorer-block'); 0`);
        // Without Connect nothing is read.
        await until(`filesPane.querySelector('.widget-state:not([hidden])')?.textContent.includes('Shows the files of web')`, 'waits for Connect');
        assert.equal(ran.some(line => line.startsWith('exec ')), false);
        await js(`[...filesPane.querySelectorAll('.widget-state button')].find(node => node.textContent === 'Connect').click()`);
        await until(`filesPane.querySelectorAll('.file-row').length > 5`, 'files in a remote container');
        assert.equal(await js('workspaceWidgets.get(filesPane).record.context.reference'), 'build.example/web');
        await js(`[...filesPane.querySelectorAll('.file-row')].find(node => node.textContent.includes('server.js')).dispatchEvent(new MouseEvent('dblclick'))`);
        await until(`(window.viewPane = active.page.querySelector('.pane.viewer-block')) && fileEditorFor(viewPane)?.value().includes('listen(8080)')`, 'a file in a remote container');
        await shot('remote-container-files');
        await js(`(() => { const editor = fileEditorFor(viewPane).editor; editor.executeEdits('test', [{ range: editor.getModel().getFullModelRange(), text: 'listen(8080) // über ssh\\n' }]); [...viewPane.querySelectorAll('.pane-tools button')].find(node => /^Save/.test(node.getAttribute('aria-label'))).click(); })()`);
        await until(`/The change is lost when web is created again/.test(viewPane.textContent)`, 'a save in a remote container');
        assert.equal(String(tree.srv.app['server.js']), 'listen(8080) // über ssh\n');
        await js('closePane(active, viewPane); closePane(active, filesPane); 0');
        // A path printed by a shell in that container: the look inside it releases its connection again.
        const connections = sshExec.stats().leases;
        await js(`openTerminalPath(active, { remote: ${JSON.stringify(remote)}, container: { id: 'web', name: 'web', shell: 'sh' }, signal: new AbortController().signal }, '', { path: '/srv/app/server.js', line: 3 }, 0); 0`);
        await until(`Array.from(document.querySelectorAll('#widget-menu:popover-open button'), node => node.textContent).join() === 'Open in File Viewer,Copy Path'`, 'path menu for a remote container');
        await until(() => sshExec.stats().leases === connections, 'the look released its connection');
        await js(`document.querySelector('#widget-menu button').click()`);
        await until(`(window.viewPane = active.page.querySelector('.pane.viewer-block')) && fileEditorFor(viewPane)?.value().includes('listen(8080)')`, 'a path in a remote container');
        await js('closePane(active, viewPane); 0');

        // Layout keeps the host on each block, never the lease.
        const layout = await js('JSON.stringify(captureLayout(active.page.firstElementChild))');
        assert.ok(layout.includes('"host":"build.example"'), layout);
        assert.equal(/lease|askedSecret/.test(layout), false);

        // Closing the blocks releases the leases, the readers and the host.
        for (const name of ['monitorPane', 'processPane', 'dockerPane']) { await js('closePane(active, ' + name + '); 0'); await wait(150); }
        await until(() => monitoring.remoteStats().hosts === 0 && docker.stats().engines <= 1 && host.events.size === 0 && host.stats.size === 0, 'released readers');
        await until(() => sshExec.stats().hosts === 0, 'released host');

        // A host without the Docker CLI, and one without /proc, say so in the block.
        host.docker = false;
        host.proc = false;
        await js(`window.dockerPane = addWidget(active, dockerRecord({ remote: ${JSON.stringify(remote)} })); 0`);
        await until(`dockerPane.querySelector('.widget-state:not([hidden])')?.textContent.includes('Docker CLI not found on build-box')`, 'no docker on host');
        await js(`window.monitorPane = addWidget(active, monitoringRecord('monitor', { remote: ${JSON.stringify(remote)} })); 0`);
        await until(`monitorPane.querySelector('.widget-status')?.textContent.includes('Linux host')`, 'no /proc on host');
        await shot('remote-missing-tools');
        for (const name of ['monitorPane', 'dockerPane']) { await js('closePane(active, ' + name + '); 0'); await wait(150); }
        await until(() => sshExec.stats().hosts === 0, 'released after failures');

        console.log('PASS docker and monitoring over ssh: connection menu, remote listing, actions, events, confirmation, container shell, shared metrics reader, process end, missing tools, leases, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('ssh:', sshExec?.stats(), 'docker:', docker?.stats(), 'metrics:', monitoring?.remoteStats?.());
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });

app.on('quit', () => {
  if (!profile) return;
  try { require('node:fs').rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
});
