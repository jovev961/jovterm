// Verifies the Jira block against a scripted Atlassian CLI (acli): missing-acli and signed-out states,
// Sign In in Terminal, the assigned, reported, project and JQL views with the done filter and local search,
// details with Atlassian Document Format rendered as text only, Transition, Assign to Me, Unassign with
// its native confirmation, comments, a JQL error, New Work Item, open/close cleanup, and captures in all
// three themes into screenshots/jira. Nothing reaches a real Jira site.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const site = 'example.atlassian.net';
const day = 24 * 3600 * 1000;
const stamp = offset => new Date(Date.now() - offset).toISOString().replace('Z', '+0000');
const person = name => ({ accountId: 'acct-' + name.toLowerCase(), displayName: name, active: true });
const state = (name, key) => ({ name, statusCategory: { key, name } });
const statuses = { 'To Do': 'new', 'In Progress': 'indeterminate', 'In Review': 'indeterminate', Done: 'done' };
let items = [
  { key: 'ABC-12', summary: 'Export invoices as CSV', status: 'In Progress', type: 'Task', priority: 'High', assignee: 'Mira Ode', reporter: 'Jon Park', labels: ['billing'] },
  { key: 'ABC-11', summary: 'Login page shows <b>raw</b> markup', status: 'To Do', type: 'Bug', priority: 'Highest', assignee: 'Mira Ode', reporter: 'Mira Ode', labels: ['ui', 'auth'] },
  { key: 'ABC-10', summary: 'Rotate the staging certificates', status: 'In Review', type: 'Task', priority: 'Medium', assignee: 'Mira Ode', reporter: 'Ana Lee', labels: [] },
  { key: 'ABC-9', summary: 'Archive the 2025 reports', status: 'Done', type: 'Task', priority: 'Low', assignee: 'Mira Ode', reporter: 'Jon Park', labels: [] },
  { key: 'OPS-4', summary: 'Upgrade the build agents', status: 'To Do', type: 'Story', priority: 'Medium', assignee: '', reporter: 'Mira Ode', labels: ['infra'] },
  { key: 'OPS-3', summary: 'Nightly backup alert is noisy', status: 'In Progress', type: 'Bug', priority: 'Medium', assignee: 'Jon Park', reporter: 'Mira Ode', labels: [] },
];
const comments = new Map([['ABC-12', [{ id: '501', author: 'Jon Park', created: stamp(2 * day), text: 'Totals should match the PDF export.' }]]]);
const projectsList = [{ key: 'ABC', name: 'Accounts' }, { key: 'OPS', name: 'Operations' }];
const me = 'Mira Ode';

function raw(item, fields = 'all') {
  const value = {
    key: item.key, id: String(10000 + Number(item.key.split('-')[1])),
    fields: {
      summary: item.summary, status: state(item.status, statuses[item.status]), issuetype: { name: item.type, subtask: false },
      priority: { name: item.priority }, assignee: item.assignee ? person(item.assignee) : null, reporter: person(item.reporter), labels: item.labels,
    },
  };
  if (fields === 'status') value.fields = { status: value.fields.status };
  return value;
}

function detail(item) {
  const value = raw(item);
  Object.assign(value.fields, {
    project: { key: item.key.split('-')[0], name: projectsList.find(entry => item.key.startsWith(entry.key + '-')).name },
    created: stamp(9 * day), updated: stamp(3600 * 1000), parent: item.key === 'ABC-12' ? { key: 'ABC-1' } : undefined,
    description: {
      type: 'doc', version: 1, content: [
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Goal' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Keep <b>not html</b> as text ' }, { type: 'mention', attrs: { text: '@Jon Park' } }] },
        { type: 'bulletList', content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One row per invoice' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'UTF-8 with a header' }] }] },
        ] },
        { type: 'table', content: [{ type: 'tableRow', content: [
          { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Column' }] }] },
          { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Source' }] }] },
        ] }, { type: 'tableRow', content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Total' }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'invoice.amount' }] }] },
        ] }] },
      ],
    },
    comment: {
      total: (comments.get(item.key) || []).length,
      comments: (comments.get(item.key) || []).map(entry => ({
        id: entry.id, author: person(entry.author), created: entry.created, updated: entry.created,
        body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: entry.text }] }] },
      })),
    },
  });
  return value;
}

const option = (args, name) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const failure = stderr => Object.assign(new Error('Command failed: acli'), { stderr, code: 1 });
let mode = 'noacli';
const ran = [];
const fake = {
  which: async () => (mode === 'noacli' ? null : 'C:\\Tools\\acli.exe'),
  exists: async () => false,
  run: async (file, args) => {
    ran.push({ file, args });
    await wait(15);
    if (args[0] === '--version') return { stdout: 'acli version 1.3.42-stable\n', stderr: '' };
    const verb = args.slice(1, 3).join(' ');
    if (verb === 'auth status') {
      if (mode === 'noauth') throw failure("✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n");
      return { stdout: '✓ Authenticated\n  Site: ' + site + '\n  Email: mira@example.com\n  Authentication Type: oauth\n', stderr: '' };
    }
    if (verb === 'project list') return { stdout: JSON.stringify(projectsList.map(entry => ({ ...entry, id: '1', archived: null }))), stderr: '' };
    if (verb === 'project view') {
      return { stdout: JSON.stringify({ key: option(args, 'key'), issueTypes: [{ name: 'Subtask', subtask: true }, { name: 'Task', subtask: false }, { name: 'Bug', subtask: false }, { name: 'Story', subtask: false }] }), stderr: '' };
    }
    if (verb === 'workitem search') {
      const jql = option(args, 'jql');
      if (/BROKEN/.test(jql)) throw failure("✗ Error: failed to parse JQL query: error in jql query: expecting either a value, list or function but got 'BROKEN'. (line 1, character 11)\n");
      let rows = items;
      const project = /project = "?([A-Z]+)"?/.exec(jql)?.[1];
      if (project) rows = rows.filter(item => item.key.startsWith(project + '-'));
      if (/assignee = currentUser\(\)/.test(jql)) rows = rows.filter(item => item.assignee === me);
      if (/reporter = currentUser\(\)/.test(jql)) rows = rows.filter(item => item.reporter === me);
      if (/statusCategory != Done/.test(jql)) rows = rows.filter(item => statuses[item.status] !== 'done');
      if (/priority = Highest/.test(jql)) rows = rows.filter(item => item.priority === 'Highest');
      return { stdout: JSON.stringify(rows.map(item => raw(item, option(args, 'fields') === 'status' ? 'status' : 'all'))), stderr: '' };
    }
    if (verb === 'workitem view') {
      const item = items.find(entry => entry.key === args[3]);
      if (!item) throw failure('✗ Error: Issue does not exist or you do not have permission to see it.\n');
      return { stdout: JSON.stringify(detail(item)), stderr: '' };
    }
    if (verb === 'workitem transition') {
      const item = items.find(entry => entry.key === option(args, 'key'));
      item.status = option(args, 'status');
      return { stdout: '✓ Work item ' + item.key + ' transitioned\n', stderr: '' };
    }
    if (verb === 'workitem assign') {
      const item = items.find(entry => entry.key === option(args, 'key'));
      item.assignee = args.includes('--remove-assignee') ? '' : me;
      return { stdout: '', stderr: '' };
    }
    if (verb === 'workitem comment') {
      const key = option(args, 'key');
      comments.set(key, [...(comments.get(key) || []), { id: String(600 + ran.length), author: me, created: stamp(0), text: option(args, 'body') }]);
      return { stdout: '', stderr: '' };
    }
    if (verb === 'workitem create') {
      const key = option(args, 'project') + '-13';
      items = [{ key, summary: option(args, 'summary'), status: 'To Do', type: option(args, 'type'), priority: 'Medium', assignee: args.includes('--assignee=@me') ? me : '', reporter: me, labels: [] }, ...items];
      return { stdout: JSON.stringify({ key, id: '10013' }), stderr: '' };
    }
    throw failure('✗ Error: unexpected command ' + args.join(' '));
  },
};

const modulePath = require.resolve('../src/main/jira');
const register = require(modulePath);
let jira;
require.cache[modulePath].exports = options => {
  jira = register({ ...options, tools: fake });
  return jira;
};

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-jira-'));
  app.setPath('userData', userData);
  const shots = path.join(__dirname, '..', 'screenshots', 'jira');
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
      await wait(300);
      await fs.writeFile(path.join(shots, name + '.png'), (await win.capturePage()).toPNG());
    };
    const theme = name => js(`$('theme').value = '${name}'; $('theme').dispatchEvent(new Event('change'));`);
    const rows = () => js('Array.from(jiraPane.querySelectorAll(".github-row:not([hidden])")).map(row => row.textContent)');
    const stateText = () => js('jiraPane.querySelector(".github-viewport > .widget-state:not([hidden])")?.textContent || ""');
    const statusText = () => js('jiraPane.querySelector(".widget-status")?.textContent || ""');
    const click = async text => {
      const find = `Array.from(jiraPane.querySelectorAll('.github-row:not([hidden])')).find(row => row.textContent.includes(${JSON.stringify(text)}))`;
      await until(() => js('Boolean(' + find + ')'));
      await js(find + '.click()');
    };
    const buttonFor = label => `Array.from(jiraPane.querySelectorAll('.github-details button, .github-form button, .github-viewport .widget-state button, .widget-panel button')).find(node => node.textContent === ${JSON.stringify(label)} && !node.disabled)`;
    const press = async label => {
      await until(() => js('Boolean(' + buttonFor(label) + ')'));
      await js(buttonFor(label) + '.click()');
    };
    const idle = () => until(() => js(`(() => { const list = Array.from(jiraPane.querySelectorAll('.github-details .github-actions button')); return list.length > 0 && list.every(node => !node.disabled || node.textContent === 'Comment'); })()`));
    const last = verb => ran.filter(item => item.args.slice(1, 3).join(' ') === verb).at(-1);
    const count = verb => ran.filter(item => item.args.slice(1, 3).join(' ') === verb).length;
    const key = (combo, keyName) => js(`jiraPane.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, ${combo}, bubbles: true }))`);

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        // Nothing runs before a block is shown.
        assert.equal(ran.length, 0);
        assert.deepEqual(jira.stats(), { known: 0, inflight: 0, statuses: 0 });

        // Opened from the palette without acli: the install guide and a Retry that looks again.
        await js(`openPalette(); $("command-query").value = "jira show assigned"; renderCommands(); $("command-list").querySelector("button").click()`);
        await until(() => js('Boolean(active.page.querySelector(".pane.jira-block"))'));
        await js('window.jiraPane = active.page.querySelector(".pane.jira-block"); 0');
        await until(async () => (await stateText()).includes('Atlassian CLI not found'));
        await shot('jira-missing');
        mode = 'noauth';
        await press('Retry');

        // Signed out: Sign In in Terminal opens a command block running acli's login once.
        await until(async () => (await stateText()).includes('Sign in to Jira'));
        await shot('jira-signed-out');
        await press('Sign In in Terminal');
        await until(() => js('workspaceWidgets.get(active.current)?.record.type === "command"'));
        assert.equal(await js('workspaceWidgets.get(active.current).record.config.command'), 'acli jira auth login --web');
        await js('closePane(active, active.current); focusPane(active, jiraPane)');
        mode = 'ok';
        await js(`jiraPane.querySelector('.pane-tools [data-icon="refresh"]').click()`);

        // Assigned to me: open work items only, the site in the header, local search.
        await until(async () => (await rows()).length === 3);
        assert.equal(await js('jiraPane.querySelector(".pane-meta").textContent'), site);
        assert.deepEqual(last('workitem search').args.slice(3), ['--jql=assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
          '--fields=key,summary,status,assignee,issuetype,priority,reporter,labels', '--limit=100', '--json']);
        assert.match((await rows())[0], /ABC-12.*Export invoices as CSV.*billing.*Task · In Progress · High · → Mira Ode/);
        assert.equal(await js('jiraPane.querySelectorAll(".github-row b").length'), 0);
        await js(`{ const box = jiraPane.querySelector('.pane-search input'); box.value = 'certificates'; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 1);
        await js(`{ const box = jiraPane.querySelector('.pane-search input'); box.value = ''; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 3);

        // Details: facts, the description and comments as plain text.
        await click('Export invoices');
        await until(() => js('Boolean(jiraPane.querySelector(".github-details .jira-text"))'));
        const description = await js('jiraPane.querySelector(".github-details .jira-text").textContent');
        assert.match(description, /^Goal\nKeep <b>not html<\/b> as text @Jon Park\n• One row per invoice\n• UTF-8 with a header\nColumn \| Source\nTotal \| invoice\.amount$/);
        assert.equal(await js('jiraPane.querySelectorAll(".github-details b, .github-details img").length'), 0);
        assert.match(await js('jiraPane.querySelector(".github-facts").textContent'), /ProjectABC · Accounts.*ParentABC-1/);
        assert.match(await js('jiraPane.querySelector(".github-comments").textContent'), /Comments · 1.*Jon Park.*Totals should match/);
        await shot('jira-details');

        // Transition: the statuses used in the project, without the current one.
        await press('Transition…');
        await until(() => js('$("widget-menu").querySelectorAll(".sidebar-row").length > 0'));
        assert.deepEqual(await js('Array.from($("widget-menu").querySelectorAll(".sidebar-row > span")).map(node => node.textContent)'), ['To Do', 'In Review', 'Done']);
        assert.equal(last('workitem search').args[3], '--jql=project = "ABC" ORDER BY updated DESC');
        await shot('jira-transition');
        await js(`Array.from($("widget-menu").querySelectorAll(".sidebar-row")).find(node => node.textContent.includes("In Review")).click()`);
        await until(async () => (await statusText()).includes('Moved ABC-12 to In Review'));
        assert.deepEqual(last('workitem transition').args, ['jira', 'workitem', 'transition', '--key=ABC-12', '--status=In Review', '--yes']);
        await until(() => js('jiraPane.querySelector(".github-details .github-pill")?.textContent === "In Review"'));

        // Unassign confirms first; declining runs nothing.
        await idle();
        answer = 0;
        await press('Unassign…');
        await until(() => prompts.length === 1);
        assert.match(prompts[0], /Remove the assignee from ABC-12/);
        await idle();
        assert.equal(count('workitem assign'), 0);
        answer = 1;
        await press('Unassign…');
        await until(async () => (await statusText()).includes('Unassigned ABC-12'));
        assert.deepEqual(last('workitem assign').args, ['jira', 'workitem', 'assign', '--key=ABC-12', '--remove-assignee', '--yes']);
        // It left the assigned view; the reported view finds it and Assign to Me brings it back.
        await until(async () => (await rows()).length === 2);
        await key('altKey: true', '2');
        await until(async () => (await rows()).length === 2 && (await rows()).every(row => !row.includes('ABC-12')));
        assert.match(last('workitem search').args[3], /reporter = currentUser\(\) AND statusCategory != Done/);
        await key('altKey: true', '3');
        await until(() => js('jiraPane.querySelector(".jira-project").options.length > 2'));
        assert.deepEqual(await js('Array.from(jiraPane.querySelector(".jira-project").options).map(option => option.value)'), ['', 'ABC', 'OPS', '*more']);
        assert.deepEqual(last('project list').args, ['jira', 'project', 'list', '--recent', '--json']);
        await js(`{ const select = jiraPane.querySelector('.jira-project'); select.value = 'ABC'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 3);
        await click('Export invoices');
        await idle();
        await press('Assign to Me');
        await until(async () => (await statusText()).includes('Assigned ABC-12 to you'));
        assert.deepEqual(last('workitem assign').args, ['jira', 'workitem', 'assign', '--key=ABC-12', '--assignee=@me', '--yes']);

        // Including done adds the finished work item.
        await js(`{ const select = jiraPane.querySelectorAll('.github-filter')[1]; select.value = 'all'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 4);
        assert.equal(last('workitem search').args[3], '--jql=project = "ABC" ORDER BY updated DESC');
        assert.equal(await js('jiraPane.querySelectorAll(".github-glyph[data-state=pass]").length'), 1);

        // A comment with Ctrl+Enter.
        await click('Export invoices');
        await idle();
        await js(`{ const box = jiraPane.querySelector('.github-comment-box'); box.value = 'CSV uses ; in EU locales\\n--yes stays text'; box.dispatchEvent(new Event('input')); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); }`);
        await until(async () => (await statusText()).includes('Commented on ABC-12'));
        assert.deepEqual(last('workitem comment').args, ['jira', 'workitem', 'comment', 'create', '--key=ABC-12', '--body=CSV uses ; in EU locales\n--yes stays text']);
        await until(() => js('Boolean(jiraPane.querySelector(".github-comments")?.textContent.includes("--yes stays text"))'));

        // JQL: an error state, then a query.
        await key('altKey: true', '4');
        await until(async () => (await stateText()).includes('Search with JQL'));
        await js(`{ const input = jiraPane.querySelector('.jira-jql input'); input.value = 'priority = BROKEN'; jiraPane.querySelector('.jira-jql').requestSubmit(); }`);
        await until(async () => (await stateText()).includes('The query has an error'));
        assert.match(await stateText(), /failed to parse JQL/);
        await shot('jira-jql-error');
        await js(`{ const input = jiraPane.querySelector('.jira-jql input'); input.value = 'priority = Highest ORDER BY created'; jiraPane.querySelector('.jira-jql').requestSubmit(); }`);
        await until(async () => (await rows()).length === 1);
        assert.equal(last('workitem search').args[3], '--jql=priority = Highest ORDER BY created');
        assert.match((await rows())[0], /ABC-11.*Login page shows <b>raw<\/b> markup/);
        assert.equal(await js('workspaceWidgets.get(jiraPane).serialize().config.jql'), 'priority = Highest ORDER BY created');

        // New Work Item: projects and their work types (sub-tasks left out), then create.
        await key('ctrlKey: true, altKey: true', 'n');
        await until(() => js('jiraPane.querySelectorAll(".github-form select")[1]?.options.length === 3'));
        assert.deepEqual(await js('Array.from(jiraPane.querySelectorAll(".github-form select")[1].options).map(option => option.value)'), ['Task', 'Bug', 'Story']);
        await shot('jira-new');
        await js(`{ const input = jiraPane.querySelector('.github-form input[name="jira-summary"]'); input.value = 'Add a VAT column'; const text = jiraPane.querySelector('.github-form textarea'); text.value = 'Per invoice line.'; }`);
        await press('Create');
        await until(async () => (await statusText()).includes('Created ABC-13'));
        assert.deepEqual(last('workitem create').args, ['jira', 'workitem', 'create', '--project=ABC', '--type=Task', '--summary=Add a VAT column', '--description=Per invoice line.', '--assignee=@me', '--json']);
        await key('altKey: true', '1');
        await until(async () => (await rows()).some(row => row.includes('ABC-13')));

        // Captures in every theme, wide and compact, with details shown.
        await click('Export invoices');
        await until(() => js('Boolean(jiraPane.querySelector(".github-details .jira-text"))'));
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, jiraPane)');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('jira-' + name + '-wide');
          win.setSize(700, 560);
          await shot('jira-' + name + '-compact');
        }
        await theme('dark');
        win.setSize(1280, 800);
        await js(`jiraPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await until(() => js('Boolean(jiraPane.querySelector(".github-about")?.textContent.includes("acli 1.3.42-stable"))'));
        await shot('jira-settings');
        await js(`jiraPane.querySelector('.pane-tools [data-icon="settings"]').click()`);

        // Close, and repeated open/close (some before the first reply) leave nothing running.
        await js('closePane(active, jiraPane)');
        for (let round = 0; round < 6; round++) {
          await js('window.roundPane = openJiraWidget(active); 0');
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".github-row:not([hidden])").length > 0'));
          await js('closePane(active, roundPane)');
        }
        await wait(300);
        assert.equal(jira.stats().inflight, 0);
        console.log('PASS jira states, sign-in, views, done filter, search, details as text, transition, assign, unassign confirmation, comment, JQL error, new work item, themes, cleanup');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.jiraPane ? [jiraPane.querySelector(".widget-state")?.textContent, jiraPane.querySelector(".widget-status")?.textContent, jiraPane.querySelectorAll(".github-row:not([hidden])").length, workspaceWidgets.get(jiraPane)?.serialize().config.view] : "none"').catch(String));
        console.error('acli calls:', ran.slice(-12).map(item => item.args.join(' ')));
        app.exit(1);
      }
    });
  });
  require('../main.js');
})().catch(error => { console.error(error); app.exit(1); });
