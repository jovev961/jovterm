// Verifies remote files over SFTP against a scripted `ssh` (scripts/fake-sftp-server.cjs) that asks its questions
// through the real SSH_ASKPASS helper: the connection picker, host-key and password prompts, Cancel, listing,
// viewing, editing with a stale check, create and delete with native confirmation, copying to and from this
// PC, refused server-to-server paste, connection failures, leases, layout capture without contents, and captures in all three themes into
// screenshots/sftp.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const fakeSsh = path.join(__dirname, 'fake-sftp-server.cjs');
let mode = { hostKey: true, password: 'opensesame' };
let root;
let otherRoot;
let localDir;
const launched = [];
const otherLaunched = [];

const modulePath = require.resolve('../src/main/sftp');
const register = require(modulePath);
let sftp;
require.cache[modulePath].exports = Object.assign(options => {
  sftp = register({
    ...options,
    launch: (args, env) => {
      // other.example is a second server with its own files, counted apart from the main host.
      const other = args.includes('other.example');
      (other ? otherLaunched : launched).push(args);
      return spawn(process.execPath, [fakeSsh, ...args], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...env, ELECTRON_RUN_AS_NODE: '1', JOVTERM_FAKE_SFTP_ROOT: other ? otherRoot : root,
          ...(mode.hostKey ? { JOVTERM_FAKE_SSH_HOSTKEY: '1' } : {}),
          ...(mode.password ? { JOVTERM_FAKE_SSH_PASSWORD: mode.password } : {}),
          ...(mode.refuse ? { JOVTERM_FAKE_SSH_REFUSE: '1' } : {}),
        },
      });
    },
  });
  return sftp;
}, register);

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-'));
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-root-')));
  otherRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-other-')));
  const home = path.join(root, 'home', 'user');
  await fs.mkdir(path.join(home, 'projects', 'api'), { recursive: true });
  await fs.mkdir(path.join(home, '.config'), { recursive: true });
  await fs.writeFile(path.join(home, 'notes.md'), '# Server notes\n\n- rotate logs\n- renew certificate\n');
  await fs.writeFile(path.join(home, 'deploy.sh'), '#!/bin/sh\nset -e\necho deploying\n');
  await fs.writeFile(path.join(home, 'projects', 'api', 'server.js'), 'console.log("api");\n');
  for (let index = 0; index < 40; index++) await fs.writeFile(path.join(home, 'projects', 'log-' + String(index).padStart(2, '0') + '.txt'), 'line ' + index + '\n');
  app.setPath('userData', userData);
  const shots = path.join(__dirname, '..', 'screenshots', 'sftp');
  await fs.mkdir(shots, { recursive: true });
  let answer = 1;
  const confirms = [];
  dialog.showMessageBox = async (_, options) => {
    confirms.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: answer };
  };

  app.on('browser-window-created', (_, win) => {
    const js = source => win.webContents.executeJavaScript(source);
    async function until(condition, timeout = 20000) {
      const end = performance.now() + timeout;
      do {
        if (await condition()) return;
        await wait(50);
      } while (performance.now() < end);
      throw new Error('Timed out: ' + condition);
    }
    const shot = async name => {
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const rows = () => js('Array.from(window.ex.querySelectorAll(".file-row .file-label")).map(node => node.textContent)');
    const gateText = pane => js(`${pane}.querySelector('.widget-state:not([hidden])')?.textContent || ''`);
    const prompt = () => js(`(() => { const box = document.querySelector('dialog.ssh-prompt[open]'); return box ? box.querySelector('.ssh-prompt-text').textContent : ''; })()`);
    const answerPrompt = value => js(`(() => {
      const box = document.querySelector('dialog.ssh-prompt[open]');
      const field = box.querySelector('input');
      if (${JSON.stringify(value)} !== null && field) field.value = ${JSON.stringify(value)};
      box.querySelector(${JSON.stringify(value)} === null ? 'footer button:not(.primary)' : 'button.primary').click();
    })()`);
    const menuClick = label => js(`(rows => rows.find(node => node.textContent === ${JSON.stringify(label)}) || rows.find(node => node.textContent.startsWith(${JSON.stringify(label)})))(Array.from(document.querySelectorAll('#widget-menu button'))).click()`);
    const pickConnection = async label => {
      await js(`window.ex.querySelector('.explorer-connection').click()`);
      await until(() => js(`document.querySelector('#widget-menu').matches(':popover-open')`));
      await menuClick(label);
      await until(() => js(`(window.ex = active.page.querySelector('.pane.explorer-block')) && window.ex.isConnected`));
    };

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        await js(`sshProfiles.push({ id: crypto.randomUUID(), name: 'build-box', host: 'build.example', user: 'deploy', port: 2222 }); 0`);
        // Nothing connects before the picker is used.
        await js(`window.ex = addWidget(active, explorerRecord({ showHidden: false })); 0`);
        assert.equal(launched.length, 0);
        await js(`window.ex.querySelector('.explorer-connection').click()`);
        await until(() => js(`document.querySelector('#widget-menu').matches(':popover-open')`));
        await shot('connection-menu');
        await menuClick('build-box');
        await until(() => js(`(window.ex = active.page.querySelector('.pane.explorer-block')) && window.ex.isConnected`));

        // Host key, then password, both through SSH_ASKPASS.
        await until(async () => (await prompt()).includes('continue connecting'));
        assert.deepEqual(launched[0].slice(-7), ['-p', '2222', '-l', 'deploy', '--', 'build.example', 'sftp']);
        assert.match(await gateText('window.ex'), /Waiting for your answer/);
        await shot('prompt-host-key-dark');
        await answerPrompt('yes');
        await until(async () => (await prompt()).includes("password"));
        await shot('prompt-password');
        await answerPrompt('opensesame');
        await until(async () => (await rows()).includes('notes.md'));
        assert.deepEqual(await rows(), ['..', 'deploy.sh', 'notes.md', 'projects']);
        assert.equal(await js(`window.ex.querySelector('.explorer-path').textContent`), '/home/user');
        assert.equal(await js(`window.ex.querySelector('.pane-title').textContent.trim()`), 'build-box');
        assert.deepEqual(sftp.stats(), { connections: 1, leases: 1, prompts: 0 });
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          await shot('explorer-' + name);
        }
        await theme('dark');

        // Local-only actions are absent; Delete replaces Recycle.
        await js(`window.ex.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))`);
        const menu = await js(`Array.from(document.querySelectorAll('#widget-menu button')).map(node => node.textContent)`);
        assert.ok(!menu.some(label => /Show in File Explorer|Open in Terminal|Open With/.test(label)), menu.join());
        await menuClick('New Folder');
        await until(() => js(`Boolean(document.querySelector('dialog.sheet[open] input'))`));
        await js(`(() => { const box = document.querySelector('dialog.sheet[open]'); box.querySelector('input').value = 'releases'; box.querySelector('button[type=submit]').click(); })()`);
        await until(async () => (await rows()).includes('releases'));
        assert.ok((await fs.stat(path.join(home, 'releases'))).isDirectory());

        // Delete asks natively and removes the folder.
        await js(`(() => { const row = Array.from(window.ex.querySelectorAll('.file-row')).find(node => node.textContent.includes('releases')); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 })); })()`);
        await menuClick('Delete');
        await until(async () => !(await rows()).includes('releases'));
        assert.match(confirms.at(-1), /Permanently delete releases/);

        // Copy from this PC: Paste Here in the server block uploads from a granted local folder.
        localDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-sftp-local-')));
        await fs.writeFile(path.join(localDir, 'local.txt'), 'from this pc\n');
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [localDir] });
        await js(`window.jov.fsChooseFolder(null)`);
        await js(`fileTransfer = { items: [{ path: ${JSON.stringify(path.join(localDir, 'local.txt'))}, name: 'local.txt' }], links: 0, move: false, context: 'local' }; 0`);
        await js(`window.ex.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))`);
        await menuClick('Paste Here');
        await until(async () => (await rows()).includes('local.txt'));
        assert.equal(await fs.readFile(path.join(home, 'local.txt'), 'utf8'), 'from this pc\n');

        // Copy on the server, Paste Here in a local Explorer downloads through a borrowed lease.
        await js(`(() => { const row = Array.from(window.ex.querySelectorAll('.file-row')).find(node => node.textContent.includes('deploy.sh')); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 })); })()`);
        await menuClick('Copy');
        await js(`window.lx = addWidget(active, explorerRecord({ directory: ${JSON.stringify(localDir)} })); 0`);
        await until(() => js(`Array.from(window.lx.querySelectorAll('.file-row .file-label')).some(node => node.textContent === 'local.txt')`));
        await js(`window.lx.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 300 }))`);
        await menuClick('Paste Here');
        await until(() => fs.stat(path.join(localDir, 'deploy.sh')).then(file => file.size > 0, () => false));
        assert.equal(await fs.readFile(path.join(localDir, 'deploy.sh'), 'utf8'), '#!/bin/sh\nset -e\necho deploying\n');
        await until(() => js(`Array.from(window.lx.querySelectorAll('.file-row .file-label')).some(node => node.textContent === 'deploy.sh')`));
        await shot('copy-to-pc');
        assert.equal(launched.length, 1, 'the download reuses the open connection');
        await until(() => sftp.stats().leases === 1);

        await js(`fileTransfer = undefined; closePane(active, window.lx); 0`);

        // Between two servers: Copy on build-box, Paste Here in an Explorer on other.example streams the
        // item through this PC; Cut moves it after a native confirmation and deletes the source.
        const otherHome = path.join(otherRoot, 'home', 'user');
        const saved = mode;
        mode = {};
        await js(`window.ox = addWidget(active, explorerRecord({ remote: { name: 'other', host: 'other.example', user: 'x', port: null } }), undefined, undefined, { connect: true }); 0`);
        const otherRows = () => js('Array.from(window.ox.querySelectorAll(".file-row .file-label")).map(node => node.textContent)');
        await until(async () => (await otherRows()).includes('..'));
        const rowMenu = (pane, name) => js(`(() => { const row = Array.from(${pane}.querySelectorAll('.file-row')).find(node => node.querySelector('.file-label')?.textContent === ${JSON.stringify(name)}); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 })); })()`);
        await rowMenu('window.ex', 'projects');
        await menuClick('Copy');
        await js(`window.ox.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 300 }))`);
        await menuClick('Paste Here');
        await until(async () => (await otherRows()).includes('projects'));
        assert.equal(await fs.readFile(path.join(otherHome, 'projects', 'api', 'server.js'), 'utf8'), 'console.log("api");\n');
        assert.equal((await fs.readdir(path.join(otherHome, 'projects'))).length, 41);
        await shot('copy-between-servers');
        await rowMenu('window.ex', 'local.txt');
        await menuClick('Cut');
        await js(`window.ox.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 300 }))`);
        await menuClick('Paste Here');
        await until(async () => (await otherRows()).includes('local.txt'));
        assert.match(confirms.at(-1), /Move local\.txt to the other server/);
        assert.equal(await fs.readFile(path.join(otherHome, 'local.txt'), 'utf8'), 'from this pc\n');
        await until(async () => !(await rows()).includes('local.txt'));
        await assert.rejects(fs.access(path.join(home, 'local.txt')));
        // Pasting the same item again reports the conflict instead of overwriting.
        await rowMenu('window.ex', 'projects');
        await menuClick('Copy');
        await js(`window.ox.querySelector('.file-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 300 }))`);
        await menuClick('Paste Here');
        await until(() => js(`window.ox.querySelector('.widget-status').textContent.includes('already exists')`));
        assert.equal(launched.length, 1, 'the copies reuse the open build-box connection');
        assert.equal(otherLaunched.length, 1);
        await js(`fileTransfer = undefined; closePane(active, window.ox); 0`);
        await until(() => sftp.stats().leases === 1);
        mode = saved;

        // Transfer Files: this PC on the left, the server on the right, over the same connection.
        await fs.mkdir(path.join(localDir, 'inbox'));
        await fs.writeFile(path.join(localDir, 'one.txt'), 'one\n');
        await fs.writeFile(path.join(localDir, 'two.txt'), 'two\n');
        await js(`localStorage.setItem('transferFolder', ${JSON.stringify(localDir)}); window.home = active; $('command-query').value = 'Transfer files: build-box'; commandResults()[0][3](); $('command-query').value = ''; 0`);
        await js(`[window.left, window.right] = active.page.querySelectorAll('.pane.explorer-block'); 0`);
        const names = side => js(`Array.from(${side}.querySelectorAll('.file-row .file-label')).map(node => node.textContent)`);
        await until(async () => (await names('left')).includes('one.txt') && (await names('right')).includes('notes.md'));
        assert.ok(await js('active !== home && left.parentElement === right.parentElement && left.parentElement.matches(".split.horizontal")'));
        // The new block glides in, so its place is read once it has settled.
        await until(() => js('left.getBoundingClientRect().right <= right.getBoundingClientRect().left'), 5000);
        assert.equal(launched.length, 1, 'the view reuses the open connection');
        await js(`window.rowOf = (pane, name) => Array.from(pane.querySelectorAll('.file-row')).find(node => node.querySelector('.file-label').textContent === name);
          window.click = (pane, name, keys = {}) => rowOf(pane, name).dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys }));
          window.dragTo = (row, target, hold) => {
            const dataTransfer = new DataTransfer();
            const send = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
            send(row, 'dragstart');
            const taken = !send(target, 'dragover');
            window.endDrag = () => { send(target, 'drop'); send(row, 'dragend'); };
            if (!hold) endDrag();
            return taken;
          }; 0`);
        const addKey = process.platform === 'darwin' ? '{ metaKey: true }' : '{ ctrlKey: true }';
        const status = side => js(`${side}.querySelector('.widget-status').textContent`);

        // Two selected files dropped on the server's empty space land in its open folder.
        await js(`click(left, 'one.txt'); click(left, 'two.txt', ${addKey}); 0`);
        assert.equal(await js(`left.querySelectorAll('.file-row.selected').length`), 2);
        assert.equal(await js(`dragTo(rowOf(left, 'one.txt'), right.querySelector('.file-scroll'), true)`), true);
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          await shot('transfer-' + name);
        }
        await theme('dark');
        await js('endDrag()');
        await until(async () => (await status('right')) === 'Copied 2 items');
        assert.equal(await fs.readFile(path.join(home, 'two.txt'), 'utf8'), 'two\n');
        assert.equal(await js(`document.querySelectorAll('[data-file-drop]').length`), 0);

        // A drop on a folder row goes into that folder, here from the server to this PC.
        await js(`dragTo(rowOf(right, 'deploy.sh'), rowOf(left, 'inbox'))`);
        await until(() => fs.stat(path.join(localDir, 'inbox', 'deploy.sh')).then(() => true, () => false));
        // Dropping an item where it already is does nothing.
        assert.equal(await js(`dragTo(rowOf(left, 'one.txt'), left.querySelector('.file-scroll'))`), false);

        // F5 sends the selection across; a file already there asks, and Skip keeps it.
        await fs.writeFile(path.join(localDir, 'one.txt'), 'newer\n');
        const press = side => js(`${side}.querySelector('.file-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', code: 'F5', bubbles: true, cancelable: true })); 0`);
        await until(async () => (await names('left')).includes('one.txt'));
        await js(`click(left, 'one.txt')`);
        let asked = confirms.length;
        answer = 0;
        await press('left');
        await until(() => confirms.length > asked);
        assert.equal(confirms.at(-1), 'Replace one.txt?');
        await until(() => js(`!right.querySelector('.widget-status-action')`));
        assert.equal(await fs.readFile(path.join(home, 'one.txt'), 'utf8'), 'one\n');
        answer = 1;
        await press('left');
        await until(async () => (await fs.readFile(path.join(home, 'one.txt'), 'utf8')) === 'newer\n');
        await until(() => js(`!right.querySelector('.widget-status-action')`));

        // The menu names the destination, and one failed item does not stop the others.
        await js(`click(right, 'projects'); click(right, 'two.txt', ${addKey}); 0`);
        await fs.rm(path.join(localDir, 'two.txt'));
        await fs.mkdir(path.join(localDir, 'projects'));
        await js(`rowOf(right, 'two.txt').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 300 }))`);
        await until(() => js(`document.querySelector('#widget-menu').matches(':popover-open')`));
        await shot('transfer-menu');
        await menuClick('Download to This PC');
        await until(async () => /^Copied 1 of 2 · 1 failed: .*already exists/.test(await status('left')));
        assert.equal(await fs.readFile(path.join(localDir, 'two.txt'), 'utf8'), 'two\n');

        // A file from the system's file manager, outside every granted folder. A chosen file stands in for a real drop.
        await fs.writeFile(path.join(otherRoot, 'dropped.txt'), 'dropped\n');
        await js(`window.chooser = document.body.appendChild(Object.assign(document.createElement('input'), { type: 'file' })); chooser.id = 'chooser'; 0`);
        const cdp = win.webContents.debugger;
        cdp.attach();
        const { root: page } = await cdp.sendCommand('DOM.getDocument');
        const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: page.nodeId, selector: '#chooser' });
        await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [path.join(otherRoot, 'dropped.txt')] });
        cdp.detach();
        const dropFile = side => js(`(() => { const dataTransfer = new DataTransfer(); dataTransfer.items.add(chooser.files[0]);
          const send = type => !${side}.querySelector('.file-scroll').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
          return [send('dragover'), send('drop')]; })()`);
        assert.deepEqual(await dropFile('left'), [false, false], 'the This PC side takes no system files');
        assert.deepEqual(await dropFile('right'), [true, true]);
        await until(() => fs.readFile(path.join(home, 'dropped.txt'), 'utf8').then(text => text === 'dropped\n', () => false));
        await until(async () => (await names('right')).includes('dropped.txt'));

        // Cancel stops the running file and the rest of the batch.
        for (const name of ['big-1.bin', 'big-2.bin']) await fs.writeFile(path.join(localDir, name), Buffer.alloc(200 * 1024 * 1024));
        await until(async () => (await names('left')).includes('big-2.bin'));
        await js(`click(left, 'big-1.bin'); click(left, 'big-2.bin', { shiftKey: true }); 0`);
        await press('left');
        await until(() => js(`Boolean(right.querySelector('.widget-status-action'))`));
        assert.match(await status('right'), /^Copying big-1\.bin to build-box… 1 of 2/);
        await shot('transfer-progress');
        await js(`right.querySelector('.widget-status-action').click()`);
        await until(async () => (await status('right')) === 'Stopped. Copied 0 of 2');
        assert.ok(!(await fs.readdir(home)).some(name => name.startsWith('big-')));

        await js(`chooser.remove(); closeTab(active); activate(home); 0`);
        await until(() => sftp.stats().leases === 1);
        for (const name of ['one.txt', 'two.txt', 'dropped.txt']) await fs.rm(path.join(home, name));

        // A terminal names its host in a chip that opens the same connection menu, and switches by replacement.
        await js(`(() => { const config = terminalConfig({ profile: 'powershell', remote: sshProfiles[0] }); const record = widgetRecord('terminal', config, terminalContext(config)); deferredRemotes.add(record); window.tx = addWidget(active, record); })(); 0`);
        await until(() => js(`Boolean(window.tx.querySelector('.connection-chip')) && !window.tx.querySelector('.pane-restart').hidden`));
        assert.equal(await js(`window.tx.querySelector('.connection-chip').textContent`), 'build-box');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          await shot('terminal-chip-' + name);
        }
        await theme('dark');
        await js(`window.tx.querySelector('.connection-chip').click()`);
        await until(() => js(`document.querySelector('#widget-menu').matches(':popover-open')`));
        assert.equal(await js(`document.querySelector('#widget-menu [aria-current]').textContent`).then(text => text.startsWith('build-box')), true);
        await shot('terminal-connection-menu');
        await js(`window.before = new Set(Array.from(active.page.querySelectorAll('.pane'), pane => pane.dataset.id)); 0`);
        await menuClick('This PC');
        await until(() => js(`!window.tx.isConnected && Boolean(window.tx2 = Array.from(active.page.querySelectorAll('.pane')).find(pane => !window.before.has(pane.dataset.id))) && terminals.get(window.tx2.dataset.id)?.state === 'running'`));
        assert.equal(await js(`Boolean(window.tx2.querySelector('.pane-tools [aria-label="Connection: This PC"]'))`), true);
        await js(`closePane(active, window.tx2); 0`);

        // The Viewer opens on the same connection and saves with a revision check.
        await js(`(() => { const row = Array.from(window.ex.querySelectorAll('.file-row')).find(node => node.textContent.includes('notes.md')); row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); })()`);
        await until(() => js(`(window.viewer = active.page.querySelector('.pane:not(.explorer-block) .file-viewer')?.closest('.pane')) && fileEditorFor(viewer)?.mounted && fileEditorFor(viewer).value().includes('Server notes')`));
        assert.equal(launched.length, 1);
        assert.deepEqual({ ...sftp.stats(), connections: undefined }, { connections: undefined, leases: 2, prompts: 0 });
        await shot('viewer-dark');
        // A second server file opens as a tab of the same block, over the same lease.
        const openRow = name => js(`Array.from(window.ex.querySelectorAll('.file-row')).find(node => node.textContent.includes('${name}')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await openRow('deploy.sh');
        await until(() => js(`fileEditorFor(viewer).value().includes('echo deploying')`));
        assert.deepEqual(await js(`[active.page.querySelectorAll('.viewer-block').length, viewer.querySelectorAll('.file-tab').length]`), [1, 2]);
        assert.equal(sftp.stats().leases, 2);
        await openRow('notes.md');
        await until(() => js(`fileEditorFor(viewer).value().includes('Server notes')`));
        assert.equal(await js(`viewer.querySelectorAll('.file-tab').length`), 2, 'an open file is selected, not opened twice');
        await js(`fileEditorFor(viewer).replaceText('# Server notes\\n\\n- rotate logs\\n- renew certificate\\n- update kernel\\n')`);
        await js(`viewer.querySelector('[aria-label="Save"]').click()`);
        await until(async () => (await fs.readFile(path.join(home, 'notes.md'), 'utf8')).includes('update kernel'));
        await wait(1100);
        await fs.writeFile(path.join(home, 'notes.md'), 'changed by someone else\n');
        await js(`(host => host.replaceText(host.value() + 'mine\\n'))(fileEditorFor(viewer))`);
        await js(`viewer.querySelector('[aria-label="Save"]').click()`);
        await until(() => js(`viewer.querySelector('.widget-status').textContent.includes('changed on the server')`));
        assert.equal(await fs.readFile(path.join(home, 'notes.md'), 'utf8'), 'changed by someone else\n');
        await shot('viewer-stale');

        // Layouts keep the profile copy and paths, never contents.
        const layout = await js(`JSON.stringify(captureLayout(active.page.firstElementChild))`);
        assert.match(layout, /"remote":\{[^}]*"host":"build.example"/);
        assert.match(layout, /"path":"\/home\/user\/notes.md"/);
        assert.ok(!layout.includes('Server notes') && !layout.includes('opensesame'));

        // Closing both blocks releases the leases; a restored remote block waits for Connect.
        await js(`dirtyFilePanes.clear(); closePane(active, viewer); closePane(active, window.ex)`);
        await until(() => sftp.stats().leases === 0);
        await js(`window.ex = addWidget(active, explorerRecord({ remote: sshProfiles[0], directory: '/home/user/projects' })); 0`);
        await until(async () => /Connect/.test(await gateText('window.ex')));
        await shot('restored-connect');
        assert.equal(launched.length, 1);
        await js(`window.ex.querySelector('.widget-state button.primary').click()`);
        await until(() => js(`window.ex.querySelector('.widget-status').textContent.includes('41 items')`));
        assert.equal(launched.length, 1, 'the idle connection is reused');

        // A failed connection shows OpenSSH's words and Retry.
        await js(`closePane(active, window.ex)`);
        await until(() => sftp.stats().leases === 0);
        sftp.stopAll();
        mode = { refuse: true };
        await js(`window.ex = addWidget(active, explorerRecord({ remote: { name: 'offline', host: 'offline.example', user: '', port: null } }), undefined, undefined, { connect: true }); 0`);
        await until(async () => /Connection refused/.test(await gateText('window.ex')));
        assert.match(await gateText('window.ex'), /Retry/);
        await shot('failed');

        // Cancel at the host-key prompt and a wrong password both fail cleanly.
        await js(`closePane(active, window.ex)`);
        mode = { hostKey: true };
        await js(`window.ex = addWidget(active, explorerRecord({ remote: { name: 'cancel', host: 'cancel.example', user: '', port: null } }), undefined, undefined, { connect: true }); 0`);
        await until(async () => (await prompt()).includes('continue connecting'));
        await answerPrompt(null);
        await until(async () => /Host key verification failed/.test(await gateText('window.ex')));
        await js(`closePane(active, window.ex)`);
        mode = { password: 'right' };
        await js(`window.ex = addWidget(active, explorerRecord({ remote: { name: 'pw', host: 'pw.example', user: '', port: null } }), undefined, undefined, { connect: true }); 0`);
        await until(async () => (await prompt()).includes('password'));
        await answerPrompt('wrong');
        await until(async () => /Permission denied/.test(await gateText('window.ex')));
        await js(`closePane(active, window.ex)`);
        await until(() => sftp.stats().leases === 0 && sftp.stats().prompts === 0);
        console.log('PASS sftp picker, askpass prompts, listing, viewer, save and stale check, create, delete, copy to and from this PC, copy and move between two servers, the Transfer Files view, layout, leases, failures, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('explorer:', await js('window.ex ? [window.ex.querySelector(".widget-state:not([hidden])")?.textContent, window.ex.querySelector(".widget-status")?.textContent] : "none"').catch(String));
        console.error('sftp:', sftp?.stats(), 'launches:', launched.length);
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });

app.on('quit', () => {
  for (const folder of [root, otherRoot, localDir]) if (folder) {
    // The scripted servers may still hold a folder for a moment on Windows. A leftover temporary folder is no failure.
    try { require('node:fs').rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { console.warn('Temporary folder left behind: ' + error.message); }
  }
});
