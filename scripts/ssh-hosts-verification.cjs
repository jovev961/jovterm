// Verifies the SSH Hosts block: empty state, import from a temporary OpenSSH config, creating, validating,
// editing, duplicating and deleting profiles (native confirmation), the dialog staying in step, opening
// Terminal, Files and Git on a host, the open-block list and counts, keyboard use, serialization, and
// captures in all three themes into screenshots/ssh-hosts. Hosts use the reserved .invalid domain, so
// the ssh processes the opened blocks start fail at once and reach no network host.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
// App shortcuts use Cmd on macOS and Ctrl elsewhere (primaryKey in chrome.js).
const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey';

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-ssh-hosts-'));
  app.setPath('userData', userData);
  // The import reads ~/.ssh/config; point the home folder at a temporary one.
  const home = path.join(userData, 'home');
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fs.writeFile(path.join(home, '.ssh', 'config'), [
    'Host *', '  ServerAliveInterval 30', '',
    'Host build.invalid', '  HostName 10.20.0.5', '  User deploy', '  Port 2222', '',
    'Host web-1.invalid web-2.invalid', '  User www', '',
    'Host staging.invalid', '  HostName staging.example.invalid', '',
    'Match host *.corp', '  User corp', '',
  ].join('\r\n'));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  const shots = path.join(__dirname, '..', 'screenshots', 'ssh-hosts');
  await fs.mkdir(shots, { recursive: true });
  let answer = 0;
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: answer };
  };

  app.on('browser-window-created', (_, win) => {
    const js = source => win.webContents.executeJavaScript(source);
    async function until(condition, timeout = 10000) {
      const end = performance.now() + timeout;
      do {
        if (await condition()) return;
        await wait(40);
      } while (performance.now() < end);
      throw new Error('Timed out: ' + condition);
    }
    const shot = async name => {
      await wait(250);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const rows = () => js('Array.from(sshPane.querySelectorAll(".ssh-row")).map(row => row.querySelector(".ssh-row-name").textContent)');
    const saved = () => js('JSON.parse(localStorage.getItem("sshProfiles") || "[]")');
    const row = name => `Array.from(sshPane.querySelectorAll('.ssh-row')).find(row => row.querySelector('.ssh-row-name').textContent === ${JSON.stringify(name)})`;
    const fill = values => js(`(() => {
      for (const [key, value] of Object.entries(${JSON.stringify(values)})) {
        const input = sshPane.querySelector('[name="ssh-host-' + key + '"]');
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    const press = label => js(`Array.from(sshPane.querySelectorAll('.ssh-details button')).find(node => node.textContent.trim() === ${JSON.stringify(label)}).click()`);
    const blockCount = () => js('active.page.querySelectorAll(".pane").length');

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        assert.equal(await js('widgetRegistry.get("ssh").label'), 'SSH Hosts');

        // Empty state, from the palette.
        await js(`openPalette(); $("command-query").value = "ssh show hosts"; renderCommands(); $("command-list").querySelector("button").click()`);
        await js('window.sshPane = active.page.querySelector(".pane.ssh-block"); 0');
        await until(() => js('sshPane.querySelector(".widget-state:not([hidden])")?.textContent.includes("No SSH hosts yet")'));
        assert.equal(await js('sshPane.querySelector(".ssh-details").hidden'), true);
        await shot('ssh-hosts-empty');

        // Import: four single-host aliases; the wildcard and Match blocks are skipped.
        await js(`Array.from(sshPane.querySelectorAll('.widget-state button')).find(node => node.textContent.startsWith('Import')).click()`);
        await until(() => js('sshPane.querySelectorAll(".ssh-import-row").length === 4'));
        assert.deepEqual(await js('Array.from(sshPane.querySelectorAll(".ssh-import-row .ssh-row-address")).map(node => node.textContent)'),
          ['deploy@10.20.0.5:2222', 'www@web-1.invalid', 'www@web-2.invalid', 'staging.example.invalid']);
        await shot('ssh-hosts-import');
        await js(`sshPane.querySelectorAll('.ssh-import-row input')[2].click()`);
        await press('Import');
        await until(async () => (await saved()).length === 3);
        assert.deepEqual((await saved()).map(({ name, host, user, port }) => [name, host, user, port]),
          [['build.invalid', 'build.invalid', '', null], ['web-1.invalid', 'web-1.invalid', '', null], ['staging.invalid', 'staging.invalid', '', null]]);
        assert.deepEqual(await rows(), ['build.invalid', 'web-1.invalid', 'staging.invalid']);
        // A second import marks what is already there.
        await js('sshHostsCommand("import")');
        await until(() => js('sshPane.querySelectorAll(".ssh-import-row").length === 4'));
        assert.equal(await js('sshPane.querySelectorAll(".ssh-import-row input:disabled").length'), 3);
        assert.deepEqual(await js(`Array.from(sshPane.querySelectorAll('.ssh-form-actions button')).map(node => node.textContent + ':' + node.className)`), ['Cancel:quiet', 'Import:primary']);
        await press('Cancel');

        // New profile: an option-like host is refused inline and nothing is saved.
        await js(`sshPane.querySelector('.pane-tools [data-icon="plus"]').click()`);
        await fill({ name: 'Box', host: '-oProxyCommand=calc', user: 'me', port: '2200' });
        await press('Save');
        assert.match(await js('sshPane.querySelector(".ssh-field-error:not([hidden])").textContent'), /host name/);
        assert.equal((await saved()).length, 3);
        // One main button: Save while the form has changes, Terminal once it is saved.
        const mainButtons = () => js(`Array.from(sshPane.querySelectorAll('button.primary')).filter(node => node.offsetParent).map(node => node.textContent)`);
        assert.deepEqual(await mainButtons(), ['Save']);
        await shot('ssh-hosts-invalid');
        await fill({ host: 'box.invalid' });
        await js(`sshPane.querySelector('[name="ssh-host-port"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ${primary}: true, bubbles: true }))`);
        await until(async () => (await saved()).length === 4);
        const box = (await saved()).at(-1);
        assert.deepEqual([box.name, box.host, box.user, box.port], ['Box', 'box.invalid', 'me', 2200]);
        assert.equal(await js('workspaceWidgets.get(sshPane).serialize().config.selected'), box.id);

        // The dialog shows the same list, and a change made in the block while it is open.
        await js('openSsh()');
        assert.equal(await js('$("ssh-list").querySelectorAll("[role=option]").length || $("ssh-list").values?.length || sshProfiles.length'), 4);
        await fill({ name: 'Box one' });
        await press('Save');
        await until(() => js(`$("ssh-list").textContent.includes("Box one")`));
        await js('$("ssh-dialog").close()');
        assert.equal((await saved()).at(-1).name, 'Box one');

        // Unsaved edits: choosing another host asks once, Revert restores.
        await fill({ user: 'other' });
        await js(`${row('build.invalid')}.click()`);
        assert.match(await js('sshPane.querySelector(".widget-status").textContent'), /Unsaved changes/);
        assert.equal(await js('workspaceWidgets.get(sshPane).serialize().config.selected'), box.id);
        await press('Revert');
        assert.equal(await js('sshPane.querySelector("[name=ssh-host-user]").value'), 'me');

        // Open Terminal, Files and Git on the host: blocks beside this one, counted and listed.
        const before = await blockCount();
        await press('Terminal');
        await until(async () => (await blockCount()) === before + 1);
        assert.deepEqual(await js('(({ kind, reference }) => [kind, reference])(workspaceWidgets.get(active.current).record.context)'), ['ssh', 'box.invalid']);
        await js('focusPane(active, sshPane)');
        await press('Files');
        await until(async () => (await blockCount()) === before + 2);
        assert.equal(await js('workspaceWidgets.get(active.current).record.type'), 'explorer');
        await js('focusPane(active, sshPane)');
        await press('Git');
        await until(async () => (await blockCount()) === before + 3);
        assert.equal(await js('workspaceWidgets.get(active.current).record.config.remote.host'), 'box.invalid');
        await js('focusPane(active, sshPane)');
        await until(() => js(`${row('Box one')}.querySelector('.ssh-row-count')?.textContent === '3'`));
        await until(() => js('sshPane.querySelectorAll(".ssh-blocks .sidebar-row").length === 3'));
        // Choosing an entry focuses that block.
        await js(`Array.from(sshPane.querySelectorAll('.ssh-blocks .sidebar-row')).find(node => node.querySelector('small').textContent.startsWith('Terminal')).click()`);
        assert.equal(await js('workspaceWidgets.get(active.current).record.type'), 'terminal');
        await js('focusPane(active, sshPane)');
        assert.deepEqual(await mainButtons(), ['Terminal']);
        await shot('ssh-hosts-open');

        // Keyboard: arrows move the selection, the row menu opens with Shift+F10.
        await js('sshPane.querySelector(".ssh-list").focus()');
        await js(`sshPane.querySelector('.ssh-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))`);
        assert.equal(await js('sshPane.querySelector(".ssh-row[aria-selected=true] .ssh-row-name").textContent'), 'build.invalid');
        await js(`sshPane.querySelector('.ssh-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
        assert.equal(await js('sshPane.querySelector(".ssh-row[aria-selected=true] .ssh-row-name").textContent'), 'web-1.invalid');
        await js(`sshPane.querySelector('.ssh-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))`);
        assert.equal(await js('$("widget-menu").matches(":popover-open")'), true);
        assert.match(await js('$("widget-menu").textContent'), /Duplicate.*Copy ssh Command.*Delete/);
        await shot('ssh-hosts-menu');
        await js(`Array.from($('widget-menu').querySelectorAll('button')).find(node => node.textContent.startsWith('Duplicate')).click()`);
        await until(async () => (await saved()).length === 5);
        assert.equal((await saved()).at(-1).name, 'web-1.invalid copy');

        // Filter.
        await js(`sshPane.querySelector('.pane-search input').value = 'staging'; sshPane.querySelector('.pane-search input').dispatchEvent(new Event('input'))`);
        assert.deepEqual(await rows(), ['staging.invalid']);
        await js(`sshPane.querySelector('.pane-search input').value = 'nothing'; sshPane.querySelector('.pane-search input').dispatchEvent(new Event('input'))`);
        assert.match(await js('sshPane.querySelector(".widget-state:not([hidden])").textContent'), /No matching hosts/);
        await js(`sshPane.querySelector('.widget-state button').click()`);
        assert.equal((await rows()).length, 5);

        // Delete asks natively: Cancel keeps it, Delete removes it and selects the neighbour.
        await js(`${row('web-1.invalid copy')}.click()`);
        answer = 0;
        await press('Delete…');
        await wait(200);
        assert.equal((await saved()).length, 5);
        answer = 1;
        await press('Delete…');
        await until(async () => (await saved()).length === 4);
        assert.match(prompts.at(-1), /Delete web-1\.invalid copy\?/);
        assert.equal(await js('sshPane.querySelector(".ssh-row[aria-selected=true] .ssh-row-name").textContent'), 'Box one');

        // Settings: hide the counts.
        await js(`sshPane.querySelector('.pane-tools [data-icon="settings"]').click(); sshPane.querySelector('.widget-panel input[role="switch"]').click()`);
        assert.equal(await js('sshPane.querySelectorAll(".ssh-row-count").length'), 0);
        assert.equal(await js('workspaceWidgets.get(sshPane).serialize().config.showCounts'), false);
        await js(`sshPane.querySelector('.widget-panel input[role="switch"]').click(); sshPane.querySelector('.pane-tools [data-icon="settings"]').click()`);

        // Themes, wide and compact.
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('ssh-hosts-' + name + '-wide');
          win.setSize(620, 560);
          await shot('ssh-hosts-' + name + '-compact');
        }
        await theme('dark');
        win.setSize(1280, 800);

        // Closing the opened blocks updates the count; repeated open and close leaves no stray blocks.
        await js(`for (const pane of [...active.page.querySelectorAll('.pane')]) if (workspaceWidgets.get(pane)?.record.config?.remote) closePane(active, pane); 0`);
        await until(() => js(`!${row('Box one')}.querySelector('.ssh-row-count')`));
        await js('closePane(active, sshPane)');
        for (let round = 0; round < 6; round++) {
          await js('window.roundPane = openSshWidget(active); 0');
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".ssh-row").length === 4'));
          await js('closePane(active, roundPane)');
        }
        assert.equal(await js('active.page.querySelectorAll(".ssh-block").length'), 0);
        // A profile change with no block open throws nothing.
        await js('saveSshProfile({ ...sshProfiles[0], name: "build" })');
        console.log('PASS ssh hosts: empty state, import, create, validate, edit, dialog sync, open blocks, counts, keys, duplicate, delete, settings, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.sshPane ? [sshPane.querySelector(".widget-state")?.textContent, sshPane.querySelector(".widget-status")?.textContent, sshPane.querySelector(".ssh-details")?.textContent] : "none"').catch(String));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
