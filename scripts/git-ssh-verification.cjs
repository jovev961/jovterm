// Drives the Git block over an SSH context against a scripted `ssh` (scripts/fake-ssh-git.cjs) that runs the
// local git on a temporary repository shown as /srv/repo: the connection choice, the remote folder form, status,
// diff, commit and push, the Log, local-only actions explained, no watcher, the password hint through the real
// SSH_ASKPASS helper, a failed host, layout capture and lease release. Captures go to screenshots/git-ssh.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const fakeSsh = path.join(__dirname, 'fake-ssh-git.cjs');
let base;
let profile;
let mode = {};
const launched = [];
let sshExec;
let gitService;

const execPath = require.resolve('../src/main/ssh-exec');
const sshModule = require(execPath);
require.cache[execPath].exports = {
  ...sshModule,
  createSshExec: options => (sshExec = sshModule.createSshExec({
    ...options,
    launch: (args, env) => {
      launched.push(args);
      return spawn(process.execPath, [fakeSsh, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ELECTRON_RUN_AS_NODE: '1', JOVTERM_FAKE_GIT_ROOT: base, ...mode } });
    },
  })),
};
const gitPath = require.resolve('../src/main/git');
const registerGit = require(gitPath);
require.cache[gitPath].exports = Object.assign((...args) => (gitService = registerGit(...args)), registerGit);

(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-ssh-')));
  const repo = path.join(base, 'repo');
  const bare = path.join(base, 'remote.git');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true, encoding: 'utf8' });
  await fs.mkdir(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Verifier');
  git('config', 'user.email', 'verifier@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', bare);
  const write = (name, text) => fs.writeFile(path.join(repo, ...name.split('/')), text);
  await write('src/server.js', 'const port = 8080;\nlisten(port);\n');
  await write('README.md', '# Service\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial');
  git('push', '-q', '-u', 'origin', 'main');
  await write('src/server.js', 'const port = 9090;\nlisten(port);\nlog("ready");\n');
  await write('notes.txt', 'scratch\n');

  // The profile lives outside `base`: Electron keeps files in it open until it exits, which would lock `base`.
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-ssh-profile-'));
  app.setPath('userData', profile);
  const shots = path.join(__dirname, '..', 'screenshots', 'git-ssh');
  await fs.mkdir(shots, { recursive: true });
  dialog.showMessageBox = async () => ({ response: 1 });

  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source).catch(error => { throw new Error(error.message + ' | ' + String(source).slice(0, 300)); });
    const shot = async name => {
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    async function until(expression, label = expression, timeout = 20000) {
      const end = performance.now() + timeout;
      do {
        if (await js(expression)) return;
        await wait(50);
      } while (performance.now() < end);
      assert.fail(label + ' | ' + await js('window.gitPane?.textContent?.slice(0, 600)'));
    }
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const rowLabels = () => js('[...gitPane.querySelectorAll(".git-row")].map(row => row.getAttribute("aria-label"))');
    const status = () => js('gitPane.querySelector(".widget-status")?.textContent || ""');
    const menuItems = () => js(`[...document.querySelectorAll('#widget-menu button')].map(node => node.textContent)`);
    const menuClick = label => js(`[...document.querySelectorAll('#widget-menu button')].find(node => node.textContent.startsWith(${JSON.stringify(label)})).click()`);
    const prompt = () => js(`document.querySelector('dialog.ssh-prompt[open] .ssh-prompt-text')?.textContent || ''`);
    const answerPrompt = value => js(`(() => { const box = document.querySelector('dialog.ssh-prompt[open]'); box.querySelector('input').value = ${JSON.stringify(value)}; box.querySelector('button.primary').click(); })()`);

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until('activeSession()?.state === "running"');
        await js(`sshProfiles.push({ id: crypto.randomUUID(), name: 'build-box', host: 'build.example', user: 'deploy', port: 2222 }); 0`);

        // A local Git block switches to the SSH profile through Connection…; nothing runs before that.
        await js('window.gitPane = addWidget(active, gitRecord({})); 0');
        assert.equal(launched.length, 0);
        await js(`gitPane.querySelector('.widget-panel') && 0`);
        await js(`[...gitPane.querySelectorAll('.widget-panel button')].find(node => node.textContent === 'Connection…').click()`);
        await until(`document.querySelector('#widget-menu').matches(':popover-open')`);
        assert.deepEqual((await menuItems()).slice(0, 2).map(label => label.split(/(?=deploy@)/)[0]), ['This PC', 'build-box']);
        await shot('connection-menu');
        await menuClick('build-box');
        await until(`(window.gitPane = active.page.querySelector('.pane.git-block')) && workspaceWidgets.get(gitPane)?.record.context.kind === 'ssh'`, 'replaced block');
        assert.equal(await js(`workspaceWidgets.get(gitPane).record.context.reference`), 'deploy@build.example:2222');
        await until(`gitPane.querySelector('.widget-state:not([hidden])')?.textContent.includes('No repository open on build-box')`, 'remote empty state');
        await shot('remote-empty');

        // Choose Folder… asks for a path on the host, starting at the probed home folder.
        await js(`[...gitPane.querySelectorAll('.widget-state button')].find(node => node.textContent === 'Choose Folder…').click()`);
        await until(`gitPane.querySelector('.git-branches-form input')?.value === '/srv/home'`, 'remote folder form');
        assert.ok(launched[0].includes('ForwardAgent=no'));
        assert.deepEqual(launched[0].slice(-7, -1), ['-p', '2222', '-l', 'deploy', '--', 'build.example']);
        await js(`(() => { const input = gitPane.querySelector('.git-branches-form input'); input.value = 'relative/path'; input.dispatchEvent(new Event('input')); })()`);
        assert.match(await js(`gitPane.querySelector('.git-branches-form .form-status').textContent`), /absolute path/);
        await js(`(() => { const input = gitPane.querySelector('.git-branches-form input'); input.value = '/srv/repo/src'; input.dispatchEvent(new Event('input')); gitPane.querySelector('.git-branches-form button[type=submit]').click(); })()`);
        await until('gitPane.querySelectorAll(".git-row").length >= 3', 'changes tree');
        const labels = await rowLabels();
        assert.ok(labels.includes('src/server.js, Modified') || labels.some(label => label.startsWith('server.js')), labels.join());
        assert.ok(labels.some(label => label.startsWith('notes.txt')), labels.join());
        assert.equal(await js('gitPane.querySelector(".git-repo").textContent'), 'repo');
        assert.match(await js('gitPane.querySelector(".git-branch").textContent'), /main/);
        assert.equal(await js(`workspaceWidgets.get(gitPane).record.config.directory`), '/srv/repo');
        assert.match(await js(`gitPane.querySelector('.pane-title').textContent`), /Git · build-box/);

        // The diff reads the working file through the host; "Your version" stays read-only.
        await js(`gitPane.querySelector('.git-row[aria-label*="server.js"]').click()`);
        await until('gitPane.querySelector(".git-diff-summary")?.textContent.includes("difference")', 'diff summary');
        assert.equal(await js(`Boolean(gitPane.querySelector('.git-diff-side.right textarea:not([hidden])'))`), false);
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          await shot('commit-' + name);
        }
        await theme('dark');

        // Local-only actions are left out of the tree menu, and Clone is not offered.
        await js(`gitPane.querySelector('.git-row[aria-label^="notes.txt"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))`);
        await until(`document.querySelector('#widget-menu').matches(':popover-open')`);
        const menu = await menuItems();
        assert.ok(!menu.some(label => /Delete…|gitignore|Merge…/.test(label)), menu.join());
        assert.ok(menu.some(label => label.startsWith('Open in File Viewer')), menu.join());
        await js(`document.querySelector('#widget-menu').hidePopover()`);
        const panelButtons = await js(`[...gitPane.querySelectorAll('.widget-panel button')].map(node => node.closest('.widget-panel').className + ':' + node.textContent)`);
        assert.ok(!panelButtons.some(label => label.endsWith(':Clone…')), panelButtons.join());
        await js(`gitPane.dispatchEvent(new CustomEvent('git-command', { detail: 'clone' }))`);
        await until(`gitPane.querySelector('.widget-status').textContent.includes('not available over SSH yet')`, 'clone refused');

        // Commit the tracked change and push it, both over the host.
        await js(`(() => { const box = gitPane.querySelector('.git-message'); box.value = 'Move the service to 9090'; box.dispatchEvent(new Event('input')); })()`);
        await js(`[...gitPane.querySelectorAll('button:not(.ui-segmented button)')].find(node => node.textContent === 'Commit').click()`);
        await until(`gitPane.querySelector('.widget-status').textContent.includes('Committed')`, 'commit result');
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Move the service to 9090');
        assert.equal(git('show', 'HEAD:src/server.js'), 'const port = 9090;\nlisten(port);\nlog("ready");\n');
        await js(`workspaceWidgets.get(gitPane).record.config.confirmPush = false; gitPane.querySelector('[aria-label="Push (Ctrl+Shift+K)"]').click()`);
        await until(`gitPane.querySelector('.widget-status').textContent.includes('Pushed')`, 'push result');
        assert.equal(execFileSync('git', ['-C', bare, 'log', '-1', '--format=%s', 'main'], { windowsHide: true, encoding: 'utf8' }).trim(), 'Move the service to 9090');

        // The Log lists both commits; interactive rebase is disabled with its reason.
        await js(`gitPane.querySelector('.git-views button:nth-child(2)').click()`);
        await until('gitPane.querySelectorAll(".git-log-row").length === 2', 'log rows');
        await shot('log-dark');
        await js(`gitPane.querySelector('.git-log-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 200 }))`);
        await until(`document.querySelector('#widget-menu').matches(':popover-open')`);
        assert.equal(await js(`[...document.querySelectorAll('#widget-menu button')].find(node => node.textContent.startsWith('Interactively')).disabled`), true);
        await js(`document.querySelector('#widget-menu').hidePopover()`);
        await js(`gitPane.querySelector('.git-views button:nth-child(1)').click()`);

        // A change made on the host shows when the window regains focus; nothing is watched.
        assert.deepEqual([gitService.stats().watchers, gitService.stats().leases], [0, 0]);
        await write('README.md', '# Service\n\nRuns on 9090.\n');
        await js(`window.dispatchEvent(new Event('focus'))`);
        await until(`[...gitPane.querySelectorAll('.git-row')].some(row => row.getAttribute('aria-label').startsWith('README.md'))`, 'refresh on focus');

        // Layouts keep the profile copy and the path, never the repository's contents.
        const layout = await js(`JSON.stringify(captureLayout(active.page.firstElementChild))`);
        assert.match(layout, /"remote":\{[^}]*"host":"build.example"/);
        assert.match(layout, /"directory":"\/srv\/repo"/);
        assert.ok(!layout.includes('9090'));
        for (let i = 0; i < 200 && sshExec.stats().running; i++) await wait(50);
        assert.deepEqual(sshExec.stats(), { hosts: 1, leases: 1, running: 0 });

        // Closing the block releases its lease on the host.
        await js(`dirtyFilePanes.clear(); closePane(active, gitPane)`);
        await until(`!document.querySelector('.pane.git-block')`);
        await wait(100);
        assert.deepEqual(sshExec.stats(), { hosts: 0, leases: 0, running: 0 });

        // A host without a key asks through SSH_ASKPASS for every command, and the block says so.
        mode = { JOVTERM_FAKE_SSH_PASSWORD: 'opensesame' };
        const answering = (async () => {
          for (let i = 0; i < 400 && mode.JOVTERM_FAKE_SSH_PASSWORD; i++) {
            if ((await prompt().catch(() => '')).includes('password')) await answerPrompt('opensesame').catch(() => {});
            await wait(50);
          }
        })();
        await js(`window.gitPane = addWidget(active, gitRecord({ remote: sshProfiles[0], directory: '/srv/repo' })); 0`);
        await until(`gitPane.querySelector('.widget-status')?.textContent.includes('asks for a password on every Git command')`, 'password hint', 60000);
        await shot('password-hint');
        mode = {};
        await answering;
        await js(`dirtyFilePanes.clear(); closePane(active, gitPane)`);
        await until(`!document.querySelector('.pane.git-block')`);

        // An unreachable host shows OpenSSH's words with Try Again.
        mode = { JOVTERM_FAKE_GIT_FAIL: '255' };
        await js(`window.gitPane = addWidget(active, gitRecord({ remote: { name: 'offline', host: 'offline.example', user: '', port: null }, directory: '/srv/repo' })); 0`);
        await until(`gitPane.querySelector('.widget-state:not([hidden])')?.textContent.includes('Connection refused')`, 'failed host');
        assert.match(await js(`gitPane.querySelector('.widget-state:not([hidden])').textContent`), /Could not connect to offline/);
        await shot('failed');
        await js(`closePane(active, gitPane)`);
        await wait(100);
        assert.deepEqual(sshExec.stats(), { hosts: 0, leases: 0, running: 0 });
        console.log('PASS git over ssh: connection menu, remote folder form, status, diff, commit, push, log, local-only actions, focus refresh, layout, password hint, failure, leases, themes');
        // The repositories go while the app still runs; git and ssh children that are still exiting can hold
        // them for a moment on Windows, so the removal retries.
        await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
          .then(() => { base = undefined; }, error => console.warn('Could not remove ' + base + ': ' + error.message));
        win.close();
      } catch (error) {
        console.error(error);
        console.error('status:', await status().catch(String), 'launches:', launched.length, 'ssh:', sshExec?.stats());
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });

// Best effort: a git or ssh child that is still exiting can hold the folder for a moment on Windows.
// A fallback for runs that stop part way. Electron still holds the profile here, so that removal may fail;
// neither failure may throw in the main process.
app.on('quit', () => {
  for (const folder of [base, profile]) {
    if (!folder) continue;
    try { require('node:fs').rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
});
