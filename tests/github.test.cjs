'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registerGithub = require('../src/main/github');
const { confirmation } = require('../src/main/confirm');
const {
  parseGithubUrl, parseRemoteConfig, chooseRemote, ghError, itemNumber, runId, title, bodyText, labels, checksSummary,
  pullRequest, workflowRun, pullDetail, TailBuffer, cleanLog, installPaths, ghEnvironment,
} = registerGithub;

const root = 'C:\\work\\shop';
const requestId = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const oid = 'a'.repeat(40);

// A service wired to a fake Git service and a scripted gh. `outputs` maps the gh verb ("pr list") to stdout
// or an Error; `config` is the repository's Git config.
function service({ which = async () => 'C:\\gh.exe', exists = async () => false, confirm = async () => true, outputs = {}, config = {}, branch = 'feature/login', env } = {}) {
  const handlers = new Map();
  const runs = [];
  const prompts = [];
  const children = [];
  const gitCalls = [];
  const gitConfig = {
    'remote.origin.url': 'https://github.com/octo/shop.git', 'branch.feature/login.remote': 'origin', 'branch.feature/login.merge': 'refs/heads/feature/login', ...config,
  };
  const git = {
    repository: async directory => {
      if (!directory.toLowerCase().startsWith(root.toLowerCase())) throw new Error('NOTREPO: This folder is not inside a Git repository.');
      return root;
    },
    read: async (repo, args) => {
      gitCalls.push(args);
      if (args[0] === 'branch') return { stdout: branch + '\n' };
      if (args[0] === 'config' && args[1] === '--get-regexp') {
        const lines = Object.entries(gitConfig).filter(([key]) => /^remote\..*\.(url|gh-resolved)$/.test(key)).map(([key, value]) => key + ' ' + value);
        if (!lines.length) throw new Error('exit 1');
        return { stdout: lines.join('\n') + '\n' };
      }
      if (args[0] === 'config' && args[1] === '--get') {
        if (!Object.hasOwn(gitConfig, args[2])) throw new Error('exit 1');
        return { stdout: gitConfig[args[2]] + '\n' };
      }
      if (args[0] === 'for-each-ref') return { stdout: 'origin/HEAD\norigin/main\norigin/feature/login\nupstream/main\n' };
      if (args[0] === 'log') return { stdout: 'Fix the login form\n' };
      throw new Error('unexpected git ' + args.join(' '));
    },
    exclusive: (repo, action) => action(),
  };
  const github = registerGithub({
    handle: (channel, action) => handlers.set(channel, action),
    confirm: async (...args) => { prompts.push(args); return confirm(...args); },
    git,
    tools: {
      which, exists, home: 'C:\\Users\\me', env: env || { PATH: 'x', GH_REPO: 'evil/repo', GH_TOKEN: 't' }, now: () => service.clock,
      run: async (file, args, options) => {
        runs.push({ file, args, cwd: options.cwd, input: options.input, env: options.env });
        const key = args[0] === '--version' ? '--version' : args.slice(0, 2).join(' ');
        const output = outputs[key];
        if (output instanceof Error) throw output;
        if (output !== undefined) return { stdout: typeof output === 'string' ? output : JSON.stringify(output), stderr: '' };
        if (key === '--version') return { stdout: 'gh version 2.63.0 (2024-11-27)\n', stderr: '' };
        if (key === 'api user') return { stdout: 'mona\n', stderr: '' };
        if (key === 'repo view') return { stdout: JSON.stringify({ url: 'https://github.com/octo/shop', defaultBranchRef: { name: 'main' }, viewerPermission: 'WRITE', rebaseMergeAllowed: false }), stderr: '' };
        if (key === 'pr list') return { stdout: JSON.stringify([{ number: 12, title: 'Fix login', state: 'OPEN', headRefOid: oid, headRefName: 'feature/login', baseRefName: 'main', url: 'https://github.com/octo/shop/pull/12' }]), stderr: '' };
        if (key === 'issue list') return { stdout: JSON.stringify([{ number: 7, title: 'Crash', state: 'OPEN' }]), stderr: '' };
        if (key === 'run list') return { stdout: JSON.stringify([{ databaseId: 9001, number: 44, displayTitle: 'CI', status: 'completed', conclusion: 'failure' }]), stderr: '' };
        if (key === 'pr create') return { stdout: 'https://github.com/octo/shop/pull/13\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      spawn: (file, args, options) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.args = args;
        child.options = options;
        child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
        children.push(child);
        return child;
      },
    },
  });
  const call = (channel, ...args) => handlers.get(channel)(...args);
  return { github, call, runs, prompts, children, gitCalls, gitConfig };
}
service.clock = 1000;

test('remote URLs give host, owner and name, never credentials', () => {
  const expected = { host: 'github.com', owner: 'octo', name: 'shop' };
  assert.deepEqual(parseGithubUrl('https://github.com/octo/shop.git'), expected);
  assert.deepEqual(parseGithubUrl('https://x-access-token:secret@github.com/octo/shop/'), expected);
  assert.equal(JSON.stringify(parseGithubUrl('https://user:secret@github.com/octo/shop')).includes('secret'), false);
  assert.deepEqual(parseGithubUrl('git@github.com:octo/shop.git'), expected);
  assert.deepEqual(parseGithubUrl('ssh://git@ssh.github.com:443/octo/shop.git'), expected);
  assert.deepEqual(parseGithubUrl('https://ghe.corp.example/team/app'), { host: 'ghe.corp.example', owner: 'team', name: 'app' });
  assert.deepEqual(parseGithubUrl('https://acme.ghe.com/team/app.git'), { host: 'acme.ghe.com', owner: 'team', name: 'app' });
  assert.deepEqual(parseGithubUrl('https://gitlab.com/group/project'), { host: 'gitlab.com', owner: 'group', name: 'project' });
  for (const bad of ['', 'C:\\repos\\shop', 'https://github.com/octo', 'https://github.com/octo/shop/tree/main', 'https://github.com/-octo/shop', 'https://github.com/octo/..', 42, 'git@github.com:/octo/shop', 'x'.repeat(3000)]) {
    assert.equal(parseGithubUrl(bad), null, String(bad).slice(0, 40));
  }
});

test('remotes come from the Git config and are chosen in order', () => {
  const remotes = parseRemoteConfig('remote.origin.url https://github.com/me/shop.git\nremote.upstream.url git@github.com:octo/shop.git\nremote.upstream.gh-resolved base\nremote.-x.url https://github.com/a/b\nbogus\n');
  assert.deepEqual(remotes.map(item => [item.name, item.resolved]), [['origin', false], ['upstream', true]]);
  assert.equal(chooseRemote(remotes, { preferred: 'origin' }).name, 'origin');
  assert.equal(chooseRemote(remotes, {}).name, 'upstream');
  const plain = remotes.map(item => ({ ...item, resolved: false }));
  assert.equal(chooseRemote(plain, { tracked: 'upstream' }).name, 'upstream');
  assert.equal(chooseRemote(plain, {}).name, 'origin');
  assert.equal(chooseRemote([{ name: 'fork' }], {}).name, 'fork');
  assert.equal(chooseRemote([], {}), null);
});

test('gh failures become coded messages and credentials are masked', () => {
  const code = stderr => ghError({ stderr }).message.split(':')[0];
  assert.equal(code('You are not logged into any GitHub hosts. To log in, run: gh auth login'), 'NOAUTH');
  assert.equal(code('HTTP 401: Bad credentials (https://api.github.com/user)'), 'NOAUTH');
  assert.equal(code('GraphQL: API rate limit exceeded for user ID 1.'), 'RATELIMIT');
  assert.equal(code("GraphQL: Could not resolve to a Repository with the name 'octo/nope'. (repository)"), 'NOTFOUND');
  assert.equal(code('error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com'), 'OFFLINE');
  assert.equal(code('run 9001 is still in progress; logs will be available when it is complete'), 'PENDINGLOG');
  assert.equal(code('none of the git remotes configured for this repository point to a known GitHub host.'), 'NOTGITHUB');
  assert.equal(ghError({ stderr: 'pull request #12 is not mergeable' }).message, 'pull request #12 is not mergeable');
  assert.equal(ghError({ stderr: 'failed to push https://me:token123@github.com/octo/shop' }).message.includes('token123'), false);
  assert.equal(ghError(new Error('NOGH: missing')).message, 'NOGH: missing');
});

test('validators refuse option-like, oversized and malformed values', () => {
  assert.equal(itemNumber(12), 12);
  for (const bad of [0, -1, 1.5, '12', 1e10, NaN, null]) assert.equal(itemNumber(bad), null);
  assert.equal(runId('9001'), '9001');
  assert.equal(runId(9001), '9001');
  for (const bad of ['-1', '--log', '0', '1'.repeat(20), 'abc', 1.5, '__proto__']) assert.equal(runId(bad), null);
  assert.equal(title('  Fix login  '), 'Fix login');
  for (const bad of ['', '   ', 'a\nb', 'x'.repeat(257), 5]) assert.equal(title(bad), null);
  assert.equal(bodyText('a\r\nb', true), 'a\nb');
  assert.equal(bodyText('', false), '');
  assert.equal(bodyText('  ', true), null);
  assert.equal(bodyText('x'.repeat(65537), false), null);
  assert.equal(bodyText('a\0b', false), null);
});

test('rows keep only safe values', () => {
  assert.deepEqual(labels([{ name: 'bug', color: 'D73A4A' }, { name: 'x', color: 'red;background:url(x)' }, { color: 'fff' }]), [{ name: 'bug', color: 'd73a4a' }, { name: 'x', color: null }]);
  const row = pullRequest({ number: 3, title: 't', state: 'MERGED', url: 'javascript:alert(1)', headRefOid: 'nothex', reviewDecision: 'APPROVED', isDraft: true });
  assert.deepEqual([row.state, row.url, row.headOid, row.review, row.draft], ['merged', '', '', 'approved', true]);
  assert.equal(pullRequest({ number: -1 }), null);
  const run = workflowRun({ databaseId: 77, status: 'in_progress', conclusion: '' });
  assert.deepEqual([run.id, run.state], ['77', 'pending']);
  assert.equal(workflowRun({ databaseId: 1, status: 'completed', conclusion: 'timed_out' }).state, 'fail');
  const detail = pullDetail({ number: 3, body: 'x'.repeat(70000), comments: Array.from({ length: 60 }, (_, i) => ({ body: String(i), author: { login: 'a' } })) });
  assert.equal(detail.body.length, 65536);
  assert.equal(detail.comments.length, 50);
  assert.equal(detail.comments[0].body, '10');
});

test('the checks summary reads check runs and status contexts', () => {
  const summary = checksSummary([
    { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/x' },
    { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' },
    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
    { __typename: 'StatusContext', context: 'ci/legacy', state: 'SUCCESS', targetUrl: 'file:///c:/x' },
  ]);
  assert.deepEqual([summary.passing, summary.failing, summary.pending, summary.skipped, summary.state], [2, 1, 1, 1, 'fail']);
  assert.equal(summary.items[4].url, '');
  assert.equal(checksSummary([]).state, 'none');
  assert.equal(checksSummary([{ state: 'PENDING', context: 'x' }]).state, 'pending');
});

test('the log tail keeps the last bytes from a whole line', () => {
  const tail = new TailBuffer(16);
  tail.push(Buffer.from('line one\nline two\n'));
  tail.push(Buffer.from('l\u00e9ne three\n'));
  const result = tail.result();
  assert.equal(result.truncated, true);
  assert.equal(result.text, 'l\u00e9ne three\n');
  const small = new TailBuffer(100);
  small.push(Buffer.from('ok\n'));
  assert.deepEqual(small.result(), { text: 'ok\n', truncated: false });
  assert.equal(cleanLog('\ufeff\x1b[31mred\x1b[0m\r\n'), 'red\n');
});

test('gh runs with a fixed environment, from the home folder, with --repo', async () => {
  const { call, runs } = service();
  const status = await call('github:status', root + '\\src', null);
  assert.deepEqual([status.root, status.owner, status.name, status.login, status.permission, status.canWrite, status.defaultBranch], [root, 'octo', 'shop', 'mona', 'WRITE', true, 'main']);
  assert.deepEqual(status.methods, ['merge', 'squash']);
  assert.deepEqual(runs.find(item => item.args[0] === 'api').args, ['api', 'user', '--hostname=github.com', '--jq=.login']);
  for (const item of runs) {
    assert.equal(item.cwd, 'C:\\Users\\me');
    assert.equal(item.env.GH_PROMPT_DISABLED, '1');
    assert.equal(item.env.GH_REPO, undefined);
    assert.equal(item.env.GH_TOKEN, 't');
  }
  await call('github:pulls', root, 'review');
  assert.deepEqual(runs.at(-1).args, ['pr', 'list', '--repo=github.com/octo/shop', '--limit=100', '--json=' + 'number,title,author,isDraft,state,headRefName,baseRefName,updatedAt,url,reviewDecision,labels,statusCheckRollup,headRefOid,isCrossRepository', '--state=open', '--search=review-requested:@me']);
  await call('github:issues', root, 'assigned');
  assert.deepEqual(runs.at(-1).args.slice(-2), ['--state=open', '--assignee=@me']);
  await call('github:runs', root, 'branch');
  assert.equal(runs.at(-1).args.at(-1), '--branch=feature/login');
  await assert.rejects(call('github:pulls', root, '__proto__'), /valid filter/);
  await assert.rejects(call('github:pulls', 'relative\\dir', 'open'), /local folder/);
});

test('the status is cached for a minute and Retry looks for gh again', async () => {
  let installed = false;
  const looked = [];
  const { call, runs } = service({ which: async (name, fresh) => { looked.push(fresh); return installed ? 'C:\\gh.exe' : null; } });
  await assert.rejects(call('github:status', root, null), /^Error: NOGH: /);
  installed = true;
  await assert.rejects(call('github:status', root, null), /^Error: NOGH: /);
  await call('github:status', root, { refresh: true });
  assert.deepEqual(looked, [false, true]);
  const count = runs.length;
  await call('github:status', root, null);
  assert.equal(runs.length, count);
  service.clock += 61000;
  await call('github:status', root, null);
  assert.equal(runs.length > count, true);
});

test('a gh installed while JovTerm runs is found in the usual folders', async () => {
  const { call, runs } = service({ which: async () => null, env: { ProgramFiles: 'C:\\Program Files' }, exists: async file => file === 'C:\\Program Files\\GitHub CLI\\gh.exe' });
  const paths = installPaths({ ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\L', USERPROFILE: 'C:\\U' });
  assert.equal(paths.includes('C:\\L\\Microsoft\\WinGet\\Links\\gh.exe'), true);
  assert.equal(ghEnvironment({ gh_host: 'x', PATH: 'p' }).gh_host, undefined);
  await call('github:status', root, null);
  assert.equal(runs[0].file, 'C:\\Program Files\\GitHub CLI\\gh.exe');
});

test('signed out and non-GitHub remotes are named', async () => {
  const signedOut = service({ outputs: { 'api user': Object.assign(new Error('exit 4'), { stderr: 'To get started with GitHub CLI, please run:  gh auth login' }) } });
  await assert.rejects(signedOut.call('github:status', root, { refresh: true }), /^Error: NOAUTH: /);
  const gitlab = service({ config: { 'remote.origin.url': 'https://gitlab.com/group/shop.git' }, outputs: { 'api user': Object.assign(new Error('exit 1'), { stderr: 'HTTP 401' }) } });
  await assert.rejects(gitlab.call('github:status', root, { refresh: true }), /NOTGITHUB: origin points to gitlab.com/);
  const none = service({ config: { 'remote.origin.url': 'C:\\bare\\shop.git' } });
  await assert.rejects(none.call('github:status', root, null), /NOTGITHUB: No remote/);
  // A fork's remote marked by gh repo set-default wins over origin.
  const fork = service({ config: { 'remote.upstream.url': 'git@github.com:acme/shop.git', 'remote.upstream.gh-resolved': 'base' } });
  assert.equal((await fork.call('github:status', root, null)).owner, 'acme');
  assert.equal((await fork.call('github:status', root, { remote: 'origin' })).owner, 'octo');
  await assert.rejects(service().call('github:status', 'D:\\elsewhere', null), /NOTREPO/);
});

test('mutations need listed items and a confirmation, and bodies go on standard input', async () => {
  let answer = false;
  const { call, runs, prompts } = service({ confirm: async () => answer });
  await assert.rejects(call('github:merge', root, 12, { method: 'squash' }), /Refresh the list/);
  await assert.rejects(call('github:comment', root, 'pr', 12, 'hi'), /Refresh the list/);
  await call('github:status', root, null);
  await call('github:pulls', root, 'open');
  await call('github:issues', root, 'open');
  const before = runs.length;
  assert.equal(await call('github:merge', root, 12, { method: 'squash', deleteBranch: true }), false);
  assert.equal(runs.length, before);
  assert.deepEqual(prompts.at(-1), ['github-merge', '#12 Fix login into main (squash and merge)']);
  await assert.rejects(call('github:merge', root, 12, { method: 'rebase' }), /does not allow rebase and merge/);
  await assert.rejects(call('github:merge', root, 12, { method: 'octopus' }), /merge method/);
  answer = true;
  assert.equal(await call('github:merge', root, 12, { method: 'squash', deleteBranch: true }), true);
  assert.deepEqual(runs.at(-1).args, ['pr', 'merge', '12', '--repo=github.com/octo/shop', '--squash', '--match-head-commit=' + oid, '--delete-branch']);
  assert.equal(runs.at(-1).cwd, 'C:\\Users\\me');
  await assert.rejects(call('github:merge', root, 12, { method: 'squash' }), /Refresh the list/);

  await call('github:comment', root, 'issue', 7, 'Seen on\r\nWindows --repo=evil/x');
  assert.deepEqual(runs.at(-1).args, ['issue', 'comment', '7', '--repo=github.com/octo/shop', '--body-file=-']);
  assert.equal(runs.at(-1).input, 'Seen on\nWindows --repo=evil/x');
  await assert.rejects(call('github:comment', root, 'issue', 7, '   '), /Write a comment/);
  await assert.rejects(call('github:comment', root, 'wiki', 7, 'x'), /pull request or issue/);

  answer = false;
  assert.equal(await call('github:set-state', root, 'issue', 7, 'close'), false);
  assert.equal(prompts.at(-1)[0], 'github-close-issue');
  answer = true;
  assert.equal(await call('github:set-state', root, 'issue', 7, 'close'), true);
  assert.deepEqual(runs.at(-1).args, ['issue', 'close', '7', '--repo=github.com/octo/shop']);
  await assert.rejects(call('github:set-state', root, 'issue', 7, 'close'), /Refresh the list/);
  assert.equal(await call('github:set-state', root, 'issue', 7, 'reopen'), true);
  assert.equal(prompts.at(-1)[0], 'github-close-issue');
});

test('only one confirmation is open at a time', async () => {
  let release;
  const { call } = service({ confirm: () => new Promise(resolve => { release = resolve; }) });
  await call('github:pulls', root, 'open');
  const first = call('github:merge', root, 12, { method: 'merge' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await call('github:set-state', root, 'pr', 12, 'close'), false);
  release(false);
  assert.equal(await first, false);
});

test('Check Out and New Pull Request run in the repository', async () => {
  const { call, runs } = service();
  await call('github:status', root, null);
  await call('github:pulls', root, 'open');
  await call('github:checkout', root, 12);
  assert.deepEqual([runs.at(-1).args, runs.at(-1).cwd], [['pr', 'checkout', '12', '--repo=github.com/octo/shop'], root]);
  await assert.rejects(call('github:checkout', root, 99), /Refresh the list/);

  const defaults = await call('github:pr-defaults', root);
  assert.deepEqual([defaults.branch, defaults.head, defaults.title, defaults.base, defaults.bases], ['feature/login', 'feature/login', 'Fix the login form', 'main', ['main', 'feature/login']]);
  const created = await call('github:create-pull', root, { title: 'Fix login', body: '## Why\n', base: 'main', draft: true });
  assert.deepEqual(created, { number: 13, url: 'https://github.com/octo/shop/pull/13' });
  assert.deepEqual(runs.at(-1).args, ['pr', 'create', '--repo=github.com/octo/shop', '--title=Fix login', '--body-file=-', '--base=main', '--head=feature/login', '--draft']);
  assert.deepEqual([runs.at(-1).cwd, runs.at(-1).input], [root, '## Why\n']);
  await assert.rejects(call('github:create-pull', root, { title: 'x', base: 'release' }), /Choose a base branch of origin/);
  await assert.rejects(call('github:create-pull', root, { title: '', base: 'main' }), /Enter a title/);
  await assert.rejects(call('github:create-pull', root, { title: 'x', base: '--force' }), /base branch/);
});

test('a branch without an upstream must be pushed first; a fork branch names its owner', async () => {
  const unpushed = service({ config: { 'branch.feature/login.merge': undefined }, branch: 'feature/login' });
  delete unpushed.gitConfig['branch.feature/login.merge'];
  await assert.rejects(unpushed.call('github:create-pull', root, { title: 'x', base: 'main' }), /NOPUSH: Push feature\/login first/);
  const fork = service({ config: { 'remote.upstream.url': 'https://github.com/acme/shop', 'remote.upstream.gh-resolved': 'base' } });
  await fork.call('github:status', root, null);
  const defaults = await fork.call('github:pr-defaults', root);
  assert.equal(defaults.head, 'octo:feature/login');
});

test('workflow runs: rerun and cancel confirm, logs keep a bounded tail and can be cancelled', async () => {
  const { call, runs, prompts, children, github } = service();
  await assert.rejects(call('github:run-log', requestId(1), root, '9001', {}), /Refresh the list/);
  await call('github:runs', root, 'all');
  assert.equal(await call('github:run-action', root, '9001', 'rerun-failed'), true);
  assert.deepEqual(prompts.at(-1), ['github-rerun-failed', 'CI (#44)']);
  assert.deepEqual(runs.at(-1).args, ['run', 'rerun', '9001', '--repo=github.com/octo/shop', '--failed']);
  await call('github:run-action', root, '9001', 'cancel');
  assert.deepEqual(runs.at(-1).args, ['run', 'cancel', '9001', '--repo=github.com/octo/shop']);
  await assert.rejects(call('github:run-action', root, '9001', 'delete'), /valid action/);

  const reading = call('github:run-log', requestId(2), root, '9001', { mode: 'failed' });
  await new Promise(resolve => setImmediate(resolve));
  const child = children.at(-1);
  assert.deepEqual(child.args, ['run', 'view', '9001', '--repo=github.com/octo/shop', '--log-failed']);
  assert.equal(child.options.cwd, 'C:\\Users\\me');
  child.stdout.emit('data', Buffer.alloc(600 * 1024, 'a'));
  child.stdout.emit('data', Buffer.from('\nbuild\tstep\t\x1b[31merror: failed\x1b[0m\n'));
  child.emit('close', 1);
  const result = await reading;
  assert.equal(result.truncated, true);
  assert.equal(result.text, 'build\tstep\terror: failed\n');

  const pending = call('github:run-log', requestId(3), root, '9001', { mode: 'full', job: '55' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(children.at(-1).args.slice(-2), ['--log', '--job=55']);
  children.at(-1).stderr.emit('data', 'run 9001 is still in progress; logs will be available when it is complete');
  children.at(-1).emit('close', 1);
  assert.deepEqual(await pending, { text: '', truncated: false, pending: true, stopped: null });

  const cancelled = call('github:run-log', requestId(4), root, '9001', {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(github.stats().operations, 1);
  assert.equal(await call('github:cancel', requestId(4)), true);
  await assert.rejects(cancelled, /Cancelled/);
  assert.equal(github.stats().operations, 0);
  await assert.rejects(call('github:run-log', 'not-a-uuid', root, '9001', {}), /valid request/);

  const stopped = call('github:run-log', requestId(5), root, '9001', {});
  await new Promise(resolve => setImmediate(resolve));
  github.stopAll();
  await assert.rejects(stopped, /Cancelled/);
  assert.deepEqual(github.stats(), { repos: 0, operations: 0, inflight: 0 });
});

test('identical reads in flight share one gh process', async () => {
  const { call, runs } = service();
  await call('github:status', root, null);
  const before = runs.length;
  await Promise.all([call('github:pulls', root, 'open'), call('github:pulls', root, 'open')]);
  assert.equal(runs.length, before + 1);
});

test('GitHub confirmations are worded by main with Cancel focused', () => {
  for (const kind of ['github-merge', 'github-close-pr', 'github-close-issue', 'github-rerun', 'github-rerun-failed', 'github-cancel-run']) {
    const options = confirmation(kind, '#12 Fix login');
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    assert.match(options.message, /#12 Fix login/);
  }
  assert.equal(confirmation('github-merge', '#1 x').buttons[1], 'Merge');
});
