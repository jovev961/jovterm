// Drives the Git block against a temporary repository: folder access, the changes tree, include
// checkboxes, partial file selection, commit, amend, commit and push, rollback, and disposal.
// Captures the block in all three themes, wide and compact, into screenshots/git.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

let gitService;

(async () => {
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-')));
  const repo = path.join(temporary, 'finance');
  const remote = path.join(temporary, 'remote.git');
  const shots = path.join(__dirname, '..', 'screenshots', 'git');
  await fs.mkdir(shots, { recursive: true });
  await fs.mkdir(path.join(repo, 'webui', 'src'), { recursive: true });
  await fs.mkdir(path.join(repo, 'src'), { recursive: true });
  // A source file with a modified line, an inserted function and a deleted line, far enough apart to fold.
  const source = Array.from({ length: 60 }, (_, i) => i % 10 === 0 ? '// Section ' + i / 10 : `export const value${i} = ${i};`);
  const changed = [...source];
  changed[12] = 'export const value12 = 1200; // tuned';
  changed.splice(30, 0, 'export function total() {', '  return value11 + value12;', '}');
  changed.splice(48, 1);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
  git('init', '-q', '-b', 'develop');
  git('config', 'user.name', 'Verifier');
  git('config', 'user.email', 'verifier@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', remote);
  const write = (name, text) => fs.writeFile(path.join(repo, ...name.split('/')), text);
  await write('application-dev.properties', 'server.port=8080\n');
  await write('webui/src/package-lock.json', '{\n  "name": "finance"\n}\n');
  await write('webui/src/proxy.conf.json', '{}\n');
  await write('README.md', '# Finance\n');
  await write('obsolete.txt', 'old\n');
  await write('src/app.js', source.join('\n') + '\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial');
  git('push', '-q', '-u', 'origin', 'develop');
  await write('application-dev.properties', 'server.port=9090\n');
  await write('webui/src/package-lock.json', '{\n  "name": "finance",\n  "version": "2.0.0"\n}\n');
  await write('webui/src/proxy.conf.json', '{ "/api": "http://localhost:9090" }\n');
  await write('notes.txt', 'scratch\n');
  await write('src/app.js', changed.join('\n') + '\n');
  await fs.rm(path.join(repo, 'obsolete.txt'));

  app.setPath('userData', path.join(temporary, 'profile'));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });
  dialog.showMessageBox = async () => ({ response: 1 });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const shot = async name => {
      await wait(250);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    async function until(expression, label = expression) {
      for (let i = 0; i < 200; i++) {
        if (await js(expression)) return;
        await wait(50);
      }
      assert.fail(label + ' | ' + await js('gitPane?.textContent?.slice(0, 600)'));
    }
    const rowLabels = () => js('[...gitPane.querySelectorAll(".git-row")].map(row => row.getAttribute("aria-label"))');
    const clickBox = label => js(`[...gitPane.querySelectorAll('.git-row')].find(row => row.getAttribute('aria-label').startsWith(${JSON.stringify(label)})).querySelector('input').click()`);
    const button = label => js(`[...gitPane.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`);
    const typeMessage = text => js(`(() => { const box = gitPane.querySelector('.git-message'); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input')); })()`);

    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until('activeSession()?.state === "running"');
        await js('launchWidget("git"); window.gitPane = active.current');
        await until('gitPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Choose")', 'folder prompt');
        await shot('git-choose-folder');
        await button('Choose Folder…');
        await until('gitPane.querySelectorAll(".git-row").length >= 6', 'changes tree');
        const labels = await rowLabels();
        assert.deepEqual(labels.filter(label => /files?$/.test(label)), ['Changes, 5 files', 'Unversioned Files, 1 file']);
        assert.ok(labels.includes('obsolete.txt, Deleted'));
        assert.ok(labels.includes('notes.txt, Unversioned'));
        assert.equal(await js('gitPane.querySelector(".git-repo").textContent'), 'finance');
        assert.match(await js('gitPane.querySelector(".git-branch").textContent'), /develop/);
        // Tracked changes start included; unversioned files do not.
        assert.equal(await js(`gitPane.querySelector('[aria-label="Unversioned Files, 1 file"]').getAttribute('aria-checked')`), 'false');
        assert.equal(await js(`gitPane.querySelector('[aria-label="Changes, 5 files"]').getAttribute('aria-checked')`), 'true');

        // Selecting a file shows its diff: three changes, word highlights, F7 navigation, unified view and folding.
        const selectFile = label => js(`gitPane.querySelector('.git-row[aria-label^=${JSON.stringify(label)}]').click()`);
        const summary = () => js('gitPane.querySelector(".git-diff-summary").textContent');
        await selectFile('src/app.js');
        await until('gitPane.querySelector(".git-diff-summary")?.textContent.includes("3 differences")', 'diff summary');
        assert.match(await js('gitPane.querySelector(".git-diff-head").textContent'), /^[0-9a-f]{7} · src\/app\.js$/);
        assert.ok(await js('gitPane.querySelectorAll(".git-diff-bands path").length') >= 1);
        assert.match(await js('[...gitPane.querySelectorAll(".git-diff-side.right .git-diff-word")].map(word => word.textContent).join(" ")'), /1200/);
        assert.match(await summary(), /^Change 1 of 3/);
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', bubbles: true }))`);
        assert.match(await summary(), /^Change 2 of 3/);
        await until('gitPane.querySelectorAll(".git-diff-side.right .git-diff-line[data-kind=added]").length >= 3', 'inserted lines');
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', shiftKey: true, bubbles: true }))`);
        assert.match(await summary(), /^Change 1 of 3/);
        // One wheel step moves both panes the same distance through unchanged code, whichever pane is
        // under the pointer. Across the insertion the longer side scrolls and the shorter one eases, so no
        // step jumps, and both panes reach their start and end together.
        const panes = `const left = gitPane.querySelector('.git-diff-side.left'), right = gitPane.querySelector('.git-diff-side.right');`;
        const scrollState = () => js(`(() => { ${panes} return { left: left.scrollTop, right: right.scrollTop, leftMax: left.scrollHeight - left.clientHeight, rightMax: right.scrollHeight - right.clientHeight }; })()`);
        const settle = async () => {
          let previous;
          for (let i = 0; i < 60; i++) {
            await wait(30);
            const now = JSON.stringify(await scrollState());
            if (now === previous) return;
            previous = now;
          }
        };
        const wheel = async (side, deltaY) => {
          await js(`gitPane.querySelector('.git-diff-side.${side}').dispatchEvent(new WheelEvent('wheel', { deltaY: ${deltaY}, bubbles: true, cancelable: true }))`);
          await settle();
          return scrollState();
        };
        await js(`(() => { ${panes} left.scrollTop = 0; })()`);
        await settle();
        let scroll = await scrollState();
        assert.ok(scroll.left === 0 && scroll.right === 0, 'both at the top: ' + JSON.stringify(scroll));
        let next = await wheel('left', 100);
        assert.ok(Math.abs(next.left - 100) <= 1 && Math.abs(next.right - next.left) <= 1, 'one wheel step over the left pane moves both panes equally: ' + JSON.stringify(next));
        scroll = next;
        for (let i = 0; i < 20; i++) {
          next = await wheel('left', 100);
          for (const side of ['left', 'right']) {
            const moved = next[side] - scroll[side];
            assert.ok(moved >= -1 && moved <= 101, `wheel down over the left pane moved ${side} by ${moved}: ` + JSON.stringify(next));
          }
          scroll = next;
        }
        assert.ok(scroll.rightMax > scroll.leftMax, 'the right side is longer');
        assert.ok(Math.abs(scroll.left - scroll.leftMax) <= 1 && Math.abs(scroll.right - scroll.rightMax) <= 1, 'both ends together: ' + JSON.stringify(scroll));
        for (let i = 0; i < 20; i++) {
          next = await wheel('right', -100);
          for (const side of ['left', 'right']) {
            const moved = scroll[side] - next[side];
            assert.ok(moved >= -1 && moved <= 101, `wheel up over the right pane moved ${side} by ${moved}: ` + JSON.stringify(next));
          }
          scroll = next;
        }
        assert.ok(scroll.left === 0 && scroll.right === 0, 'both tops together: ' + JSON.stringify(scroll));
        // Dragging a scrollbar keeps the other pane aligned and still reaches both ends together.
        await js(`(() => { ${panes} left.scrollTop = left.scrollHeight; })()`);
        await settle();
        scroll = await scrollState();
        assert.ok(Math.abs(scroll.left - scroll.leftMax) <= 1 && Math.abs(scroll.right - scroll.rightMax) <= 1, 'scrollbar end from the left: ' + JSON.stringify(scroll));
        await js(`(() => { ${panes} right.scrollTop = 38 * 20; })()`);
        await settle();
        const offset = await js(`(() => { ${panes} return Math.round((right.scrollTop - left.scrollTop) / 20); })()`);
        assert.equal(offset, 3, 'scroll sync offset after the insertion');
        await js(`(() => { const select = gitPane.querySelector('select[name="viewer"]'); select.value = 'unified'; select.dispatchEvent(new Event('change')); })()`);
        assert.equal(await js('gitPane.querySelector(".git-diff").classList.contains("unified")'), true);
        assert.ok(await js('[...gitPane.querySelectorAll(".git-diff-side.unified .git-diff-sign")].some(sign => sign.textContent === "+")'));
        await js(`gitPane.querySelector('[aria-label="Collapse unchanged lines"]').click()`);
        assert.ok(await js('gitPane.querySelectorAll(".git-diff-side.unified .git-diff-fold").length') >= 1);
        await shot('git-diff-unified');
        await js(`(() => { const scroller = gitPane.querySelector('.git-diff-side.unified'); scroller.scrollTop = 0; gitPane.querySelector('.git-diff-side.unified .git-diff-fold').click(); })()`);
        await wait(50);
        assert.equal(await js('gitPane.querySelector(".git-diff-side.unified .git-diff-fold")?.style.top === "0px"'), false);
        await js(`gitPane.querySelector('[aria-label="Collapse unchanged lines"]').click()`);
        await js(`(() => { const select = gitPane.querySelector('select[name="viewer"]'); select.value = 'split'; select.dispatchEvent(new Event('change')); })()`);
        assert.match(await js('JSON.stringify(captureLayout(active.page.firstElementChild))'), /"viewer":"split"/);
        // A deleted file compares against nothing.
        await selectFile('obsolete.txt');
        await until('gitPane.querySelector(".git-diff-heads .git-diff-head:last-child")?.textContent === "Deleted"', 'deleted file');
        await selectFile('src/app.js');
        await until('gitPane.querySelector(".git-diff-summary")?.textContent.includes("3 differences")', 'diff summary again');

        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await typeMessage('Use port 9090 for the dev profile');
          await js('setMaximized(active, gitPane)');
          await wait(200);
          assert.equal(await js('gitPane.querySelector(".git-main").classList.contains("stacked")'), false);
          await shot('git-' + theme + '-wide');
          await js('setMaximized(active)');
          await shot('git-' + theme + '-split');
          win.setSize(700, 560);
          await shot('git-' + theme + '-compact');
          assert.equal(await js('gitPane.querySelector(".git-main").classList.contains("stacked")'), true);
          assert.equal(await js('gitPane.querySelector(".git-diff").classList.contains("unified")'), true, 'narrow diff falls back to unified');
          assert.ok(await js('gitPane.querySelectorAll(".git-diff-slot .git-diff-check").length') >= 1, 'unified rows carry change checkboxes');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        win.setSize(1280, 800);

        // Leave the inserted function in src/app.js out with its checkbox; the file becomes partly included.
        await until('gitPane.querySelectorAll(".git-diff-check").length >= 1', 'change checkboxes');
        const changeBox = n => `gitPane.querySelector('.git-diff-check[aria-label="Include change ${n} of 3"]')`;
        await js(`(() => { ${'const right = gitPane.querySelector(".git-diff-side.right");'} right.scrollTop = 20 * 20; })()`);
        await until(changeBox(2), 'second change checkbox');
        await js(changeBox(2) + '.click()');
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("3 differences, 2 included")', 'included count');
        assert.equal(await js(`gitPane.querySelector('[aria-label="src/app.js, Modified"]').getAttribute('aria-checked')`), 'mixed');
        // Space on the diff toggles the current change, here back on and off again.
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("3 included")', 'space includes');
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("2 included")', 'space excludes');
        await shot('git-partial');
        // Choices survive a refresh.
        await js(`gitPane.querySelector('[aria-label="Refresh"]').click()`);
        await wait(400);
        assert.ok(await js('gitPane.querySelector(".git-diff-summary").textContent.includes("2 included")'), 'exclusion kept across refresh');

        // Leave package-lock.json out, commit the rest, and check what Git recorded.
        await clickBox('webui/src/package-lock.json');
        assert.equal(await js(`gitPane.querySelector('[aria-label="Changes, 5 files"]').getAttribute('aria-checked')`), 'mixed');
        await clickBox('notes.txt');
        await typeMessage('Use port 9090 for the dev profile');
        await js(`gitPane.querySelector('.git-row[aria-label^="webui"]')?.click()`);
        await button('Commit');
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Committed")', 'commit result');
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Use port 9090 for the dev profile');
        assert.deepEqual(git('show', '--name-status', '--format=', 'HEAD').trim().split('\n').sort(),
          ['A\tnotes.txt', 'D\tobsolete.txt', 'M\tapplication-dev.properties', 'M\tsrc/app.js', 'M\twebui/src/proxy.conf.json']);
        // The commit has the modified line and the deletion but not the inserted function, which stays on disk.
        const committedSource = [...source];
        committedSource[12] = changed[12];
        committedSource.splice(45, 1);
        assert.equal(git('show', 'HEAD:src/app.js'), committedSource.join('\n') + '\n');
        assert.equal(await fs.readFile(path.join(repo, 'src', 'app.js'), 'utf8'), changed.join('\n') + '\n');
        assert.deepEqual(git('status', '--porcelain').trim().split('\n').map(line => line.trim()).sort(), ['M src/app.js', 'M webui/src/package-lock.json']);
        await until('gitPane.querySelectorAll(".git-row").length === 3', 'tree after commit');
        assert.equal(await js('gitPane.querySelector(".git-message").value'), '');
        assert.equal(await js('gitPane.querySelector(".widget-status").dataset.tone'), 'notice');
        await shot('git-after-commit');
        // Changes left out earlier are included by default afterwards.
        assert.equal(await js(`gitPane.querySelector('[aria-label="src/app.js, Modified"]').getAttribute('aria-checked')`), 'true', 'leftover changes are included again');
        // "Your version" is editable: typing changes the diff, Ctrl+S saves through the checked write,
        // the revert arrow puts a change back, Ctrl+Z undoes that, and collapsed lines make it read-only.
        await selectFile('src/app.js');
        await until(`gitPane.querySelector('.git-diff-editor:not([hidden])')?.value.includes('value5 = 5;')`, 'editable right side');
        const appFile = path.join(repo, 'src', 'app.js');
        const summaryText = () => js('gitPane.querySelector(".git-diff-summary").textContent');
        const rightHead = () => js('gitPane.querySelector(".git-diff-heads .git-diff-head:last-child").textContent');
        await js(`(() => { const left = gitPane.querySelector('.git-diff-side.left'); left.scrollTop = 0; })()`);
        win.focus();
        win.webContents.focus();
        await js(`(() => {
          const editor = gitPane.querySelector('.git-diff-editor');
          editor.focus({ preventScroll: true });
          const at = editor.value.indexOf('value5 = 5;') + 'value5 = 5;'.length;
          editor.setSelectionRange(at, at);
        })()`);
        await win.webContents.insertText(' // edited');
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("2 differences")', 'edit changes the diff');
        assert.match(await rightHead(), /Unsaved/);
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), true, 'unsaved edits guard closing');
        await shot('git-edit');
        await js(`gitPane.querySelector('.git-diff-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))`);
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Saved app.js")', 'save result');
        assert.match(await fs.readFile(appFile, 'utf8'), /value5 = 5; \/\/ edited/);
        assert.doesNotMatch(await rightHead(), /Unsaved/);
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), false);
        // The watcher refresh after saving keeps the editor and its text.
        await wait(700);
        assert.match(await js('gitPane.querySelector(".git-diff-editor").value'), /value5 = 5; \/\/ edited/);
        await js(`(() => { const left = gitPane.querySelector('.git-diff-side.left'); left.scrollTop = 0; })()`);
        await until(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]')`, 'revert arrow');
        await js(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]').click()`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("1 difference")', 'revert');
        assert.match(await rightHead(), /Unsaved/);
        await js(`gitPane.querySelector('.git-diff-editor').focus({ preventScroll: true })`);
        win.webContents.undo();
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("2 differences")', 'undo revert');
        await js(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]').click()`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("1 difference")', 'revert again');
        await js(`gitPane.querySelector('.git-diff-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))`);
        await until(`!gitPane.querySelector(".git-diff-heads .git-diff-head:last-child").textContent.includes("Unsaved")`, 'save after revert');
        assert.equal(await fs.readFile(appFile, 'utf8'), changed.join('\n') + '\n');
        // Collapsed unchanged lines leave the right side read-only.
        await js(`gitPane.querySelector('[aria-label="Collapse unchanged lines"]').click()`);
        await until('gitPane.querySelector(".git-diff-editor").hidden', 'read-only while collapsed');
        assert.match(await rightHead(), /Read-only/);
        assert.equal(await js('gitPane.querySelectorAll(".git-diff-revert").length'), 0);
        await js(`gitPane.querySelector('[aria-label="Collapse unchanged lines"]').click()`);
        await until('!gitPane.querySelector(".git-diff-editor").hidden', 'editable again');


        // Amend loads the last message.
        await js(`(() => { const box = gitPane.querySelector('.git-amend input'); box.click(); })()`);
        await until('gitPane.querySelector(".git-message").value === "Use port 9090 for the dev profile"', 'amend message');
        await typeMessage('Use port 9090 for the dev profile (amended)');
        assert.equal(await js('[...gitPane.querySelectorAll("button")].some(item => item.textContent === "Amend and Push")'), true);
        await button('Amend Commit');
        await until('gitPane.querySelector(".widget-status").textContent.includes("(amended)")', 'amend result');
        assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');

        // Commit and Push sends the remaining change to the remote.
        // The earlier exclusion is remembered until the file is checked again.
        // Amend took the rest of src/app.js; the excluded package-lock.json is still remembered.
        await until(`gitPane.querySelector('[aria-label="Changes, 1 file"]')?.getAttribute('aria-checked') === 'false'`, 'remembered exclusion ' + JSON.stringify(await rowLabels()));
        await clickBox('webui/src/package-lock.json');
        await typeMessage('Bump the web UI version');
        await button('Commit and Push');
        await until('gitPane.querySelector(".widget-status").textContent.includes("Pushed to origin/develop")', 'push result');
        assert.equal(execFileSync('git', ['-C', remote, 'log', '-1', '--format=%s', 'develop'], { encoding: 'utf8' }).trim(), 'Bump the web UI version');
        assert.equal(git('show', 'HEAD:src/app.js'), changed.join('\n') + '\n');
        await until('gitPane.querySelector(".widget-state:not([hidden])") || gitPane.querySelectorAll(".git-row").length === 0', 'clean tree');

        // Phase 7: another clone pushes work; Fetch shows it as behind, Update Project merges it while
        // keeping a local change, a conflicting update stops with a banner, and Abort undoes it.
        const other = path.join(temporary, 'other');
        execFileSync('git', ['clone', '-q', '-b', 'develop', '-c', 'core.autocrlf=false', remote, other], { windowsHide: true });
        const theirs = (...args) => execFileSync('git', ['-C', other, ...args], { windowsHide: true, encoding: 'utf8' });
        theirs('config', 'user.name', 'Teammate');
        theirs('config', 'user.email', 'teammate@example.invalid');
        await fs.writeFile(path.join(other, 'CHANGELOG.md'), '# Changes\n');
        theirs('add', '.');
        theirs('commit', '-q', '-m', 'Add a changelog');
        theirs('push', '-q');
        const status = () => js('gitPane.querySelector(".widget-status").textContent');
        await js(`gitPane.querySelector('[aria-label="Fetch"]').click()`);
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Fetched")', 'fetch result');
        assert.equal(await status(), 'Fetched · 1 reference updated.');
        await until('gitPane.querySelector(".git-sync").textContent === "↓1"', 'behind count');
        await write('application-dev.properties', 'server.port=9091\n');
        await until(`gitPane.querySelector('[aria-label="application-dev.properties, Modified"]')`, 'local change');
        await js(`gitPane.querySelector('.git-tree').dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', ctrlKey: true, bubbles: true, cancelable: true }))`);
        await until('!gitPane.querySelector(".git-update-panel").hidden', 'update panel from Ctrl+T');
        assert.match(await js('gitPane.querySelector(".git-update-target").textContent'), /origin\/develop into develop/);
        await shot('git-update-panel');
        await js(`[...gitPane.querySelectorAll('.git-update-panel button')].find(item => item.textContent === 'Update').click()`);
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Merged")', 'update result');
        assert.equal(await status(), 'Merged from origin/develop · 1 new commit.');
        assert.equal(await fs.readFile(path.join(repo, 'CHANGELOG.md'), 'utf8'), '# Changes\n');
        assert.equal(await fs.readFile(path.join(repo, 'application-dev.properties'), 'utf8'), 'server.port=9091\n');
        assert.equal(await js('gitPane.querySelector(".git-progress").hidden'), true);
        git('checkout', '-q', '--', 'application-dev.properties');

        // Both sides change the same line: the update stops, the banner explains, Abort restores.
        theirs('pull', '-q');
        await fs.writeFile(path.join(other, 'CHANGELOG.md'), '# Changes\n\nTheirs.\n');
        theirs('commit', '-q', '-am', 'Their changelog');
        theirs('push', '-q');
        await write('CHANGELOG.md', '# Changes\n\nMine.\n');
        git('commit', '-q', '-am', 'My changelog');
        await js(`gitPane.querySelector('[aria-label="Update Project… (Ctrl+T)"]').click()`);
        await until('!gitPane.querySelector(".git-update-panel").hidden', 'update panel');
        await js(`[...gitPane.querySelectorAll('.git-update-panel button')].find(item => item.textContent === 'Update').click()`);
        await until('!gitPane.querySelector(".git-banner").hidden', 'conflict banner');
        assert.match(await js('gitPane.querySelector(".git-banner-text").textContent'), /^Merge in progress · 1 conflict\./);
        assert.equal(await js(`[...gitPane.querySelectorAll('.git-banner button')].find(item => item.textContent === 'Continue').disabled`), true);
        assert.match(await status(), /Merge stopped on conflicts/);
        assert.equal(await js('gitPane.querySelector(\'[aria-label="Update Project… (Ctrl+T)"]\').disabled'), true);
        await js(`$('theme').value = 'midnight'; $('theme').dispatchEvent(new Event('change'));`);
        await shot('git-conflict-banner');
        await js(`[...gitPane.querySelectorAll('.git-banner button')].find(item => item.textContent === 'Abort…').click()`);
        await until('gitPane.querySelector(".git-banner").hidden', 'abort');
        assert.equal(await fs.readFile(path.join(repo, 'CHANGELOG.md'), 'utf8'), '# Changes\n\nMine.\n');

        // The console lists the mutating commands with their output.
        await js(`$('theme').value = 'light'; $('theme').dispatchEvent(new Event('change'));`);
        await js(`gitPane.querySelector('[aria-label="Git Console"]').click()`);
        await until('gitPane.querySelectorAll(".git-console-entry").length >= 4', 'console entries');
        const commands = await js('[...gitPane.querySelectorAll(".git-console-command span:last-child")].map(item => item.textContent)');
        assert.ok(commands.some(command => command.startsWith('git fetch --all --prune')), JSON.stringify(commands));
        assert.ok(commands.some(command => command.startsWith('git merge --no-edit --autostash')));
        assert.ok(commands.some(command => command === 'git -c core.editor=: merge --abort'));
        assert.ok(await js('gitPane.querySelector(\'.git-console-entry[data-ok="false"]\') !== null'), 'the conflicting merge is marked failed');
        await shot('git-console');
        await js(`gitPane.querySelector('[aria-label="Close console"]').click()`);
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        // Back in step with the remote for the steps that follow.
        git('reset', '-q', '--hard', 'origin/develop');
        await until('gitPane.querySelector(".widget-state:not([hidden])") || gitPane.querySelectorAll(".git-row").length === 0', 'clean tree after update');

        // Phase 8: the branch popup lists Recent, Local and Remote with folders, filters by search,
        // creates and checks out branches, keeps favourites first and deletes with confirmation.
        git('branch', 'fix/login');
        git('branch', 'fix/report');
        git('branch', 'release/2.0');
        const popup = 'document.getElementById(gitPane.dataset.id + "-branches")';
        const optionKeys = () => js(`[...${popup}.querySelectorAll('[role="option"]')].map(row => row.dataset.key)`);
        const openBranches = async () => {
          await js(`gitPane.querySelector('.git-branch').click()`);
          await until(`${popup}.matches(':popover-open') && !!${popup}.querySelector('[data-key="local:develop"]')`, 'branch popup');
        };
        const pick = key => js(`${popup}.querySelector('[data-key=${JSON.stringify(key)}]').click()`);
        const menuItem = label => js(`[...document.querySelectorAll('.git-branch-menu button')].find(item => item.textContent === ${JSON.stringify(label)}).click()`);
        await openBranches();
        assert.equal(await js(`gitPane.querySelector('.git-branch').getAttribute('aria-expanded')`), 'true');
        assert.equal(await js(`${popup}.querySelector('[data-key="local:develop"]').dataset.current`), 'true');
        const keys = await optionKeys();
        assert.deepEqual(keys.slice(0, 6), ['action:update', 'action:commit', 'action:push', 'action:new', 'action:worktree', 'action:revision']);
        assert.ok(keys.includes('folder:local:fix') && keys.includes('local:fix/login') && keys.includes('remote:origin/develop'), JSON.stringify(keys));
        await shot('git-branches');
        await js(`(() => { const input = ${popup}.querySelector('input'); input.value = 'login'; input.dispatchEvent(new Event('input')); })()`);
        await until(`${popup}.querySelector('[data-key="local:fix/login"] mark')?.textContent === 'login'`, 'search highlight');
        assert.deepEqual(await optionKeys(), ['local:fix/login']);
        await shot('git-branches-search');

        // Ctrl+Alt+N opens New Branch; Create checks it out.
        await js(`(() => { const input = ${popup}.querySelector('input'); input.value = ''; input.dispatchEvent(new Event('input')); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })); })()`);
        await until(`!!${popup}.querySelector('.git-branches-form')`, 'new branch form');
        await js(`(() => { const input = ${popup}.querySelector('.git-branches-form input.mono'); input.value = 'fix/login'; input.dispatchEvent(new Event('input')); })()`);
        assert.match(await js(`${popup}.querySelector('.form-status').textContent`), /already exists/);
        await js(`(() => { const input = ${popup}.querySelector('.git-branches-form input.mono'); input.value = 'feature/ledger'; input.dispatchEvent(new Event('input')); })()`);
        await js(`$('theme').value = 'midnight'; $('theme').dispatchEvent(new Event('change'));`);
        await shot('git-branch-new');
        await js(`[...${popup}.querySelectorAll('button')].find(item => item.textContent === 'Create').click()`);
        await until('gitPane.querySelector(".widget-status").textContent === "Created and checked out feature/ledger."', 'branch created');
        assert.equal(git('branch', '--show-current').trim(), 'feature/ledger');
        await until(`gitPane.querySelector('.git-branch').textContent === 'feature/ledger'`, 'header branch');
        assert.equal(await js(`${popup}.matches(':popover-open')`), false);

        // The submenu checks out another branch; Recent lists the branch just left.
        await js(`$('theme').value = 'light'; $('theme').dispatchEvent(new Event('change'));`);
        await openBranches();
        assert.equal((await optionKeys()).filter(key => key.startsWith('recent:'))[0], 'recent:develop');
        await pick('local:develop');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'branch submenu');
        const items = await js(`[...document.querySelectorAll('.git-branch-menu button')].map(item => item.textContent + (item.disabled ? ' (off)' : ''))`);
        assert.deepEqual(items, ['Checkout', 'New Branch from \u2018develop\u2019…', 'Checkout and Rebase onto \u2018feature/ledger\u2019', 'Compare with \u2018feature/ledger\u2019',
          'Rebase \u2018feature/ledger\u2019 onto \u2018develop\u2019', 'Merge \u2018develop\u2019 into \u2018feature/ledger\u2019', 'Update', 'Push', 'Rename…', 'Add to Favourites', 'Delete']);
        await shot('git-branch-menu');
        await menuItem('Checkout');
        await until(`gitPane.querySelector('.git-branch').textContent === 'develop'`, 'checkout from submenu');

        // A star keeps a branch first in its section, saved by name in the layout.
        await openBranches();
        await js(`${popup}.querySelector('[data-key="local:release/2.0"] .git-branch-star').click()`);
        await until(`${popup}.querySelector('[data-key="local:release/2.0"] .git-branch-star').dataset.on === 'true'`, 'favourite');
        const ordered = (await optionKeys()).filter(key => key.startsWith('local:') || key.startsWith('folder:local'));
        assert.equal(ordered[0], 'local:release/2.0');
        assert.deepEqual(await js('workspaceWidgets.get(gitPane).record.config.favorites'), ['release/2.0']);

        // Delete asks first (stubbed to confirm) and the branch leaves the list.
        await pick('local:feature/ledger');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'submenu for delete');
        await menuItem('Delete');
        await until('gitPane.querySelector(".widget-status").textContent === "Deleted feature/ledger."', 'branch deleted');
        assert.equal(git('branch', '--list', 'feature/ledger').trim(), '');
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);

        // A change on disk refreshes the tree through the watcher; Rollback restores it.
        await write('README.md', '# Finance\n\nChanged.\n');
        await until(`gitPane.querySelector('[aria-label="README.md, Modified"]')`, 'watcher refresh');
        await js(`gitPane.querySelector('[aria-label="README.md, Modified"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
        await button('Rollback…');
        await until(`!gitPane.querySelector('[aria-label="README.md, Modified"]')`, 'rollback');
        assert.equal(await fs.readFile(path.join(repo, 'README.md'), 'utf8'), '# Finance\n');

        // The block survives a layout round trip and reopens the same repository.
        const saved = await js('JSON.stringify(captureLayout(active.page.firstElementChild))');
        assert.match(saved, /"type":"git"/);
        assert.ok(saved.includes(JSON.stringify(repo).slice(1, -1)));
        assert.ok(!saved.includes('Bump the web UI version'));
        await js('closePane(active, gitPane)');
        assert.equal(await js('[...active.page.querySelectorAll(".pane")].some(pane => pane.classList.contains("git-block"))'), false);

        // Lifecycle: closing releases the watcher; a hidden block holds none; reopening, closing while
        // loading and repeating it leave no watchers, leases or jobs behind.
        const idle = () => { const stats = gitService.stats(); return stats.watchers === 0 && stats.leases === 0 && stats.jobs === 0; };
        const settleStats = async (test, label) => {
          for (let i = 0; i < 100; i++) { if (test(gitService.stats())) return; await wait(50); }
          assert.fail(label + ': ' + JSON.stringify(gitService.stats()));
        };
        await settleStats(() => idle(), 'released after close');
        await js(`openGitWidget(active, ${JSON.stringify(repo)}); window.gitPane = active.current`);
        await until('gitPane.querySelector(".widget-status").textContent.includes("No local changes")', 'reopened block');
        await settleStats(stats => stats.watchers === 1 && stats.leases === 1, 'one watcher while visible');
        await js('window.gitTab = active; addTab(); 0');
        await settleStats(stats => stats.watchers === 0 && stats.leases === 0, 'hidden block releases its watcher');
        await js('activate(gitTab); 0');
        await settleStats(stats => stats.watchers === 1 && stats.leases === 1, 'watcher again when shown');
        await js('closePane(active, gitPane)');
        for (let round = 0; round < 6; round++) {
          await js(`openGitWidget(active, ${JSON.stringify(repo)}); closePane(active, active.current); 0`);
          if (round % 2) await wait(120);
        }
        await settleStats(() => idle(), 'nothing left after repeated open and close');
        assert.equal(await js('[...document.querySelectorAll(".pane.git-block")].length'), 0);
        assert.equal(await js('dirtyFilePanes.size'), 0);
        console.log('PASS git folder access, tree, include checkboxes, partial commit, editing and revert, commit, amend, commit and push, fetch, update, conflict abort, console, branch popup, watcher, rollback, layout, lifecycle and disposal');
        win.close();
      } catch (error) {
        console.error(error);
        app.exit(1);
      } finally {
        await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      }
    });
  });
  // The Git service's counters, for the lifecycle checks; main.js loads this module through require.
  const gitModulePath = require.resolve('../src/main/git');
  const registerGitService = require(gitModulePath);
  require.cache[gitModulePath].exports = Object.assign((...args) => (gitService = registerGitService(...args)), registerGitService);
  require('../main');
})().catch(error => { console.error(error); app.exit(1); });
