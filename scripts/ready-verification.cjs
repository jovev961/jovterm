// Checks the App started notice in the running app: an app started in a background tab tells once that it is ready and
// its block, tab and the island go live until it stops; a log that is only printed says nothing; saved commands
// and an SSH shell without prompt reports work too; the setting turns it off. The apps are small scripts that print
// the frameworks' own lines, and ssh is scripted. To try a real project as well:
//   npm run verify:ready -- --project <folder> --command "npm run dev"
// Captures go to screenshots/ui/ (screenshots/macos/ on macOS).
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const option = name => { const at = process.argv.indexOf('--' + name); return at < 0 ? undefined : process.argv[at + 1]; };

const spring = [
  '2026-12-30T10:00:03.120+02:00  INFO 4711 --- [billing] [  restartedMain] o.s.b.w.embedded.tomcat.TomcatWebServer  : Tomcat started on port 8081 (http) with context path \'/\'',
  '2026-12-30T10:00:03.140+02:00  INFO 4711 --- [billing] [  restartedMain] com.example.billing.BillingApplication   : Started BillingApplication in 3.912 seconds (process running for 4.401)',
];
const vite = ['', '  \x1b[32m\x1b[1mVITE\x1b[22m v5.4.2\x1b[39m  \x1b[2mready in \x1b[0m\x1b[1m345\x1b[22m\x1b[2m\x1b[0m ms\x1b[22m', '', '  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m'];
// node <file> <spring|vite> [stay]
const appScript = `const lines = ${JSON.stringify({ spring, vite })}[process.argv[2]];
setTimeout(() => { console.log(lines.join('\\n')); if (process.argv[3]) setInterval(() => {}, 1000); }, 400);`;
// A remote shell: a prompt, and the same two kinds of command.
const shellScript = `const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout, prompt: 'ann@box:~$ ' });
rl.prompt();
rl.on('line', line => {
  if (line.includes('print')) { console.log(${JSON.stringify(spring.join('\n'))}); rl.prompt(); }
  else if (line.includes('dev')) setTimeout(() => console.log(${JSON.stringify(vite.join('\n'))}), 300);
  else rl.prompt();
});`;

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-ready-'));
  app.setPath('userData', path.join(temp, 'profile'));
  await fs.writeFile(path.join(temp, 'app.js'), appScript);
  await fs.writeFile(path.join(temp, 'shell.js'), shellScript);
  const pty = require('node-pty');
  const spawn = pty.spawn;
  const ssh = require(repo + '/src/main/util').sshProgram();
  const node = process.platform === 'win32' ? 'node.exe' : 'node';
  pty.spawn = (file, args, options) => (file === ssh ? spawn(node, [path.join(temp, 'shell.js')], options) : spawn(file, args, options));
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  let main;
  setTimeout(() => { console.error('Timed out as a whole.'); app.exit(1); }, 100000).unref();
  app.on('browser-window-created', (_, win) => {
    if (main) return;
    main = win;
    win.webContents.on('console-message', details => { if (details.level === 'error') console.log('page: ' + details.message); });
    const js = source => win.webContents.executeJavaScript(source, true).catch(error => { throw new Error(error.message + '\nin: ' + source.slice(0, 200)); });
    const until = async (expression, tries = 300) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const shot = async (name, area) => { await wait(700); await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage(area)).toPNG()); };
    const ready = '(activeSession()?.state === "running" && activeSession().marks.atPrompt)';
    const send = text => js(`activeSession().term.input(${JSON.stringify(text + '\r')}); void 0`);
    const told = () => js('told.splice(0)');
    win.webContents.once('did-finish-load', async () => {
      try {
        await until(ready, 600);
        // The notifications that would show, after every rule of attention.js.
        await js('window.told = []; window.front = active; showToast = (tab, pane, kind, message) => { told.push([kind, message]); }; settings.longCommand = 0; void 0');
        await js(`addTab({ directory: ${JSON.stringify(temp)} }, undefined, 'Billing'); window.app = active; void 0`);
        await until(ready, 600);
        const appRun = 'app.current.dataset.run';

        // 1. An app in a background tab: one notice, and live until it stops.
        await send('node app.js spring stay');
        await js('activate(front); void 0');
        await until(appRun + ' === "live"');
        assert.deepEqual((await told()).map(([kind, text]) => [kind, text.replace(/after .*? ·/, 'after N ·')]), [['ready', 'BillingApplication started after N · http://localhost:8081']]);
        assert.equal(await js('app.label.parentElement.dataset.run'), 'live');
        assert.match(await js('$("island").textContent'), /^LiveBillingApplication/);
        assert.equal(await js('Boolean(app.label.querySelector(".badge"))'), true);
        await wait(1500);
        assert.deepEqual(await told(), [], 'only once');
        await js('activate(app); void 0');
        // The captures are public: no folder of this computer in them.
        await js(`updateChromeSetting('showCwd', false); activeSession().term.write('\\x1b[2J\\x1b[H' + ${JSON.stringify(spring.join('\r\n') + '\r\n')}); void 0`);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change')); void 0`);
          await js('activate(front); void 0');
          await shot('ready-tab-' + theme, { x: 0, y: 0, width: 1200, height: 75 });
          await js('activate(app); void 0');
          await shot('ready-block-' + theme);
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change')); void 0`);
        await js('activeSession().term.input("\\x03"); void 0');
        await until(ready);
        await until(`${appRun} !== 'live' && app.label.parentElement.dataset.run !== 'live'`);

        // 2. The same lines from a program that only prints them.
        await send('node app.js spring');
        await js('activate(front); void 0');
        await until('terminals.get(app.current.dataset.id).marks.atPrompt && !app.current.dataset.run');
        await wait(2200);
        assert.deepEqual(await told(), []);

        // 3. A saved command.
        await js(`addTab({}, undefined, 'Shop'); window.shop = active; launchCommand({ name: 'Shop web', command: 'node app.js vite stay', directory: ${JSON.stringify(temp)}, profile: settings.profile }); void 0`);
        await js('activate(front); void 0');
        await until('shop.current.dataset.run === "live"');
        assert.match(JSON.stringify(await told()), /"ready","Shop web started after [^"]* · http:\/\/localhost:5173"/);

        // 4. An SSH shell that reports no prompts: a printed log says nothing, an app does.
        await js(`addTab(terminalConfig({ profile: 'powershell', remote: { name: 'box', host: 'box.example', user: 'ann' } }), undefined, 'box'); window.box = active; void 0`);
        const row = '(() => { const b = terminals.get(box.current.dataset.id).term.buffer.active; return b.getLine(b.baseY + b.cursorY).translateToString(true); })()';
        await until(row + '.startsWith("ann@box")');
        await send('print old.log');
        await js('activate(front); void 0');
        await wait(2500);
        assert.deepEqual(await told(), []);
        await js('activate(box); void 0');
        await send('npm run dev');
        await js('activate(front); void 0');
        await until('told.length === 1');
        assert.match((await told())[0][1], /^npm run dev started after .* · http:\/\/localhost:5173$/);

        // 5. Settings → Terminal → App started.
        await js('openSettings("terminal"); void 0');
        await js('$("notify-ready").scrollIntoView({ block: "center" }); void 0');
        assert.equal(await js('$("notify-ready").checked'), true);
        await shot('ready-settings-dark', { x: 210, y: 70, width: 780, height: 660 });
        await js('$("notify-ready").click(); $("preferences").close(); void 0');
        await js('activate(app); void 0');
        await send('node app.js spring stay');
        await js('activate(front); void 0');
        await wait(3500);
        assert.deepEqual(await told(), []);
        assert.equal(await js(appRun), 'running');
        await js('settings.notifyReady = true; void 0');

        // 6. A real project, when one was named.
        if (option('project')) {
          await js(`addTab({ directory: ${JSON.stringify(option('project'))} }, undefined, 'Real'); window.real = active; void 0`);
          await until(ready, 600);
          await send(option('command') || 'npm run dev');
          await js('activate(front); void 0');
          await until('told.length === 1', 800);
          console.log('real project: ' + (await told())[0][1]);
          await js('activate(real); activeSession().term.input("\\x03"); void 0');
          await wait(500);
        }
        console.log('PASS ready');
      } catch (error) {
        console.error(error);
        await shot('ready-failure').catch(() => {});
        process.exitCode = 1;
      } finally {
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        await wait(1000);
        app.exit(process.exitCode || 0);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
