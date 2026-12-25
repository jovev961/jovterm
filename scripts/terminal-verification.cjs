// Checks terminal command marks (OSC 133) and file path links in the running app: real shells mark their
// prompts, each command keeps its text, output and exit code, marks show beside prompts (failed ones in the
// error colour), the mark menu copies output, Ctrl+Up / Ctrl+Down move between prompts, and Ctrl+click on a
// printed path opens File Viewer at the line (asking first outside granted folders) or File Explorer, and
// a paste with line breaks into a shell without bracketed paste asks first. Also checks the command cards
// (states, sticky line, Put at Prompt, the alternate screen, clearing and Effects off), the scrollback
// setting, per-pane zoom (Ctrl+= / Ctrl+- / Ctrl+0), Unicode 11 widths, and typing in several blocks.
// Uses an isolated profile and writes captures to screenshots/ui/ (screenshots/macos/ on macOS).
// Also checks keyboard hints (Ctrl+Shift+H) with real keys.
// Run with `npm run verify:terminal`; `npm run verify:terminal -- --hints` runs only the keyboard hints.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, clipboard, dialog, protocol } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
const windows = process.platform === 'win32';

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-terminal-'));
  app.setPath('userData', path.join(root, 'profile'));
  // A project outside every granted folder, for the path links.
  const project = path.join(root, 'project');
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  await fs.writeFile(path.join(project, 'src', 'app.js'), Array.from({ length: 40 }, (_, index) => 'line ' + (index + 1) + ' of app.js').join('\n') + '\n');
  // Confirmations are answered with the action and recorded.
  const asked = [];
  dialog.showMessageBox = async (_, options) => { asked.push(options); return { response: 1 }; };
  const shots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
  await fs.mkdir(shots, { recursive: true });
  app.on('browser-window-created', (_, win) => {
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const until = async (expression, tries = 300) => {
      for (let i = 0; i < tries; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const shot = async name => {
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    // Types a command into a terminal and waits for the shell's next prompt mark.
    const run = async (pane, line) => {
      const count = await js(`terminals.get(${pane}.dataset.id).marks.commands().length`);
      await js(`terminals.get(${pane}.dataset.id).term.input(${JSON.stringify(line + '\r')})`);
      try {
        await until(`terminals.get(${pane}.dataset.id).marks.commands().length > ${count} && !terminals.get(${pane}.dataset.id).marks.running`, 600);
      } catch (error) {
        // What the shell printed and what the marks saw, to tell a slow shell from a missed mark.
        console.error(await js(`(() => { const s = terminals.get(${pane}.dataset.id), b = s.term.buffer.active; const rows = [];
          for (let y = Math.max(0, b.length - 12); y < b.length; y++) rows.push(y + ': ' + b.getLine(y).translateToString(true));
          return JSON.stringify({ commands: s.marks.commands().map(c => [c.text, c.prompt.line]), running: s.marks.running, rows }, null, 1); })()`));
        throw error;
      }
    };
    // Ctrl+click (Cmd+click) on the last output row of a terminal that holds `needle`, as a user would:
    // hover first so xterm finds the link, then click. A block that is still gliding to its new place
    // (the layout morph) is measured once it has arrived.
    // Ctrl+click (Cmd+click) on printed text; for a path that exists, then the row `choose` of the menu it shows.
    const ctrlClick = async (pane, needle, choose) => {
      await until(`!document.getAnimations().some(animation => animation.id === 'morph')`);
      const point = JSON.parse(await js(`JSON.stringify((() => {
        const term = terminals.get(${pane}.dataset.id).term;
        term.scrollToBottom();
        const buffer = term.buffer.active;
        for (let y = buffer.length - 1; y >= 0; y--) {
          const text = buffer.getLine(y)?.translateToString(true) || '';
          const x = text.indexOf(${JSON.stringify(needle)});
          if (x < 0 || /Write-Output|echo /.test(text)) continue;
          const screen = ${pane}.querySelector('.xterm-screen').getBoundingClientRect();
          return { folder: terminals.get(${pane}.dataset.id).marks.directoryAt(y), row: y, cols: term.cols, prompts: terminals.get(${pane}.dataset.id).marks.commands().slice(-3).map(item => item.prompt.line), x: Math.round(screen.left + (x + 2.5) * screen.width / term.cols), y: Math.round(screen.top + (y - buffer.viewportY + 0.5) * screen.height / term.rows) };
        }
      })())`));
      assert.ok(point, 'printed: ' + needle);
      const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
      win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x - 3, y: point.y });
      await wait(100);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y, modifiers });
      await wait(300);
      win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers });
      if (!choose) return;
      try { await until('$("widget-menu").matches(":popover-open")'); } catch (error) {
        console.error('No menu', JSON.stringify(point), await js(`JSON.stringify((() => {
          const session = terminals.get(${pane}.dataset.id), term = session.term, screen = ${pane}.querySelector('.xterm-screen').getBoundingClientRect(), buffer = term.buffer.active;
          const y = Math.floor((${point.y} - screen.top) / (screen.height / term.rows)), at = document.elementFromPoint(${point.x}, ${point.y});
          return { directory: session.directory, folder: session.marks.directoryAt(buffer.viewportY + y), commands: session.marks.commands().slice(-4).map(item => [item.text, item.prompt.line, item.directory]), focused: document.hasFocus(), status: $('status').textContent, pointer: term.element.className, at: at?.className, inside: ${pane}.contains(at), base: buffer.baseY, view: buffer.viewportY,
            row: buffer.getLine(buffer.viewportY + y)?.translateToString(true), size: [term.cols, term.rows], cell: screen.height / term.rows };
        })())`));
        throw error;
      }
      const rows = JSON.parse(await js('JSON.stringify([...$("widget-menu").querySelectorAll("button")].map(row => row.textContent))'));
      assert.ok(rows.includes(choose) && rows.includes('Copy Path'), rows.join(' | '));
      await js(`[...$("widget-menu").querySelectorAll("button")].find(row => row.textContent === ${JSON.stringify(choose)}).click()`);
    };
    const blocks = type => `[...active.page.querySelectorAll('.pane')].filter(pane => workspaceWidgets.get(pane)?.record.type === '${type}')`;
    // 11. Keyboard hints: labels over the items on screen, copied or opened by real keys that never reach the shell.
    const checkHints = async () => {
      const mod = process.platform === 'darwin' ? 'meta' : 'control';
      const press = async (keyCode, modifiers = []) => {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        if (/^[a-z]$/i.test(keyCode) && !modifiers.includes(mod)) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        await wait(60);
      };
      const term = 'terminals.get(hintPane.dataset.id).term';
      const open = 'Boolean(openHints)';
      const show = async () => {
        await js(`${term}.focus()`);
        await press('H', [mod, 'shift']);
        try { await until(open, 40); } catch (error) {
          console.error(await js(`(() => { const b = ${term}.buffer.active; return JSON.stringify({ status: $('status').textContent, focus: document.activeElement.className, view: b.viewportY, base: b.baseY,
            rows: Array.from({ length: ${term}.rows }, (_, y) => b.getLine(b.viewportY + y)?.translateToString(true)).filter(Boolean) }); })()`));
          throw error;
        }
      };
      const type = async (text, modifiers) => {
        const label = await js(`openHints.labels.get(${JSON.stringify(text)})`);
        assert.ok(label, 'labelled: ' + text);
        for (const letter of label) await press(letter, modifiers);
      };
      const row = `(() => { const b = ${term}.buffer.active; return b.getLine(b.baseY + b.cursorY).translateToString(true); })()`;
      // A tab of its own, so nothing the other checks left behind matters.
      const clip = await clipboard.readText();
      await js('window.hintsFrom = active; addTab(); window.hintPane = active.current; void 0');
      await until('activeSession()?.state === "running" && activeSession().marks.active');
      await wait(1500);
      await run('hintPane', (windows ? 'Set-Location ' : 'cd ') + "'" + project + "'");
      await run('hintPane', 'echo "commit 5315de6a at https://example.com/x?a=1 on 10.0.0.1:8080 in src/app.js:12:3"');
      await until(`${term}.buffer.active && terminals.get(hintPane.dataset.id).marks.atPrompt`);
      const before = await js(row);
      const ran = await js('terminals.get(hintPane.dataset.id).marks.commands().length');
      for (const theme of ['dark', 'light', 'midnight']) {
        await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
        await show();
        await shot('terminal-hints-' + theme);
        await press('Escape');
        assert.equal(await js(open), false, 'Escape closes');
      }
      await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change'));`);
      // Each box lies on the cells that hold its text.
      await show();
      const off = await js(`(() => { const t = ${term}, screen = hintPane.querySelector('.xterm-screen').getBoundingClientRect(), b = t.buffer.active;
        const boxes = [...hintPane.querySelectorAll('.hint-box')].filter(box => box.querySelector('.hint-label'));
        return boxes.filter(box => { const at = box.getBoundingClientRect(), w = screen.width / t.cols, h = screen.height / t.rows;
          const text = b.getLine(b.viewportY + Math.round((at.top - screen.top) / h)).translateToString(false, Math.round((at.left - screen.left) / w), Math.round((at.right - screen.left) / w));
          return ![...openHints.labels.keys()].some(item => item.startsWith(text.trimEnd())) && box.append('<' + text + '>') === undefined; }).map(box => box.textContent); })()`);
      assert.deepEqual(off, [], 'boxes lie on their text');
      for (const text of ['5315de6a', 'https://example.com/x?a=1', '10.0.0.1:8080', 'src/app.js:12:3']) {
        if (!await js(open)) await show();
        await clipboard.writeText('nothing');
        await type(text);
        await until(`$('status').textContent === ${JSON.stringify('Copied ' + text)}`, 40);
        assert.equal(await clipboard.readText(), text);
        assert.equal(await js(open), false);
        assert.ok(await js(`${term}.element.contains(document.activeElement)`), 'the terminal has the focus again');
      }
      // Shift opens: a path shows its menu, an address is copied.
      await show();
      await type('src/app.js:12:3', ['shift']);
      await until('$("widget-menu").matches(":popover-open")');
      assert.ok(await js('[...$("widget-menu").querySelectorAll("button")].some(item => item.textContent === "Open in File Viewer")'));
      await js('$("widget-menu").hidePopover()');
      await show();
      await type('10.0.0.1:8080', ['shift']);
      await until('$("status").textContent === "Copied 10.0.0.1:8080"', 40);
      // Labels follow their text when output moves it, and go with it.
      await show();
      const label = await js('openHints.labels.get("5315de6a")');
      const lowest = () => js('Math.max(...openHints.shown.filter(hint => hint.text === "5315de6a").map(hint => hint.spans[0].row))');
      const baseY = () => js(`${term}.buffer.active.viewportY`);
      const [firstRow, firstBase] = [await lowest(), await baseY()];
      await js(`new Promise(done => ${term}.write('\\r\\n'.repeat(${term}.rows - 3), done))`);
      await wait(200);
      assert.equal(await js(open), true);
      assert.equal(await js('openHints.labels.get("5315de6a")'), label);
      assert.ok(await baseY() > firstBase, 'the screen scrolled');
      assert.equal(await lowest(), firstRow - (await baseY() - firstBase));
      await js(`new Promise(done => ${term}.write('\\r\\n'.repeat(${term}.rows), done))`);
      await until('!openHints', 40);
      // A shortcut closes the hints and still runs; the hints' own shortcut only closes them.
      await run('hintPane', 'echo "commit 5315de6a"');
      await show();
      await press('H', [mod, 'shift']);
      assert.equal(await js(open), false, 'the shortcut again closes');
      await show();
      await press('F', [mod, 'shift']);
      assert.equal(await js(open), false);
      await until('!$("find-bar").hidden', 40);
      await js('hideFind()');
      // The find bar gives its height back: the terminal resizes, which closes hints, and ConPTY repaints.
      await wait(800);
      // More than 26 items get two letters; one letter narrows them and Backspace goes back.
      await js(`new Promise(done => ${term}.write('\\r\\n' + Array.from({ length: 40 }, (_, index) => 5000 + index).join(' ') + ' ', done))`);
      await show();
      const count = () => js('hintPane.querySelectorAll(".hint-label").length');
      const all = await count();
      assert.ok(all >= 40);
      await press('j');
      const some = await count();
      assert.ok(some > 0 && some < all, 'one letter narrows the labels');
      await shot('terminal-hints-typed-dark');
      await press('Backspace');
      assert.equal(await count(), all);
      await type('5017');
      await until('$("status").textContent === "Copied 5017"', 40);
      // Nothing was typed into the shell or run.
      assert.equal(await js('terminals.get(hintPane.dataset.id).marks.commands().length'), ran + 1, 'only the echo above ran');
      await js(`${term}.input("\\r")`);
      await wait(500);
      assert.equal(await js(row), before, 'the prompt is empty');
      await js('closeTab(active)');
      await until('!document.contains(hintPane)', 40);
      await js('activate(hintsFrom); void 0');
      await clipboard.writeText(clip);
      await wait(300);
    };
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        win.focus();
        await until('activeSession()?.state === "running"');
        await js('window.shellPane = active.current; void 0');
        await until('activeSession().marks.active');
        // A shell with slow startup files reads input only once its first prompt is drawn.
        await wait(1500);
        if (process.argv.includes('--hints')) {
          await checkHints();
          console.log('PASS terminal hints');
          return;
        }
        // 1. Real commands: success with output, a program's exit code, and a failure.
        const fail = windows ? 'cmd /c exit 3' : 'sh -c "exit 3"';
        const missing = windows ? 'Get-Item jov-missing-item' : 'ls jov-missing-item';
        await run('shellPane', 'echo alpha; echo beta');
        await run('shellPane', fail);
        await run('shellPane', missing);
        const commands = JSON.parse(await js(`JSON.stringify(activeSession().marks.commands().map(command => ({ text: command.text, exit: command.exit, output: activeSession().marks.output(command) })))`));
        console.log(JSON.stringify(commands, null, 1));
        assert.deepEqual(commands.map(command => command.text), ['echo alpha; echo beta', fail, missing]);
        assert.equal(commands[0].exit, 0);
        assert.equal(commands[0].output, 'alpha\nbeta');
        assert.equal(commands[1].exit, 3);
        assert.ok(commands[2].exit !== 0 && commands[2].exit !== undefined, 'a failed command has a non-zero exit');
        assert.match(commands[2].output, /jov-missing-item/);
        // 2. Marks beside the prompts; failed ones carry data-failed.
        await until('shellPane.querySelectorAll(".command-mark").length === 3');
        assert.equal(await js('shellPane.querySelectorAll(".command-mark[data-failed]").length'), 2);
        const box = JSON.parse(await js('JSON.stringify((() => { const mark = shellPane.querySelector(".command-mark"), screen = shellPane.querySelector(".xterm-screen"); const a = mark.getBoundingClientRect(), b = screen.getBoundingClientRect(); return { right: a.right, left: b.left, width: a.width, height: a.height }; })())'));
        assert.ok(box.right <= box.left + 1 && box.width > 0 && box.height > 0, 'the mark sits in the padding left of the text: ' + JSON.stringify(box));
        await shot('terminal-marks-dark');
        // 3. The mark menu copies a command's output.
        await js('shellPane.querySelector(".command-mark button").click()');
        await until('$("widget-menu").matches(":popover-open")');
        assert.deepEqual(JSON.parse(await js('JSON.stringify([...$("widget-menu").querySelectorAll("button")].map(row => row.textContent))')),
          ['Copy Command', 'Copy Output', 'Copy Command and Output', 'Select Output', 'Put at Prompt']);
        await shot('terminal-mark-menu-dark');
        // Electron 45 reads and writes the clipboard asynchronously in the main process.
        const readClipboard = async () => String(await clipboard.readText());
        await clipboard.writeText('');
        await js('[...$("widget-menu").querySelectorAll("button")].find(row => row.textContent === "Copy Output").click()');
        for (let i = 0; i < 40 && await readClipboard() !== 'alpha\nbeta'; i++) await wait(50);
        assert.equal(await readClipboard(), 'alpha\nbeta');
        // Copy Last Command Output from the palette's action.
        await js('copyLastOutput()');
        for (let i = 0; i < 40 && !(await readClipboard()).includes('jov-missing-item'); i++) await wait(50);
        assert.match(await readClipboard(), /jov-missing-item/);
        // 4. Ctrl+Up / Ctrl+Down (Cmd on macOS) scroll between prompts in a long scrollback.
        await run('shellPane', windows ? '1..80 | ForEach-Object { "line $_" }' : 'seq 1 80');
        await js('activeSession().term.focus()');
        const lines = JSON.parse(await js('JSON.stringify(activeSession().marks.commands().map(command => command.prompt.line))'));
        const key = direction => win.webContents.sendInputEvent({ type: 'keyDown', keyCode: direction, modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
        key('Up');
        await until(`activeSession().term.buffer.active.viewportY === ${lines.at(-1)}`, 40);
        key('Up');
        await until(`activeSession().term.buffer.active.viewportY === ${lines.at(-2)}`, 40);
        key('Down');
        await until(`activeSession().term.buffer.active.viewportY === ${lines.at(-1)}`, 40);
        await shot('terminal-marks-jump-dark');
        // Command cards. Scrolled into the long output, its command is in the top row; a click goes to it.
        // Cards are read from the top of the screen down; the overlay appends them as they come into view.
        await js('window.cardsIn = pane => [...pane.querySelectorAll(".command-card")].sort((a, b) => a.offsetTop - b.offsetTop); void 0');
        const cards = () => js('JSON.stringify(cardsIn(shellPane).map(card => card.dataset.state))').then(JSON.parse);
        const stickyShown = '!shellPane.querySelector(".command-sticky").hidden';
        const viewport = 'activeSession().term.buffer.active.viewportY';
        assert.equal(await js(stickyShown), false, 'the prompt itself is the top row');
        await js(`activeSession().term.scrollToLine(${lines.at(-1) + 10})`);
        await until(stickyShown, 40);
        assert.match(await js('shellPane.querySelector(".command-sticky-text").textContent'), windows ? /ForEach-Object/ : /seq 1 80/);
        assert.deepEqual(await cards(), ['ok']);
        await shot('terminal-cards-sticky-dark');
        await js('shellPane.querySelector(".command-sticky").click()');
        await until(`${viewport} === ${lines.at(-1)} && !(${stickyShown})`, 40);
        await js('activeSession().term.scrollToTop()');
        await until('shellPane.querySelectorAll(".command-card").length === 4', 40);
        assert.deepEqual(await cards(), ['ok', 'fail', 'fail', 'ok']);
        assert.match(await js('cardsIn(shellPane)[1].querySelector(".command-status").textContent'), /^exit 3 · /);
        // No label lies over text: each one shown has only blank cells under it.
        const covered = await js(`(() => { const term = activeSession().term, screen = shellPane.querySelector('.xterm-screen').getBoundingClientRect();
          return [...shellPane.querySelectorAll('.command-head:not([hidden])')].filter(head => { const box = head.getBoundingClientRect();
            const row = term.buffer.active.viewportY + Math.round((box.top - screen.top) / (screen.height / term.rows));
            return term.buffer.active.getLine(row).translateToString(true, Math.floor((box.left - screen.left) / (screen.width / term.cols))); }).length; })()`);
        assert.equal(covered, 0, 'labels only over blank cells');
        await js('activeSession().term.scrollToBottom()');
        await until(`!(${stickyShown})`, 40);
        // Put at Prompt types the command and never runs it.
        const promptRow = `(() => { const b = activeSession().term.buffer.active; return b.getLine(b.baseY + b.cursorY).translateToString(true); })()`;
        const ran = await js('activeSession().marks.commands().length');
        await js('putAtPrompt(activeSession(), activeSession().marks.commands()[0]); void 0');
        await until(`${promptRow}.includes('echo alpha; echo beta')`, 100);
        await wait(400);
        assert.equal(await js('activeSession().marks.commands().length'), ran, 'nothing ran');
        assert.equal(await js('activeSession().marks.running'), false);
        await js('activeSession().term.input("\\x03")');
        await until(`!${promptRow}.includes('echo alpha')`, 100);
        await until('activeSession().marks.atPrompt', 100);
        // A command with a line break is refused.
        await js('putAtPrompt(activeSession(), { text: "echo no-a\\necho no-b" }); void 0');
        await wait(300);
        assert.ok(!(await js(promptRow)).includes('no-a'));
        // Effects off draws nothing and keeps the marks.
        const effects = value => js(`$('effects').value = '${value}'; $('effects').dispatchEvent(new Event('change')); void 0`);
        await effects('off');
        assert.deepEqual(await cards(), []);
        assert.ok(await js('shellPane.querySelectorAll(".command-mark").length') > 0);
        await effects('full');
        await js('activeSession().term.scrollToTop()');
        await until('shellPane.querySelectorAll(".command-card").length > 0', 40);
        // The alternate screen has no cards. A second terminal keeps the commands above for the later checks.
        await js(`addTerminal(active, 'horizontal'); window.cardPane = active.current; void 0`);
        await until('activeSession()?.state === "running" && activeSession().marks.active');
        await wait(1000);
        await run('cardPane', 'echo delta');
        await until('cardPane.querySelectorAll(".command-card").length === 1', 40);
        await js('new Promise(done => activeSession().term.write("\\x1b[?1049h", done))');
        await until('cardPane.querySelectorAll(".command-card").length === 0', 40);
        await js('new Promise(done => activeSession().term.write("\\x1b[?1049l", done))');
        await until('cardPane.querySelectorAll(".command-card").length === 1', 40);
        // Clearing the screen takes the cards of the cleared commands with it.
        await js(`activeSession().term.input("clear\\r")`);
        await until(`activeSession().marks.atPrompt && ![...activeSession().marks.commands()].some(command => command.text === 'echo delta')`, 200);
        await wait(300);
        assert.ok(!(await js('[...cardPane.querySelectorAll(".command-card")].some(card => card.dataset.state === "fail")')));
        assert.ok(await js('cardPane.querySelectorAll(".command-card").length') <= 1, 'at most the clear command itself');
        await js('closePane(active, cardPane); focusPane(active, shellPane); void 0');
        await wait(300);
        await js('activeSession().term.scrollToBottom()');
        // 5. Command Prompt marks its prompts without exit codes.
        if (windows) {
          await js(`addTerminal(active, 'horizontal', { profile: 'cmd' }); window.cmdPane = active.current; void 0`);
          await until('activeSession()?.state === "running" && activeSession().marks.active');
          await run('cmdPane', 'echo gamma');
          const cmd = JSON.parse(await js('JSON.stringify(activeSession().marks.commands().map(command => ({ text: command.text, exit: command.exit, output: activeSession().marks.output(command) })))'));
          assert.deepEqual(cmd, [{ text: 'echo gamma', output: 'gamma' }]);
        }
        // 6. File paths: Ctrl+click opens File Viewer at the line, after a confirmation outside granted folders.
        await js('if (window.cmdPane) closePane(active, cmdPane); focusPane(active, shellPane); void 0');
        await wait(300);
        asked.splice(0);
        await run('shellPane', (windows ? 'Set-Location ' : 'cd ') + "'" + project + "'");
        await run('shellPane', 'echo "src/app.js:12:3"');
        await ctrlClick('shellPane', 'src/app.js:12:3', 'Open in File Viewer');
        await until(blocks('preview') + '.length === 1');
        await js(`window.viewerPane = ${blocks('preview')}[0]; void 0`);
        assert.equal(asked.length, 1);
        assert.match(asked[0].message, /Open this file in File Viewer/);
        assert.ok(asked[0].detail.startsWith(await fs.realpath(path.join(project, 'src', 'app.js'))), asked[0].detail);
        await until('viewerPane.textContent.includes("Line 12, column 3")');
        assert.equal(await js('fileEditorFor(viewerPane).selectionText()'), 'line 12 of app.js');
        await shot('terminal-path-viewer-dark');
        // The viewer narrowed the terminal and its long prompts rewrapped: every mark is still on the first
        // row of its prompt.
        const misplaced = await js(`(() => {
          const session = terminals.get(shellPane.dataset.id), buffer = session.term.buffer.active;
          return session.marks.commands().filter(command => {
            const line = buffer.getLine(command.prompt.line);
            return !line || line.isWrapped || (${windows} && !line.translateToString(true).startsWith('PS '));
          }).length;
        })()`);
        if (misplaced) console.error(await js(`(() => { const s = terminals.get(shellPane.dataset.id), b = s.term.buffer.active; const rows = [];
          for (let y = Math.max(0, b.length - 30); y < b.length; y++) { const l = b.getLine(y); rows.push(y + (l.isWrapped ? ' w' : '  ') + ': ' + l.translateToString(true)); }
          return JSON.stringify({ base: b.baseY, prompts: s.marks.commands().map(c => [c.text, c.prompt.line, c.output.line, c.end.line]), rows }, null, 1); })()`));
        assert.equal(misplaced, 0, 'marks on their prompt rows after a resize');
        // The same file again: the open viewer moves to the new line, and nothing is asked twice.
        await js('focusPane(active, shellPane); void 0');
        await run('shellPane', 'echo "src/app.js:30"');
        await ctrlClick('shellPane', 'src/app.js:30', 'Open in File Viewer');
        await until('viewerPane.textContent.includes("Line 30")');
        assert.equal(await js(blocks('preview') + '.length'), 1);
        assert.equal(await js('fileEditorFor(viewerPane).selectionText()'), 'line 30 of app.js');
        assert.equal(asked.length, 1);
        // A folder opens in File Explorer, after its own confirmation.
        await js('focusPane(active, shellPane); void 0');
        await run('shellPane', 'echo "./src/"');
        await ctrlClick('shellPane', './src/', 'Open in JovTerm');
        await until(blocks('explorer') + '.length === 1');
        assert.match(asked[1].message, /Open this folder in File Explorer/);
        await until(blocks('explorer') + '[0].textContent.includes("app.js")');
        // A path that does not exist says so.
        await js('focusPane(active, shellPane); void 0');
        await run('shellPane', 'echo "src/missing.js:3"');
        await ctrlClick('shellPane', 'src/missing.js:3');
        await until('$("status").textContent.includes("No file or folder named src/missing.js")');
        assert.ok(!(await js('$("status").textContent')).startsWith('Error invoking'), 'the message is the reason alone');
        assert.equal(asked.length, 2);
        // 7. Paste check: Ctrl+Shift+V (Cmd+Shift+V) with line breaks asks first in a shell without
        // bracketed paste; Cancel sends nothing, Paste as One Line joins the lines, Paste sends them all.
        const mod = process.platform === 'darwin' ? 'meta' : 'control';
        const focusShell = () => js('focusPane(active, shellPane); terminals.get(shellPane.dataset.id).term.focus(); void 0');
        const pasteKey = async () => { await focusShell(); await wait(100); win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'V', modifiers: [mod, 'shift'] }); };
        const markCount = () => js('terminals.get(shellPane.dataset.id).marks.commands().length');
        const markTexts = count => js(`JSON.stringify(terminals.get(shellPane.dataset.id).marks.commands().slice(-${count}).map(command => command.text))`).then(JSON.parse);
        const bracketed = await js('terminals.get(shellPane.dataset.id).term.modes.bracketedPasteMode');
        await clipboard.writeText('echo one\necho two\n');
        let before = await markCount();
        if (bracketed) {
          // The shell handles pastes itself (zsh, bash 5.1): nothing is asked.
          await pasteKey();
          await wait(800);
          assert.equal(await js('$("paste-dialog").open'), false);
          await js('terminals.get(shellPane.dataset.id).term.input("\\x03")');
        } else {
          await pasteKey();
          await until('$("paste-dialog").open');
          assert.equal(await js('$("paste-heading").textContent'), 'Paste 2 lines?');
          assert.deepEqual(JSON.parse(await js('JSON.stringify([...$("paste-lines").children].map(row => row.lastChild.textContent))')), ['echo one', 'echo two']);
          await shot('terminal-paste-dark');
          await wait(300);
          assert.equal(await markCount(), before, 'nothing ran while the sheet is open');
          // Cancel sends nothing.
          await js('$("paste-dialog").querySelector(".sheet-foot [data-dismiss]").click()');
          await until('!$("paste-dialog").open');
          await wait(500);
          assert.equal(await markCount(), before);
          // Paste as One Line types the joined line without running it.
          await pasteKey();
          await until('$("paste-dialog").open');
          await js('$("paste-line").click()');
          await until('!$("paste-dialog").open');
          await wait(500);
          assert.equal(await markCount(), before);
          await js('terminals.get(shellPane.dataset.id).term.input("\\r")');
          await until(`terminals.get(shellPane.dataset.id).marks.commands().length === ${before + 1} && !terminals.get(shellPane.dataset.id).marks.running`, 600);
          assert.deepEqual(await markTexts(1), ['echo one echo two']);
          // Paste sends every line, and the shell runs each. Both lines arrive in one input chunk, which the
          // marks count as one command, so the shell's output is checked instead.
          const printed = word => `(() => { const b = terminals.get(shellPane.dataset.id).term.buffer.active;
            for (let y = b.length - 1; y >= Math.max(0, b.length - 40); y--) if (b.getLine(y)?.translateToString(true).trim() === '${word}') return true; return false; })()`;
          await clipboard.writeText('echo paste-a\necho paste-b\n');
          await pasteKey();
          await until('$("paste-dialog").open');
          await js('$("paste-confirm").click()');
          await until(printed('paste-b'), 600);
          assert.ok(await js(printed('paste-a')));
          await until('!terminals.get(shellPane.dataset.id).marks.running', 600);
          // With the setting off, the paste goes straight in.
          await js('$("paste-check").checked = false; $("paste-check").dispatchEvent(new Event("change"))');
          await clipboard.writeText('echo paste-c\n');
          await pasteKey();
          await until(printed('paste-c'), 600);
          assert.equal(await js('$("paste-dialog").open'), false);
          await js('$("paste-check").checked = true; $("paste-check").dispatchEvent(new Event("change"))');
          await clipboard.writeText('echo one\necho two\n');
        }
        // 9. Terminal settings: scrollback for open terminals, per-pane zoom from the keyboard with its header
        // chip, and Unicode 11 widths.
        await js(`splitActive('horizontal'); window.secondPane = active.current; void 0`);
        await until('terminals.get(secondPane.dataset.id)?.state === "running"');
        const option = (pane, name) => js(`terminals.get(${pane}.dataset.id).term.options.${name}`);
        await js('$("scrollback").value = "1000"; $("scrollback").dispatchEvent(new Event("change"))');
        assert.equal(await option('shellPane', 'scrollback'), 1000);
        assert.equal(await option('secondPane', 'scrollback'), 1000);
        assert.equal(JSON.parse(await js('localStorage.getItem("preferences")')).scrollback, 1000, 'saved');
        await js('$("scrollback").value = "250"; $("scrollback").dispatchEvent(new Event("change"))');
        assert.equal(await option('shellPane', 'scrollback'), 1000, 'out of range keeps the value');
        await js('$("scrollback").value = "4000"; $("scrollback").dispatchEvent(new Event("change"))');
        const base = await js('settings.font');
        const zoomKey = async keyCode => { await focusShell(); await wait(100); win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [mod] }); await wait(150); };
        const cols = await js('terminals.get(shellPane.dataset.id).term.cols');
        await zoomKey('=');
        await zoomKey('=');
        assert.equal(await option('shellPane', 'fontSize'), base + 2);
        assert.equal(await option('secondPane', 'fontSize'), base, 'only the focused block zooms');
        assert.ok(await js('terminals.get(shellPane.dataset.id).term.cols') < cols, 'fewer columns fit');
        assert.equal(await js('shellPane.querySelector(".zoom-chip")?.textContent'), Math.round((base + 2) / base * 100) + '%');
        assert.equal(await js('secondPane.querySelector(".zoom-chip")'), null);
        await zoomKey('-');
        assert.equal(await option('shellPane', 'fontSize'), base + 1);
        await zoomKey('0');
        assert.equal(await option('shellPane', 'fontSize'), base);
        assert.equal(await js('shellPane.querySelector(".zoom-chip")'), null, 'the chip leaves at 100%');
        assert.equal(await js('terminals.get(shellPane.dataset.id).term.cols'), cols);
        // The chip resets too; the global font size keeps the zoom step.
        await zoomKey('=');
        await js('shellPane.querySelector(".zoom-chip").click()');
        assert.equal(await option('shellPane', 'fontSize'), base);
        // An emoji takes two cells with Unicode 11 and one with the setting off.
        const emojiWidth = () => js(`new Promise(done => { const term = terminals.get(secondPane.dataset.id).term;
          term.write('\\r\\n\\u{1F600}', () => done(term.buffer.active.cursorX)); })`);
        assert.equal(await js('terminals.get(secondPane.dataset.id).term.unicode.activeVersion'), '11');
        assert.equal(await emojiWidth(), 2);
        await js('$("unicode11").checked = false; $("unicode11").dispatchEvent(new Event("change"))');
        assert.equal(await js('terminals.get(secondPane.dataset.id).term.unicode.activeVersion'), '6');
        assert.equal(await emojiWidth(), 1);
        assert.equal(JSON.parse(await js('localStorage.getItem("preferences")')).unicode11, false, 'saved');
        await js('$("unicode11").checked = true; $("unicode11").dispatchEvent(new Event("change"))');
        // 10. Typing in several blocks: Ctrl+Shift+I (Cmd+Shift+I) opens the sheet with both terminals; keys
        // typed in one block of the group reach the other, replies and untyped input do not, a paste asks once
        // for both blocks, and closing a member ends the group.
        await js('terminals.get(secondPane.dataset.id).term.clear(); void 0');
        await focusShell();
        await wait(100);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'I', modifiers: [mod, 'shift'] });
        await until('$("broadcast-dialog").open');
        assert.equal(await js('$("broadcast-list").querySelectorAll("input:checked").length'), 2);
        await shot('terminal-broadcast-sheet-dark');
        await js('$("broadcast-confirm").click()');
        await until('!$("broadcast-dialog").open');
        assert.equal(await js('active.broadcast?.size'), 2);
        assert.equal(await js('shellPane.hasAttribute("data-broadcast") && secondPane.hasAttribute("data-broadcast")'), true);
        assert.equal(await js('$("broadcast-status").hidden'), false);
        assert.ok(!(await js('JSON.stringify(captureTabs(tabs, active))')).includes('broadcast'), 'not saved with the layout');
        const shownIn = (pane, word) => `(() => { const b = terminals.get(${pane}.dataset.id).term.buffer.active;
          for (let y = b.length - 1; y >= Math.max(0, b.length - 40); y--) if (b.getLine(y)?.translateToString(true).trim() === '${word}') return true; return false; })()`;
        // Replies and input that was not typed stay in their own block.
        await js(`window.forwardedInput = 0; (() => { const term = terminals.get(secondPane.dataset.id).term; const input = term.input.bind(term);
          term.input = (...values) => { window.forwardedInput++; return input(...values); }; })(); void 0`);
        await js(`(() => { const session = terminals.get(shellPane.dataset.id); session.typedAt = performance.now();
          forwardInput(session, '\\x1b[<0;3;4M'); forwardInput(session, '\\x1b[I'); forwardInput(session, '\\x1b[?1;2c');
          session.typedAt = -Infinity; forwardInput(session, 'x'); })(); void 0`);
        assert.equal(await js('window.forwardedInput'), 0);
        // Real keys in the first block run the command in both.
        await focusShell();
        await wait(100);
        for (const char of 'echo jov-broadcast') {
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: char });
          win.webContents.sendInputEvent({ type: 'char', keyCode: char });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: char });
        }
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
        await until(shownIn('shellPane', 'jov-broadcast'), 600);
        await until(shownIn('secondPane', 'jov-broadcast'), 600);
        assert.ok(await js('window.forwardedInput') > 0);
        await until('!terminals.get(shellPane.dataset.id).marks.running && !terminals.get(secondPane.dataset.id).marks.running', 600);
        if (!bracketed) {
          await clipboard.writeText('echo group-a\necho group-b\n');
          await pasteKey();
          await until('$("paste-dialog").open');
          assert.equal(await js('$("paste-heading").textContent'), 'Paste 2 lines into 2 blocks?');
          await js('$("paste-confirm").click()');
          await until(shownIn('shellPane', 'group-b'), 600);
          await until(shownIn('secondPane', 'group-b'), 600);
          await until('!terminals.get(shellPane.dataset.id).marks.running && !terminals.get(secondPane.dataset.id).marks.running', 600);
        }
        // The captures show the status bar, which names the group.
        await js('updateChromeSetting("showStatus", true); $("status").hidden = true; void 0');
        assert.equal(await js('$("broadcast-status").textContent'), 'Typing in 2 blocks');
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await shot('terminal-broadcast-' + theme);
        }
        await js(`$('theme').value = 'dark'; $('theme').dispatchEvent(new Event('change')); updateChromeSetting('showStatus', false);`);
        // The block menu offers Stop while the block is in the group.
        await js(`openWidgetMenu(active, secondPane, 200, 200); void 0`);
        assert.ok(await js('[...$("widget-menu").querySelectorAll("button")].some(row => row.textContent === "Stop Typing in Several Blocks")'));
        await js('$("widget-menu").hidePopover()');
        await js('closePane(active, secondPane); focusPane(active, shellPane); void 0');
        assert.equal(await js('active.broadcast'), undefined, 'one block alone is no group');
        assert.equal(await js('shellPane.hasAttribute("data-broadcast") || Boolean(shellPane.querySelector(".broadcast-tool"))'), false);
        assert.equal(await js('$("broadcast-status").hidden'), true);
        await checkHints();
        // Zoomed for the captures below.
        await zoomKey('=');
        await zoomKey('=');
        // 8. The marks, an opened file and the paste sheet in each theme.
        for (const theme of ['dark', 'light', 'midnight']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'));`);
          await shot('terminal-marks-' + theme);
          if (bracketed) continue;
          await pasteKey();
          await until('$("paste-dialog").open');
          await shot('terminal-paste-' + theme);
          await js('$("paste-dialog").close()');
        }
        console.log('PASS terminal');
      } catch (error) { console.error(error); process.exitCode = 1; }
      finally {
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        await wait(1000);
        app.exit(process.exitCode || 0);
      }
    });
  });
  require(repo + '/src/main/app.js');
})();
