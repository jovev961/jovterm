// Checks downloading a missing Java and Node from the Loadout sheet in the running app: the native question, progress,
// Cancel, a damaged download and Try Again, the new version in the sheet and in a new terminal, closing the sheet
// meanwhile, and Remove, which a running terminal prevents. The two sites are scripted and the versions are empty
// files, so nothing leaves this computer. `-- --real` downloads the real Java 17 and Node 22 instead (about 230 MB)
// and runs them. Captures go to screenshots/ui/ (screenshots/macos/ on macOS). Run with `npm run verify:downloads`.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, net, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const real = process.argv.includes('--real');
const windows = process.platform === 'win32';
const exe = windows ? '.exe' : '';

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-downloads-')));
  app.setPath('userData', path.join(root, 'profile'));
  const write = async (folder, files) => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(folder, ...name.split('/'));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text, { mode: 0o755 });
    }
  };
  const project = path.join(root, 'billing');
  const home = path.join(root, 'home');
  await write(project, { '.java-version': '17\n', '.nvmrc': '22\n' });
  await fs.mkdir(home);
  // Only this home folder is searched, and it is empty.
  for (const name of Object.keys(process.env)) if (/^(?:JAVA_HOME.*|NVM_.*|MAVEN_HOME|M2_HOME|GRADLE_.*|VOLTA_HOME|FNM_DIR|SDKMAN_DIR|SCOOP|MISE_.*|ASDF_.*)$/i.test(name)) delete process.env[name];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'local'), APPDATA: path.join(home, 'roaming'), ProgramFiles: path.join(home, 'programs'), ProgramW6432: path.join(home, 'programs'), 'ProgramFiles(x86)': path.join(home, 'programs') });

  // The scripted sites, as Electron's net module would answer.
  const downloads = require(repo + '/src/main/toolchain-downloads');
  const target = downloads.downloadTarget();
  const archives = {};
  const filler = crypto.randomBytes(3 * 1024 * 1024);
  const pack = async (tool, folder, files) => {
    const base = path.join(root, 'pack-' + tool);
    await write(path.join(base, folder), files);
    await fs.writeFile(path.join(base, folder, 'filler'), filler);
    execFileSync(downloads.tarProgram(), ['-czf', 'archive', folder], { cwd: base });
    archives[tool] = await fs.readFile(path.join(base, 'archive'));
  };
  await pack('java', 'jdk-17.0.16', { ['bin/java' + exe]: '', ['bin/javac' + exe]: '', release: 'IMPLEMENTOR="Eclipse Adoptium"\nJAVA_VERSION="17.0.16"\n' });
  await pack('node', 'node-v22.12.0', { [windows ? 'node.exe' : 'bin/node']: '', 'include/node/node_version.h': '#define NODE_MAJOR_VERSION 22\n#define NODE_MINOR_VERSION 12\n#define NODE_PATCH_VERSION 0\n' });
  const sum = data => crypto.createHash('sha256').update(data).digest('hex');
  let damage = false;
  let slow = 40;
  const nodeName = 'node-v22.12.0-' + target.node.name + target.node.type;
  const answers = url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.adoptium.net') return Buffer.from(JSON.stringify([{ version: { openjdk_version: '17.0.16+8' }, binary: { package: { link: 'https://github.com/adoptium/jdk', size: archives.java.length, checksum: sum(archives.java) } } }]));
    if (hostname === 'github.com') return 'https://release-assets.githubusercontent.com/jdk';
    if (hostname === 'release-assets.githubusercontent.com') return damage ? Buffer.alloc(archives.java.length, 1) : archives.java;
    if (pathname === '/dist/index.json') return Buffer.from(JSON.stringify([{ version: 'v22.12.0', lts: 'Jod', files: [target.node.file] }]));
    if (pathname.endsWith('SHASUMS256.txt')) return Buffer.from(sum(archives.node) + '  ' + nodeName + '\n');
    if (pathname.endsWith(nodeName)) return archives.node;
    throw new Error('Unexpected address ' + url);
  };
  const scripted = {
    request({ url, method }) {
      const request = new EventEmitter();
      let over = false;
      request.abort = () => { if (!over) { over = true; request.emit('abort'); } };
      request.end = async () => {
        await wait(20);
        const answer = answers(url);
        if (typeof answer === 'string') return request.emit('redirect', 302, method, answer, {});
        const body = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-length': String(answer.length) } });
        request.emit('response', body);
        if (method === 'HEAD') { over = true; return body.end(); }
        const step = Math.ceil(answer.length / 50);
        for (let at = 0; at < answer.length && !over; at += step) { if (answer.length > 1e6) await wait(slow); body.write(answer.subarray(at, at + step)); }
        over = true;
        body.end();
      };
      return request;
    },
  };
  const file = require.resolve(repo + '/src/main/toolchain-downloads');
  require.cache[file].exports = Object.assign(options => downloads({ ...options, net: real ? net : scripted }), downloads);

  const questions = [];
  let answer = 1;
  dialog.showMessageBox = async (_, options) => { questions.push(options); return { response: answer }; };
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  const managed = path.join(root, 'profile', 'toolchains');
  const inside = async () => (await fs.readdir(managed).catch(() => [])).sort();
  let main;
  setTimeout(() => { console.error('Timed out as a whole.'); app.exit(1); }, real ? 280000 : 100000).unref();
  app.on('browser-window-created', (_, win) => {
    if (main) return;
    main = win;
    win.webContents.setBackgroundThrottling(false);
    win.webContents.on('console-message', details => { if (details.level === 'error') console.log('page: ' + details.message); });
    const js = source => win.webContents.executeJavaScript(source, true).catch(error => { throw new Error(error.message + '\nin: ' + source.slice(0, 200)); });
    const until = async (expression, tries = real ? 4000 : 300) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression + '\n' + await js('$("loadout-status").textContent + " | " + $("loadout-plates").textContent'));
    };
    const shot = async (name, area) => { await wait(700); await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage(area)).toPNG()); };
    const theme = value => js(`$('theme').value = '${value}'; $('theme').dispatchEvent(new Event('change')); void 0`);
    const foot = tool => `loadoutPlate('${tool}').querySelector('.dial-foot')`;
    const click = async (tool, label) => {
      await until(`[...${foot(tool)}.querySelectorAll('button')].some(node => node.textContent === '${label}' && !node.disabled)`);
      await js(`[...${foot(tool)}.querySelectorAll('button')].find(node => node.textContent === '${label}').click(); void 0`);
    };
    const kind = tool => `loadoutPlate('${tool}').dataset.kind`;
    const open = async tool => { await js(`openLoadout(projects[0]); void 0`); await until(`loadout?.tools && Boolean(loadoutPlate('${tool}'))`); await js(`expandPlate('${tool}'); void 0`); };
    win.webContents.once('did-finish-load', async () => {
      try {
        await until('activeSession()?.state === "running" && activeSession().marks.atPrompt', 600);
        await js(`saveNamed(projects, 'projects', { id: crypto.randomUUID(), name: 'Billing', directory: ${JSON.stringify(project)}, icon: 'folder', color: 'teal' }); void 0`);
        await open('java');
        assert.equal(await js(kind('java')), 'missing');
        if (!real) {
          // The numbers roll into place first.
          await wait(1500);
          for (const value of ['light', 'midnight', 'dark']) { await theme(value); await shot('download-offer-' + value); }

          // 1. No to the question, then Cancel, then a damaged file: nothing stays behind.
          answer = 0;
          await click('java', 'Download');
          await until('!loadoutFetch');
          assert.equal(questions[0].message, 'Download Java 17.0.16?');
          assert.match(questions[0].detail, /Eclipse Temurin, from adoptium\.net and github\.com\nSize: \d+ MB\nFolder: .*java-17\.0\.16\n/);
          assert.equal(questions[0].defaultId, 0);
          answer = 1;
          await click('java', 'Download');
          await until('loadoutFetch?.received > loadoutFetch?.total * .3');
          assert.match(await js(foot('java') + '.textContent'), /\d+ of \d+ MBCancel Download/);
          assert.ok(Number(await js(`loadoutPlate('java').style.getPropertyValue('--fill')`)) >= 30);
          slow = 400;
          for (const value of ['light', 'midnight', 'dark']) { await theme(value); await shot('download-progress-' + value); }
          slow = 40;
          await js(`loadoutPlate('node').querySelector('.plate-face').click(); void 0`);
          assert.equal(await js(foot('node') + '.querySelector("button").disabled'), true, 'one at a time');
          await js(`expandPlate('java'); void 0`);
          await click('java', 'Cancel Download');
          await until('!loadoutFetch');
          assert.deepEqual(await inside(), []);
          damage = true;
          slow = 5;
          await click('java', 'Download');
          await until(`${foot('java')}.textContent.includes('checksum does not match')`);
          await shot('download-failed-dark');
          assert.deepEqual(await inside(), []);
          damage = false;
          await click('java', 'Try Again');
        } else await click('java', 'Download');

        // 2. The new version, in the sheet and on disk.
        await until(kind('java') + ' === "set"');
        const [java] = await inside();
        assert.match(java, /^java-17\./);
        console.log('downloaded ' + java + ': ' + await js(`loadoutPlate('java').querySelector('.plate-full').textContent`));
        assert.match(await js(foot('java') + '.textContent'), /^Downloaded by JovTerm/);
        if (!real) await shot('download-ready-dark', { x: 20, y: 16, width: 1160, height: 490 }); // without the folder of this computer

        // 3. Node, with the sheet closed meanwhile.
        await js(`expandPlate('node'); void 0`);
        await click('node', 'Download');
        await until('loadoutFetch?.received > 0');
        await js('$("loadout").close(); void 0');
        await until('!loadoutFetch');
        assert.match(await js('$("status").textContent'), /Node 22\..* is ready/);
        console.log('downloaded ' + (await inside())[1]);

        // 4. A new terminal in the project uses both.
        await js(`addTab({ directory: ${JSON.stringify(project)} }, undefined, 'Billing'); void 0`);
        await until('activeSession()?.state === "running" && activeSession().marks.atPrompt && activeSession().loadout', 600);
        assert.match(await js('loadoutWords(activeSession())'), /^Java 17, Node 22$/);
        if (real) {
          await js(`activeSession().term.input('java -version; node --version; npm --version\\r'); void 0`);
          await until('activeSession().marks.atPrompt && !activeSession().marks.running && !active.current.dataset.run');
          await wait(500);
          const screen = await js(`(() => { const b = activeSession().term.buffer.active; let text = ''; for (let y = 0; y < b.length; y++) text += b.getLine(y).translateToString(true) + '\\n'; return text.trim(); })()`);
          console.log(screen);
          assert.match(screen, /Temurin-17\.[\s\S]*\nv22\.\d+\.\d+\n\d+\.\d+\.\d+\n/);
        }

        // 5. Remove is refused while that terminal runs, and works after.
        await open('java');
        await click('java', 'Remove…');
        await until('$("loadout-status").textContent.includes("A running terminal uses Java 17")');
        await js('$("loadout").close(); closeTab(active).then(() => undefined)');
        await wait(1000);
        await open('java');
        await click('java', 'Remove…');
        await until(kind('java') + ' === "missing"');
        assert.equal(questions.at(-1).action || questions.at(-1).buttons[1], 'Remove');
        assert.equal((await inside()).length, 1);
        await js('$("loadout").close(); void 0');
        // The page cannot ask these questions itself.
        assert.equal(await js('window.jov.confirm("toolchain-remove", "Java 17")'), false);
        console.log('PASS downloads');
      } catch (error) {
        console.error(error);
        await shot('download-failure').catch(() => {});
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
