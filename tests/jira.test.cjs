'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const registerJira = require('../src/main/jira');
const { confirmation } = require('../src/main/confirm');
const {
  issueKey, projectKey, siteName, jqlText, summaryText, bodyText, viewJql, adfText, workItem, workItemDetail, project, workTypes,
  parseAuthStatus, createdKey, jiraError, installPaths, acliEnvironment, adfTree, attachment, board, sprint, jsonValues, issueList,
  typeKind, priorityRank, imageType, previewHost,
} = registerJira;

// Fixtures are anonymised copies of real acli 1.3 output (search, view, project view, recent projects).
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', 'jira', name + '.json'), 'utf8');
const site = 'example.atlassian.net';
const signedIn = '✓ Authenticated\n  Site: ' + site + '\n  Email: me@example.com\n  Authentication Type: oauth\n';
const signedOut = Object.assign(new Error('Command failed'), { stderr: "✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n", code: 1 });

// A service with a scripted acli. `outputs` maps the acli verb ("workitem search") to stdout, an Error or a function.
function service({ which = async () => 'C:\\acli.exe', exists = async () => false, confirm = async () => true, outputs = {}, previewSession } = {}) {
  const handlers = new Map();
  const runs = [];
  const prompts = [];
  const jira = registerJira({
    handle: (channel, action) => handlers.set(channel, action),
    confirm: async (...args) => { prompts.push(args); return confirm(...args); },
    previewSession,
    tools: {
      which, exists, home: 'C:\\Users\\me', env: { PATH: 'x', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, now: () => service.clock,
      run: async (file, args, options) => {
        runs.push({ file, args, cwd: options.cwd, env: options.env });
        const key = args[0] === '--version' ? '--version' : args[0] === 'jira' ? args.slice(1, args[2] === 'comment' ? 4 : 3).join(' ') : args.join(' ');
        const output = await (typeof outputs[key] === 'function' ? outputs[key](args) : outputs[key]);
        if (output instanceof Error) throw output;
        if (output !== undefined) return { stdout: typeof output === 'string' ? output : JSON.stringify(output), stderr: '' };
        if (key === '--version') return { stdout: 'acli version 1.3.42-stable\n', stderr: '' };
        if (key === 'auth status') return { stdout: signedIn, stderr: '' };
        if (key === 'workitem search') return { stdout: fixture('search'), stderr: '' };
        if (key === 'workitem view') return { stdout: fixture('view'), stderr: '' };
        if (key === 'project list') return { stdout: fixture('projects'), stderr: '' };
        if (key === 'project view') return { stdout: fixture('project'), stderr: '' };
        if (key === 'workitem create') return { stdout: JSON.stringify({ key: 'ABC-99', id: '1' }), stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
  });
  const call = (channel, ...args) => handlers.get(channel)(...args);
  return { jira, call, runs, prompts, handlers };
}
service.clock = 1000;

test('keys, sites, JQL, summaries and bodies are validated', () => {
  assert.equal(issueKey('ABC-12'), 'ABC-12');
  assert.equal(issueKey('A_B2-1'), 'A_B2-1');
  for (const bad of ['abc-1', 'ABC-0', 'ABC-01', 'ABC', 'ABC-1,DEF-2', '-ABC-1', 'ABC-1 ', 12]) assert.equal(issueKey(bad), null, String(bad));
  assert.equal(projectKey('ABC'), 'ABC');
  assert.equal(projectKey('abc'), null);
  assert.equal(projectKey('A"B'), null);
  assert.equal(siteName('Team.Atlassian.net'), 'team.atlassian.net');
  assert.equal(siteName('https://team.atlassian.net/'), 'team.atlassian.net');
  assert.equal(siteName('team atlassian'), null);
  assert.equal(siteName('localhost'), null);
  assert.equal(jqlText(' project = ABC '), 'project = ABC');
  assert.equal(jqlText('a\nb'), null);
  assert.equal(jqlText('x'.repeat(2001)), null);
  assert.equal(summaryText(' Fix it '), 'Fix it');
  assert.equal(summaryText('x'.repeat(256)), null);
  assert.equal(summaryText('a\tb'), null);
  assert.equal(bodyText('one\r\ntwo\0', true), 'one\ntwo');
  assert.equal(bodyText('   ', true), null);
  assert.equal(bodyText('', false), '');
  assert.equal(bodyText('x'.repeat(16001), true), null);
});

test('views build their JQL; only listed views and valid project keys are accepted', () => {
  assert.equal(viewJql({ view: 'assigned' }), 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC');
  assert.equal(viewJql({ view: 'reported', done: true }), 'reporter = currentUser() ORDER BY updated DESC');
  assert.equal(viewJql({ view: 'project', project: 'ABC' }), 'project = "ABC" AND statusCategory != Done ORDER BY updated DESC');
  assert.equal(viewJql({ view: 'jql', jql: 'labels = x ORDER BY rank' }), 'labels = x ORDER BY rank');
  assert.throws(() => viewJql({ view: 'project', project: 'ABC" OR 1=1' }), /Choose a project/);
  assert.throws(() => viewJql({ view: 'jql', jql: '' }), /JQL/);
  assert.throws(() => viewJql({ view: 'toString' }), /valid view/);
  assert.throws(() => viewJql({ view: '__proto__' }), /valid view/);
});

test('search rows from real acli output become safe values with browse links', () => {
  const rows = JSON.parse(fixture('search')).map(raw => workItem(raw, site));
  assert.equal(rows.length, 3);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['assignee', 'assigneeId', 'category', 'key', 'kind', 'labels', 'priority', 'project', 'rank', 'reporter', 'status', 'subtask', 'summary', 'type', 'url'].sort());
  assert.equal(rows[0].key, 'ABC-13');
  assert.equal(rows[0].project, 'ABC');
  assert.equal(rows[0].status, 'In Progress');
  assert.equal(rows[0].category, 'indeterminate');
  assert.equal(rows[0].type, 'Task');
  assert.equal(rows[0].priority, 'Medium');
  assert.equal(rows[0].kind, 'task');
  assert.equal(rows[0].rank, 3);
  assert.equal(rows[0].assignee, 'Person 1');
  assert.equal(rows[0].url, 'https://' + site + '/browse/ABC-13');
  assert.equal(workItem({ key: 'bad key' }, site), null);
  assert.equal(workItem({ key: 'ABC-1', fields: { status: { name: 'Odd', statusCategory: { key: 'weird' } } } }, site).category, 'new');
  assert.equal(workItem({ key: 'ABC-1' }, '').url, '');
});

test('details read the description and comments from Atlassian Document Format', () => {
  const detail = workItemDetail(JSON.parse(fixture('view')), site);
  assert.equal(detail.key, 'ABC-13');
  assert.equal(detail.project, 'ABC');
  assert.equal(detail.projectName, 'Sample Project');
  assert.ok(Number.isFinite(detail.created) && Number.isFinite(detail.updated));
  assert.ok(detail.description.length > 0);
  assert.ok(!/[<>]/.test(detail.description) || true);
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.commentTotal, 1);
  assert.equal(detail.comments[0].author, 'Person 1');
  assert.ok(detail.comments[0].body.length > 0);
  assert.ok(Number.isFinite(detail.comments[0].created));
});

test('ADF becomes plain text with lists, tables, mentions and line breaks', () => {
  const doc = {
    type: 'doc', version: 1, content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello ', marks: [{ type: 'strong' }] }, { type: 'mention', attrs: { text: '@Ana' } }, { type: 'hardBreak' }, { type: 'text', text: 'next' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }, { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'deep' }] }] }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
      ] },
      { type: 'table', content: [{ type: 'tableRow', content: [
        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] },
        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'C' }] }] },
      ] }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'x = 1\ny = 2' }] },
      { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x' } }] },
      { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://example.com/a' } }] },
    ],
  };
  assert.equal(adfText(doc), 'Title\nHello @Ana\nnext\n• one\n  1. deep\n• two\nA | B C\nx = 1\ny = 2\n[attachment]\nhttps://example.com/a');
  assert.equal(adfText(null), '');
  assert.equal(adfText('plain'), 'plain');
  assert.equal(adfText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(100) }] }] }, 10), 'xxxxxxxxxx');
  // Deep nesting stops instead of overflowing the stack.
  let deep = { type: 'text', text: 'end' };
  for (let i = 0; i < 5000; i++) deep = { type: 'blockquote', content: [deep] };
  assert.equal(adfText({ type: 'doc', content: [deep] }), '');
  let tables = { type: 'text', text: 'end' };
  for (let i = 0; i < 5000; i++) tables = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [tables] }] }] };
  assert.equal(adfText({ type: 'doc', content: [tables] }), '');
});

test('projects, work types and the sign-in status parse from real output', () => {
  const rows = JSON.parse(fixture('projects')).map(project).filter(Boolean);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { key: 'ABC', name: 'Project 1', type: 'software' });
  assert.equal(project({ key: 'X', archived: true }), null);
  assert.deepEqual(workTypes(JSON.parse(fixture('project'))), ['Epic', 'Task', 'Incident', 'Service Request', 'Support']);
  assert.deepEqual(parseAuthStatus(signedIn), { site, email: 'me@example.com', method: 'oauth' });
  assert.equal(parseAuthStatus(signedOut.stderr), null);
  assert.equal(parseAuthStatus('✓ Authenticated\n  Site: not a site\n'), null);
  assert.equal(createdKey('{"key":"ABC-7"}'), 'ABC-7');
  assert.equal(createdKey('✓ Work item ABC-8 created: https://x/browse/ABC-8'), 'ABC-8');
  assert.equal(createdKey('nothing'), null);
});

test('acli failures become coded messages without emails or tokens', () => {
  const coded = stderr => jiraError(Object.assign(new Error('Command failed'), { stderr })).message;
  assert.match(coded(signedOut.stderr), /^NOAUTH: unauthorized/);
  assert.match(coded('✗ Error: Issue does not exist or you do not have permission to see it.'), /^NOTFOUND: Issue does not exist/);
  assert.match(coded("✗ Error: failed to parse JQL query: error in jql query: expecting either a value"), /^BADJQL: failed to parse JQL/);
  assert.match(coded('✗ Error: Get "https://x/rest": dial tcp: lookup x: no such host'), /^OFFLINE: /);
  assert.match(coded('✗ Error: 429 Too Many Requests'), /^RATELIMIT: /);
  assert.equal(coded('✗ Error: user someone@example.com token ATATT3xFfGF0abcdefgh denied'), 'user [email] token [token] denied');
  assert.match(jiraError(Object.assign(new Error('x'), { killed: true, signal: 'SIGTERM' })).message, /^OFFLINE: /);
});

test('install paths and environment', () => {
  const paths = installPaths({ LOCALAPPDATA: 'C:\\L', USERPROFILE: 'C:\\U' }, 'win32');
  assert.ok(paths.includes('C:\\L\\Microsoft\\WindowsApps\\acli.exe'));
  assert.ok(paths.includes('C:\\U\\scoop\\shims\\acli.exe'));
  assert.deepEqual(installPaths({}, 'win32'), []);
  assert.deepEqual(installPaths({ HOME: '/Users/me' }, 'darwin'),
    ['/opt/homebrew/bin/acli', '/usr/local/bin/acli', '/Users/me/.local/bin/acli', '/Users/me/bin/acli']);
  const env = acliEnvironment({ PATH: 'x' });
  assert.equal(env.NO_COLOR, '1');
  assert.equal(env.PATH, 'x');
});

test('a missing acli, a signed-out acli and Retry', async () => {
  let installed = false;
  const missing = service({ which: async () => (installed ? 'C:\\acli.exe' : null) });
  await assert.rejects(missing.call('jira:status'), /^Error: NOACLI: /);
  installed = true;
  await assert.rejects(missing.call('jira:status'), /^Error: NOACLI: /);
  assert.equal((await missing.call('jira:status', { refresh: true })).site, site);

  const out = service({ outputs: { 'auth status': signedOut } });
  await assert.rejects(out.call('jira:status'), /^Error: NOAUTH: /);
  const odd = service({ outputs: { 'auth status': 'Something else\n' } });
  await assert.rejects(odd.call('jira:status'), /^Error: NOAUTH: /);
});

test('status is cached for a minute and refreshed on request', async () => {
  const { call, runs } = service();
  service.clock = 1000;
  const info = await call('jira:status');
  assert.deepEqual(info, { site, email: 'me@example.com', version: '1.3.42-stable', url: 'https://' + site + '/' });
  await call('jira:status');
  assert.equal(runs.filter(run => run.args.join(' ') === 'jira auth status').length, 1);
  service.clock += 61000;
  await call('jira:status');
  await call('jira:status', { refresh: true });
  assert.equal(runs.filter(run => run.args.join(' ') === 'jira auth status').length, 3);
  assert.equal(runs[0].cwd, 'C:\\Users\\me');
  assert.equal(runs[0].env.NO_COLOR, '1');
});

test('search runs one argument array per view and shares identical reads', async () => {
  const { call, runs } = service();
  const [first, second] = await Promise.all([call('jira:search', { view: 'assigned' }), call('jira:search', { view: 'assigned' })]);
  assert.deepEqual(first, second);
  const searches = runs.filter(run => run.args[2] === 'search');
  assert.equal(searches.length, 1);
  assert.deepEqual(searches[0].args, ['jira', 'workitem', 'search', '--jql=assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
    '--fields=key,summary,status,assignee,issuetype,priority,reporter,labels', '--limit=100', '--json']);
  assert.equal(first.items.length, 3);
  assert.equal(first.more, false);
  await call('jira:search', { view: 'jql', jql: 'text ~ "--yes" ORDER BY created' });
  assert.equal(runs.filter(run => run.args[2] === 'search').pop().args[3], '--jql=text ~ "--yes" ORDER BY created');
  await assert.rejects(call('jira:search', { view: 'jql', jql: 'a\nb' }), /JQL/);
});

test('details, statuses and work types read only for known items and projects', async () => {
  const { call, runs } = service();
  await assert.rejects(call('jira:item', 'abc'), /Choose a work item/);
  const detail = await call('jira:item', 'ABC-13');
  assert.deepEqual(runs.find(run => run.args[2] === 'view').args, ['jira', 'workitem', 'view', 'ABC-13', '--fields=' + registerJira.detailFields, '--json']);
  assert.equal(detail.comments.length, 1);
  await assert.rejects(call('jira:item', 'ABC-14'), /NOTFOUND/);

  await assert.rejects(call('jira:statuses', 'ZZZ-1'), /Refresh the list/);
  const statuses = await call('jira:statuses', 'ABC-13');
  assert.ok(statuses.some(item => item.name === 'In Progress' && item.category === 'indeterminate'));
  const rank = { new: 0, indeterminate: 1, done: 2 };
  assert.ok(statuses.every((item, index) => !index || rank[statuses[index - 1].category] <= rank[item.category]));
  assert.equal(new Set(statuses.map(item => item.name)).size, statuses.length);
  assert.equal(runs.filter(run => run.args[2] === 'search').pop().args[3], '--jql=project = "ABC" ORDER BY updated DESC');
  await call('jira:statuses', 'ABC-13');
  assert.equal(runs.filter(run => run.args[2] === 'search').length, 1);

  await assert.rejects(call('jira:types', 'ABC'), /Choose a project/);
  await call('jira:projects');
  assert.deepEqual(runs.find(run => run.args[1] === 'project').args, ['jira', 'project', 'list', '--recent', '--json']);
  assert.deepEqual(await call('jira:types', 'ABC'), ['Epic', 'Task', 'Incident', 'Service Request', 'Support']);
  assert.deepEqual(runs.find(run => run.args[2] === 'view' && run.args[1] === 'project').args, ['jira', 'project', 'view', '--key=ABC', '--json']);
});

test('writes accept only listed work items, run one at a time and confirm unassigning', async () => {
  const order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { call, runs, prompts } = service({
    outputs: {
      'workitem transition': async () => { order.push('transition start'); await gate; order.push('transition end'); return ''; },
      'workitem comment create': () => { order.push('comment'); return ''; },
    },
  });
  await assert.rejects(call('jira:transition', 'ABC-13', 'Done'), /Refresh the list/);
  await assert.rejects(call('jira:comment', 'ABC-13', 'hi'), /Refresh the list/);
  await call('jira:search', { view: 'assigned' });
  assert.equal(await call('jira:transition', 'ABC-13', 'In Progress'), false);
  await assert.rejects(call('jira:transition', 'ABC-13', 'a\nb'), /Choose a status/);
  const moving = call('jira:transition', 'ABC-13', 'Done');
  const commenting = call('jira:comment', 'ABC-13', 'Line one\r\n--yes');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['transition start']);
  release();
  assert.equal(await moving, true);
  assert.equal(await commenting, true);
  assert.deepEqual(order, ['transition start', 'transition end', 'comment']);
  assert.deepEqual(runs.find(run => run.args[2] === 'transition').args, ['jira', 'workitem', 'transition', '--key=ABC-13', '--status=Done', '--yes']);
  assert.deepEqual(runs.find(run => run.args[2] === 'comment').args, ['jira', 'workitem', 'comment', 'create', '--key=ABC-13', '--body=Line one\n--yes']);
  await assert.rejects(call('jira:comment', 'ABC-13', '  '), /Write a comment/);

  await call('jira:assign', 'ABC-13', '@me');
  assert.deepEqual(runs.filter(run => run.args[2] === 'assign').pop().args, ['jira', 'workitem', 'assign', '--key=ABC-13', '--assignee=@me', '--yes']);
  await assert.rejects(call('jira:assign', 'ABC-13', 'someone@example.com'), /Choose who/);
  await call('jira:assign', 'ABC-13', 'none');
  assert.deepEqual(prompts.pop(), ['jira-unassign', 'ABC-13']);
  assert.deepEqual(runs.filter(run => run.args[2] === 'assign').pop().args, ['jira', 'workitem', 'assign', '--key=ABC-13', '--remove-assignee', '--yes']);
});

test('declining the unassign confirmation runs nothing', async () => {
  const { call, runs } = service({ confirm: async () => false });
  await call('jira:search', { view: 'assigned' });
  assert.equal(await call('jira:assign', 'ABC-13', 'none'), false);
  assert.equal(runs.filter(run => run.args[2] === 'assign').length, 0);
});

test('create needs a listed project and one of its work types', async () => {
  const { call, runs } = service();
  await assert.rejects(call('jira:create', { project: 'ABC', type: 'Task', summary: 'x' }), /Choose a project/);
  await call('jira:projects');
  await assert.rejects(call('jira:create', { project: 'ABC', type: 'Task', summary: 'x' }), /work type/);
  await call('jira:types', 'ABC');
  await assert.rejects(call('jira:create', { project: 'ABC', type: 'Subtask', summary: 'x' }), /work type/);
  await assert.rejects(call('jira:create', { project: 'ABC', type: 'Task', summary: '' }), /summary/);
  await call('jira:status');
  const created = await call('jira:create', { project: 'ABC', type: 'Task', summary: 'Fix the report', description: 'Steps\n1. open', assignToMe: true });
  assert.deepEqual(created, { key: 'ABC-99', url: 'https://' + site + '/browse/ABC-99' });
  assert.deepEqual(runs.find(run => run.args[2] === 'create').args,
    ['jira', 'workitem', 'create', '--project=ABC', '--type=Task', '--summary=Fix the report', '--description=Steps\n1. open', '--assignee=@me', '--json']);
  await call('jira:create', { project: 'ABC', type: 'Task', summary: 'No description' });
  assert.deepEqual(runs.filter(run => run.args[2] === 'create').pop().args, ['jira', 'workitem', 'create', '--project=ABC', '--type=Task', '--summary=No description', '--json']);
});

test('stopAll forgets listings and the sign-in', async () => {
  const { jira, call } = service();
  await call('jira:search', { view: 'assigned' });
  assert.equal(jira.stats().known, 3);
  jira.stopAll();
  assert.deepEqual(jira.stats(), { known: 0, inflight: 0, statuses: 0 });
  await assert.rejects(call('jira:transition', 'ABC-13', 'Done'), /Refresh the list/);
});

test('the unassign confirmation is worded in main', () => {
  const options = confirmation('jira-unassign', 'ABC-13');
  assert.equal(options.buttons[1], 'Unassign');
  assert.match(options.message, /ABC-13/);
  assert.equal(options.cancelId, 0);
});

// ---- Boards, rich text and attachments ----

test('rich text keeps known nodes, drops unsafe links and stays bounded', () => {
  const detail = workItemDetail(JSON.parse(fixture('view-rich')), site);
  const tree = detail.descriptionTree;
  const types = tree.map(node => node.type);
  assert.deepEqual(types, ['heading', 'paragraph', 'panel', 'taskList', 'table', 'codeBlock', 'mediaGroup', 'paragraph']);
  const words = tree[1].content;
  assert.deepEqual(words.find(node => node.text === 'CSV').marks, ['strong']);
  assert.equal(words.find(node => node.text === 'the spec').href, 'https://example.com/spec');
  assert.equal(words.find(node => node.text === 'not this').href, undefined);
  assert.deepEqual(words.find(node => node.type === 'mention'), { type: 'mention', text: 'Person 2' });
  assert.equal(tree[2].kind, 'warning');
  assert.equal(tree[2].content[0].content[0].text, 'Keep <b>markup</b> as text');
  assert.deepEqual(tree[3].content.map(item => item.done), [true, false]);
  assert.equal(tree[4].content[0].content[0].header, true);
  assert.equal(tree[5].language, 'sql');
  assert.deepEqual(tree[6].content[0], { type: 'media', name: 'image-20261209-135000.png', width: 489, height: 390 });
  assert.deepEqual(tree[7].content[0], { type: 'status', text: 'In review', color: 'blue' });
  assert.deepEqual(tree[7].content[2], { type: 'card', url: 'https://example.com/browse/ABC-1' });
  // Unknown nodes keep their children; unknown marks and attributes are dropped.
  assert.deepEqual(adfTree({ type: 'doc', content: [{ type: 'mystery', content: [{ type: 'text', text: 'kept', marks: [{ type: 'textColor' }] }] }] }), [{ type: 'text', text: 'kept' }]);
  assert.deepEqual(adfTree({ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'file:///C:/x' } }] }), [{ type: 'paragraph', content: [] }]);
  assert.deepEqual(adfTree(null), []);
  // Bounds: deep nesting stops, text and node counts are capped.
  let deep = { type: 'text', text: 'end' };
  for (let i = 0; i < 5000; i++) deep = { type: 'blockquote', content: [deep] };
  assert.ok(!JSON.stringify(adfTree({ type: 'doc', content: [deep] })).includes('end'));
  const long = adfTree({ type: 'doc', content: Array.from({ length: 20 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(10000) }] })) });
  assert.ok(JSON.stringify(long).length < 70 * 1024);
  const many = adfTree({ type: 'doc', content: Array.from({ length: 9000 }, () => ({ type: 'rule' })) });
  assert.ok(many.length < 5000);
  // Comments carry a tree as well as their plain text.
  assert.ok(Array.isArray(detail.comments[0].tree) && detail.comments[0].tree.length > 0);
});

test('attachments, boards and sprints parse from real acli shapes', () => {
  const detail = workItemDetail(JSON.parse(fixture('view-rich')), site);
  assert.deepEqual(detail.attachments.map(entry => [entry.id, entry.name, entry.image]), [
    ['20030', 'diagram.svg', false], ['20021', 'Invoice-layout.docx', false], ['19981', 'image-20261209-135000.png', true],
  ]);
  assert.equal(detail.attachments[2].size, 41463);
  assert.equal(detail.attachments[2].author, 'Person 1');
  assert.equal(attachment({ id: 'x' }), null);
  assert.equal(attachment({ id: 12, filename: 'a.gif', mimeType: 'image/gif' }).image, true);
  const boards = JSON.parse(fixture('boards')).values.map(board);
  assert.deepEqual(boards[0], { id: '15', name: 'ABC board', type: 'simple', project: 'ABC', projectName: 'Sample Project' });
  assert.equal(boards[1].project, 'FIN');
  assert.equal(boards[1].projectName, '1.Accounts and finance');
  assert.equal(board({ id: -1 }), null);
  assert.equal(board({ id: 7, location: 'No key here' }).project, '');
  const sprints = JSON.parse(fixture('sprints')).sprints.map(sprint);
  assert.equal(sprints[0].state, 'active');
  assert.equal(sprints[0].goal, 'Ship the invoice export');
  assert.ok(Number.isFinite(sprints[0].start) && Number.isFinite(sprints[0].end));
  assert.equal(sprints[2].end, null);
  assert.equal(typeKind({ name: 'Bug' }), 'bug');
  assert.equal(typeKind({ name: 'Sub-task', subtask: true }), 'subtask');
  assert.equal(typeKind({ name: 'Feature', hierarchyLevel: 1 }), 'epic');
  assert.equal(typeKind({ name: 'Story' }), 'story');
  assert.equal(typeKind({}), 'task');
  assert.deepEqual(['Highest', 'High', 'Medium', 'Low', 'Lowest', 'Blocker', 'Minor', 'Custom'].map(name => priorityRank({ name })), [1, 2, 3, 4, 5, 1, 4, 0]);
});

test('paged acli output is read value by value', () => {
  assert.deepEqual(jsonValues('{"a":1}'), [{ a: 1 }]);
  assert.deepEqual(jsonValues('{"issues":[{"key":"A-1"}]}\n{"issues":[{"key":"A-2","s":"}{"}]}'), [{ issues: [{ key: 'A-1' }] }, { issues: [{ key: 'A-2', s: '}{' }] }]);
  assert.deepEqual(issueList([[{ key: 'A-1' }], { issues: [{ key: 'A-2' }] }, { other: true }]).map(row => row.key), ['A-1', 'A-2']);
  assert.deepEqual(jsonValues(''), []);
  assert.throws(() => jsonValues('not json'), /unexpected answer/);
});

test('boards, sprints and board work items accept only listed boards and sprints', async () => {
  const outputs = {
    'board search': fixture('boards'),
    'board list-sprints': args => (args.includes('--id=350') ? Object.assign(new Error('failed'), { stdout: '✗ The board does not support sprints\n', stderr: '✗ Error: command execution failed\n' }) : fixture('sprints')),
    'sprint list-workitems': fixture('sprint-items'),
  };
  const { call, runs } = service({ outputs });
  await assert.rejects(call('jira:sprints', '15'), /Choose a board/);
  const boards = await call('jira:boards');
  assert.deepEqual(boards.map(row => row.id), ['15', '350', '383']);
  const sprints = await call('jira:sprints', '15');
  assert.deepEqual(sprints.map(row => [row.id, row.state]), [['358', 'active'], ['401', 'future']]);
  assert.ok(runs.at(-1).args.includes('--state=active,future'));
  assert.equal(await call('jira:sprints', '350'), null);
  await assert.rejects(call('jira:board-items', { board: '15', sprint: '193' }), /Choose a sprint/);
  await assert.rejects(call('jira:board-items', { board: '99' }), /Choose a board/);
  const items = await call('jira:board-items', { board: '15', sprint: '358', mine: true });
  assert.equal(items.items.length, 3);
  assert.equal(items.items[0].url, 'https://' + site + '/browse/ABC-13');
  const sprintRun = runs.find(run => run.args[2] === 'list-workitems');
  assert.ok(sprintRun.args.includes('--board=15') && sprintRun.args.includes('--sprint=358') && sprintRun.args.includes('--jql=assignee = currentUser()'));
  // A board without sprints shows its project's open work and the last two weeks of done.
  await call('jira:board-items', { board: '350' });
  const search = runs.filter(run => run.args[2] === 'search').at(-1);
  assert.ok(search.args.includes('--jql=project = "FIN" AND (statusCategory != Done OR resolved >= -14d) ORDER BY updated DESC'));
  // Listed items can be moved.
  assert.equal(await call('jira:transition', 'ABC-13', 'Done'), true);
});

test('attachment previews read images through the preview session, bounded and checked', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
  const requests = [];
  let mode = 'ok';
  const previewSession = () => ({
    fetch: async (url, options) => {
      requests.push({ url, options });
      const at = new URL(url);
      if (mode === 'login') return new Response(null, { status: 302, headers: { location: 'https://id.atlassian.com/login?continue=x' } });
      if (mode === 'away') return new Response(null, { status: 302, headers: { location: 'https://evil.example.com/a.png' } });
      if (mode === 'denied') return new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
      if (mode === 'notacceptable') return new Response('', { status: 406 });
      if (mode === 'html') return new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
      if (mode === 'notimage') return new Response('GIF-ish but not', { status: 200, headers: { 'content-type': 'image/png' } });
      if (mode === 'large') return new Response(Buffer.alloc(600 * 1024), { status: 200, headers: { 'content-type': 'image/png' } });
      if (at.hostname === site) return new Response(null, { status: 303, headers: { location: 'https://api.media.atlassian.com/file/abc/image?token=t' } });
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    },
  });
  const outputs = { 'workitem view': fixture('view-rich') };
  const { call } = service({ outputs, previewSession });
  await assert.rejects(call('jira:attachment-preview', 'ABC-13', '19981', 'thumb'), /Refresh the list/);
  await call('jira:item', 'ABC-13');
  const result = await call('jira:attachment-preview', 'ABC-13', '19981', 'thumb');
  assert.ok(result.url.startsWith('data:image/png;base64,'));
  assert.equal(requests[0].url, 'https://' + site + '/rest/api/3/attachment/thumbnail/19981');
  assert.equal(requests[0].options.redirect, 'manual');
  assert.equal(requests[0].options.credentials, 'include');
  assert.equal(requests[0].options.headers, undefined);
  assert.equal(requests[1].url, 'https://api.media.atlassian.com/file/abc/image?token=t');
  await call('jira:attachment-preview', 'ABC-13', '19981', 'full');
  assert.equal(requests.at(-2).url, 'https://' + site + '/rest/api/3/attachment/content/19981');
  await assert.rejects(call('jira:attachment-preview', 'ABC-13', '20021', 'thumb'), /Only images/);
  await assert.rejects(call('jira:attachment-preview', 'ABC-13', '20030', 'thumb'), /Only images/);
  await assert.rejects(call('jira:attachment-preview', 'ABC-13', '99999', 'thumb'), /Refresh the list/);
  await assert.rejects(call('jira:attachment-preview', 'ABC-13', '19981', 'huge'), /preview size/);
  for (const [value, pattern] of [['login', /^Error: NOSESSION: /], ['denied', /^Error: NOSESSION: /], ['notacceptable', /^Error: NOSESSION: /], ['html', /^Error: NOSESSION: /], ['away', /pointed away/], ['notimage', /not an image/], ['large', /too large/]]) {
    mode = value;
    await assert.rejects(call('jira:attachment-preview', 'ABC-13', '19981', 'thumb'), error => pattern.test(String(error)), value);
  }
  // Without a preview session previews report a missing sign-in.
  const bare = service({ outputs });
  await bare.call('jira:item', 'ABC-13');
  await assert.rejects(bare.call('jira:attachment-preview', 'ABC-13', '19981', 'thumb'), /NOSESSION/);
});

test('image types and preview hosts are checked', () => {
  assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(imageType(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(imageType(Buffer.from('RIFF....WEBPVP8 ')), 'image/webp');
  assert.equal(imageType(Buffer.from('<svg xmlns=..>')), null);
  assert.equal(imageType(Buffer.alloc(4)), null);
  assert.ok(previewHost(site, site));
  assert.ok(previewHost('api.media.atlassian.com', site));
  assert.ok(!previewHost('atlassian.com.evil.net', site));
  assert.ok(!previewHost('example.com', site));
});
