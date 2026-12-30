// Checks Start App in the running app: a project with a web app and a Spring Boot module lists its start commands,
// the chosen one runs in a tab of its own with the project's variables and turns live, choosing it again shows it, a
// stopped one starts again, and a project without a start command offers to save one. The web app is a script run
// by the real npm; the Maven wrapper is a script that prints Spring Boot's lines.
// Captures go to screenshots/ui/ (screenshots/macos/ on macOS). Run with `npm run verify:start`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const windows = process.platform === 'win32';

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-start-')));
  app.setPath('userData', path.join(root, 'profile'));
  const shop = path.join(root, 'shop');
  const empty = path.join(root, 'notes');
  const stay = lines => `console.log(${JSON.stringify(lines)}); console.log('stage=' + process.env.STAGE); setInterval(() => {}, 1000);`;
  for (const [name, text] of Object.entries({
    'web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'node dev.js', build: 'x' } }),
    'web/dev.js': stay('\n  VITE v5.4.2  ready in 345 ms\n\n  ➜  Local:   http://localhost:5173/'),
    'api/pom.xml': '<project><artifactId>spring-boot-maven-plugin</artifactId></project>',
    'api/boot.js': stay('INFO main TomcatWebServer : Tomcat started on port 8081 (http)\nINFO main c.e.ShopApplication : Started ShopApplication in 2.1 seconds (process running for 2.4)'),
    mvnw: '#!/bin/sh\nexec node api/boot.js\n', 'mvnw.cmd': '@node api\\boot.js\r\n',
  })) {
    await fs.mkdir(path.dirname(path.join(shop, name)), { recursive: true });
    await fs.writeFile(path.join(shop, name), text, { mode: 0o755 });
  }
  await fs.mkdir(empty);
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  let main;
  setTimeout(() => { console.error('Timed out as a whole.'); app.exit(1); }, 100000).unref();
  app.on('browser-window-created', (_, win) => {
    if (main) return;
    main = win;
    win.webContents.on('console-message', details => { if (details.level === 'error') console.log('page: ' + details.message); });
    const js = source => win.webContents.executeJavaScript(source, true).catch(error => { throw new Error(error.message + '\nin: ' + source.slice(0, 200)); });
    const until = async (expression, tries = 500) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const shot = async (name, area) => { await wait(700); await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage(area)).toPNG()); };
    const menu = '$("project-options").matches(":popover-open")';
    const rows = () => js('[...$("project-options").querySelectorAll("button")].map(row => row.textContent)');
    const pick = text => js(`[...$("project-options").querySelectorAll("button")].find(row => row.textContent.includes(${JSON.stringify(text)})).click(); void 0`);
    const text = '(() => { const b = activeSession().term.buffer.active; let out = ""; for (let y = 0; y < b.length; y++) out += b.getLine(y).translateToString(true) + "\\n"; return out; })()';
    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running" && activeSession().marks.atPrompt');
        await js(`updateChromeSetting('showCwd', false);
          saveNamed(projects, 'projects', { id: 'shop', name: 'Shop', directory: ${JSON.stringify(shop)}, icon: 'folder', color: 'teal', open: 'terminal', environment: { tools: {}, variables: [{ name: 'STAGE', value: 'local' }] } });
          saveNamed(projects, 'projects', { id: 'notes', name: 'Notes', directory: ${JSON.stringify(empty)}, icon: 'folder', color: 'accent', open: 'terminal' }); void 0`);

        // 1. From the project's menu.
        await js('projectOptions(projects.find(entry => entry.id === "shop"), 420, 120); void 0');
        assert.ok((await rows()).some(row => row.startsWith('Start App…')));
        await pick('Start App…');
        await until(menu + ' && $("project-options").textContent.includes("Save Another Command")');
        const listed = await rows();
        assert.match(listed[0], new RegExp('api · Spring Boot.*' + (windows ? 'mvnw\\.cmd' : 'mvnw') + ' -pl api spring-boot:run'));
        assert.match(listed[1], /web · dev.*npm run dev/);
        assert.equal(listed.length, 3);
        await wait(900);
        assert.equal(await js('$("chrome-tooltip").matches(":popover-open")'), false, 'nothing covers the menu');
        assert.equal(await js('spaces.length'), 1, 'nothing started yet');
        for (const theme of ['light', 'midnight', 'dark']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change')); void 0`);
          if (!await js(menu)) { await js('openStartMenu(projects.find(entry => entry.id === "shop"), 420, 120).then(() => undefined)'); await until(menu); }
          await shot('start-app-menu-' + theme, { x: 380, y: 0, width: 480, height: 300 });
        }
        await pick('web · dev');
        await until('active?.title === "web · dev" && active.current.dataset.run === "live"');
        assert.match(await js(text), /stage=local/, 'the project’s variables');
        assert.equal(await js('currentProject()?.id === "shop" && workspaceWidgets.get(active.current).record.type === "command"'), true);
        assert.match(await js('$("island").textContent'), /^Liveweb · dev/);
        await js('window.web = active; void 0');
        await shot('start-app-live-dark');

        // 2. From the palette, a second app; then the first again, which only comes to the front.

        win.focus();
        const press = keyCode => { for (const type of ['keyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : keyCode, modifiers: [] }); };
        await js('openPalette(); void 0');
        await until('$("palette").open');
        await js(`$('command-query').value = 'start app: shop'; $('command-query').dispatchEvent(new Event('input', { bubbles: true })); void 0`);
        await until('$("palette").textContent.includes("Start app: Shop")');
        press('Return');
        await until(menu);
        await pick('api · Spring Boot');
        await until('active.title === "api · Spring Boot" && active.current.dataset.run === "live"');
        const count = await js('tabs.length');
        await js('startCurrentApp(); void 0');
        await until(menu);
        await pick('web · dev');
        await until('active === web');
        assert.equal(await js('tabs.length'), count);
        assert.equal(await js('activeSession().state'), 'running');

        // 3. A stopped one starts again in its block.
        await js('activeSession().term.input("\\x03"); void 0');
        await until('activeSession().state !== "running"');
        await js('startCurrentApp(); void 0');
        await until(menu);
        await pick('web · dev');
        await until('active === web && activeSession().state === "running" && active.current.dataset.run === "live"');
        assert.equal(await js('tabs.length'), count);

        // 4. A project without a start command.
        await js('openStartMenu(projects.find(entry => entry.id === "notes"), 420, 120); void 0');
        await until(menu + ' && $("project-options").textContent.includes("Save a Start Command")');
        assert.match(await js('$("status").textContent'), /No start command was found in Notes/);
        await pick('Save a Start Command…');
        await until('$("saved-command-dialog").open');
        assert.deepEqual(await js('[$("saved-command-project").value, $("saved-command-folder").value]'), ['notes', empty]);
        await js('$("saved-command-dialog").close(); void 0');

        // 5. A saved session brings the block back without starting it.
        await js('saveSession(); void 0');
        const saved = await js('localStorage.getItem("session")');
        assert.ok(saved.includes('npm run dev') && !/"run":|autorun/.test(saved));
        console.log('PASS start');
      } catch (error) {
        console.error(error);
        await shot('start-app-failure').catch(() => {});
        process.exitCode = 1;
      } finally {
        await js('for (const item of spaces) for (const tab of item === space ? tabs : item.tabs) for (const pane of tab.page.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        await wait(1200);
        app.exit(process.exitCode || 0);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
