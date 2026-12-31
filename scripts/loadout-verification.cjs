// Checks project environments in the running app: two projects open at once with their own Java and Node, the
// header chip and status bar, a missing version, the Loadout sheet (dial by click, keys and typing, variables,
// saving, Rescan) and the versions of a restarted terminal. The tools are empty files in a temporary home folder, so
// nothing installed on this computer is used. Captures go to screenshots/ui/ (screenshots/macos/ on macOS).
// Run with `npm run verify:loadout`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
const windows = process.platform === 'win32';
const exe = windows ? '.exe' : '';

async function write(root, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, { mode: 0o755 });
  }
}

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-loadout-')));
  app.setPath('userData', path.join(root, 'profile'));
  const home = path.join(root, 'home');
  const jdk = (name, version, vendor) => write(home, { [`.jdks/${name}/bin/java${exe}`]: '', [`.jdks/${name}/bin/javac${exe}`]: '', [`.jdks/${name}/release`]: `IMPLEMENTOR="${vendor}"\nJAVA_VERSION="${version}"\n` });
  await jdk('jdk1.8.0_211', '1.8.0_211', 'Oracle Corporation');
  await jdk('temurin-11', '11.0.24', 'Eclipse Adoptium');
  await jdk('jdk-21', '21.0.12', 'Oracle Corporation');
  await jdk('graalvm-25', '25.0.1', 'GraalVM Community');
  const nodes = path.join(home, 'nvm');
  for (const version of ['10.24.1', '20.15.0', '22.23.3']) await write(nodes, { [windows ? `v${version}/node.exe` : `versions/node/v${version}/bin/node`]: '' });
  await write(home, { '.m2/wrapper/dists/apache-maven-3.6.3/x/lib/maven-core-3.6.3.jar': '', [`.m2/wrapper/dists/apache-maven-3.6.3/x/bin/mvn${windows ? '.cmd' : ''}`]: '' });
  // The wrapper's Gradle, already downloaded; Maven's wrapper has not run yet.
  const gradle = `.gradle/wrapper/dists/gradle-8.7-bin/x/gradle-8.7`;
  await write(home, { [gradle + '/lib/gradle-core-8.7.jar']: '', [gradle + '/bin/gradle' + (windows ? '.bat' : '')]: windows ? '@echo wrapper gradle 8.7\r\n' : '#!/bin/sh\necho wrapper gradle 8.7\n' });
  if (!windows) await fs.chmod(path.join(home, gradle, 'bin', 'gradle'), 0o755);
  const shop = path.join(root, 'work', 'shop');
  const billing = path.join(root, 'work', 'billing');
  const atlas = path.join(root, 'work', 'atlas');
  await write(shop, { '.sdkmanrc': 'java=21.0.12-oracle\n', '.nvmrc': '22\n', gradlew: '', 'gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.7-bin.zip\n', 'src/a.txt': '' });
  await write(billing, { '.java-version': '1.8\n', '.nvmrc': 'v10\n' });
  await write(atlas, { '.java-version': '17\n', 'package.json': '{"engines":{"node":">=22"}}', mvnw: '', '.mvn/wrapper/maven-wrapper.properties': 'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip\n' });
  // Only the folders above are searched.
  for (const name of Object.keys(process.env)) if (/^(?:JAVA_HOME.*|NVM_.*|MAVEN_HOME|M2_HOME|GRADLE_.*|VOLTA_HOME|FNM_DIR|SDKMAN_DIR|SCOOP|MISE_.*|ASDF_.*)$/i.test(name)) delete process.env[name];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, NVM_DIR: nodes, NVM_HOME: nodes, LOCALAPPDATA: path.join(home, 'local'), APPDATA: path.join(home, 'roaming'), ProgramFiles: path.join(home, 'programs'), ProgramW6432: path.join(home, 'programs'), 'ProgramFiles(x86)': path.join(home, 'programs') });
  dialog.showMessageBox = async () => ({ response: 1 });
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const until = async (expression, tries = 200) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const shot = async name => {
      await wait(900);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = value => js(`$('theme').value = '${value}'; $('theme').dispatchEvent(new Event('change')); void 0`);
    const press = async (keyCode, modifiers = []) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (keyCode.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await wait(60);
    };
    // Reads a variable from the active terminal's shell, printed between marks its echo does not contain.
    // The number tells an answer from the ones still on the screen.
    let asked = 0;
    const print = windows ? name => `"A"+"A${asked}>$env:${name}<BB"` : name => `echo "A""A${asked}>$${name}<BB"`;
    const variable = async name => {
      await until('activeSession()?.state === "running" && activeSession().marks.atPrompt', 600);
      asked++;
      await js('activeSession().term.clear(); void 0');
      await js(`activeSession().term.input(${JSON.stringify(print(name) + '\r')}); void 0`);
      const read = `(() => { const b = activeSession().term.buffer.active; let text = ''; for (let y = 0; y < b.length; y++) text += b.getLine(y).translateToString(b.getLine(y + 1)?.isWrapped !== true); return /AA${asked}>(.*?)<BB/.exec(text)?.[1]; })()`;
      await until(read + ' !== undefined', 400);
      return js(read);
    };
    const chip = () => js('activeSession().loadoutChip.getAttribute("aria-label")');
    const expectPlate = async (tool, text) => {
      for (let i = 0; i < 40 && await plate(tool) !== text; i++) await wait(50);
      assert.equal(await plate(tool), text);
    };
    const plate = tool => js(`(() => { const p = loadoutPlate('${tool}'); return [p.dataset.kind, p.querySelector('.plate-full').textContent, p.querySelector('.plate-source').textContent].join(' | '); })()`);
    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running"', 400);
        const project = (id, name, directory, more) => ({ id, name, directory, icon: 'folder', color: 'teal', open: 'terminal', ...more });
        await js(`for (const entry of ${JSON.stringify([project('shop', 'Shop', shop), project('billing', 'Legacy Billing', billing, { color: 'amber', environment: { tools: { maven: '3.6.3' }, variables: [{ name: 'MAVEN_OPTS', value: '-Xmx1g' }] } }), project('atlas', 'Atlas', atlas, { color: 'violet' })])}) saveNamed(projects, 'projects', projectEntry(entry)); updateChromeSetting('showStatus', true); void 0`);
        // 1. Two projects at once, each with its own versions; a folder inside a project belongs to it.
        await js('openProject(projects[0]); void 0');
        await until('Boolean(activeSession()?.loadout)', 400);
        assert.equal(await chip(), 'Loadout: Java 21, Node 22, Gradle 8.7');
        await js('openProject(projects[1]); void 0');
        await until('activeSession()?.projectId === "billing" && Boolean(activeSession().loadout)', 400);
        assert.equal(await chip(), 'Loadout: Java 8, Node 10, Maven 3.6');
        assert.equal(await js('$("loadout-status-line").textContent'), 'Java 8, Node 10, Maven 3.6');
        assert.ok((await variable('JAVA_HOME')).endsWith('jdk1.8.0_211'));
        assert.equal(await variable('MAVEN_OPTS'), '-Xmx1g');
        assert.equal((await variable('JOVTERM_PROJECT')), '');
        assert.ok((await variable('PATH')).includes(path.join('v10.24.1', windows ? '' : 'bin')));
        await js('openProject(projects[0], "switch"); void 0');
        await until('activeSession()?.projectId === "shop"');
        assert.ok((await variable('JAVA_HOME')).endsWith('jdk-21'));
        await js(`addTab({ directory: ${JSON.stringify(path.join(shop, 'src'))} }); void 0`);
        await until('Boolean(activeSession()?.loadout)', 400);
        assert.equal(await js('activeSession().projectId'), 'shop');
        await js(`addTab({ directory: ${JSON.stringify(root)} }); void 0`);
        await until('activeSession()?.state === "running"', 400);
        assert.equal(await js('activeSession().loadoutChip.hidden'), true, 'no chip outside a project');
        await js('closePane(active, active.current); void 0');
        await until('activeSession()?.projectId === "shop"');
        // The chip's card names the folders, and opens with the pointer or the keyboard.
        await js('updateChromeSetting("showStatus", false); showLoadoutCard(activeSession().loadoutChip, activeSession()); void 0');
        assert.match(await js('$("loadout-card").textContent'), /Java 21\.0\.12From \.sdkmanrc.*jdk-21.*Gradle 8\.7Uses its wrapper.*gradle-8\.7/s);
        await until('activeSession().marks.atPrompt', 400);
        await js('activeSession().term.input("gradle\\r"); void 0');
        await until('(() => { const b = activeSession().term.buffer.active; for (let y = 0; y < b.length; y++) if (b.getLine(y).translateToString(true) === "wrapper gradle 8.7") return true; })()', 200);
        // The prompt names a folder of this computer; the capture leaves it out.
        await until('activeSession().marks.atPrompt', 400);
        await wait(500);
        await js('activeSession().term.write("\\x1b[2J\\x1b[H"); void 0');
        await shot('loadout-chip');
        await js('$("loadout-card").hidePopover()');
        // 2. The sheet: what the project asks for, then a choice by keys, by typing and back to the detected one.
        await js('activeSession().loadoutChip.click()');
        await until('$("loadout").open && $("loadout-plates").childElementCount === 4');
        assert.equal(await js('$("loadout-line").textContent'), 'Runs on Java 21, Node 22 and Gradle 8.7.');
        await expectPlate('java', 'set | 21.0.12 · Oracle | From .sdkmanrc');
        await expectPlate('gradle', 'wrapper | 8.7 | Uses its wrapper');
        assert.match(await js('$("loadout").textContent'), /GRADLE_HOME.*gradle-8\.7/s);
        await shot('loadout-sheet');
        await js('loadoutPlate("java").querySelector(".plate-face").click()');
        assert.equal(await js('loadoutPlate("java").querySelector("[data-wanted]").dataset.key'), 'oracle-21.0.12');
        await js('loadoutPlate("java").querySelector("[aria-checked=true]").focus()');
        await press('Right');
        await expectPlate('java', 'set | 25.0.1 · GraalVM | Your choice');
        await press('8');
        await expectPlate('java', 'set | 8.0.211 · Oracle | Your choice');
        await until('document.activeElement.dataset.key === "oracle-8.0.211"');
        await press('Home');
        await expectPlate('java', 'system | Not changed | Your choice');
        await js('loadoutPlate("java").querySelector(".dial-foot button").click()');
        await expectPlate('java', 'set | 21.0.12 · Oracle | From .sdkmanrc');
        assert.deepEqual(await js('loadout.choices'), {});
        // Dragging turns it too.
        const box = JSON.parse(await js('JSON.stringify((() => { const b = loadoutPlate("java").querySelector(".dial").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })())'));
        await wait(700);
        win.webContents.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 });
        for (const by of [20, 60, 110]) { win.webContents.sendInputEvent({ type: 'mouseMove', x: box.x + by, y: box.y, modifiers: ['leftButtonDown'] }); await wait(40); }
        win.webContents.sendInputEvent({ type: 'mouseUp', x: box.x + 110, y: box.y, button: 'left', clickCount: 1 });
        await wait(100);
        await expectPlate('java', 'set | 11.0.24 · Temurin | Your choice');
        // Variables: a name JovTerm sets is refused with the reason, an empty row is left out.
        await js('$("loadout-add").click(); document.activeElement.value = "Path"; document.activeElement.dispatchEvent(new Event("input")); $("loadout-save").click()');
        assert.equal(await js('$("loadout").open && $("loadout-status").textContent'), 'Path is set by JovTerm.');
        await js(`(() => { const [name, value] = $("loadout-variables").querySelectorAll('input'); name.value = 'SPRING_PROFILES_ACTIVE'; value.value = 'local & "more"'; for (const field of [name, value]) field.dispatchEvent(new Event('input')); })(); $('loadout-add').click()`);
        for (const value of ['dark', 'light', 'midnight']) { await theme(value); await shot('loadout-dial-' + value); }
        await theme('dark');
        await js('$("loadout-save").click()');
        assert.equal(await js('$("loadout").open'), false);
        const saved = await js('JSON.parse(localStorage.getItem("projects"))[0].environment');
        assert.deepEqual(saved, { tools: { java: 'temurin-11.0.24' }, variables: [{ name: 'SPRING_PROFILES_ACTIVE', value: 'local & "more"' }] });
        // The open terminal keeps its versions; a new one has the choice.
        assert.equal(await chip(), 'Loadout: Java 21, Node 22, Gradle 8.7');
        await js(`addTab({ directory: ${JSON.stringify(shop)} }); void 0`);
        await until('activeSession()?.loadout?.java?.short === "11"', 400);
        assert.ok((await variable('JAVA_HOME')).endsWith('temurin-11'));
        assert.equal(await variable('SPRING_PROFILES_ACTIVE'), 'local & "more"');
        // 3. A missing version is shown and the terminal still starts; Rescan finds it once installed.
        await js('openProject(projects[2]); void 0');
        await until('activeSession()?.projectId === "atlas" && Boolean(activeSession().loadout)', 400);
        assert.equal(await chip(), 'Loadout: Java 17 missing, Node 22, Maven 3.9');
        assert.equal(await variable('JAVA_HOME'), '');
        assert.equal(await variable('MAVEN_HOME'), '');
        await js('showLoadoutCard(activeSession().loadoutChip, activeSession()); void 0');
        assert.match(await js('$("loadout-card").textContent'), /Only mvnw uses it\. mvn is the system version here/);
        await js('$("loadout-card").hidePopover()');
        await js('openLoadout(projects[2]); void 0');
        await until('loadout?.open === "java"');
        await expectPlate('java', 'missing | Not installed | .java-version asks for 17');
        await expectPlate('maven', 'wrapper | 3.9.9 | Its wrapper, not downloaded yet');
        for (const value of ['dark', 'light']) { await theme(value); await shot('loadout-missing-' + value); }
        await theme('dark');
        for (const value of ['subtle', 'off']) {
          await js(`settings.effects = '${value}'; applyEffects()`);
          await shot('loadout-effects-' + value);
        }
        await js(`settings.effects = 'full'; applyEffects()`);
        win.setContentSize(660, 760);
        await shot('loadout-narrow');
        assert.ok(await js('$("loadout").scrollWidth <= $("loadout").clientWidth'), 'nothing is cut off at the side');
        win.setContentSize(1200, 800);
        await jdk('temurin-17', '17.0.16', 'Eclipse Adoptium');
        await js('$("loadout-rescan").click()');
        await until('!$("loadout-rescan").disabled && loadoutPlate("java").dataset.kind === "set"');
        await expectPlate('java', 'set | 17.0.16 · Temurin | From .java-version');
        await js('$("loadout-cancel").click()');
        assert.equal(await js('projects[2].environment'), undefined, 'Cancel saves nothing');
        // 4. A saved command gets the project too.
        await js(`launchCommand(commandEntry({ id: 'env', name: 'Show Java', project: 'atlas', command: ${JSON.stringify(windows ? 'Write-Output "J>$env:JAVA_HOME<J"' : 'echo "J>$JAVA_HOME<J"')} })); void 0`);
        await until('[...terminals.values()].some(session => session.name === "Show Java" && session.state === "Finished")', 400);
        assert.match(await js('(() => { const b = [...terminals.values()].find(session => session.name === "Show Java").term.buffer.active; let text = ""; for (let y = 0; y < b.length; y++) text += b.getLine(y).translateToString(true); return text; })()'), /J>.*temurin-17<J/);
        console.log('PASS loadout');
      } catch (error) { console.error(error); process.exitCode = 1; await shot('loadout-failure').catch(() => {}); }
      finally {
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        await wait(800);
        app.exit(process.exitCode || 0);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
