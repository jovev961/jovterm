// Checks attention badges and Windows notifications: bell, OSC 9/777/99, ConEmu progress ignored, blocks in
// view raise nothing, a toast click reveals its block, and long commands at the prompt and long jobs. Toasts are
// intercepted, so nothing appears on the desktop. Writes captures to screenshots/ui/.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol, Notification } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
const toasts = [];
Notification.prototype.show = function show() { toasts.push(this); };
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-attention-'));
  app.setPath('userData', path.join(root, 'profile'));
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const until = async expression => {
      for (let i = 0; i < 300; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    // macOS captures go to their own folder so the Windows references stay intact.
    const shotFolder = path.join(repo, 'screenshots', ...(process.platform === 'darwin' ? ['macos'] : ['ui']));
    const shot = async name => fs.writeFile(path.join(shotFolder, name + '.png'), (await win.capturePage()).toPNG());
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        win.focus();
        // Count the first shell's prompts (folder reports). A shell with slow startup files shows its first
        // real prompt late, and a command typed before it is not timed as a command at the prompt.
        await js('window.firstPrompts = 0; activeSession().term.parser.registerOscHandler(7, () => { firstPrompts++; return false; }); activeSession().term.parser.registerOscHandler(9, value => { if (value.startsWith("9;")) firstPrompts++; return false; }); void 0');
        await until('activeSession()?.state === "running"');
        await js('space.name = "jovterm"; refreshSpaceSwitch(); window.firstSpace = space; window.bgTab = active; window.bgPane = active.current; addTab(); window.fgTab = active; void 0');
        await until('activeSession()?.state === "running"');
        // 1. Bell in a background tab of the current workspace badges that tab and the workspace.
        await js('terminals.get(bgPane.dataset.id).term.write("\\x07")');
        await until('bgTab.label.querySelector(".badge")?.textContent === "1"');
        assert.equal(await js('firstSpace.tabNode.querySelector(".badge").textContent'), '1');
        // 2. An agent notification (OSC 9) in another workspace.
        await js('newSpace(); space.name = "wms"; refreshSpaceSwitch(); window.otherSpace = space; window.otherPane = active.current; void 0');
        await until('activeSession()?.state === "running"');
        await js('enterSpace(firstSpace); terminals.get(otherPane.dataset.id).term.write("\\x1b]9;Claude needs your input\\x07")');
        await until('otherSpace.tabNode.querySelector(".badge")');
        // 3. OSC 777 and OSC 99 also count; ConEmu progress (9;4) does not.
        await js('terminals.get(otherPane.dataset.id).term.write("\\x1b]9;4;1;50\\x07\\x1b]777;notify;Build;done\\x07\\x1b]99;i=1:d=0;Tests\\x1b\\\\\\x1b]99;i=1:p=body;passed\\x1b\\\\")');
        await wait(300);
        await shot('attention-dark');
        // 4. Seeing the block clears its badge.
        await js('activate(bgTab); void 0');
        await until('!bgTab.label.querySelector(".badge")');
        const texts = toasts.map(toast => toast.title + ' | ' + toast.body);
        console.log(JSON.stringify(texts, null, 1));
        assert.ok(texts.some(text => text.includes('Bell')));
        assert.ok(texts.some(text => text.startsWith('wms') && text.includes('Claude needs your input')));
        assert.ok(texts.some(text => text.includes('Build: done')));
        assert.ok(texts.some(text => text.includes('Tests: passed')));
        assert.ok(!texts.some(text => text.includes('4;1;50')));
        // 5. Nothing is raised for a block in view.
        const before = toasts.length;
        await js('terminals.get(activeSession() && active.current.dataset.id).term.write("\\x07")');
        await wait(300);
        assert.equal(toasts.length, before);
        // 6. Clicking a toast reveals its block.
        toasts.find(toast => toast.body.includes('Claude')).emit('click');
        await until('space === otherSpace && active.current === otherPane');
        await until('!otherSpace.tabNode.querySelector(".badge")');
        // 7. Long command: a prompt mark after a timed command.
        await until('window.firstPrompts > 0');
        await js(`settings.longCommand = 10; enterSpace(firstSpace); activate(fgTab); void 0`);
        win.blur();
        // The default shell: PowerShell on Windows, the login shell (zsh or bash) elsewhere.
        const sleep = process.platform === 'win32' ? 'Start-Sleep 11' : 'sleep 11';
        await js(`(() => { const s = terminals.get(bgPane.dataset.id); s.term.input('${sleep}\\r'); })()`);
        await wait(12500);
        console.log(JSON.stringify(toasts.slice(-2).map(toast => toast.title + ' | ' + toast.body)));
        assert.ok(toasts.some(toast => new RegExp(sleep + ' finished after 1[12] s').test(toast.body)));
        await shot('attention-tabs-dark');
        // 8. A long job (a Docker pull, a Git push) that ends while the window is in the background notifies
        // once, also when its block is on screen; a short or cancelled one and the setting turned off do not.
        const jobs = () => toasts.filter(toast => /redis:8/.test(toast.body)).map(toast => toast.body);
        const job = async (label, state, time) => {
          await js(`window.endJob = startRun(active, active.current, '${label}'); void 0`);
          await wait(time);
          await js(`endJob(${state}); endJob('ok'); void 0`);
          await wait(200);
        };
        // win.blur() does not always take the focus from the page, so the page is told.
        await js('settings.longCommand = 1; document.hasFocus = () => false; void 0');
        await job('Pulling redis:8', "'ok'", 1200);
        assert.deepEqual(jobs(), ['Pulling redis:8 finished after 1 s.']);
        await job('Pulling redis:8', "'ok'", 100);
        await job('Pulling redis:8', 'undefined', 1200);
        assert.equal(jobs().length, 1);
        // With notifications off the tab still gets its badge.
        await js('settings.notifyDesktop = false; attentionPanes.clear(); renderAttention(); void 0');
        await job('Building redis:8', "'fail'", 1200);
        assert.equal(jobs().length, 1);
        assert.equal(await js('active.label.querySelector(".badge")?.textContent'), '1');
        await js('settings.notifyDesktop = true; delete document.hasFocus; void 0');
        console.log('PASS attention');
      } catch (error) { console.error(error); process.exitCode = 1; }
      finally {
        // Ending the process with shells still open aborts node-pty on macOS, so close the blocks first.
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        await wait(1000);
        app.exit(process.exitCode || 0);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
