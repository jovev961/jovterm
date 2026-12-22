// Verifies the Jira block against a scripted Atlassian CLI (acli) and a scripted preview session:
// missing-acli and signed-out states, Sign In in Terminal, the assigned, reported, project (chooser and
// header picker) and JQL views with the done filter and local search, the work item view with Atlassian
// Document Format drawn from text nodes only, attachments with image previews, the image viewer and the
// preview sign-in notice, Transition from the status button, Assign to Me, Unassign with its native
// confirmation, comments, a JQL error, New Work Item, the Board view (board chooser, sprint picker, status
// columns, drag to move with a refused move put back, keyboard moves, Only mine, a board without sprints),
// open/close cleanup, and captures in all three themes into screenshots/jira. Nothing reaches a real Jira site.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, nativeImage, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
// App shortcuts use Cmd on macOS and Ctrl elsewhere (primaryKey in chrome.js).
const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey';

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
  { key: 'ABC-9', summary: 'Archive the 2025 reports', status: 'Done', type: 'Task', priority: 'Low', assignee: 'Jon Park', reporter: 'Jon Park', labels: [] },
  { key: 'OPS-4', summary: 'Upgrade the build agents', status: 'To Do', type: 'Story', priority: 'Medium', assignee: '', reporter: 'Mira Ode', labels: ['infra'] },
  { key: 'OPS-3', summary: 'Nightly backup alert is noisy', status: 'In Progress', type: 'Bug', priority: 'Medium', assignee: 'Jon Park', reporter: 'Mira Ode', labels: [] },
];
const comments = new Map([['ABC-12', [{ id: '501', author: 'Jon Park', created: stamp(2 * day), text: 'Totals should match the PDF export.' }]]]);
const projectsList = [{ key: 'ABC', name: 'Accounts' }, { key: 'OPS', name: 'Operations' }];
const me = 'Mira Ode';
const boardsList = [{ id: 15, name: 'ABC board', location: 'Accounts (ABC)', type: 'scrum' }, { id: 16, name: 'OPS board', location: 'Operations (OPS)', type: 'kanban' }];
const sprintsList = [
  { id: 358, name: 'ABC Sprint 2', state: 'active', startDate: new Date(Date.now() - 4 * day).toISOString(), endDate: new Date(Date.now() + 6 * day).toISOString(), goal: 'Ship the invoice export' },
  { id: 401, name: 'ABC Sprint 3', state: 'future', goal: '' },
];
const files = {
  'ABC-12': [
    { id: '700', filename: 'invoice-mockup.png', mimeType: 'image/png', size: 48211, created: stamp(2 * day), author: person('Jon Park') },
    { id: '701', filename: 'columns.png', mimeType: 'image/png', size: 22014, created: stamp(day), author: person('Mira Ode') },
    { id: '702', filename: 'Invoice-layout.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 265599, created: stamp(day), author: person('Mira Ode') },
  ],
  'ABC-10': [{ id: '710', filename: 'cert-chain.png', mimeType: 'image/png', size: 9120, created: stamp(day), author: person('Ana Lee') }],
};
// A soft gradient picture, so previews show something real.
function picture(width, height, tint) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    pixels[at] = 120 + Math.round(100 * x / width) * tint[0];
    pixels[at + 1] = 90 + Math.round(120 * y / height) * tint[1];
    pixels[at + 2] = 160 + Math.round(80 * (x + y) / (width + height)) * tint[2];
    pixels[at + 3] = 255;
  }
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG();
}
let previewMode = 'ok';
const previewed = [];
const previewSession = () => ({
  fetch: async url => {
    previewed.push(url);
    await wait(20);
    if (previewMode === 'denied') return new Response('{"errorMessages":["denied"]}', { status: 403, headers: { 'content-type': 'application/json' } });
    const id = /\/(\d+)$/.exec(new URL(url).pathname)?.[1];
    const png = id === '701' ? picture(360, 240, [0, 1, 1]) : picture(640, 400, [1, 0, 1]);
    return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
  },
});
let refuse = null;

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
    created: stamp(9 * day), updated: stamp(3600 * 1000), parent: item.key === 'ABC-12' ? { key: 'ABC-1', fields: { summary: 'Invoices' } } : undefined,
    attachment: files[item.key] || [],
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
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'invoice.amount', marks: [{ type: 'code' }] }] }] },
        ] }] },
        { type: 'panel', attrs: { panelType: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Totals use the ' }, { type: 'text', text: 'invoice currency', marks: [{ type: 'strong' }] }, { type: 'text', text: '; see ' }, { type: 'text', text: 'the format spec', marks: [{ type: 'link', attrs: { href: 'https://example.com/spec' } }] }, { type: 'text', text: '.' }] }] },
        ...(files[item.key] ? [{ type: 'mediaSingle', attrs: { layout: 'align-start' }, content: [{ type: 'media', attrs: { alt: files[item.key][0].filename, width: 640, height: 400, type: 'file', id: 'x' } }] }] : []),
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
    if (verb === 'board search') return { stdout: JSON.stringify({ isLast: true, maxResults: 200, startAt: 0, total: boardsList.length, values: boardsList }), stderr: '' };
    if (verb === 'board list-sprints') {
      if (option(args, 'id') === '16') throw Object.assign(failure('✗ Error: command execution failed\n'), { stdout: '✗ The board does not support sprints\n' });
      return { stdout: JSON.stringify({ isLast: true, maxResults: 50, startAt: 0, total: sprintsList.length, sprints: sprintsList }), stderr: '' };
    }
    if (verb === 'sprint list-workitems') {
      let rows = option(args, 'sprint') === '358' ? items.filter(item => item.key.startsWith('ABC-')) : [];
      if (/assignee = currentUser\(\)/.test(option(args, 'jql') || '')) rows = rows.filter(item => item.assignee === me);
      return { stdout: JSON.stringify({ issues: rows.map(item => raw(item)), maxResults: 500, startAt: 0, total: rows.length }), stderr: '' };
    }
    if (verb === 'workitem view') {
      const item = items.find(entry => entry.key === args[3]);
      if (!item) throw failure('✗ Error: Issue does not exist or you do not have permission to see it.\n');
      return { stdout: JSON.stringify(detail(item)), stderr: '' };
    }
    if (verb === 'workitem transition') {
      const item = items.find(entry => entry.key === option(args, 'key'));
      if (refuse === item.key) throw failure("✗ Error: transition to '" + option(args, 'status') + "' is not available for " + item.key + '\n');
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
  jira = register({ ...options, previewSession, tools: fake });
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
    let lastScript = '';
    const js = source => { lastScript = source; return win.webContents.executeJavaScript(source); };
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
    const rows = () => js('Array.from(jiraPane.querySelectorAll(".jira-row:not([hidden])")).map(row => row.textContent)');
    const stateText = () => js('Array.from(jiraPane.querySelectorAll(".widget-state:not([hidden])")).map(node => node.textContent).join(" ")');
    const statusText = () => js('jiraPane.querySelector(".widget-status")?.textContent || ""');
    const click = async text => {
      const find = `Array.from(jiraPane.querySelectorAll('.jira-row:not([hidden])')).find(row => row.textContent.includes(${JSON.stringify(text)}))`;
      await until(() => js('Boolean(' + find + ')'));
      await js(find + '.click()');
    };
    const buttonFor = label => `Array.from(jiraPane.querySelectorAll('.jira-details button, .github-form button, .widget-state button, .widget-panel button, .jira-board-bar button')).find(node => node.textContent === ${JSON.stringify(label)} && !node.disabled)`;
    const press = async label => {
      await until(() => js('Boolean(' + buttonFor(label) + ')'));
      await js(buttonFor(label) + '.click()');
    };
    const idle = () => until(() => js(`(() => { const node = jiraPane.querySelector('.jira-details .jira-status-button'); return Boolean(node) && !node.disabled && Boolean(jiraPane.querySelector('.jira-details .jira-activity')); })()`));
    const last = verb => ran.filter(item => item.args.slice(1, 3).join(' ') === verb).at(-1);
    const count = verb => ran.filter(item => item.args.slice(1, 3).join(' ') === verb).length;
    const key = (combo, keyName) => js(`jiraPane.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, code: ${JSON.stringify((/\d/.test(keyName) ? 'Digit' : 'Key') + keyName.toUpperCase())}, ${combo}, bubbles: true }))`);
    const choice = async (selector, text) => {
      const find = `Array.from(document.querySelectorAll(${JSON.stringify(selector + ' .jira-choice')})).find(node => node.textContent.includes(${JSON.stringify(text)}))`;
      await until(() => js('Boolean(' + find + ')'));
      await js(find + '.click()');
    };
    // Thumbnails load as their cards scroll into view: bring the attachments in, wait, then go back up.
    const previewsReady = async total => {
      await js(`jiraPane.querySelector('.jira-details').scrollTop = 0`);
      await wait(150);
      await js(`jiraPane.querySelector('.jira-details .jira-attachments')?.scrollIntoView({ block: 'nearest' })`);
      await until(() => js('jiraPane.querySelectorAll(".jira-details .jira-thumb[data-state=ready]").length === ' + total));
      await js(`jiraPane.querySelector('.jira-details').scrollTop = 0`);
    };
    const columns = () => js('Array.from(jiraPane.querySelectorAll(".jira-column")).map(lane => [lane.dataset.status, Array.from(lane.querySelectorAll(".jira-card")).map(card => card.dataset.key)])');
    const drag = (cardKey, status) => js(`(() => {
      const card = jiraPane.querySelector('.jira-card[data-key="${cardKey}"]');
      const lane = jiraPane.querySelector('.jira-column[data-status="${status}"] .jira-column-cards');
      const transfer = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
      lane.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      const drop = lane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
      return drop;
    })()`);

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
        assert.match((await rows())[0], /ABC-12.*Export invoices as CSV.*billing.*In Progress.*MO/);
        assert.deepEqual(await js('Array.from(jiraPane.querySelectorAll(".jira-row .jira-type")).map(node => node.dataset.kind)'), ['task', 'bug', 'task']);
        assert.deepEqual(await js('Array.from(jiraPane.querySelectorAll(".jira-row .jira-priority")).map(node => node.dataset.rank)'), ['2', '1', '3']);
        assert.equal(await js('jiraPane.querySelectorAll(".jira-row b").length'), 0);
        await js(`{ const box = jiraPane.querySelector('.pane-search input'); box.value = 'certificates'; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 1);
        await js(`{ const box = jiraPane.querySelector('.pane-search input'); box.value = ''; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 3);

        // The work item view: Jira's rich text as elements built from text, fields, attachments and activity.
        await click('Export invoices');
        await until(() => js('Boolean(jiraPane.querySelector(".jira-details .jira-rich table"))'));
        const description = await js('jiraPane.querySelector(".jira-details .jira-section .jira-rich").textContent');
        assert.match(description, /^GoalKeep <b>not html<\/b> as text @Jon ParkOne row per invoiceUTF-8 with a header/);
        assert.equal(await js('jiraPane.querySelectorAll(".jira-details .jira-rich b, .jira-details .jira-rich script").length'), 0);
        assert.equal(await js('jiraPane.querySelector(".jira-details .jira-mention").textContent'), '@Jon Park');
        assert.equal(await js('jiraPane.querySelector(".jira-details .jira-panel strong").textContent'), 'invoice currency');
        assert.equal(await js('jiraPane.querySelector(".jira-details .jira-panel .jira-link").getAttribute("href")'), null);
        assert.equal(await js('jiraPane.querySelector(".jira-details .jira-rich td code").textContent'), 'invoice.amount');
        assert.match(await js('jiraPane.querySelector(".jira-crumbs").textContent'), /Accounts\/ABC-1\/ABC-12/);
        assert.match(await js('jiraPane.querySelector(".jira-fields").textContent'), /AssigneeMOMira Ode.*ReporterJPJon Park.*PriorityHigh.*TypeTask.*Labelsbilling/);
        assert.match(await js('jiraPane.querySelector(".jira-activity").textContent'), /Activity1.*JPJon Park.*Totals should match/);
        assert.deepEqual(await js('Array.from(jiraPane.querySelectorAll(".jira-attachment-name")).map(node => node.textContent)'), ['columns.png', 'Invoice-layout.docx', 'invoice-mockup.png']);
        // Image previews come through the preview session; the docx stays a file card.
        await previewsReady(3);
        assert.equal(await js('jiraPane.querySelectorAll(".jira-attachment .jira-file").length'), 1);
        assert.ok(previewed.every(url => url.startsWith('https://' + site + '/rest/api/3/attachment/thumbnail/')));
        assert.equal(await js('jiraPane.querySelector(".jira-details .jira-thumb img").src.startsWith("data:image/png;base64,")'), true);
        await shot('jira-details');
        await js(`jiraPane.querySelectorAll('.jira-attachment .jira-thumb')[0].click()`);
        await until(() => js('Boolean(jiraPane.querySelector(".jira-lightbox img:not([hidden])")?.naturalWidth)'));
        assert.equal(await js('jiraPane.querySelector(".jira-lightbox-title").textContent'), 'columns.png');
        assert.equal(await js('jiraPane.querySelector(".jira-lightbox-count").textContent'), '1 / 2');
        assert.ok(previewed.includes('https://' + site + '/rest/api/3/attachment/content/701'));
        await shot('jira-lightbox');
        await js(`jiraPane.querySelector('.jira-lightbox').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
        await until(() => js('jiraPane.querySelector(".jira-lightbox-title").textContent === "invoice-mockup.png"'));
        await js(`jiraPane.querySelector('.jira-lightbox').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(() => js('!jiraPane.querySelector(".jira-lightbox")'));

        // Without an Atlassian sign-in in the preview session, attachments offer one instead of previews.
        previewMode = 'denied';
        await click('Rotate the staging');
        await until(() => js('Boolean(jiraPane.querySelector(".jira-preview-notice"))'));
        assert.match(await js('jiraPane.querySelector(".jira-preview-notice").textContent'), /Atlassian sign-in in a Browser block.*Sign In for Previews.*Retry Previews/);
        assert.equal(await js('jiraPane.querySelectorAll(".jira-attachment .jira-thumb").length'), 0);
        await shot('jira-previews-signin');
        await press('Sign In for Previews');
        await until(async () => (await statusText()).includes('Turn on Browser blocks'));
        previewMode = 'ok';
        await press('Retry Previews');
        await previewsReady(2);
        await click('Export invoices');
        await idle();

        // Transition: the status button lists the statuses used in the project, without the current one.
        await js(`jiraPane.querySelector('.jira-status-button').click()`);
        await until(() => js('$("widget-menu").querySelectorAll(".sidebar-row").length > 0'));
        assert.deepEqual(await js('Array.from($("widget-menu").querySelectorAll(".sidebar-row > span")).map(node => node.textContent)'), ['To Do', 'In Review', 'Done']);
        assert.equal(last('workitem search').args[3], '--jql=project = "ABC" ORDER BY updated DESC');
        await shot('jira-transition');
        await js(`Array.from($("widget-menu").querySelectorAll(".sidebar-row")).find(node => node.textContent.includes("In Review")).click()`);
        await until(async () => (await statusText()).includes('Moved ABC-12 to In Review'));
        assert.deepEqual(last('workitem transition').args, ['jira', 'workitem', 'transition', '--key=ABC-12', '--status=In Review', '--yes']);
        await until(() => js('jiraPane.querySelector(".jira-details .jira-status-button .jira-lozenge-text")?.textContent === "In Review"'));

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
        await key('altKey: true', '3');
        await until(async () => (await rows()).length === 2 && (await rows()).every(row => !row.includes('ABC-12')));
        assert.match(last('workitem search').args[3], /reporter = currentUser\(\) AND statusCategory != Done/);

        // Project view: with no project chosen the body lists the projects.
        await key('altKey: true', '4');
        await until(() => js('jiraPane.querySelectorAll(".jira-chooser .jira-choice").length === 2'));
        assert.deepEqual(last('project list').args, ['jira', 'project', 'list', '--recent', '--json']);
        assert.match(await js('jiraPane.querySelector(".jira-chooser").textContent'), /Choose a project.*AccountsABC.*OperationsOPS.*Show All Projects/);
        await shot('jira-projects');
        await choice('.jira-chooser', 'Accounts');
        await until(async () => (await rows()).length === 3);
        assert.equal(await js('jiraPane.querySelector(".pane-bar .jira-chip-button:not([hidden])").textContent'), 'ABAccounts');
        // The header chip opens the same list in a popover; Show All Projects reads every project.
        await js(`jiraPane.querySelector('.pane-bar .jira-chip-button:not([hidden])').click()`);
        await until(() => js('document.querySelectorAll(".jira-picker:popover-open .jira-choice").length === 2'));
        await js(`document.querySelector('.jira-picker:popover-open .jira-choices-footer').click()`);
        await until(() => last('project list')?.args.includes('--paginate'));
        await until(() => js('Boolean(document.querySelector(".jira-picker:popover-open .jira-choice[data-current=true]"))'));
        await shot('jira-project-picker');
        await js(`document.querySelector('.jira-picker:popover-open').hidePopover()`);
        await click('Export invoices');
        await idle();
        await press('Assign to Me');
        await until(async () => (await statusText()).includes('Assigned ABC-12 to you'));
        assert.deepEqual(last('workitem assign').args, ['jira', 'workitem', 'assign', '--key=ABC-12', '--assignee=@me', '--yes']);

        // Including done adds the finished work item.
        await js(`{ const select = jiraPane.querySelector('.github-filter'); select.value = 'all'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 4);
        assert.equal(last('workitem search').args[3], '--jql=project = "ABC" ORDER BY updated DESC');
        assert.equal(await js('jiraPane.querySelectorAll(".jira-row .jira-lozenge[data-category=done]").length'), 1);

        // A comment with Ctrl+Enter.
        await click('Export invoices');
        await idle();
        await js(`{ const box = jiraPane.querySelector('.jira-composer-box'); box.value = 'CSV uses ; in EU locales\\n--yes stays text'; box.dispatchEvent(new Event('input')); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ${primary}: true, bubbles: true })); }`);
        await until(async () => (await statusText()).includes('Commented on ABC-12'));
        assert.deepEqual(last('workitem comment').args, ['jira', 'workitem', 'comment', 'create', '--key=ABC-12', '--body=CSV uses ; in EU locales\n--yes stays text']);
        await until(() => js('Boolean(jiraPane.querySelector(".jira-activity")?.textContent.includes("--yes stays text"))'));

        // JQL: an error state, then a query.
        await key('altKey: true', '5');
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

        // New Work Item: a project chip and the project's work types (sub-tasks left out), then create.
        await key(primary + ': true, altKey: true', 'n');
        await until(() => js('jiraPane.querySelector(".github-form select")?.options.length === 3'));
        assert.deepEqual(await js('Array.from(jiraPane.querySelector(".github-form select").options).map(option => option.value)'), ['Task', 'Bug', 'Story']);
        assert.match(await js('jiraPane.querySelector(".github-form .jira-chip-button").textContent'), /Accounts · ABC/);
        await shot('jira-new');
        await js(`{ const input = jiraPane.querySelector('.github-form input[name="jira-summary"]'); input.value = 'Add a VAT column'; const text = jiraPane.querySelector('.github-form textarea'); text.value = 'Per invoice line.'; }`);
        await press('Create');
        await until(async () => (await statusText()).includes('Created ABC-13'));
        assert.deepEqual(last('workitem create').args, ['jira', 'workitem', 'create', '--project=ABC', '--type=Task', '--summary=Add a VAT column', '--description=Per invoice line.', '--assignee=@me', '--json']);
        await key('altKey: true', '2');
        await until(async () => (await rows()).some(row => row.includes('ABC-13')));

        // Board: with no board chosen the body lists the boards, grouped by project.
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, jiraPane)');
        await key('altKey: true', '1');
        await until(() => js('jiraPane.querySelectorAll(".jira-chooser .jira-choice").length === 2'));
        assert.match(await js('jiraPane.querySelector(".jira-chooser").textContent'), /Choose a board.*Accounts.*ABC board.*Scrum.*Operations.*OPS board.*Kanban/);
        await shot('jira-boards');
        await choice('.jira-chooser', 'ABC board');
        // The active sprint's work items in status columns, with the project's empty columns too.
        await until(async () => (await columns()).length === 4 && (await columns()).flatMap(([, keys]) => keys).length === 5);
        assert.deepEqual(last('board list-sprints').args.slice(3), ['--id=15', '--state=active,future', '--limit=50', '--json']);
        assert.deepEqual(last('sprint list-workitems').args.slice(3), ['--board=15', '--sprint=358', '--fields=key,summary,status,assignee,issuetype,priority,reporter,labels', '--limit=500', '--paginate', '--json']);
        assert.deepEqual((await columns()).map(([name]) => name), ['To Do', 'In Progress', 'In Review', 'Done']);
        assert.match(await js('jiraPane.querySelector(".pane-bar").textContent'), /ABC board.*ABC Sprint 2/);
        assert.match(await js('jiraPane.querySelector(".jira-sprint-info").textContent'), /days left · Ship the invoice export/);
        assert.equal(await js('workspaceWidgets.get(jiraPane).serialize().config.board'), '15');
        await shot('jira-board');
        // Dragging a card to another column moves it; the move shows at once.
        assert.equal(await drag('ABC-11', 'In Progress'), false);
        await until(async () => (await columns()).find(([name]) => name === 'In Progress')[1].includes('ABC-11'));
        await until(async () => (await statusText()).includes('Moved ABC-11 to In Progress'));
        assert.deepEqual(last('workitem transition').args, ['jira', 'workitem', 'transition', '--key=ABC-11', '--status=In Progress', '--yes']);
        // A move Jira refuses is put back, with the reason in the status line.
        refuse = 'ABC-10';
        await drag('ABC-10', 'Done');
        await until(async () => (await statusText()).includes('not available for ABC-10'));
        await until(async () => (await columns()).find(([name]) => name === 'In Review')[1].includes('ABC-10'));
        refuse = null;
        // Keyboard: arrows move between columns, M opens Move to.
        await js(`jiraPane.querySelector('.jira-card[data-key="ABC-13"]').focus()`);
        await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
        assert.equal(await js('document.activeElement.closest(".jira-column").dataset.status'), 'In Progress');
        await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }))`);
        await until(() => js('$("widget-menu").matches(":popover-open") && $("widget-menu").querySelectorAll(".sidebar-row").length === 3'));
        await js('$("widget-menu").hidePopover()');
        // A card opens the work item beside the board.
        await js(`jiraPane.querySelector('.jira-card[data-key="ABC-12"]').click()`);
        await until(() => js('Boolean(jiraPane.querySelector(".jira-details:not([hidden]) .jira-activity"))'));
        assert.equal(await js('jiraPane.querySelector(".jira-card[aria-current=true]").dataset.key'), 'ABC-12');
        assert.match(await js('jiraPane.querySelector(".jira-fields").textContent'), /SprintABC Sprint 2/);
        await shot('jira-board-details');
        await js(`jiraPane.querySelector('.jira-detail-close').click()`);
        await until(() => js('jiraPane.querySelector(".jira-details").hidden'));
        // People filter and Only mine.
        await js(`Array.from(jiraPane.querySelectorAll('.jira-person')).find(node => node.getAttribute('aria-label').startsWith('Unassigned'))?.click()`);
        await js(`Array.from(jiraPane.querySelectorAll('.jira-person')).find(node => node.getAttribute('aria-label').startsWith('Mira Ode')).click()`);
        await until(async () => (await columns()).flatMap(([, keys]) => keys).length === 4);
        await js(`Array.from(jiraPane.querySelectorAll('.jira-person')).find(node => node.getAttribute('aria-label').startsWith('Mira Ode')).click()`);
        await press('Only mine');
        await until(() => last('sprint list-workitems')?.args.includes('--jql=assignee = currentUser()'));
        await until(async () => (await columns()).flatMap(([, keys]) => keys).length === 4);
        await press('Only mine');
        // The sprint picker switches to the next sprint.
        await js(`jiraPane.querySelectorAll('.pane-bar .jira-chip-button')[1].click()`);
        await until(() => js('document.querySelectorAll(".jira-picker:popover-open .jira-choice").length === 2'));
        await shot('jira-sprints');
        await choice('.jira-picker:popover-open', 'ABC Sprint 3');
        await until(() => last('sprint list-workitems')?.args.includes('--sprint=401'));
        await until(async () => (await stateText()).includes('No work items in ABC Sprint 3'));
        assert.equal(await js('workspaceWidgets.get(jiraPane).serialize().config.sprint'), '401');
        // A board without sprints shows its project's open work and the last two weeks of done.
        await js(`jiraPane.querySelector('.pane-bar .jira-chip-button').click()`);
        await choice('.jira-picker:popover-open', 'OPS board');
        await until(async () => (await columns()).flatMap(([, keys]) => keys).length === 2);
        // The work items, then the project's statuses for its empty columns.
        assert.ok(ran.slice(-3).some(item => item.args[3] === '--jql=project = "OPS" AND (statusCategory != Done OR resolved >= -14d) ORDER BY updated DESC' && item.args.includes('--paginate')));
        assert.match(await js('jiraPane.querySelector(".jira-sprint-info").textContent'), /No sprints/);
        await js(`jiraPane.querySelector('.pane-bar .jira-chip-button').click()`);
        await choice('.jira-picker:popover-open', 'ABC board');
        await until(async () => (await columns()).flatMap(([, keys]) => keys).length === 5);

        // Captures in every theme: the board with a work item, the list with details wide and compact.
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await js(`jiraPane.querySelector('.jira-card[data-key="ABC-12"]').click()`);
          await previewsReady(3);
          await shot('jira-' + name + '-board');
          win.setSize(700, 560);
          await shot('jira-' + name + '-board-compact');
          win.setSize(1280, 800);
          await key('altKey: true', '4');
          await click('Export invoices');
          await previewsReady(3);
          await shot('jira-' + name + '-wide');
          win.setSize(700, 560);
          await shot('jira-' + name + '-compact');
          win.setSize(1280, 800);
          await key('altKey: true', '1');
          await until(async () => (await columns()).length === 4);
        }
        await theme('dark');
        win.setSize(1280, 800);
        await js(`jiraPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await until(() => js('Boolean(jiraPane.querySelector(".github-about")?.textContent.includes("acli 1.3.42-stable"))'));
        await shot('jira-settings');
        await js(`jiraPane.querySelector('.pane-tools [data-icon="settings"]').click()`);

        // Close, and repeated open/close (some before the first reply) leave nothing running or behind.
        await js('closePane(active, jiraPane)');
        for (let round = 0; round < 6; round++) {
          await js('window.roundPane = openJiraWidget(active); 0');
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".jira-row:not([hidden])").length > 0'));
          await js('closePane(active, roundPane)');
        }
        await wait(300);
        assert.equal(jira.stats().inflight, 0);
        assert.equal(await js('document.querySelectorAll(".jira-picker").length'), 0);
        console.log('PASS jira states, sign-in, views, project chooser and picker, done filter, search, rich work item view, attachments, previews, image viewer, preview sign-in, transition, assign, unassign confirmation, comment, JQL error, new work item, board, sprints, drag moves, refused move, keyboard, people filter, only mine, board without sprints, themes, cleanup');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('last script:', lastScript.slice(0, 300));
        console.error('block:', await js('window.jiraPane ? [Array.from(jiraPane.querySelectorAll(".widget-state:not([hidden])")).map(node => node.textContent), jiraPane.querySelector(".widget-status")?.textContent, jiraPane.querySelectorAll(".jira-row:not([hidden])").length, jiraPane.querySelectorAll(".jira-card").length, workspaceWidgets.get(jiraPane)?.serialize().config] : "none"').catch(String));
        console.error('previews:', previewed.slice(-6), await js('Array.from(document.querySelectorAll(".jira-thumb")).map(node => node.dataset.state + ":" + node.offsetWidth + "x" + node.offsetHeight)').catch(String));
        console.error('acli calls:', ran.slice(-12).map(item => item.args.join(' ')));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });
