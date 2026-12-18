// Checks terminal command marks (OSC 133) and file path links in the running app: real shells mark their
// prompts, each command keeps its text, output and exit code, marks show beside prompts (failed ones in the
// error colour), the mark menu copies output, Ctrl+Up / Ctrl+Down move between prompts, and Ctrl+click on a
// printed path opens File Viewer at the line (asking first outside granted folders) or File Explorer, and
// a paste with line breaks into a shell without bracketed paste asks first. Also checks the scrollback
// setting, per-pane zoom (Ctrl+= / Ctrl+- / Ctrl+0), Unicode 11 widths, and typing in several blocks.
// Uses an isolated profile and writes captures to screenshots/ui/ (screenshots/macos/ on macOS).
// Run with `npm run verify:terminal`.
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
    const ctrlClick = async (pane, needle) => {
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
          return { x: Math.round(screen.left + (x + 2.5) * screen.width / term.cols), y: Math.round(screen.top + (y - buffer.viewportY + 0.5) * screen.height / term.rows) };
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
    };
    const blocks = type => `[...active.page.querySelectorAll('.pane')].filter(pane => workspaceWidgets.get(pane)?.record.type === '${type}')`;
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        win.focus();
        await until('activeSession()?.state === "running"');
        await js('window.shellPane = active.current; void 0');
        await until('activeSession().marks.active');
        // A shell with slow startup files reads input only once its first prompt is drawn.
        await wait(1500);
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
          ['Copy Command', 'Copy Output', 'Copy Command and Output', 'Select Output']);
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
        await ctrlClick('shellPane', 'src/app.js:12:3');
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
        await ctrlClick('shellPane', 'src/app.js:30');
        await until('viewerPane.textContent.includes("Line 30")');
        assert.equal(await js(blocks('preview') + '.length'), 1);
        assert.equal(await js('fileEditorFor(viewerPane).selectionText()'), 'line 30 of app.js');
        assert.equal(asked.length, 1);
        // A folder opens in File Explorer, after its own confirmation.
        await js('focusPane(active, shellPane); void 0');
        await run('shellPane', 'echo "./src/"');
        await ctrlClick('shellPane', './src/');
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
