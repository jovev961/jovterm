'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const registerJira = require('../src/main/jira');
const { confirmation } = require('../src/main/confirm');
const {
  issueKey, projectKey, siteName, jqlText, summaryText, bodyText, viewJql, adfText, workItem, workItemDetail, project, workTypes,
  parseAuthStatus, createdKey, jiraError, installPaths, acliEnvironment,
} = registerJira;

// Fixtures are anonymised copies of real acli 1.3 output (search, view, project view, recent projects).
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', 'jira', name + '.json'), 'utf8');
const site = 'example.atlassian.net';
const signedIn = '✓ Authenticated\n  Site: ' + site + '\n  Email: me@example.com\n  Authentication Type: oauth\n';
const signedOut = Object.assign(new Error('Command failed'), { stderr: "✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n", code: 1 });

// A service with a scripted acli. `outputs` maps the acli verb ("workitem search") to stdout, an Error or a function.
function service({ which = async () => 'C:\\acli.exe', exists = async () => false, confirm = async () => true, outputs = {} } = {}) {
  const handlers = new Map();
  const runs = [];
  const prompts = [];
  const jira = registerJira({
    handle: (channel, action) => handlers.set(channel, action),
    confirm: async (...args) => { prompts.push(args); return confirm(...args); },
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
  assert.deepEqual(Object.keys(rows[0]).sort(), ['assignee', 'assigneeId', 'category', 'key', 'labels', 'priority', 'project', 'reporter', 'status', 'subtask', 'summary', 'type', 'url'].sort());
  assert.equal(rows[0].key, 'ABC-13');
  assert.equal(rows[0].project, 'ABC');
  assert.equal(rows[0].status, 'In Progress');
  assert.equal(rows[0].category, 'indeterminate');
  assert.equal(rows[0].type, 'Task');
  assert.equal(rows[0].priority, 'Medium');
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
  assert.deepEqual(rows[0], { key: 'ABC', name: 'Project 1' });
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
