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
// App shortcuts use Cmd on macOS and Ctrl elsewhere (primaryKey in chrome.js).
const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey';
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

let gitService;

(async () => {
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-')));
  const repo = path.join(temporary, 'finance');
  const remote = path.join(temporary, 'remote.git');
  // macOS captures go to their own folder so the Windows references stay intact.
  const shots = path.join(__dirname, '..', 'screenshots', ...(process.platform === 'darwin' ? ['macos', 'git'] : ['git']));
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
    const js = source => win.webContents.executeJavaScript(source).catch(error => { throw new Error(error.message + ' | ' + String(source).slice(0, 300)); });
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
    const button = label => js(`[...gitPane.querySelectorAll('button:not(.ui-segmented button)')].find(item => item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`);
    const typeMessage = text => js(`(() => { const box = gitPane.querySelector('.git-message'); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input')); })()`);

    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        // macOS keeps a window started from a script in the background, where text edits made through
        // execCommand (and so their undo history) do not apply. Bring the app forward.
        if (process.platform === 'darwin') app.focus({ steal: true });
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
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', code: 'F7', bubbles: true }))`);
        assert.match(await summary(), /^Change 2 of 3/);
        await until('gitPane.querySelectorAll(".git-diff-side.right .git-diff-line[data-kind=added]").length >= 3', 'inserted lines');
        await js(`gitPane.querySelector('.git-diff-side.right').dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', code: 'F7', shiftKey: true, bubbles: true }))`);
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
        // The diff may still be easing to the first change, so the scroll is set until it holds.
        await until(`(() => { if (${changeBox(2)}) return true; gitPane.querySelector('.git-diff-side.right').scrollTop = 400; return false; })()`, 'second change checkbox');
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
        await js(`gitPane.querySelector('.git-diff-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ${primary}: true, bubbles: true, cancelable: true }))`);
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Saved app.js")', 'save result');
        assert.match(await fs.readFile(appFile, 'utf8'), /value5 = 5; \/\/ edited/);
        assert.doesNotMatch(await rightHead(), /Unsaved/);
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), false);
        // The watcher refresh after saving keeps the editor and its text.
        // macOS file events (FSEvents) arrive in batches, so the refresh comes later there.
        await wait(process.platform === 'darwin' ? 2500 : 700);
        assert.match(await js('gitPane.querySelector(".git-diff-editor").value'), /value5 = 5; \/\/ edited/);
        await js(`(() => { const left = gitPane.querySelector('.git-diff-side.left'); left.scrollTop = 0; })()`);
        await until(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]')`, 'revert arrow');
        // The revert uses execCommand so it can be undone, which needs a focused document. A click gives the
        // window focus; here another app may hold it, so take it back first.
        app.focus({ steal: true });
        win.focus();
        win.webContents.focus();
        const beforeRevert = await js('gitPane.querySelector(".git-diff-editor").value');
        await js(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]').click()`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("1 difference")', 'revert');
        assert.match(await rightHead(), /Unsaved/);
        await js(`gitPane.querySelector('.git-diff-editor').focus({ preventScroll: true })`);
        // The revert goes through the editing commands, so the undo shortcut undoes it. Chromium runs those
        // commands only while the window has OS focus; without it the edit is not undoable. On macOS the
        // textarea's undo history is gone after the revert in this run even with focus (docs/plans/MACOS-PLAN.md,
        // step 8). In both cases the text is put back directly and the undo check is reported as skipped.
        if (process.platform !== 'darwin' && await js('document.hasFocus()')) {
          win.webContents.undo();
        } else {
          console.log('SKIP undo after revert: ' + (process.platform === 'darwin' ? 'unverified on macOS' : 'the window does not have OS focus'));
          await js(`(() => { const editor = gitPane.querySelector('.git-diff-editor'); editor.value = ${JSON.stringify(beforeRevert)}; editor.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        }
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("2 differences")', 'undo revert');
        await js(`gitPane.querySelector('.git-diff-revert[aria-label="Revert change 1 of 2"]').click()`);
        await until('gitPane.querySelector(".git-diff-summary").textContent.includes("1 difference")', 'revert again');
        await js(`gitPane.querySelector('.git-diff-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ${primary}: true, bubbles: true, cancelable: true }))`);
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
        // The run light as it changes; an ending clears itself, so it is recorded rather than read.
        await js(`window.gitRuns = []; new MutationObserver(() => gitRuns.push(gitPane.dataset.run || '')).observe(gitPane, { attributes: true, attributeFilter: ['data-run'] }); 0`);
        const runs = async () => (await js('gitRuns.splice(0)')).filter(Boolean);
        await button('Commit and Push');
        // The commit is made first; Push Commits then shows where it goes and what will be sent.
        await until('document.querySelector("dialog.git-push[open] .git-push-commit")', 'push dialog');
        assert.deepEqual(await runs(), ['running', 'ok']);
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Bump the web UI version');
        assert.equal(await js('document.querySelector("dialog.git-push .git-push-target").textContent'), 'develop→origin/develop');
        const pushing = await js('[...document.querySelectorAll("dialog.git-push .git-push-subject")].map(node => node.textContent)');
        assert.equal(pushing[0], 'Bump the web UI version');
        await until('[...document.querySelectorAll("dialog.git-push .git-log-file")].some(node => node.title.startsWith("webui/src/package-lock.json"))', 'push dialog files');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await shot('git-push-' + theme);
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        assert.equal(execFileSync('git', ['-C', remote, 'log', '-1', '--format=%s', 'develop'], { encoding: 'utf8' }).trim() === 'Bump the web UI version', false, 'nothing pushed before confirming');
        await js('document.querySelector("dialog.git-push button.primary").click()');
        await until('gitPane.querySelector(".widget-status").textContent.includes("Pushed to origin/develop")', 'push result');
        assert.deepEqual(await runs(), ['running', 'ok']);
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
        assert.deepEqual(await runs(), ['running', 'ok']);
        await until('gitPane.querySelector(".git-sync").textContent === "↓1"', 'behind count');
        await write('application-dev.properties', 'server.port=9091\n');
        await until(`gitPane.querySelector('[aria-label="application-dev.properties, Modified"]')`, 'local change');
        await js(`gitPane.querySelector('.git-tree').dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', ${primary}: true, bubbles: true, cancelable: true }))`);
        await until('!gitPane.querySelector(".git-update-panel").hidden', 'update panel from Ctrl+T');
        assert.match(await js('gitPane.querySelector(".git-update-target").textContent'), /origin\/develop into develop/);
        // One main button: Commit steps back while the panel shows Update, and Cancel is quiet.
        assert.deepEqual(await js(`[...gitPane.querySelectorAll('.git-update-panel .widget-setting-actions button, .git-commit-actions button')].map(item => item.className)`), ['primary', 'quiet', '', '']);
        assert.equal(await js('gitPane.querySelector(".git-amend input").getAttribute("role")'), 'switch');
        await shot('git-update-panel');
        await js(`[...gitPane.querySelectorAll('.git-update-panel button')].find(item => item.textContent === 'Update').click()`);
        await until('gitPane.querySelector(".widget-status").textContent.startsWith("Merged")', 'update result');
        assert.equal(await status(), 'Merged from origin/develop · 1 new commit.');
        assert.equal(await js('gitPane.querySelector(".git-commit-actions button").className'), 'primary');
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
        await js(`gitPane.querySelector('[aria-label="Update Project…"]').click()`);
        await until('!gitPane.querySelector(".git-update-panel").hidden', 'update panel');
        await js(`[...gitPane.querySelectorAll('.git-update-panel button')].find(item => item.textContent === 'Update').click()`);
        await until('!gitPane.querySelector(".git-banner").hidden', 'conflict banner');
        assert.match(await js('gitPane.querySelector(".git-banner-text").textContent'), /^Merge in progress · 1 conflict\./);
        // The update before this one ended well; this one needs the user, so it ends as a failure.
        assert.equal((await runs()).at(-1), 'fail');
        assert.deepEqual(await js(`(() => {
          const view = gitPane.querySelector('.git-tree');
          const highlight = view.querySelector('.file-canvas');
          view.dispatchEvent(new PointerEvent('pointermove', { clientY: highlight.getBoundingClientRect().top + 24 + 12 }));
          const shown = [highlight.style.getPropertyValue('--glide-y'), highlight.style.getPropertyValue('--glide-h')];
          view.dispatchEvent(new PointerEvent('pointerleave'));
          return [...shown, highlight.style.getPropertyValue('--glide-h')];
        })()`), ['24px', '24px', '0px']);
        assert.equal(await js(`[...gitPane.querySelectorAll('.git-banner button')].find(item => item.textContent === 'Continue').disabled`), true);
        assert.match(await status(), /Merge stopped on conflicts/);
        assert.equal(await js('gitPane.querySelector(\'[aria-label="Update Project…"]\').disabled'), true);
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

        // Phase 10: a merge stops on a both-modified file and a file deleted by them. Accept Theirs
        // removes the deleted one; the merge view starts with each one-sided change applied, takes your
        // conflicting line, appends theirs, keeps a typed edit, and Apply resolves the file for Continue.
        const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'];
        const lines = words.map(word => `export const ${word} = '${word}';`);
        await write('src/merge.js', lines.join('\n') + '\n');
        await write('src/drop.txt', 'drop\n');
        git('add', '.');
        git('commit', '-q', '-m', 'Add merge fixtures');
        git('switch', '-q', '-c', 'feature/merge');
        const theirsLines = [...lines];
        theirsLines[0] = "export const alpha = 'ALPHA';";
        theirsLines[5] = "export const zeta = 'zeta theirs';";
        await write('src/merge.js', theirsLines.join('\n') + '\n');
        git('rm', '-q', 'src/drop.txt');
        git('commit', '-q', '-am', 'Their merge changes');
        git('switch', '-q', 'develop');
        const yoursLines = [...lines];
        yoursLines[9] = "export const kappa = 'kappa mine';";
        yoursLines[5] = "export const zeta = 'zeta mine';";
        await write('src/merge.js', yoursLines.join('\n') + '\n');
        await write('src/drop.txt', 'drop mine\n');
        git('commit', '-q', '-am', 'My merge changes');
        try { git('merge', '-q', 'feature/merge'); } catch {}
        await until('gitPane.querySelector(".git-banner-text")?.textContent.startsWith("Merge in progress · 2 conflicts")', 'merge conflicts banner');
        const conflictRows = (await rowLabels()).filter(label => /Both|Deleted by/.test(label));
        assert.deepEqual(conflictRows.sort(), ['src/drop.txt, Deleted by them', 'src/merge.js, Both modified']);
        const stateButton = label => js(`[...gitPane.querySelectorAll('.git-diff .widget-state button')].find(item => item.textContent === ${JSON.stringify(label)}).click()`);
        await selectFile('src/drop.txt');
        await until(`gitPane.querySelector('.git-diff .widget-state:not([hidden])')?.textContent.includes('Deleted by them · drop.txt')`, 'deleted conflict state');
        // A file one side deleted can be merged too (the deleted side shows empty); here it takes theirs whole.
        await until(`[...gitPane.querySelectorAll('.git-diff .widget-state button')].some(item => item.textContent === 'Merge…')`, 'merge offered for a deleted side');
        await stateButton('Accept Theirs…');
        await until(`gitPane.querySelector('.git-row[aria-label="src/drop.txt, Deleted"]')`, 'deleted file resolved and staged');
        await assert.rejects(fs.access(path.join(repo, 'src', 'drop.txt')));
        await selectFile('src/merge.js');
        await until(`gitPane.querySelector('.git-diff .widget-state:not([hidden])')?.textContent.includes('Both modified · merge.js')`, 'conflict state');
        assert.match(await js(`gitPane.querySelector('.git-diff .widget-state').textContent`), /Yours: develop · Theirs: feature\/merge \([0-9a-f]{7}\)/);
        await until(`[...gitPane.querySelectorAll('.git-diff .widget-state button')].some(item => item.textContent === 'Merge…')`, 'merge action');
        await shot('git-conflict-state');
        await js('setMaximized(active, gitPane)');
        await stateButton('Merge…');
        await until('!gitPane.querySelector(".git-merge").hidden && gitPane.querySelectorAll(".git-merge .git-diff-side.result .git-diff-line").length >= 10', 'merge view');
        const mergeSummary = () => js('gitPane.querySelector(".git-merge .git-diff-summary").textContent');
        const result = () => js('gitPane.querySelector(".git-merge .git-diff-editor").value');
        assert.match(await mergeSummary(), /1 conflict left · 3 changes/);
        assert.match(await result(), /'ALPHA'/, 'their one-sided change is applied');
        assert.match(await result(), /'kappa mine'/, 'your one-sided change is applied');
        assert.match(await result(), /export const zeta = 'zeta';/, 'the conflict starts at the base');
        assert.equal(await js('gitPane.querySelectorAll(".git-merge .git-merge-buttons").length'), 2);
        assert.ok(await js('gitPane.querySelectorAll(".git-merge .git-diff-bands path[data-kind=conflict]").length') >= 2);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await shot('git-merge-' + theme + '-wide');
        }
        assert.equal(await js('gitPane.querySelector(".git-merge").classList.contains("narrow")'), false);
        await js('setMaximized(active)');
        win.setSize(700, 560);
        await until('gitPane.querySelector(".git-merge").classList.contains("narrow")', 'narrow merge view');
        await shot('git-merge-compact');
        await js(`gitPane.querySelector('.git-merge-reference button[data-value="theirs"]').click()`);
        await until(`getComputedStyle(gitPane.querySelector('.git-merge .git-diff-side.yours')).display === 'none' && getComputedStyle(gitPane.querySelector('.git-merge .git-diff-side.theirs')).display !== 'none'`, 'narrow shows theirs');
        await js(`gitPane.querySelector('.git-merge-reference button[data-value="yours"]').click()`);
        win.setSize(1280, 800);
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        await js('setMaximized(active, gitPane)');
        await until('!gitPane.querySelector(".git-merge").classList.contains("narrow")', 'wide merge view');
        await until('gitPane.querySelector(".git-merge-buttons.yours")', 'merge arrows');
        await js(`gitPane.querySelector('.git-merge-buttons.yours .git-merge-action:last-child').click()`);
        assert.match(await mergeSummary(), /All conflicts resolved/);
        assert.match(await result(), /'zeta mine'/);
        // Undo (the text going back to what it was) brings the conflict back; redo resolves it again.
        const setResult = text => js(`(() => { const box = gitPane.querySelector('.git-merge .git-diff-editor'); box.value = ${JSON.stringify('')} + ${'__TEXT__'}; box.dispatchEvent(new Event('input')); })()`.replace('__TEXT__', JSON.stringify(text)));
        const taken = await result();
        await setResult(taken.replace("'zeta mine'", "'zeta'"));
        await until(`gitPane.querySelector('.git-merge .git-diff-summary').textContent.includes('1 conflict left')`, 'undo restores the conflict');
        await setResult(taken);
        await until(`gitPane.querySelector('.git-merge .git-diff-summary').textContent.includes('All conflicts resolved')`, 'redo resolves it again');
        // The other side's arrow turns into + (append) on the next frame.
        await until(`gitPane.querySelector('.git-merge-buttons.theirs .git-merge-action')?.textContent === '+' && !gitPane.querySelector('.git-merge-buttons.yours')`, 'append arrow');
        await js(`gitPane.querySelector('.git-merge-buttons.theirs .git-merge-action').click()`);
        assert.match(await result(), /'zeta mine';\nexport const zeta = 'zeta theirs';/);
        await js(`(() => { const box = gitPane.querySelector('.git-merge .git-diff-editor'); box.value = box.value.replace("'iota'", "'iota edited'"); box.dispatchEvent(new Event('input')); })()`);
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), true);
        await wait(250);
        assert.match(await js('gitPane.querySelector(".git-merge-heads .result").textContent'), /Unsaved/);
        await shot('git-merge-resolved');
        await js(`[...gitPane.querySelectorAll('.git-merge-bar button')].find(item => item.textContent === 'Apply').click()`);
        await until('gitPane.querySelector(".git-merge").hidden', 'merge applied');
        await js('setMaximized(active)');
        assert.equal(await status(), 'Resolved merge.js.');
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), false);
        const merged = await fs.readFile(path.join(repo, 'src', 'merge.js'), 'utf8');
        assert.equal(merged, [theirsLines[0], ...lines.slice(1, 5), yoursLines[5], theirsLines[5], lines[6], lines[7], "export const iota = 'iota edited';", yoursLines[9]].join('\n') + '\n');
        assert.equal(git('ls-files', '-u').trim(), '');
        await until(`[...gitPane.querySelectorAll('.git-banner button')].find(item => item.textContent === 'Continue')?.disabled === false`, 'continue enabled');
        await js(`[...gitPane.querySelectorAll('.git-banner button')].find(item => item.textContent === 'Continue').click()`);
        await until('gitPane.querySelector(".git-banner").hidden', 'merge continued');
        assert.match(git('log', '-1', '--format=%s'), /^Merge branch 'feature\/merge'/);
        git('reset', '-q', '--hard', 'origin/develop');
        git('branch', '-q', '-D', 'feature/merge');
        await until('gitPane.querySelector(".widget-state:not([hidden])") || gitPane.querySelectorAll(".git-row").length === 0', 'clean tree after the merge');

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
        assert.deepEqual(keys.slice(0, 8), ['action:update', 'action:commit', 'action:push', 'action:stash', 'action:unstash', 'action:new', 'action:worktree', 'action:revision']);
        assert.ok(keys.includes('folder:local:fix') && keys.includes('local:fix/login') && keys.includes('remote:origin/develop'), JSON.stringify(keys));
        await shot('git-branches');
        await js(`(() => { const input = ${popup}.querySelector('input'); input.value = 'login'; input.dispatchEvent(new Event('input')); })()`);
        await until(`${popup}.querySelector('[data-key="local:fix/login"] mark')?.textContent === 'login'`, 'search highlight');
        assert.deepEqual(await optionKeys(), ['local:fix/login']);
        await shot('git-branches-search');

        // Ctrl+Alt+N opens New Branch; Create checks it out.
        await js(`(() => { const input = ${popup}.querySelector('input'); input.value = ''; input.dispatchEvent(new Event('input')); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ${primary}: true, altKey: true, bubbles: true, cancelable: true })); })()`);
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
          'Rebase \u2018feature/ledger\u2019 onto \u2018develop\u2019', 'Merge \u2018develop\u2019 into \u2018feature/ledger\u2019', 'Show Diff with Working Tree', 'Update', 'Push…', 'Rename…', 'Add to Favourites', 'Delete']);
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

        // Phase 9: the Log view lists history with its graph and refs, filters it, pages past 500
        // commits, shows a commit's files and diff, and runs New Tag, Cherry-pick, Revert, Reset and
        // Compare with Local from the commit menu.
        git('switch', '-q', '-c', 'pick');
        await write('picked.txt', 'picked\n');
        git('add', 'picked.txt');
        git('commit', '-q', '-m', 'Pick me');
        git('switch', '-q', 'fix/login');
        await write('login.txt', 'login\n');
        git('add', 'login.txt');
        git('commit', '-q', '-m', 'Fix login');
        git('switch', '-q', 'develop');
        git('merge', '-q', '--no-ff', '--no-edit', 'fix/login', '-m', 'Merge fix/login');
        let stream = '';
        for (let n = 1; n <= 520; n++) {
          const text = 'bulk ' + n + '\n';
          const message = 'Bulk commit ' + n;
          stream += 'commit refs/heads/history\ncommitter Bot <bot@example.invalid> ' + (1700000000 + n) + ' +0000\ndata ' + Buffer.byteLength(message) + '\n' + message + '\n'
            + (n === 1 ? 'from refs/heads/develop^0\n' : '') + 'M 644 inline bulk.txt\ndata ' + Buffer.byteLength(text) + '\n' + text + '\n';
        }
        execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: stream, windowsHide: true });
        const logRow = subject => `[...gitPane.querySelectorAll('.git-log-row')].find(row => row.querySelector('.git-log-text')?.textContent === ${JSON.stringify(subject)})`;
        const logMenu = async subject => {
          for (let i = 0; i < 100 && !await js(`!!${logRow(subject)}`); i++) await wait(50);
          assert.ok(await js(`!!${logRow(subject)}`), 'row ' + subject + ': ' + await js(`[...gitPane.querySelectorAll('.git-log-row .git-log-text')].slice(0, 8).map(item => item.textContent).join(' | ') + ' @' + gitPane.querySelector('.git-log-scroll').scrollTop`));
          await js(`(() => { const row = ${logRow(subject)}; const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 40, clientY: box.top + 8 })); })()`);
          await until(`document.getElementById('widget-menu').matches(':popover-open')`, 'commit menu');
        };
        const logMenuItem = label => js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent === ${JSON.stringify(label)}).click()`);
        const setFilter = (name, value) => js(`(() => { const field = gitPane.querySelector('.git-log-filters [name=${JSON.stringify(name)}]'); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input')); })()`);

        await js(`gitPane.querySelector('.git-views [data-value="log"]').click()`);
        await until(`${logRow('Merge fix/login')}`, 'log rows');
        assert.equal(await js('gitPane.querySelector(".git-main").hidden'), true);
        assert.equal(await js(`gitPane.querySelector('[data-icon="undo"]').hidden`), true, 'commit tools hide in the Log');
        assert.equal(await js(`${logRow('Merge fix/login')}.querySelector('.git-ref[data-current]').textContent`), 'develop');
        assert.ok(await js(`${logRow('Merge fix/login')}.querySelector('.git-graph circle.merge')`), 'merge dot');
        assert.ok(await js(`gitPane.querySelectorAll('.git-log-row .git-graph line').length`) >= 4, 'graph lines');
        // The newest commit is selected and its details, files and diff load.
        await until(`gitPane.querySelector('.git-log-title strong')?.textContent === 'Merge fix/login'`, 'merge details');
        await until(`/against the first parent/.test(gitPane.querySelector('.git-log-files-head').textContent)`, 'merge files');
        await until(`gitPane.querySelector('.git-log-file')?.getAttribute('aria-label') === 'login.txt, Added'`, 'changed files');
        await until(`gitPane.querySelector('.git-log-diff .git-diff-heads .git-diff-head')?.textContent === 'New file · login.txt'`, 'commit diff');
        // Selecting another commit shows its details; arrow keys move the selection.
        await js(`${logRow('Fix login')}.click()`);
        await until(`gitPane.querySelector('.git-log-title strong')?.textContent === 'Fix login'`, 'commit details');
        await js(`gitPane.querySelector('.git-log-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`);
        await until(`gitPane.querySelector('.git-log-title strong')?.textContent === 'Merge fix/login'`, 'arrow keys');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await js('setMaximized(active, gitPane)');
          await wait(200);
          assert.equal(await js('gitPane.querySelector(".git-log-main").classList.contains("stacked")'), false);
          await shot('git-log-' + theme + '-wide');
          await js('setMaximized(active)');
          win.setSize(700, 560);
          await wait(200);
          assert.equal(await js('gitPane.querySelector(".git-log-main").classList.contains("stacked")'), true);
          await shot('git-log-' + theme + '-compact');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        win.setSize(1280, 800);

        // Filters: text hides the graph, author and path narrow the list, and Clear Filters resets.
        await setFilter('log-text', 'merge FIX');
        await until(`gitPane.querySelectorAll('.git-log-row').length === 1 && gitPane.querySelector('.git-log').classList.contains('no-graph')`, 'text filter');
        await setFilter('log-text', '');
        await setFilter('log-author', 'nobody at all');
        await until(`gitPane.querySelector('.git-log-list .widget-state:not([hidden])')?.textContent.includes('No matching commits')`, 'no matches');
        await shot('git-log-no-matches');
        await button('Clear Filters');
        await until(`${logRow('Merge fix/login')} && !gitPane.querySelector('.git-log').classList.contains('no-graph')`, 'filters cleared');
        await setFilter('log-path', 'login.txt');
        await until(`gitPane.querySelectorAll('.git-log-row').length === 1 && ${logRow('Fix login')}`, 'path filter');
        await setFilter('log-path', '');

        // Paging: the history branch has 520 commits on top of develop; scrolling to the end loads more.
        await until(`[...gitPane.querySelectorAll('.git-log-filters [name="branch"] option')].some(option => option.value === 'history')`, 'branch options');
        await setFilter('branch', 'history');
        await until(`gitPane.querySelector('.git-log-scroll').getAttribute('aria-label') === 'Commits (500+)'`, 'first page');
        const total = Number(git('rev-list', '--count', 'history').trim());
        await js(`(() => { const list = gitPane.querySelector('.git-log-scroll'); list.scrollTop = list.scrollHeight; })()`);
        await until(`gitPane.querySelector('.git-log-scroll').getAttribute('aria-label') === 'Commits (${total})'`, 'second page');
        await setFilter('branch', 'all');
        await until(`gitPane.querySelector('.git-log-scroll').getAttribute('aria-label').startsWith('Commits (500+')`, 'all branches loaded');
        await js(`gitPane.querySelector('.git-log-scroll').scrollTop = 0`);
        await until(`${logRow('Pick me')}`, 'all branches');

        // New Tag from the commit menu.
        await logMenu('Pick me');
        const entries = await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent + (item.disabled ? ' (off)' : ''))`);
        assert.deepEqual(entries, ['Copy Hash', 'Checkout Revision', 'New Branch…', 'New Tag…', 'Cherry-pick', 'Revert Commit', 'Reset Current Branch to Here…', 'Interactively Rebase from Here…', 'Compare with Local']);
        await shot('git-log-menu');
        await logMenuItem('New Tag…');
        await until(`!!gitPane.querySelector('.git-log-form:not([hidden]) form')`, 'tag form');
        await js(`(() => { const input = gitPane.querySelector('.git-log-form input.mono'); input.value = 'v9.0'; input.dispatchEvent(new Event('input')); })()`);
        await shot('git-log-tag');
        await js(`[...gitPane.querySelectorAll('.git-log-form button')].find(item => item.textContent === 'Create Tag').click()`);
        await until(`gitPane.querySelector(".widget-status").textContent.startsWith('Tagged ')`, 'tag created');
        assert.equal(git('rev-parse', 'v9.0').trim(), git('rev-parse', 'pick').trim());
        await until(`${logRow('Pick me')}?.querySelector('.git-ref[data-kind="tag"]')?.textContent === 'v9.0'`, 'tag chip');

        // Cherry-pick, then revert it, then reset hard back (the confirmation is stubbed to accept).
        const before = git('rev-parse', 'HEAD').trim();
        await logMenu('Pick me');
        await logMenuItem('Cherry-pick');
        await until(`gitPane.querySelector(".widget-status").textContent.startsWith('Cherry-picked')`, 'cherry-pick');
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Pick me');
        assert.equal(git('branch', '--show-current').trim(), 'develop');
        await until(`[...gitPane.querySelectorAll('.git-log-row')].filter(row => row.querySelector('.git-log-text').textContent === 'Pick me').length === 2`, 'picked commit listed');
        await js(`(() => { const row = [...gitPane.querySelectorAll('.git-log-row')].find(item => item.querySelector('.git-ref[data-current]')); const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 40, clientY: box.top + 8 })); })()`);
        await until(`document.getElementById('widget-menu').matches(':popover-open')`, 'head menu');
        await logMenuItem('Revert Commit');
        await until(`gitPane.querySelector(".widget-status").textContent.startsWith('Reverted')`, 'revert');
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Revert "Pick me"');
        await until(`${logRow('Revert "Pick me"')}`, 'revert listed');
        // The bulk history is built on the merge, so with All branches the merge comes after it.
        await setFilter('branch', 'HEAD');
        await logMenu('Merge fix/login');
        await logMenuItem('Reset Current Branch to Here…');
        await until(`!!gitPane.querySelector('.git-log-form:not([hidden]) select[name="reset-mode"]')`, 'reset form');
        await js(`(() => { const select = gitPane.querySelector('.git-log-form select[name="reset-mode"]'); select.value = 'hard'; select.dispatchEvent(new Event('change')); })()`);
        assert.match(await js('gitPane.querySelector(".git-log-hint").textContent'), /Discards uncommitted changes/);
        await shot('git-log-reset');
        await js(`[...gitPane.querySelectorAll('.git-log-form button')].find(item => item.textContent === 'Reset').click()`);
        await until(`gitPane.querySelector(".widget-status").textContent.startsWith('Reset develop to ')`, 'reset');
        assert.equal(git('rev-parse', 'HEAD').trim(), before);

        // Compare with Local lists what differs between a commit and the files on disk.
        await write('README.md', '# Finance\n\nLocal edit.\n');
        await logMenu('Merge fix/login');
        await logMenuItem('Compare with Local');
        await until(`gitPane.querySelector('.git-log-files-head')?.textContent.startsWith('Changes between')`, 'compare with local');
        await until(`gitPane.querySelector('.git-log-file[aria-label="README.md, Modified"]')`, 'local file listed');
        await until(`[...gitPane.querySelectorAll('.git-log-diff .git-diff-head')].some(head => head.textContent === 'Your version')`, 'local diff');
        await shot('git-log-compare-local');
        await button('Back to Commit');
        await until(`!gitPane.querySelector('.git-log-files-head').textContent.startsWith('Changes between')`, 'back to commit');
        git('checkout', '--', 'README.md');
        git('branch', '-D', 'history', 'pick');
        git('tag', '-d', 'v9.0');

        // Back to the Commit view; Alt+0 and Alt+9 switch too.
        await js(`gitPane.querySelector('.git-log-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', altKey: true, bubbles: true }))`);
        await until('!gitPane.querySelector(".git-main").hidden && gitPane.querySelector(".git-log").hidden', 'commit view');
        assert.equal(await js('workspaceWidgets.get(gitPane).record.config.view'), 'commit');

        // Phase 11: Stash Changes takes the checked changes with one change of a file left out; the
        // Stashes view lists the entry and previews it; Pop is refused while the part left out is on
        // disk and works once it is rolled back; a stash with unversioned files shows them in their own
        // group; Enter applies, Apply as New Branch, Drop and Clear All work from the toolbar and menu.
        const ledger = Array.from({ length: 30 }, (_, i) => 'entry ' + i);
        await write('ledger.txt', ledger.join('\n') + '\n');
        git('add', 'ledger.txt');
        git('commit', '-q', '-m', 'Add ledger');
        const edited = [...ledger];
        edited[1] = 'entry 1 (stays)';
        edited[27] = 'entry 27 (stashed)';
        await write('ledger.txt', edited.join('\n') + '\n');
        await write('README.md', '# Finance\n\nStash me.\n');
        await write('draft.txt', 'draft\n');
        await until(`gitPane.querySelector('[aria-label="ledger.txt, Modified"]') && gitPane.querySelector('[aria-label="draft.txt, Unversioned"]')`, 'stash changes listed');
        await selectFile('ledger.txt');
        await until(`gitPane.querySelector('.git-diff-check[aria-label="Include change 1 of 2"]')`, 'ledger change checkboxes');
        await js(`gitPane.querySelector('.git-diff-check[aria-label="Include change 1 of 2"]').click()`);
        await until(`gitPane.querySelector('[aria-label="ledger.txt, Modified"]').getAttribute('aria-checked') === 'mixed'`, 'ledger partly included');
        await js(`gitPane.dispatchEvent(new CustomEvent('git-command', { detail: 'stash' }))`);
        await until(`!gitPane.querySelector('.git-stash-panel').hidden`, 'stash form');
        assert.equal(await js(`gitPane.querySelector('[name="stash-scope"]').value`), 'checked');
        assert.equal(await js(`gitPane.querySelector('.git-stash-panel [name="include-unversioned-files"]').closest('.widget-setting').hidden`), true, 'unversioned switch only for all changes');
        await js(`gitPane.querySelector('[name="stash-message"]').value = 'Ledger tweak'`);
        await shot('git-stash-form');
        await button('Stash');
        await until(`gitPane.querySelector('.widget-status').textContent.startsWith('Stashed 2 files')`, 'stashed');
        assert.match(git('stash', 'list'), /^stash@\{0\}: On develop: Ledger tweak$/m);
        const stashedLedger = git('show', 'stash@{0}:ledger.txt');
        assert.ok(stashedLedger.includes('entry 27 (stashed)') && !stashedLedger.includes('entry 1 (stays)'), 'only the checked change is stashed');
        const leftLedger = await fs.readFile(path.join(repo, 'ledger.txt'), 'utf8');
        assert.ok(leftLedger.includes('entry 1 (stays)') && !leftLedger.includes('entry 27 (stashed)'), 'the left-out change stays on disk');
        assert.equal(await fs.readFile(path.join(repo, 'README.md'), 'utf8'), '# Finance\n');
        assert.equal(await fs.readFile(path.join(repo, 'draft.txt'), 'utf8'), 'draft\n');

        // Alt+8 opens the Stashes view with the new entry selected and previewed.
        const stashRow = message => `[...gitPane.querySelectorAll('.git-stash-row')].find(row => row.querySelector('.git-log-text')?.textContent === ${JSON.stringify(message)})`;
        await js(`gitPane.querySelector('.git-tree').dispatchEvent(new KeyboardEvent('keydown', { key: '8', code: 'Digit8', altKey: true, bubbles: true }))`);
        await until(`${stashRow('Ledger tweak')}?.classList.contains('selected')`, 'stash row');
        assert.equal(await js('workspaceWidgets.get(gitPane).record.config.view'), 'stash');
        assert.equal(await js(`${stashRow('Ledger tweak')}.querySelector('.git-stash-ref').textContent`), 'stash@{0}');
        await until(`gitPane.querySelector('.git-stash .git-log-title strong')?.textContent === 'Ledger tweak'`, 'stash details');
        await until(`gitPane.querySelector('.git-stash .git-log-file[aria-label="ledger.txt, Modified"]') && gitPane.querySelector('.git-stash .git-log-file[aria-label="README.md, Modified"]')`, 'stash files');
        await until(`[...gitPane.querySelectorAll('.git-stash .git-log-diff .git-diff-head')].some(head => head.textContent === 'Stashed · ledger.txt' || head.textContent === 'Stashed · README.md')`, 'stash diff');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await js('setMaximized(active, gitPane)');
          await wait(200);
          assert.equal(await js('gitPane.querySelector(".git-stash .git-log-main").classList.contains("stacked")'), false);
          await shot('git-stash-' + theme + '-wide');
          await js('setMaximized(active)');
          win.setSize(700, 560);
          await wait(200);
          assert.equal(await js('gitPane.querySelector(".git-stash .git-log-main").classList.contains("stacked")'), true);
          // A header out of room moves its tools into More, or folds the views; it never cuts a view off.
          assert.deepEqual(await js(`(() => {
            const bar = gitPane.querySelector('.pane-bar');
            const views = bar.querySelector(':scope > .git-views');
            const shown = [...views.children].filter(node => node.offsetWidth);
            const box = views.getBoundingClientRect();
            const tools = bar.querySelector('.pane-actions').getBoundingClientRect();
            return [shown.some(node => node.textContent.trim() === 'Stashes'), shown.every(node => node.scrollWidth <= node.clientWidth),
              bar.scrollWidth <= bar.clientWidth, box.right <= tools.left, box.left >= bar.getBoundingClientRect().left];
          })()`), [true, true, true, true, true], theme + ' compact header');
          await shot('git-stash-' + theme + '-compact');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        win.setSize(1280, 800);

        // Git will not pop over the part left on disk, and says which file is in the way.
        await button('Pop');
        await until(`/Local changes to ledger\\.txt would be overwritten/.test(gitPane.querySelector('.widget-status').textContent)`, 'pop refused');
        git('checkout', '--', 'ledger.txt');
        await until(`!gitPane.querySelector('.git-stash-tools button[data-tooltip^="Apply the stash and drop"]').disabled`, 'pop ready');
        await button('Pop');
        await until(`gitPane.querySelector('.widget-status').textContent.startsWith('Popped stash@{0}')`, 'popped');
        assert.equal(git('stash', 'list').trim(), '');
        assert.ok((await fs.readFile(path.join(repo, 'ledger.txt'), 'utf8')).includes('entry 27 (stashed)'));
        await until(`gitPane.querySelector('.git-stash .widget-state:not([hidden])')?.textContent.includes('No stashes')`, 'empty stash list');
        await shot('git-stash-empty');

        // All local changes with unversioned files: the preview lists them in their own group.
        await button('Stash Changes…');
        await until(`!gitPane.querySelector('.git-stash-panel').hidden`, 'stash form again');
        assert.equal(await js(`gitPane.querySelector('[name="stash-scope"]').value`), 'all');
        await js(`gitPane.querySelector('.git-stash-panel [name="include-unversioned-files"]').click()`);
        await button('Stash');
        await until(`${stashRow('Add ledger')}`, 'stash with unversioned files');
        await assert.rejects(fs.stat(path.join(repo, 'draft.txt')));
        assert.equal(git('status', '--porcelain').trim(), '');
        assert.equal(await js(`${stashRow('Add ledger')}.querySelector('.git-ref[data-kind="stash"]').textContent`), 'unversioned');
        await until(`gitPane.querySelector('.git-stash .git-log-file[aria-label="draft.txt, Unversioned"]')`, 'unversioned group');
        assert.equal(await js(`[...gitPane.querySelectorAll('.git-stash .git-log-file-group')].map(node => node.textContent).join('|')`), 'Changes|Unversioned Files');
        await js(`gitPane.querySelector('.git-stash .git-log-file[aria-label="draft.txt, Unversioned"]').click()`);
        await until(`[...gitPane.querySelectorAll('.git-stash .git-log-diff .git-diff-head')].some(head => head.textContent === 'Stashed · draft.txt')`, 'unversioned diff');
        await shot('git-stash-unversioned');

        // Enter applies and keeps the stash.
        await js(`gitPane.querySelector('.git-stash .git-log-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
        await until(`gitPane.querySelector('.widget-status').textContent.startsWith('Applied stash@{0}')`, 'applied');
        assert.equal(await fs.readFile(path.join(repo, 'draft.txt'), 'utf8'), 'draft\n');
        assert.equal(git('stash', 'list').trim().split('\n').length, 1);
        git('reset', '-q', '--hard');
        await fs.rm(path.join(repo, 'draft.txt'));

        // Apply as New Branch from the menu checks out a branch at the stash's base, applies and drops it.
        const stashMenu = async message => {
          await until(`${stashRow(message)}`, 'row ' + message);
          await js(`(() => { const row = ${stashRow(message)}; const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 40, clientY: box.top + 8 })); })()`);
          await until(`document.getElementById('widget-menu').matches(':popover-open')`, 'stash menu');
        };
        await stashMenu('Add ledger');
        await shot('git-stash-menu');
        await logMenuItem('Apply as New Branch…');
        await until(`gitPane.querySelector('.git-stash .git-log-form:not([hidden]) input')`, 'branch form');
        await js(`(() => { const input = gitPane.querySelector('.git-stash .git-log-form input'); input.value = 'from-stash'; input.dispatchEvent(new Event('input')); })()`);
        await js(`gitPane.querySelector('.git-stash .git-log-form form').requestSubmit()`);
        await until(`gitPane.querySelector('.widget-status').textContent.startsWith('Created from-stash')`, 'stash branch');
        assert.equal(git('branch', '--show-current').trim(), 'from-stash');
        assert.equal(await fs.readFile(path.join(repo, 'draft.txt'), 'utf8'), 'draft\n');
        assert.equal(git('stash', 'list').trim(), '');
        git('reset', '-q', '--hard');
        await fs.rm(path.join(repo, 'draft.txt'));
        git('switch', '-q', 'develop');
        git('branch', '-D', 'from-stash');

        // Drop asks first (stubbed to confirm); Clear All empties the list.
        await write('README.md', '# Finance\n\nFirst.\n');
        git('stash', 'push', '-q', '-m', 'First');
        await write('README.md', '# Finance\n\nSecond.\n');
        git('stash', 'push', '-q', '-m', 'Second');
        await js(`gitPane.querySelector('[aria-label="Refresh"]').click()`);
        await until(`${stashRow('Second')} && ${stashRow('First')}`, 'two stashes');
        await js(`${stashRow('First')}.click()`);
        await button('Drop…');
        await until(`!${stashRow('First')}`, 'dropped');
        assert.match(git('stash', 'list'), /^stash@\{0\}: On develop: Second\s*$/);
        await stashMenu('Second');
        await logMenuItem('Clear All…');
        await until(`gitPane.querySelector('.git-stash .widget-state:not([hidden])')?.textContent.includes('No stashes')`, 'cleared');
        assert.equal(git('stash', 'list').trim(), '');
        assert.equal(git('status', '--porcelain').trim(), '');
        await js(`gitPane.querySelector('.git-views [data-value="commit"]').click()`);
        await until('!gitPane.querySelector(".git-main").hidden && gitPane.querySelector(".git-stash").hidden', 'commit view after stashes');

        // Phase 12: Show History follows a file across a rename, Show Diff with Working Tree compares
        // a branch with the files on disk, and Annotate in File Viewer opens a line's commit.
        git('mv', 'login.txt', 'signin.txt');
        git('commit', '-q', '-m', 'Rename login');
        await write('signin.txt', 'login\nremember me\n');
        await until(`gitPane.querySelector('[aria-label="signin.txt, Modified"]')`, 'renamed file modified');
        await js(`(() => { const row = gitPane.querySelector('[aria-label="signin.txt, Modified"]'); const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 40, clientY: box.top + 8 })); })()`);
        await until(`document.getElementById('widget-menu').matches(':popover-open')`, 'tree menu');
        assert.ok((await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent)`)).includes('Show Diff with Branch…'));
        await logMenuItem('Show History');
        await until(`!gitPane.querySelector('.git-log').hidden && gitPane.querySelectorAll('.git-log-row').length === 2 && ${logRow('Rename login')} && ${logRow('Fix login')}`, 'file history follows the rename');
        assert.equal(await js(`gitPane.querySelector('.git-log-filters [name="log-path"]').value`), 'signin.txt');
        assert.equal(await js(`gitPane.querySelector('.git-log-follow').getAttribute('aria-pressed')`), 'true');
        assert.equal(await js(`gitPane.querySelector('.git-log').classList.contains('no-graph')`), true);
        await js(`${logRow('Fix login')}.click()`);
        await until(`gitPane.querySelector('.git-log-title strong')?.textContent === 'Fix login' && gitPane.querySelector('.git-log-file.selected')?.getAttribute('aria-label') === 'login.txt, Added'`, 'old name selected in history');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await js('setMaximized(active, gitPane)');
          await shot('git-history-' + theme + '-wide');
          await js('setMaximized(active)');
          win.setSize(700, 560);
          await shot('git-history-' + theme + '-compact');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        win.setSize(1280, 800);
        await js(`gitPane.querySelector('.git-log-follow').click()`);
        await until(`gitPane.querySelectorAll('.git-log-row').length === 1 && ${logRow('Rename login')}`, 'history without following');
        await setFilter('log-path', '');

        await openBranches();
        await pick('local:fix/login');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'submenu for diff');
        await menuItem('Show Diff with Working Tree');
        await until(`gitPane.querySelector('.git-log-files-head')?.textContent.startsWith('Changes between fix/login (')`, 'diff with working tree');
        const against = await js(`[...gitPane.querySelectorAll('.git-log-file')].map(node => node.getAttribute('aria-label'))`);
        assert.ok(against.includes('signin.txt, Added') || against.includes('signin.txt, Renamed'), against.join(' | '));
        await shot('git-diff-branch-dark');

        await js(`showPreview(active, { path: ${JSON.stringify(path.join(repo, 'signin.txt'))}, name: 'signin.txt' }); 0`);
        await until(`!!fileEditorFor(document.querySelector('.pane .file-viewer')?.closest('.pane'))?.value().includes('remember me')`, 'viewer opened');
        await js(`window.viewerPane = document.querySelector('.file-viewer').closest('.pane'); viewerPane.querySelector('[aria-label="Annotate with Git blame"]').click()`);
        await until(`viewerPane.querySelectorAll('.file-annotate-row').length >= 2`, 'annotations');
        assert.match(await js(`viewerPane.querySelector('.file-annotate-row').title`), /Fix login/);
        assert.equal(await js(`viewerPane.querySelectorAll('.file-annotate-row')[1].dataset.age`), 'new');
        assert.equal(await js(`viewerPane.querySelector('.file-annotate-author').textContent`), 'Verifier');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await js('setMaximized(active, viewerPane)');
          await shot('git-annotate-' + theme);
          await js('setMaximized(active)');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        assert.ok(!(await js('JSON.stringify(captureLayout(active.page.firstElementChild))')).includes('Fix login'), 'annotations are not saved');
        await js(`viewerPane.querySelector('.file-annotate-row').click()`);
        await until(`gitPane.querySelector('.git-log-title strong')?.textContent === 'Fix login' && gitPane.querySelector('.git-log-filters [name="log-path"]').value === 'signin.txt'`, 'annotation opens its commit');
        assert.equal(await js('document.querySelectorAll(".pane.git-block").length'), 1, 'the open Git block shows the commit: ' + await js('[...document.querySelectorAll(".pane.git-block")].map(pane => workspaceWidgets.get(pane).record.config.directory).join(" | ")'));
        await js(`viewerPane.querySelector('[aria-label="Annotate with Git blame"]').click()`);
        assert.equal(await js('viewerPane.querySelector(".file-annotate").hidden'), true);
        await js('closePane(active, viewerPane)');
        git('checkout', '--', 'signin.txt');
        await setFilter('log-path', '');
        await js(`gitPane.querySelector('.git-views [data-value="commit"]').click()`);
        await until('!gitPane.querySelector(".git-main").hidden', 'commit view after history');

        // Phase 13: interactive rebase from the Log (reorder, squash with a written message, reword and
        // drop), Undo Commit back into the commit box, a rebase that stops on conflicts and is aborted,
        // and cancelling an edited plan.
        for (const name of ['one', 'two', 'three', 'four']) {
          await write('ledger-' + name + '.txt', name + '\n');
          git('add', 'ledger-' + name + '.txt');
          git('commit', '-q', '-m', 'Ledger ' + name);
        }
        const rebaseRows = `[...gitPane.querySelectorAll('.git-rebase-row')]`;
        const rebaseOrder = () => js(`${rebaseRows}.map(row => row.dataset.action + ' ' + row.querySelector('.git-log-text').textContent)`);
        const rebaseKey = (code, key, extra = {}) => js(`gitPane.querySelector('.git-rebase-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)}, bubbles: true, ...${JSON.stringify(extra)} }))`);
        const rebaseChoose = index => js(`(() => { gitPane.querySelector('.git-rebase-scroll').focus(); ${rebaseRows}[${index}].click(); })()`);
        await js(`gitPane.querySelector('.git-views [data-value="log"]').click()`);
        await logMenu('Ledger one');
        assert.ok((await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent)`)).includes('Interactively Rebase from Here…'));
        await logMenuItem('Interactively Rebase from Here…');
        await until(`!gitPane.querySelector('.git-rebase').hidden && ${rebaseRows}.length === 4`, 'rebase editor');
        assert.equal(await js(`gitPane.querySelector('.git-log').hidden`), true, 'the plan replaces the history');
        assert.deepEqual(await rebaseOrder(), ['pick Ledger one', 'pick Ledger two', 'pick Ledger three', 'pick Ledger four']);
        assert.equal(await js(`[...gitPane.querySelectorAll('.git-rebase-tools button')].find(item => item.textContent === 'Start Rebasing').disabled`), true, 'an unchanged plan cannot start');
        await rebaseChoose(0);
        await rebaseKey('ArrowDown', 'ArrowDown', { altKey: true });
        await rebaseKey('KeyS', 's');
        await until(`${rebaseRows}[1].dataset.action === 'squash'`, 'squash');
        assert.equal(await js(`gitPane.querySelector('.git-rebase-message').value`), 'Ledger two\n\nLedger one', 'squash joins the messages');
        await js(`(() => { const box = gitPane.querySelector('.git-rebase-message'); box.value = 'Ledger one and two'; box.dispatchEvent(new Event('input')); })()`);
        await rebaseChoose(2);
        await rebaseKey('KeyR', 'r');
        await js(`(() => { const box = gitPane.querySelector('.git-rebase-message'); box.value = 'Ledger three, reworded'; box.dispatchEvent(new Event('input')); })()`);
        await rebaseChoose(3);
        await rebaseKey('Delete', 'Delete');
        assert.deepEqual(await rebaseOrder(), ['pick Ledger one and two', 'squash Ledger one', 'reword Ledger three, reworded', 'drop Ledger four']);
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), true, 'an edited plan guards closing');
        await rebaseChoose(1);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await js('setMaximized(active, gitPane)');
          await shot('git-rebase-' + theme + '-wide');
          await js('setMaximized(active)');
          win.setSize(700, 560);
          await wait(200);
          assert.equal(await js(`gitPane.querySelector('.git-rebase-main').classList.contains('stacked')`), true, 'stacked when narrow');
          await shot('git-rebase-' + theme + '-compact');
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        win.setSize(1280, 800);
        await js(`gitPane.querySelector('.git-rebase').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ${primary}: true, bubbles: true }))`);
        await until(`gitPane.querySelector('.widget-status').textContent.startsWith('Rebased develop')`, 'rebased');
        assert.equal(await js(`gitPane.querySelector('.git-rebase').hidden && !gitPane.querySelector('.git-log').hidden`), true, 'back to the Log');
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), false);
        assert.deepEqual(git('log', '--format=%s', '-3').trim().split('\n').slice(0, 2), ['Ledger three, reworded', 'Ledger one and two']);
        assert.equal(git('ls-files', 'ledger-four.txt').trim(), '');

        await until(`${logRow('Ledger three, reworded')}`, 'rebased history in the Log');
        await logMenu('Ledger three, reworded');
        await logMenuItem('Undo Commit…');
        await until(`!gitPane.querySelector('.git-main').hidden && gitPane.querySelector('.git-message').value === 'Ledger three, reworded'`, 'undo commit fills the message');
        assert.equal(git('log', '-1', '--format=%s').trim(), 'Ledger one and two');
        assert.equal(git('diff', '--cached', '--name-only').trim(), 'ledger-three.txt');
        await shot('git-undo-commit');
        git('commit', '-q', '-m', 'Ledger three, reworded');
        await js(`(() => { const box = gitPane.querySelector('.git-message'); box.value = ''; box.dispatchEvent(new Event('input')); })()`);

        // Moving a change above the one it builds on stops on conflicts; the banner aborts it.
        await write('ledger-one.txt', 'first\n');
        git('commit', '-q', '-am', 'Ledger first edit');
        await write('ledger-one.txt', 'second\n');
        git('commit', '-q', '-am', 'Ledger second edit');
        const beforeConflict = git('rev-parse', 'HEAD').trim();
        await js(`gitPane.querySelector('.git-views [data-value="log"]').click()`);
        await logMenu('Ledger first edit');
        await logMenuItem('Interactively Rebase from Here…');
        await until(`${rebaseRows}.length === 2`, 'conflict plan');
        await rebaseChoose(0);
        await rebaseKey('ArrowDown', 'ArrowDown', { altKey: true });
        await button('Start Rebasing');
        await until(`!gitPane.querySelector('.git-main').hidden && !gitPane.querySelector('.git-banner').hidden && gitPane.querySelector('.git-banner').textContent.includes('Rebase')`, 'rebase conflict banner');
        assert.match(await js(`gitPane.querySelector('.widget-status').textContent`), /stopped on conflicts/);
        await shot('git-rebase-conflict');
        await button('Abort…');
        await until(`gitPane.querySelector('.git-banner').hidden`, 'rebase aborted');
        assert.equal(git('rev-parse', 'HEAD').trim(), beforeConflict);

        // Cancelling an edited plan asks first (the dialog stub accepts) and leaves nothing dirty.
        await js(`gitPane.querySelector('.git-views [data-value="log"]').click()`);
        await logMenu('Ledger first edit');
        await logMenuItem('Interactively Rebase from Here…');
        await until(`${rebaseRows}.length === 2`, 'plan to cancel');
        await rebaseChoose(1);
        await rebaseKey('KeyF', 'f');
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), true);
        await js(`gitPane.querySelector('.git-rebase-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(`gitPane.querySelector('.git-rebase').hidden && !gitPane.querySelector('.git-log').hidden`, 'plan cancelled');
        assert.equal(await js('dirtyFilePanes.has(gitPane)'), false);
        assert.equal(git('rev-parse', 'HEAD').trim(), beforeConflict);
        await js(`gitPane.querySelector('.git-views [data-value="commit"]').click()`);
        await until('!gitPane.querySelector(".git-main").hidden', 'commit view after rebase');

        // Phase 14: tags in the branch popup (push, delete on the remote, delete here), Manage Remotes
        // (add with credentials kept out of view, rename, remove), Add to .gitignore, Create Repository
        // in an empty folder, and Clone into a folder chosen in the picker.
        const remoteTags = () => execFileSync('git', ['-C', remote, 'tag', '--list'], { encoding: 'utf8' }).split('\n').filter(Boolean);
        if (!git('tag', '--list', 'v9.0').trim()) git('tag', 'v9.0');
        await openBranches();
        const setupKeys = await optionKeys();
        assert.ok(setupKeys.includes('action:push-tags') && setupKeys.includes('action:remotes'), JSON.stringify(setupKeys));
        assert.ok(setupKeys.includes('folder:tag:') && !setupKeys.includes('tag:v9.0'), 'tags start folded');
        await pick('folder:tag:');
        await until(`!!${popup}.querySelector('[data-key="tag:v9.0"]')`, 'tag rows');
        await pick('tag:v9.0');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'tag submenu');
        assert.deepEqual(await js(`[...document.querySelectorAll('.git-branch-menu button')].map(item => item.textContent)`),
          ['Checkout', 'New Branch from ‘v9.0’…', 'Show Diff with Working Tree', 'Push', 'Copy Name', 'Delete…', 'Delete on origin…']);
        await shot('git-tags');
        await menuItem('Push');
        await until('gitPane.querySelector(".widget-status").textContent === "Pushed the tag v9.0 to origin."', 'tag pushed');
        assert.ok(remoteTags().includes('v9.0'));
        await openBranches();
        // The folder stays open while the block lives.
        await until(`!!${popup}.querySelector('[data-key="tag:v9.0"]')`, 'tag rows again');
        await pick('tag:v9.0');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'tag submenu again');
        await menuItem('Delete on origin…');
        await until('gitPane.querySelector(".widget-status").textContent === "Deleted the tag v9.0 on origin."', 'remote tag deleted');
        assert.ok(!remoteTags().includes('v9.0'));
        await openBranches();
        // The folder stays open while the block lives.
        await until(`!!${popup}.querySelector('[data-key="tag:v9.0"]')`, 'tag rows for delete');
        await pick('tag:v9.0');
        await until(`!!document.querySelector('.git-branch-menu:popover-open')`, 'tag submenu for delete');
        await menuItem('Delete…');
        await until('gitPane.querySelector(".widget-status").textContent === "Deleted the tag v9.0."', 'local tag deleted');
        assert.equal(git('tag', '--list', 'v9.0').trim(), '');

        // Manage Remotes from the palette command.
        const slot = 'gitPane.querySelector(".git-stash-panel")';
        const setField = (selector, value) => js(`(() => { const input = ${slot}.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input')); })()`);
        const slotButton = label => js(`[...${slot}.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`);
        const remoteNames = () => js(`[...${slot}.querySelectorAll('.git-remote-name')].map(item => item.textContent)`);
        await js(`gitCommand('remotes')`);
        await until(`${slot}.querySelectorAll('.git-remote').length === 1`, 'remotes list');
        assert.deepEqual(await remoteNames(), ['origin']);
        await slotButton('Add Remote…');
        await until(`!!${slot}.querySelector('input[name="remote-url"]')`, 'add remote form');
        await setField('input[aria-label="Name"]', 'backup');
        await setField('input[name="remote-url"]', 'https://verifier:s3cret-token@example.invalid/finance.git');
        await slotButton('Add');
        await until(`${slot}.querySelectorAll('.git-remote').length === 2`, 'remote added');
        assert.deepEqual(await remoteNames(), ['backup', 'origin']);
        assert.ok(!(await js('document.body.innerHTML')).includes('s3cret-token'), 'credentials stay out of the page');
        assert.match(await js(`${slot}.textContent`), /https:\/\/\*\*\*@example\.invalid\/finance\.git/);
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          win.setSize(1280, 800);
          await js('setMaximized(active, gitPane)');
          await wait(200);
          await shot('git-remotes-' + theme + '-wide');
          await js('setMaximized(active)');
        }
        win.setSize(700, 560);
        await wait(200);
        await shot('git-remotes-compact');
        win.setSize(1280, 800);
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
        // Renaming keeps the hidden URL: its field starts empty.
        await js(`${slot}.querySelector('[data-remote="backup"]').click()`);
        await until(`!!${slot}.querySelector('input[name="remote-url"]')`, 'edit remote form');
        assert.equal(await js(`${slot}.querySelector('input[name="remote-url"]').value`), '');
        await setField('input[aria-label="Name"]', 'mirror');
        await slotButton('Save');
        await until(`${slot}.querySelector('.git-remote-name')?.textContent === 'mirror'`, 'remote renamed');
        assert.equal(git('remote', 'get-url', 'mirror').trim(), 'https://verifier:s3cret-token@example.invalid/finance.git');
        await slotButton('Remove mirror…');
        await until(`${slot}.querySelectorAll('.git-remote').length === 1`, 'remote removed');
        assert.equal(git('remote').trim(), 'origin');
        await slotButton('Close');
        await until(`${slot}.hidden`, 'remotes closed');

        // Add to .gitignore from an unversioned file's menu.
        await write('debug.log', 'trace\n');
        await until(`gitPane.querySelector('[aria-label="debug.log, Unversioned"]')`, 'unversioned log');
        await js(`gitPane.querySelector('[aria-label="debug.log, Unversioned"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 160, clientY: 200 }))`);
        await until(`!!document.querySelector('#widget-menu:popover-open')`, 'tree menu');
        const ignoreItems = await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent)`);
        assert.ok(ignoreItems.includes('Add to .gitignore') && ignoreItems.includes('Ignore All .log Files'), JSON.stringify(ignoreItems));
        await shot('git-ignore-menu');
        await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent === 'Ignore All .log Files').click()`);
        await until('gitPane.querySelector(".widget-status").textContent === "Added *.log to .gitignore."', 'ignored');
        await until(`!gitPane.querySelector('[aria-label="debug.log, Unversioned"]') && gitPane.querySelector('[aria-label=".gitignore, Unversioned"]')`, 'tree after ignore');
        assert.equal(await fs.readFile(path.join(repo, '.gitignore'), 'utf8'), '*.log\n');
        await fs.rm(path.join(repo, '.gitignore'));
        await fs.rm(path.join(repo, 'debug.log'));
        await until(`!gitPane.querySelector('[aria-label=".gitignore, Unversioned"]')`, 'ignore cleaned up');

        // Create Repository in an empty folder, then Clone from it into a chosen folder.
        const fresh = path.join(temporary, 'fresh');
        const clones = path.join(temporary, 'clones');
        await fs.mkdir(fresh);
        await fs.mkdir(clones);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fresh] });
        await js(`window.mainGit = gitPane; window.gitPane = addWidget(active, gitRecord({})); 0`);
        // A new block opens the terminal's folder, which this profile has not been granted.
        await until('gitPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Choose")', 'empty block');
        await button('Choose Folder…');
        await until('gitPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Not a Git repository")', 'not a repository');
        await shot('git-init-empty');
        await button('Create Repository');
        await until(`gitPane.querySelector(".widget-status").textContent === ${JSON.stringify('Created a Git repository in ' + fresh + '.')}`, 'repository created');
        await fs.access(path.join(fresh, '.git', 'HEAD'));
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [clones] });
        await js(`gitCommand('clone')`);
        await until(`!!${slot}.querySelector('input[name="clone-name"]')`, 'clone form');
        await setField('input[aria-label="Repository URL"]', repo);
        assert.equal(await js(`${slot}.querySelector('input[name="clone-name"]').value`), 'finance');
        await slotButton('Choose…');
        await until(`${slot}.querySelector('.git-clone-parent').textContent === ${JSON.stringify(clones)}`, 'clone folder');
        await shot('git-clone');
        await slotButton('Clone');
        await until(`gitPane.querySelector(".widget-status").textContent === ${JSON.stringify('Cloned into ' + path.join(clones, 'finance') + '.')}`, 'cloned');
        await fs.access(path.join(clones, 'finance', 'README.md'));
        await until(`[...document.querySelectorAll('.pane.git-block')].some(pane => workspaceWidgets.get(pane)?.record.config.directory === ${JSON.stringify(path.join(clones, 'finance'))})`, 'clone opened in a new block');
        await js(`for (const pane of [...active.page.querySelectorAll('.pane.git-block')]) if (pane !== mainGit) closePane(active, pane); window.gitPane = mainGit; 0`);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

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

        // Several repositories in one block: a nested repository with its own remote and a submodule.
        // Commit, push, fetch and update reach each one; the header chooses the current repository.
        {
          const settleMultiStats = async () => {
            for (let i = 0; i < 100; i++) { const stats = gitService.stats(); if (stats.watchers === 1 && stats.leases === 1) return; await wait(50); }
            assert.fail('one watcher for several repositories: ' + JSON.stringify(gitService.stats()));
          };
          const run = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8' });
          const setup = (folder, branch = 'main') => {
            run(folder, 'init', '-q', '-b', branch);
            run(folder, 'config', 'user.name', 'Verifier');
            run(folder, 'config', 'user.email', 'verifier@example.invalid');
            run(folder, 'config', 'core.autocrlf', 'false');
          };
          const workspace = path.join(temporary, 'workspace');
          const tools = path.join(workspace, 'tools');
          const library = path.join(temporary, 'library');
          await fs.mkdir(tools, { recursive: true });
          await fs.mkdir(library);
          for (const name of ['workspace-remote.git', 'tools-remote.git']) execFileSync('git', ['init', '-q', '--bare', path.join(temporary, name)], { windowsHide: true });
          setup(library);
          await fs.writeFile(path.join(library, 'lib.txt'), 'one\n');
          run(library, 'add', '.');
          run(library, 'commit', '-q', '-m', 'Library');
          setup(workspace);
          await fs.writeFile(path.join(workspace, 'README.md'), '# Workspace\n');
          await fs.writeFile(path.join(workspace, 'notes.md'), 'notes\n');
          await fs.writeFile(path.join(workspace, '.gitignore'), '');
          run(workspace, 'remote', 'add', 'origin', path.join(temporary, 'workspace-remote.git'));
          run(workspace, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib');
          run(workspace, 'add', '.');
          run(workspace, 'commit', '-q', '-m', 'Workspace');
          run(workspace, 'push', '-q', '-u', 'origin', 'main');
          setup(tools);
          await fs.writeFile(path.join(tools, 'a.txt'), 'tool\n');
          run(tools, 'remote', 'add', 'origin', path.join(temporary, 'tools-remote.git'));
          run(tools, 'add', '.');
          run(tools, 'commit', '-q', '-m', 'Tools initial');
          run(tools, 'push', '-q', '-u', 'origin', 'main');
          const lib = path.join(workspace, 'lib');
          run(lib, 'config', 'user.name', 'Verifier');
          run(lib, 'config', 'user.email', 'verifier@example.invalid');
          // Submodules usually sit on a detached commit.
          run(lib, 'checkout', '-q', '--detach');
          await fs.writeFile(path.join(lib, 'lib.txt'), 'two\n');
          run(lib, 'commit', '-q', '-am', 'Library two');
          await fs.writeFile(path.join(workspace, 'README.md'), '# Workspace\n\nChanged.\n');
          await fs.writeFile(path.join(tools, 'a.txt'), 'tool two\n');

          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });
          await js(`window.gitPane = addWidget(active, gitRecord({})); 0`);
          await until('gitPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("Choose")', 'multi block asks for a folder');
          await button('Choose Folder…');
          await until(`gitPane.querySelector('.git-row[data-kind="repo"]')`, 'repository rows');
          let labels = await rowLabels();
          assert.ok(labels.includes('Repository workspace, main, 2 files'), JSON.stringify(labels));
          assert.ok(labels.includes('Repository tools, main, 1 file'), JSON.stringify(labels));
          assert.ok(labels.includes('lib, Modified'), JSON.stringify(labels));
          assert.ok(!labels.some(label => label.startsWith('tools/')), 'the nested repository is not an unversioned folder');
          assert.equal(await js('gitPane.querySelector(".git-repo").textContent'), 'workspace+2');
          assert.match(await js(`gitPane.querySelector('.git-row[aria-label="lib, Modified"]').textContent`), /submodule/);
          for (const theme of ['dark', 'light', 'midnight']) {
            await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
            await js('setMaximized(active, gitPane)');
            await shot('git-multi-repo-' + theme);
            await js('setMaximized(active)');
          }
          await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);

          // The repository menu makes tools current: the branch label and the Log follow it.
          await js('gitPane.querySelector(".git-repo").click()');
          await until(`!!document.querySelector('#widget-menu:popover-open')`, 'repository menu');
          const repoItems = await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent)`);
          assert.deepEqual(repoItems.map(item => item.replace(/main$/, '').replace(/[0-9a-f]{7}$/, '')), ['workspace', 'tools', 'lib']);
          await shot('git-repo-menu');
          await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent.startsWith('tools')).click()`);
          await until('gitPane.querySelector(".git-repo").textContent === "tools+2"', 'tools current');
          await js(`gitCommand('log')`);
          await until(`[...gitPane.querySelectorAll('.git-log-row')].some(row => row.textContent.includes('Tools initial'))`, 'log of tools');
          await js(`gitCommand('commit')`);
          await js('gitPane.querySelector(".git-repo").click()');
          await until(`!!document.querySelector('#widget-menu:popover-open')`, 'repository menu again');
          await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent.startsWith('workspace')).click()`);
          await until('gitPane.querySelector(".git-repo").textContent === "workspace+2"', 'workspace current');

          // One commit message for both repositories, the nested one first; the submodule pointer moves.
          await typeMessage('Change both');
          await until('!gitPane.querySelector(".git-commit .primary").disabled', 'commit ready');
          await js('gitPane.querySelector(".git-commit .primary").click()');
          await until('gitPane.querySelector(".widget-status").textContent.startsWith("Committed ")', 'multi commit');
          const committed = await js('gitPane.querySelector(".widget-status").textContent');
          assert.match(committed, /^Committed tools [0-9a-f]{7}, workspace [0-9a-f]{7}: Change both$/);
          assert.equal(run(tools, 'log', '-1', '--format=%s').trim(), 'Change both');
          assert.equal(run(workspace, 'log', '-1', '--format=%s').trim(), 'Change both');
          assert.equal(run(workspace, 'ls-tree', 'HEAD', 'lib').split(/\s/)[2], run(lib, 'rev-parse', 'HEAD').trim());
          await until(`!gitPane.querySelector('.git-row[data-kind="file"]')`, 'nothing left to commit');

          // Push shows both repositories in one sheet and pushes each.
          await until('!gitPane.querySelector(".pane-tools [data-icon=push]").disabled', 'push ready');
          await js('gitPane.querySelector(".pane-tools [data-icon=push]").click()');
          await until('document.querySelectorAll("dialog.git-push[open] .git-push-heading").length === 2', 'multi push sheet');
          assert.deepEqual(await js('[...document.querySelectorAll("dialog.git-push .git-push-repo")].map(node => node.textContent)'), ['workspace', 'tools']);
          for (const theme of ['dark', 'light', 'midnight']) {
            await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
            await shot('git-push-multi-' + theme);
          }
          await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
          await js('document.querySelector("dialog.git-push button.primary").click()');
          await until('gitPane.querySelector(".widget-status").textContent.startsWith("Pushed to ")', 'multi push');
          for (const [folder, bare] of [[workspace, 'workspace-remote.git'], [tools, 'tools-remote.git']]) {
            assert.equal(execFileSync('git', ['-C', path.join(temporary, bare), 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), run(folder, 'rev-parse', 'HEAD').trim());
          }
          await js('gitPane.querySelector(".pane-tools [data-icon=fetch]").click()');
          await until('gitPane.querySelector(".widget-status").textContent.startsWith("Fetched 3 repositories")', 'multi fetch');
          await js('gitPane.querySelector(".pane-tools [data-icon=update]").click()');
          await until('!gitPane.querySelector(".git-update-panel").hidden', 'update panel');
          assert.match(await js('gitPane.querySelector(".git-update-target").textContent'), /2 repositories: workspace, tools/);
          await js(`[...gitPane.querySelectorAll('.git-update-panel button')].find(item => item.textContent === 'Update').click()`);
          await until('gitPane.querySelector(".widget-status").textContent.includes("Skipped lib")', 'multi update');
          assert.match(await js('gitPane.querySelector(".widget-status").textContent'), /^Everything is up to date\. Skipped lib/);

          // Changelists: a new list, a file moved into it with F6, the list made active so new changes go
          // there, a rename, a layout round trip, then deleting it puts its files back in Changes.
          await fs.writeFile(path.join(workspace, 'README.md'), '# Workspace\n\nAgain.\n');
          await fs.writeFile(path.join(tools, 'a.txt'), 'tool three\n');
          await until(`gitPane.querySelector('[aria-label="README.md, Modified"]') && gitPane.querySelector('[aria-label="a.txt, Modified"]')`, 'new changes');
          await js(`gitCommand('new-changelist')`);
          await until(`!!${slot}.querySelector('input[aria-label="Name"]')`, 'new changelist form');
          await setField('input[aria-label="Name"]', 'Changes');
          assert.match(await js(`${slot}.querySelector('.form-status').textContent`), /already a changelist/);
          await setField('input[aria-label="Name"]', 'Docs');
          await slotButton('Create');
          await until(`gitPane.querySelector('.git-row[data-list="Docs"]')`, 'Docs list');
          await js(`gitPane.querySelector('[aria-label="README.md, Modified"]').click()`);
          await js(`gitPane.querySelector('.git-tree').dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', code: 'F6', bubbles: true }))`);
          await until(`!!${slot}.querySelector('input[aria-label="Changelist"]')`, 'move form');
          await setField('input[aria-label="Changelist"]', 'Docs');
          await slotButton('Move');
          await until(`gitPane.querySelector('.git-row[data-list="Docs"]')?.getAttribute('aria-label') === 'Docs, 1 file'`, 'moved to Docs');
          await js(`gitPane.querySelector('.git-row[data-list="Docs"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 160, clientY: 200 }))`);
          await until(`!!document.querySelector('#widget-menu:popover-open')`, 'changelist menu');
          const listItems = await js(`[...document.querySelectorAll('#widget-menu button')].map(item => item.textContent)`);
          for (const item of ['New Changelist…', 'Rename Changelist…', 'Set Active Changelist', 'Delete Changelist']) assert.ok(listItems.includes(item), item + ' in ' + JSON.stringify(listItems));
          await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent === 'Set Active Changelist').click()`);
          await until(`gitPane.querySelector('.git-row[data-list="Docs"]').getAttribute('aria-label') === 'Docs (active changelist), 1 file'`, 'Docs active');
          await fs.writeFile(path.join(workspace, 'notes.md'), 'notes two\n');
          await until(`gitPane.querySelector('.git-row[data-list="Docs"]').getAttribute('aria-label') === 'Docs (active changelist), 2 files'`, 'new change joins the active list');
          assert.equal(await js(`gitPane.querySelector('[aria-label="notes.md, Modified"]').getAttribute('aria-checked')`), 'true');
          for (const theme of ['dark', 'light', 'midnight']) {
            await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
            await js('setMaximized(active, gitPane)');
            await shot('git-changelists-' + theme);
            await js('setMaximized(active)');
          }
          await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
          await js(`gitPane.querySelector('.git-row[data-list="Docs"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 160, clientY: 200 }))`);
          await until(`!!document.querySelector('#widget-menu:popover-open')`, 'changelist menu again');
          await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent === 'Rename Changelist…').click()`);
          await until(`${slot}.querySelector('input[aria-label="Name"]')?.value === 'Docs'`, 'rename form');
          await setField('input[aria-label="Name"]', 'Documentation');
          await slotButton('Rename');
          await until(`gitPane.querySelector('.git-row[data-list="Documentation"]')`, 'renamed list');
          const layout = JSON.parse(await js('JSON.stringify(workspaceWidgets.get(gitPane).record.config)'));
          assert.deepEqual(layout.changelists, [{ name: 'Documentation', paths: ['README.md', 'notes.md'] }]);
          assert.equal(layout.activeChangelist, 'Documentation');
          assert.equal(await js('gitRecord(JSON.parse(JSON.stringify(workspaceWidgets.get(gitPane).record.config))).config.changelists[0].paths.length'), 2);
          await settleMultiStats();
          await js(`gitPane.querySelector('.git-row[data-list="Documentation"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 160, clientY: 200 }))`);
          await until(`!!document.querySelector('#widget-menu:popover-open')`, 'changelist menu to delete');
          await js(`[...document.querySelectorAll('#widget-menu button')].find(item => item.textContent === 'Delete Changelist').click()`);
          await until(`!gitPane.querySelector('.git-row[data-list="Documentation"]') && gitPane.querySelector('.git-row[aria-label="Changes, 3 files"]')`, 'list deleted');
          assert.deepEqual(await js('workspaceWidgets.get(gitPane).record.config.changelists'), []);
          await js('closePane(active, gitPane); window.gitPane = null; 0');
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });
        }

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
        console.log('PASS git folder access, several repositories (nested, submodule, commit, push, fetch, update, current repository), changelists, tree, include checkboxes, partial commit, editing and revert, commit, amend, commit and push, fetch, update, conflict abort, console, branch popup, log (graph, filters, paging, details, tag, cherry-pick, revert, reset, compare with local), stashes, file history across renames, diff with working tree, annotate, interactive rebase (reorder, squash, reword, drop, conflict abort, cancel), undo commit, tags (push, delete here and on the remote), remotes (add, rename, remove, credentials hidden), add to .gitignore, create repository, clone, watcher, rollback, layout, lifecycle and disposal');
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
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
