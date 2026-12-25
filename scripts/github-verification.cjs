// Verifies the GitHub block against a scripted GitHub CLI and a real temporary Git repository: the folder,
// missing-gh, signed-out and non-GitHub states, pull request, issue and run lists with filters and search,
// details with Markdown and checks, Check Out, merge, close and reopen with native confirmations,
// comments, Files changed with line comments, replies, Resolve and reviews, New Pull Request, run logs with the 512 KiB tail and Cancel, rerun and cancel, the refresh
// timer stopping when hidden, and captures in all three themes into screenshots/github.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { app, dialog, protocol } = require('electron');
protocol.registerSchemesAsPrivileged([require('../src/main/backgrounds').privilegedScheme]);

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
// App shortcuts use Cmd on macOS and Ctrl elsewhere (primaryKey in chrome.js).
const primary = process.platform === 'darwin' ? 'metaKey' : 'ctrlKey';

const hour = 3600 * 1000;
const ago = ms => new Date(Date.now() - ms).toISOString();
const oid = n => String(n).repeat(40).slice(0, 40).replace(/[^0-9a-f]/g, 'a');
const check = (name, status, conclusion) => ({ __typename: 'CheckRun', name, workflowName: 'CI', status, conclusion, detailsUrl: 'https://github.com/octo/shop/actions/runs/1' });
const pulls = [
  { number: 41, title: 'Add dark mode to the settings page', author: 'mona', state: 'OPEN', head: 'feature/dark', labels: [['ui', '1d76db'], ['enhancement', 'a2eeef']], review: 'APPROVED', checks: [check('build', 'COMPLETED', 'SUCCESS'), check('test', 'COMPLETED', 'SUCCESS')], updated: 2 * hour },
  { number: 40, title: 'Fix login redirect loop', author: 'hubot', state: 'OPEN', head: 'feature/login', labels: [['bug', 'd73a4a']], review: 'REVIEW_REQUIRED', requested: true, checks: [check('build', 'COMPLETED', 'SUCCESS'), check('test', 'COMPLETED', 'FAILURE'), check('lint', 'IN_PROGRESS', '')], updated: 3 * hour,
    body: '## Why\n\nUsers bounce between **/login** and `/home`.\n\n<img src=x onerror="document.title=\'owned\'">\n\n- Keep the return URL\n- Add a test' },
  { number: 39, title: 'WIP: new checkout flow', author: 'mona', state: 'OPEN', draft: true, head: 'wip/checkout', labels: [], checks: [check('build', 'IN_PROGRESS', '')], updated: 5 * hour },
  { number: 38, title: 'Bump express from 4.19 to 4.21', author: 'dependabot', state: 'OPEN', head: 'dependabot/express', labels: [['dependencies', '0366d6']], review: 'CHANGES_REQUESTED', checks: [check('build', 'COMPLETED', 'SUCCESS')], updated: 26 * hour, fork: true },
  { number: 37, title: 'Document the release process', author: 'octocat', state: 'OPEN', head: 'docs/release', labels: [['docs', '0e8a16']], checks: [], updated: 50 * hour, requested: true },
  { number: 35, title: 'Cache product images', author: 'mona', state: 'MERGED', head: 'perf/images', labels: [], checks: [check('build', 'COMPLETED', 'SUCCESS')], updated: 80 * hour },
  { number: 34, title: 'Try a different router', author: 'hubot', state: 'CLOSED', head: 'spike/router', labels: [], checks: [], updated: 120 * hour },
  { number: 33, title: 'Retry flaky payments test', author: 'octocat', state: 'MERGED', head: 'test/payments', labels: [['tests', 'fbca04']], checks: [], updated: 200 * hour },
];
const issues = [
  { number: 52, title: 'Cart total wrong with coupons', author: 'octocat', state: 'OPEN', labels: [['bug', 'd73a4a'], ['p1', 'b60205']], assignees: ['mona'], updated: hour },
  { number: 51, title: 'Support Apple Pay', author: 'hubot', state: 'OPEN', labels: [['enhancement', 'a2eeef']], assignees: [], updated: 9 * hour },
  { number: 50, title: 'Search is slow on mobile', author: 'mona', state: 'OPEN', labels: [['performance', 'c5def5']], assignees: ['mona'], updated: 30 * hour },
  { number: 49, title: 'Typo on the about page', author: 'octocat', state: 'OPEN', labels: [['good first issue', '7057ff']], assignees: [], updated: 70 * hour },
  { number: 48, title: 'Crash when the session expires', author: 'hubot', state: 'CLOSED', labels: [['bug', 'd73a4a']], assignees: ['hubot'], updated: 100 * hour },
  { number: 47, title: 'Translate the checkout page', author: 'mona', state: 'OPEN', labels: [], assignees: [], updated: 300 * hour },
];
const runs = [
  { id: 9006, number: 128, title: 'Fix login redirect loop', workflow: 'CI', status: 'in_progress', conclusion: '', event: 'pull_request', branch: 'feature/login', updated: 0.05 * hour },
  { id: 9005, number: 127, title: 'Fix login redirect loop', workflow: 'CI', status: 'completed', conclusion: 'failure', event: 'push', branch: 'feature/login', updated: 2 * hour },
  { id: 9004, number: 126, title: 'Add dark mode to the settings page', workflow: 'CI', status: 'completed', conclusion: 'success', event: 'pull_request', branch: 'feature/dark', updated: 3 * hour },
  { id: 9003, number: 61, title: 'Nightly', workflow: 'Deploy', status: 'queued', conclusion: '', event: 'schedule', branch: 'main', updated: 0.2 * hour },
  { id: 9002, number: 60, title: 'Nightly', workflow: 'Deploy', status: 'completed', conclusion: 'cancelled', event: 'schedule', branch: 'main', updated: 24 * hour },
  { id: 9001, number: 125, title: 'Cache product images', workflow: 'CI', status: 'completed', conclusion: 'success', event: 'push', branch: 'main', updated: 48 * hour, attempt: 2 },
];
const label = ([name, color]) => ({ name, color });
const pullJson = item => ({
  number: item.number, title: item.title, author: { login: item.author }, isDraft: item.draft === true, state: item.state, headRefName: item.head, baseRefName: 'main',
  updatedAt: ago(item.updated), url: 'https://github.com/octo/shop/pull/' + item.number, reviewDecision: item.review || '', labels: item.labels.map(label),
  statusCheckRollup: item.checks, headRefOid: oid(item.number), isCrossRepository: item.fork === true,
});
const issueJson = item => ({ number: item.number, title: item.title, author: { login: item.author }, state: item.state, labels: item.labels.map(label), assignees: item.assignees.map(login => ({ login })), updatedAt: ago(item.updated), url: 'https://github.com/octo/shop/issues/' + item.number });
const runJson = item => ({ databaseId: item.id, number: item.number, displayTitle: item.title, workflowName: item.workflow, status: item.status, conclusion: item.conclusion, event: item.event, headBranch: item.branch, attempt: item.attempt || 1, createdAt: ago(item.updated + 0.1 * hour), updatedAt: ago(item.updated), url: 'https://github.com/octo/shop/actions/runs/' + item.id });
// Files changed and review threads of #40 and #41.
const loginPatch = '@@ -1,4 +1,7 @@\n import { session } from \'./session\';\n-export const returnUrl = url => url;\n+export const returnUrl = url => {\n+  const target = new URL(url, location.origin);\n+  return target.origin === location.origin ? target.pathname + target.search : \'/home\';\n+};\n \n export function signIn(user) {\n   session.start(user);\n@@ -20,3 +23,4 @@ export function signIn(user) {\n export function signOut() {\n   session.end();\n+  location.assign(returnUrl(\'/login\'));\n }';
const testPatch = '@@ -0,0 +1,9 @@\n+import { returnUrl } from \'../src/login\';\n+\n+test(\'keeps a same-origin return URL\', () => {\n+  expect(returnUrl(\'/cart?step=2\')).toBe(\'/cart?step=2\');\n+});\n+\n+test(\'drops a foreign return URL\', () => {\n+  expect(returnUrl(\'https://evil.example/\')).toBe(\'/home\');\n+});';
const reviewFiles = [
  { filename: 'src/login.js', status: 'modified', additions: 5, deletions: 1, changes: 6, patch: loginPatch },
  { filename: 'test/login.test.js', status: 'added', additions: 9, deletions: 0, changes: 9, patch: testPatch },
  { filename: 'assets/logo.png', status: 'modified', additions: 0, deletions: 0, changes: 0 },
];
let commentId = 600;
const reviewComment = (body, author = 'mona') => ({ databaseId: ++commentId, author: { login: author }, body, createdAt: ago(0), url: 'https://github.com/octo/shop/pull/40#discussion_r' + commentId });
const reviewThreads = [
  { id: 'PRRT_query', isResolved: false, isOutdated: false, path: 'src/login.js', line: 4, originalLine: 4, diffSide: 'RIGHT', viewerCanResolve: true, viewerCanUnresolve: true,
    comments: { nodes: [{ databaseId: 501, author: { login: 'octocat' }, body: 'Should this keep the **query string** too?', createdAt: ago(hour), url: 'https://github.com/octo/shop/pull/40#discussion_r501' }] } },
  { id: 'PRRT_old', isResolved: true, isOutdated: true, path: 'src/login.js', line: null, originalLine: 2, diffSide: 'RIGHT', viewerCanResolve: true, viewerCanUnresolve: true,
    comments: { nodes: [{ databaseId: 400, author: { login: 'hubot' }, body: 'Typo in the name.', createdAt: ago(9 * hour) }] } },
];
// Notifications: a review request on this repository, a mention elsewhere, a failed run and a read release.
const subject = (type, title, tail) => ({ type, title, url: tail ? 'https://api.github.com/repos/' + tail : null });
const inbox = [
  { id: '701', unread: true, reason: 'review_requested', updated_at: ago(0.2 * hour), repository: { full_name: 'octo/shop' }, subject: subject('PullRequest', 'Add dark mode to the settings page', 'octo/shop/pulls/41') },
  { id: '702', unread: true, reason: 'mention', updated_at: ago(2 * hour), repository: { full_name: 'octo/docs' }, subject: subject('Issue', 'Explain the release train', 'octo/docs/issues/9') },
  { id: '703', unread: true, reason: 'ci_activity', updated_at: ago(4 * hour), repository: { full_name: 'octo/shop' }, subject: subject('CheckSuite', 'CI workflow run failed for feature/login') },
  { id: '704', unread: false, reason: 'subscribed', updated_at: ago(30 * hour), repository: { full_name: 'octo/shop' }, subject: subject('Release', 'v2.0.0', 'octo/shop/releases/1') },
];
const flag = (args, name) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);

let mode = 'nogh';
const ran = [];
const logs = { children: [], hold: false };
const fake = {
  which: async () => (mode === 'nogh' ? null : 'C:\\fake\\gh.exe'),
  exists: async () => false,
  run: async (file, args, options) => {
    ran.push({ args, cwd: options.cwd, input: options.input });
    const [noun, verb] = args;
    if (noun === '--version') return { stdout: 'gh version 2.63.0 (2024-11-27)\n', stderr: '' };
    if (noun === 'api') {
      if (mode === 'noauth' || flag(args, 'hostname') !== 'github.com') throw Object.assign(new Error('exit 4'), { stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' });
      const target = args.find(arg => !arg.startsWith('-') && arg !== 'api') || '';
      if (target.startsWith('notifications?')) return { stdout: JSON.stringify(inbox.filter(item => target.endsWith('all=true') || item.unread)), stderr: '' };
      if (target.startsWith('notifications/threads/')) {
        inbox.find(item => item.id === target.slice(22)).unread = false;
        return { stdout: '', stderr: '' };
      }
      if (target === 'notifications') {
        for (const item of inbox) item.unread = false;
        return { stdout: '', stderr: '' };
      }
      if (target === 'graphql') {
        const id = flag(args, 'raw-field')?.startsWith('query=mutation') ? args.find(arg => arg.startsWith('--raw-field=id='))?.slice(15) : null;
        if (id) {
          reviewThreads.find(thread => thread.id === id).isResolved = args.some(arg => arg.includes('resolveReviewThread') && !arg.includes('unresolve'));
          return { stdout: '{}', stderr: '' };
        }
        return { stdout: JSON.stringify({ data: { repository: { pullRequest: { headRefOid: oid(40), reviewThreads: { nodes: reviewThreads } } } } }), stderr: '' };
      }
      if (/\/files\?/.test(target)) return { stdout: JSON.stringify(/page=1$/.test(target) ? reviewFiles : []), stderr: '' };
      const reply = /\/comments\/(\d+)\/replies$/.exec(target);
      if (reply) {
        reviewThreads.find(thread => thread.comments.nodes.some(comment => comment.databaseId === Number(reply[1]))).comments.nodes.push(reviewComment(JSON.parse(options.input).body));
        return { stdout: '{}', stderr: '' };
      }
      if (/\/pulls\/\d+\/comments$/.test(target)) {
        const request = JSON.parse(options.input);
        reviewThreads.push({ id: 'PRRT_' + (commentId + 1), isResolved: false, isOutdated: false, path: request.path, line: request.line, originalLine: request.line, diffSide: request.side,
          viewerCanResolve: true, viewerCanUnresolve: true, comments: { nodes: [reviewComment(request.body)] } });
        return { stdout: '{}', stderr: '' };
      }
      return { stdout: 'mona\n', stderr: '' };
    }
    if (noun === 'repo') return { stdout: JSON.stringify({ nameWithOwner: 'octo/shop', url: 'https://github.com/octo/shop', defaultBranchRef: { name: 'main' }, viewerPermission: 'ADMIN', isFork: false, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false }), stderr: '' };
    const state = flag(args, 'state');
    if (noun === 'pr' && verb === 'list') {
      let rows = pulls.filter(item => (state === 'open' ? item.state === 'OPEN' : item.state !== 'OPEN'));
      if (flag(args, 'author') === '@me') rows = rows.filter(item => item.author === 'mona');
      if (flag(args, 'search') === 'review-requested:@me') rows = rows.filter(item => item.requested);
      return { stdout: JSON.stringify(rows.map(pullJson)), stderr: '' };
    }
    if (noun === 'issue' && verb === 'list') {
      let rows = issues.filter(item => (state === 'open' ? item.state === 'OPEN' : item.state === 'CLOSED'));
      if (flag(args, 'assignee') === '@me') rows = rows.filter(item => item.assignees.includes('mona'));
      return { stdout: JSON.stringify(rows.map(issueJson)), stderr: '' };
    }
    if (noun === 'run' && verb === 'list') {
      const branch = flag(args, 'branch');
      return { stdout: JSON.stringify(runs.filter(item => !branch || item.branch === branch).map(runJson)), stderr: '' };
    }
    const number = Number(args[2]);
    if (noun === 'pr' && verb === 'view') {
      const item = pulls.find(entry => entry.number === number);
      return { stdout: JSON.stringify({ ...pullJson(item), body: item.body || '', assignees: [], reviewRequests: item.requested ? [{ login: 'mona' }] : [], reviews: [], createdAt: ago(item.updated + hour),
        comments: item.number === 40 ? [{ author: { login: 'octocat' }, body: 'Can you add a test for the **expired** session case?', createdAt: ago(hour) }] : [],
        mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', additions: 42, deletions: 7, changedFiles: 3 }), stderr: '' };
    }
    if (noun === 'issue' && verb === 'view') {
      const item = issues.find(entry => entry.number === number);
      return { stdout: JSON.stringify({ ...issueJson(item), body: 'Steps:\n\n1. Add a coupon\n2. Open the cart\n\n```\ntotal: NaN\n```', comments: [], milestone: { title: 'v2.1' }, stateReason: '', createdAt: ago(item.updated + hour) }), stderr: '' };
    }
    if (noun === 'run' && verb === 'view') {
      const item = runs.find(entry => entry.id === Number(args[2]));
      const jobs = [['build', 'success'], ['test', item.conclusion === 'failure' ? 'failure' : item.conclusion || ''], ['lint', item.conclusion === 'failure' ? 'skipped' : item.conclusion || '']].map(([name, conclusion], index) => ({
        databaseId: item.id * 10 + index, name, status: item.status === 'completed' ? 'completed' : index ? 'in_progress' : 'completed', conclusion: item.status === 'completed' ? conclusion : index ? '' : 'success',
        startedAt: ago(item.updated + 0.1 * hour), completedAt: ago(item.updated + 0.05 * hour), url: 'https://github.com/octo/shop/actions/runs/' + item.id + '/job/' + index, steps: [],
      }));
      return { stdout: JSON.stringify({ ...runJson(item), jobs }), stderr: '' };
    }
    if (noun === 'pr' && verb === 'create') return { stdout: 'https://github.com/octo/shop/pull/42\n', stderr: '' };
    if (noun === 'pr' && verb === 'merge') pulls.find(item => item.number === number).state = 'MERGED';
    if (['pr', 'issue'].includes(noun) && ['close', 'reopen'].includes(verb)) (noun === 'pr' ? pulls : issues).find(item => item.number === number).state = verb === 'close' ? 'CLOSED' : 'OPEN';
    return { stdout: '', stderr: '' };
  },
  spawn: (file, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.args = args;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
    logs.children.push(child);
    if (!logs.hold) {
      setTimeout(() => {
        const line = 'test\tRun npm test\t2026-12-14T09:00:00.0000000Z \u001b[32mok\u001b[0m 1 - renders the cart\n';
        child.stdout.emit('data', Buffer.from(line.repeat(Math.ceil(2 * 1024 * 1024 / line.length))));
        child.stdout.emit('data', Buffer.from('test\tRun npm test\t2026-12-14T09:01:00.0000000Z not ok 2 - keeps the return URL\n'));
        child.emit('close', 1);
      }, 30);
    }
    return child;
  },
};

// GitHub over SSH: the real ssh-exec with a scripted launch. Git commands go to scripts/fake-ssh-git.cjs, which
// maps the host's /srv to a temporary folder; gh commands and the gh probe are read here the way a POSIX shell
// reads them (quoted words, `cd <dir> &&`) and answered by the same scripted gh, so quoting, the working folder,
// leases and log streams run through the real code.
const { spawn } = require('node:child_process');
const sshPath = require.resolve('../src/main/ssh-exec');
const sshModule = require(sshPath);
let sshExec;
let sshBase;
const ghOverSsh = [];
function shellWords(text) {
  const words = [];
  let word = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      word = (word ?? '') + text.slice(index + 1, end);
      index = end;
    } else if (char === '\\') word = (word ?? '') + text[++index];
    else if (char === ' ') {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + char;
  }
  if (word !== null) words.push(word);
  return words;
}
function ghChild(command) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let input = '';
  let started = false;
  const close = code => setImmediate(() => child.emit('close', code));
  const answer = () => {
    if (started) return;
    started = true;
    if (command.includes('command -v gh')) {
      child.stdout.emit('data', Buffer.from(sshModule.probeMarker + '\n/srv/home\n1000\ngh\n'));
      return close(0);
    }
    const words = shellWords(command);
    const cwd = words[0] === 'cd' ? words[1] : undefined;
    const env = words.indexOf('env');
    assert.deepEqual(words.slice(env + 1, env + 5), ['-u', 'GH_REPO', '-u', 'GH_HOST']);
    const args = words.slice(words.indexOf('gh', env) + 1);
    ghOverSsh.push({ args, cwd });
    if (args.includes('--log') || args.includes('--log-failed')) {
      const inner = fake.spawn('gh', args);
      inner.stdout.on('data', chunk => child.stdout.emit('data', chunk));
      inner.on('close', code => child.emit('close', code));
      child.kill = () => inner.kill();
      return;
    }
    fake.run('gh', args, { cwd, input }).then(({ stdout }) => {
      child.stdout.emit('data', Buffer.from(stdout));
      close(0);
    }, error => {
      child.stderr.emit('data', Buffer.from(error.stderr || error.message));
      close(1);
    });
  };
  child.stdin = { on() {}, write(text) { input += text; }, end(text) { if (text != null) input += text; answer(); } };
  child.kill = () => close(null);
  // A stream (a log) never ends its input.
  if (/--log/.test(command)) setImmediate(answer);
  return child;
}
require.cache[sshPath].exports = {
  ...sshModule,
  createSshExec: options => (sshExec = sshModule.createSshExec({
    ...options,
    launch: (args, env) => (/'gh'|command -v gh/.test(args.at(-1)) ? ghChild(args.at(-1))
      : spawn(process.execPath, [path.join(__dirname, 'fake-ssh-git.cjs'), ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ELECTRON_RUN_AS_NODE: '1', JOVTERM_FAKE_GIT_ROOT: sshBase } })),
  })),
};

const modulePath = require.resolve('../src/main/github');
const register = require(modulePath);
let github;
require.cache[modulePath].exports = options => {
  github = register({ ...options, tools: fake });
  return github;
};

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_AUTHOR_NAME: 'Mona', GIT_AUTHOR_EMAIL: 'mona@example.com', GIT_COMMITTER_NAME: 'Mona', GIT_COMMITTER_EMAIL: 'mona@example.com' } }).trim();
}

(async () => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-github-'));
  app.setPath('userData', userData);
  const repo = fsSync.realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-github-repo-')));
  git(repo, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(repo, 'README.md'), '# shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'First commit');
  git(repo, 'checkout', '-q', '-b', 'feature/login');
  await fs.writeFile(path.join(repo, 'login.js'), 'export const returnUrl = url => url;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'Keep the return URL after sign-in');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/octo/shop.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(repo, 'update-ref', 'refs/remotes/origin/feature/login', 'feature/login');
  git(repo, 'config', 'branch.feature/login.remote', 'origin');
  git(repo, 'config', 'branch.feature/login.merge', 'refs/heads/feature/login');

  // The repository on the SSH host: /srv/repo, with a GitHub origin in scp form.
  sshBase = fsSync.realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-github-ssh-')));
  const hostRepo = path.join(sshBase, 'repo');
  await fs.mkdir(hostRepo);
  git(hostRepo, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(hostRepo, 'README.md'), '# shop on the build host\n');
  git(hostRepo, 'add', '.');
  git(hostRepo, 'commit', '-q', '-m', 'First commit');
  git(hostRepo, 'remote', 'add', 'origin', 'git@github.com:octo/shop.git');

  const shots = path.join(__dirname, '..', 'screenshots', 'github');
  await fs.mkdir(shots, { recursive: true });
  let answer = 0;
  const prompts = [];
  dialog.showMessageBox = async (_, options) => {
    prompts.push(options.message);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: answer };
  };
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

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
    const rows = () => js('Array.from(githubPane.querySelectorAll(".github-row:not([hidden])")).map(row => row.textContent)');
    const stateText = () => js('githubPane.querySelector(".github-viewport > .widget-state:not([hidden])")?.textContent || ""');
    const click = async text => {
      const find = `Array.from(githubPane.querySelectorAll('.github-row:not([hidden])')).find(row => row.textContent.includes(${JSON.stringify(text)}))`;
      await until(() => js('Boolean(' + find + ')'));
      await js(find + '.click()');
    };
    const buttonFor = label => `Array.from(githubPane.querySelectorAll('.github-details button, .github-form button, .github-viewport .widget-state button')).find(node => node.textContent === ${JSON.stringify(label)} && !node.disabled)`;
    const press = async label => {
      await until(() => js('Boolean(' + buttonFor(label) + ')'));
      await js(buttonFor(label) + '.click()');
    };
    const has = label => js(`Array.from(githubPane.querySelectorAll('.github-details button')).some(node => node.textContent === ${JSON.stringify(label)})`);
    const idle = () => until(() => js(`(() => { const list = Array.from(githubPane.querySelectorAll('.github-details .github-actions button')); return list.length > 0 && list.every(node => !node.disabled || node.textContent === 'Comment'); })()`));
    const statusText = () => js('githubPane.querySelector(".widget-status")?.textContent || ""');
    const last = noun => ran.filter(item => item.args.slice(0, 2).join(' ') === noun).at(-1);
    const count = noun => ran.filter(item => item.args.slice(0, 2).join(' ') === noun).length;
    const key = (combo, keyName) => js(`githubPane.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, code: ${JSON.stringify((/\d/.test(keyName) ? 'Digit' : 'Key') + keyName.toUpperCase())}, ${combo}, bubbles: true }))`);

    win.webContents.on('console-message', event => { if (event.level === 'error') console.error('renderer:', event.message); });
    win.webContents.once('did-finish-load', async () => {
      try {
        win.setSize(1280, 800);
        await until(() => js('activeSession()?.state === "running"'));
        // Nothing runs before a block is shown.
        assert.equal(ran.length, 0);
        assert.deepEqual(github.stats(), { repos: 0, operations: 0, inflight: 0 });

        // Opened from the palette with no granted repository folder: Choose Folder grants it.
        await js(`openPalette(); $("command-query").value = "github show pull requests"; renderCommands(); $("command-list").querySelector("button").click()`);
        await js('window.githubPane = active.page.querySelector(".pane.github-block"); 0');
        await until(async () => /Choose (a|the) repository folder|Not a Git repository/.test(await stateText()));
        assert.equal(ran.length, 0);
        await shot('github-folder');
        await press('Choose Folder…');

        // gh is missing: install hint and a Retry that looks again.
        await until(async () => (await stateText()).includes('GitHub CLI not found'));
        assert.match(await stateText(), process.platform === 'win32' ? /winget install --id GitHub\.cli/ : /brew install gh/);
        await shot('github-missing');
        mode = 'noauth';
        await press('Retry');

        // Signed out: Sign In in Terminal opens a command block running gh auth login once.
        await until(async () => (await stateText()).includes('Sign in to the GitHub CLI'));
        await shot('github-signed-out');
        await press('Sign In in Terminal');
        await until(() => js('workspaceWidgets.get(active.current)?.record.type === "command"'));
        assert.equal(await js('workspaceWidgets.get(active.current).record.config.command'), 'gh auth login --hostname github.com');
        await js('closePane(active, active.current); focusPane(active, githubPane)');
        mode = 'ok';
        await js(`githubPane.querySelector('.pane-tools [data-icon="refresh"]').click()`);

        // Pull requests: the open list, the repository in the header, labels, checks and search.
        await until(async () => (await rows()).length === 5);
        assert.equal(await js('githubPane.querySelector(".pane-meta").textContent'), 'octo/shop');
        const listed = await rows();
        assert.match(listed[0], /Add dark mode.*ui.*enhancement.*#41 · mona · feature\/dark → main · approved/);
        assert.equal(await js('githubPane.querySelectorAll(".github-checks[data-state=fail]").length'), 1);
        assert.deepEqual(last('pr list').args.slice(-1), ['--state=open']);
        for (const item of ran) assert.equal(item.cwd === repo, false, 'reads run outside the repository: ' + item.args.join(' '));
        await js(`{ const box = githubPane.querySelector('.pane-search input'); box.value = 'dependabot'; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 1);
        await js(`{ const box = githubPane.querySelector('.pane-search input'); box.value = ''; box.dispatchEvent(new Event('input')); }`);
        await until(async () => (await rows()).length === 5);

        // Details: Markdown as text only, checks, the conversation.
        await click('Fix login redirect');
        await until(() => js('githubPane.querySelector(".github-details .github-markdown strong")?.textContent === "/login"'));
        assert.equal(await js('githubPane.querySelectorAll(".github-details img").length'), 0);
        assert.equal(await js('document.title === "owned"'), false);
        assert.match(await js('githubPane.querySelector(".github-details summary").textContent'), /1 passing · 1 failing · 1 pending/);
        assert.match(await js('githubPane.querySelector(".github-comments").textContent'), /octocat.*expired/);
        assert.match(await js('githubPane.querySelector(".github-facts").textContent'), /\+42 −7 · 3 files/);
        await shot('github-pull-details');

        // Files changed: files with their patches, threads under their lines, a line comment, a reply,
        // Resolve, and a review whose approval confirms first.
        const review = source => js(`(() => { const view = githubPane.querySelector('.github-review'); return ${source}; })()`);
        await press('Files Changed');
        await until(() => review('view && !view.hidden && view.querySelectorAll(".github-review-file").length === 3'));
        assert.equal(await js('githubPane.querySelector(".github-body").hidden'), true);
        assert.match(await review('view.querySelector(".github-review-bar").textContent'), /#40 Fix login redirect loop.*\+14 −1 · 3 files/);
        assert.equal(await review('view.querySelectorAll(".github-review-line[data-kind=add]").length'), 5);
        assert.match(await review('view.querySelector(".github-thread[open]").textContent'), /octocat.*query string/);
        assert.match(await review('view.querySelector(".github-review-outdated").textContent'), /earlier versions · 1.*Resolved.*Outdated.*line 2/);
        assert.equal(await review('view.querySelector(".github-thread[open]").previousElementSibling.querySelector(".github-review-num:nth-child(2)").textContent'), '4');
        const files = ran.filter(item => item.args[0] === 'api' && /\/files\?/.test(item.args[2] || ''));
        assert.deepEqual(files.map(item => item.args[2]), ['repos/octo/shop/pulls/40/files?per_page=100&page=1']);
        // Comment on removed line 2 (the old side), with Ctrl+Enter.
        await review(`Array.from(view.querySelectorAll('.github-review-line[data-kind=del] .github-review-add'))[0].click()`);
        await until(() => review('Boolean(view.querySelector(".github-review-composer textarea"))'));
        // One main button: Review… steps back while the comment box shows its own, and its Cancel is quiet.
        assert.equal(await review('view.querySelector(".github-review-submit").classList.contains("primary")'), false);
        assert.deepEqual(await review('Array.from(view.querySelectorAll(".github-review-composer button"), node => node.className)'), ['primary', 'quiet']);
        await review(`(() => { const box = view.querySelector('.github-review-composer textarea'); box.value = 'Keep a named export?'; box.dispatchEvent(new Event('input'));
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ${primary}: true, bubbles: true })); })()`);
        await until(async () => (await statusText()).includes('Commented on line 2'));
        const posted = ran.filter(item => item.args.includes('--method=POST')).at(-1);
        assert.deepEqual(posted.args, ['api', '--hostname=github.com', '--method=POST', 'repos/octo/shop/pulls/40/comments', '--input=-']);
        assert.deepEqual(JSON.parse(posted.input), { body: 'Keep a named export?', commit_id: oid(40), path: 'src/login.js', line: 2, side: 'LEFT' });
        await until(() => review('view.querySelectorAll(".github-thread[open]").length === 2 && !view.querySelector(".github-review-composer")'));
        assert.equal(await review('view.querySelector(".github-review-submit").classList.contains("primary")'), true);
        // Reply and Resolve on the first thread.
        const threadButton = label => `Array.from(view.querySelectorAll('.github-thread[open] button')).find(node => node.textContent === ${JSON.stringify(label)} && !node.disabled)`;
        await until(() => review('Boolean(' + threadButton('Reply') + ')'));
        await review(threadButton('Reply') + '.click()');
        await review(`(() => { const box = view.querySelector('.github-thread textarea'); box.value = 'Yes, kept now.'; box.dispatchEvent(new Event('input')); })()`);
        await review(threadButton('Reply') + '.click()');
        await until(async () => (await statusText()).includes('Replied'));
        assert.match(ran.filter(item => item.args.includes('--method=POST')).at(-1).args[3], /pulls\/40\/comments\/\d+\/replies$/);
        await until(() => review('view.querySelector(".github-thread[open]")?.textContent.includes("Yes, kept now.")'));
        await shot('github-review-dark-wide');
        await until(() => review('Boolean(' + threadButton('Resolve') + ')'));
        await review(threadButton('Resolve') + '.click()');
        await until(async () => (await statusText()).includes('Resolved the thread'));
        // The new thread on line 2 comes first in the file, so the reply and the resolution went to it.
        const mine = reviewThreads.find(thread => thread.comments.nodes[0].body === 'Keep a named export?');
        assert.deepEqual([mine.isResolved, mine.comments.nodes.at(-1).body, reviewThreads[0].isResolved], [true, 'Yes, kept now.', false]);
        // The binary file has no text diff; Alt+Down moves between files.
        await review(`view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', altKey: true, bubbles: true }))`);
        await review(`view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', altKey: true, bubbles: true }))`);
        await until(() => review('view.querySelector(".github-review-scroll").textContent.includes("No text diff")'));
        // Approve confirms; Cancel submits nothing.
        answer = 0;
        await review(`view.querySelector('.github-review-submit').click()`);
        assert.equal(await review('view.querySelector(".github-review-submit").classList.contains("primary")'), false);
        await review(`view.querySelector('.github-review-sheet [data-value="approve"]').click()`);
        await review(`view.querySelector('.github-review-sheet').requestSubmit()`);
        await until(() => /Approve #40 Fix login redirect loop/.test(prompts.at(-1) || ''));
        await wait(200);
        assert.equal(count('pr review'), 0);
        answer = 1;
        await review(`view.querySelector('.github-review-sheet').requestSubmit()`);
        await until(async () => (await statusText()).includes('Approved #40'));
        assert.deepEqual(last('pr review').args, ['pr', 'review', '40', '--repo=github.com/octo/shop', '--approve', '--body-file=-']);
        prompts.length = 0;
        // Escape returns to the details.
        await review(`view.querySelector('.github-review-scroll').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(() => js('!githubPane.querySelector(".github-body").hidden && githubPane.querySelector(".github-review").hidden'));

        // Check Out runs in the repository.
        await press('Check Out');
        await until(async () => (await statusText()).includes('Checked out #40 as feature/login'));
        assert.deepEqual(last('pr checkout').args, ['pr', 'checkout', '40', '--repo=github.com/octo/shop']);
        assert.equal(last('pr checkout').cwd.toLowerCase(), repo.toLowerCase());
        await idle();

        // A comment goes on standard input; Ctrl+Enter posts it.
        await until(() => js('Boolean(githubPane.querySelector(".github-comment-box"))'));
        await js(`{ const box = githubPane.querySelector('.github-comment-box'); box.value = 'Added the test --repo=x'; box.dispatchEvent(new Event('input'));
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ${primary}: true, bubbles: true })); }`);
        await until(async () => (await statusText()).includes('Commented on #40'));
        assert.deepEqual([last('pr comment').args, last('pr comment').input], [['pr', 'comment', '40', '--repo=github.com/octo/shop', '--body-file=-'], 'Added the test --repo=x']);

        // Merge confirms first; Cancel runs nothing, Merge passes the listed head commit.
        answer = 0;
        await press('Merge…');
        await until(() => prompts.length === 1);
        assert.match(prompts[0], /#40 Fix login redirect loop into main \(merge commit\)/);
        await wait(200);
        assert.equal(count('pr merge'), 0);
        answer = 1;
        await press('Merge…');
        await until(async () => (await statusText()).includes('Merged #40'));
        assert.deepEqual(last('pr merge').args, ['pr', 'merge', '40', '--repo=github.com/octo/shop', '--merge', '--match-head-commit=' + oid(40)]);
        await until(async () => (await rows()).length === 4);

        // Filters: review requested, then closed with Reopen.
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'review'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 1);
        assert.deepEqual(last('pr list').args.slice(-2), ['--state=open', '--search=review-requested:@me']);
        await click('Document the release');
        await until(() => has('Close…'));
        await press('Close…');
        await until(async () => (await statusText()).includes('Closed #37'));
        assert.match(prompts.at(-1), /Close the pull request #37/);
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'closed'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 5);
        await click('Document the release');
        await until(() => has('Reopen'));
        await press('Reopen');
        await until(async () => (await statusText()).includes('Reopened #37'));
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'open'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 4);

        // New Pull Request: the form starts from the last commit and the upstream branch.
        await key(primary + ': true, altKey: true', 'n');
        await until(() => js('Boolean(githubPane.querySelector(".github-form input[name=github-pr-title]"))'));
        assert.equal(await js('githubPane.querySelector(".github-form input").value'), 'Keep the return URL after sign-in');
        assert.match(await js('githubPane.querySelector(".github-form-branch").textContent'), /Merge feature\/login into the base branch/);
        await js(`githubPane.querySelector('.github-form textarea').value = 'Keeps the return URL.\\n\\nFixes #52';
          githubPane.querySelector('.github-form input[role="switch"]').click();`);
        await shot('github-new-pull');
        await press('Create Pull Request');
        await until(async () => (await statusText()).includes('Created #42'));
        assert.deepEqual(last('pr create').args, ['pr', 'create', '--repo=github.com/octo/shop', '--title=Keep the return URL after sign-in', '--body-file=-', '--base=main', '--head=feature/login', '--draft']);
        assert.deepEqual([last('pr create').cwd.toLowerCase(), last('pr create').input], [repo.toLowerCase(), 'Keeps the return URL.\n\nFixes #52']);

        // Issues (Alt+2): assigned filter, details and close.
        await key('altKey: true', '2');
        await until(async () => (await rows()).length === 5);
        await click('Cart total');
        await until(() => js('Boolean(githubPane.querySelector(".github-details .github-markdown pre"))'));
        assert.match(await js('githubPane.querySelector(".github-facts").textContent'), /Milestonev2\.1/);
        await shot('github-issues');
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'assigned'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 2);
        assert.deepEqual(last('issue list').args.slice(-2), ['--state=open', '--assignee=@me']);

        // Actions (Alt+3): a failed run's log keeps the last 512 KiB; re-run failed jobs and cancel confirm.
        await key('altKey: true', '3');
        await until(async () => (await rows()).length === 6);
        await click('#127');
        await until(() => js('githubPane.querySelector(".github-logs-note")?.textContent === "Failed steps · last 512 KiB"'));
        assert.deepEqual(logs.children.at(-1).args, ['run', 'view', '9005', '--repo=github.com/octo/shop', '--log-failed']);
        assert.match(await js('githubPane.querySelector(".github-log-text").textContent.slice(-60)'), /not ok 2 - keeps the return URL\n$/);
        assert.equal(await js('githubPane.querySelector(".github-log-text").textContent.includes("\\u001b")'), false);
        assert.equal(await js('githubPane.querySelectorAll(".github-jobs .github-check").length'), 3);
        await shot('github-actions');
        await press('Re-run Failed…');
        await until(async () => (await statusText()).includes('Started the failed jobs again'));
        assert.deepEqual(last('run rerun').args, ['run', 'rerun', '9005', '--repo=github.com/octo/shop', '--failed']);
        // A job's log that is still being read can be cancelled.
        logs.hold = true;
        const readsBefore = logs.children.length;
        await js(`githubPane.querySelector('.github-job-name').click()`);
        await until(() => js('Array.from(githubPane.querySelectorAll(".github-logs-head button")).some(node => node.textContent === "Cancel")'));
        // The block shows Cancel at once; main starts gh a moment later.
        await until(() => logs.children.length > readsBefore && github.stats().operations === 1);
        assert.deepEqual(logs.children.at(-1).args.slice(-2), ['--log', '--job=90050']);
        assert.equal(github.stats().operations, 1);
        // The chosen job is the raised row, and Cancel beside the log select is a quiet button.
        assert.equal(await js('githubPane.querySelector(".github-job-name").getAttribute("aria-pressed")'), 'true');
        assert.equal(await js('Array.from(githubPane.querySelectorAll(".github-logs-head button")).find(node => node.textContent === "Cancel").className'), 'quiet');
        await shot('github-job-log');
        await js(`Array.from(githubPane.querySelectorAll('.github-logs-head button')).find(node => node.textContent === 'Cancel').click()`);
        await until(() => logs.children.at(-1).killed && github.stats().operations === 0);
        logs.hold = false;
        await click('#128');
        await until(() => has('Cancel Run…'));
        await press('Cancel Run…');
        await until(async () => (await statusText()).includes('Cancelling the run'));
        assert.deepEqual(last('run cancel').args, ['run', 'cancel', '9006', '--repo=github.com/octo/shop']);

        // Running workflows are read again while the block is visible, and not while its tab is hidden.
        await js('githubPollMs = 300; 0');
        await js(`githubPane.querySelector('.pane-tools [data-icon="refresh"]').click()`);
        const before = count('run list');
        await until(() => count('run list') >= before + 3, 5000);
        await js('window.githubTab = active; addTab(); 0');
        await wait(400);
        const hidden = count('run list');
        await wait(1200);
        assert.equal(count('run list'), hidden);
        await js('activate(githubTab); focusPane(active, githubPane)');
        await until(() => count('run list') > hidden);
        await js('githubPollMs = 30000; 0');
        assert.deepEqual(await js('workspaceWidgets.get(githubPane).serialize().config'), {
          directory: repo, view: 'actions', prFilter: 'open', issueFilter: 'assigned', runFilter: 'all', githubRemote: '', mergeMethod: 'merge', deleteBranch: false, logMode: 'failed',
          inboxFilter: 'unread', notifyHidden: false,
        });

        // Inbox (Alt+4): unread notifications with a count on the view button; Show opens a pull request of
        // this repository in the block and marks it read; Mark All as Read confirms.
        await key('altKey: true', '4');
        await until(async () => (await rows()).length === 3);
        assert.equal(await js('githubPane.querySelector(".ui-segmented [data-value=inbox]").dataset.count'), '3');
        assert.match((await rows())[0], /Add dark mode.*octo\/shop #41 · Review requested/);
        assert.deepEqual(ran.filter(item => item.args[0] === 'api').at(-1).args, ['api', '--hostname=github.com', 'notifications?per_page=50&all=false']);
        await click('Explain the release');
        await until(() => has('Open in Browser'));
        assert.equal(await has('Show'), false, 'another repository opens in the browser');
        await click('Add dark mode');
        await until(() => has('Show'));
        await shot('github-inbox');
        await press('Show');
        await until(() => js('githubPane.querySelector(".ui-segmented [data-value=pulls]").getAttribute("aria-pressed") === "true"'));
        await until(() => js('githubPane.querySelector(".github-details .github-detail-title")?.textContent === "#41 Add dark mode to the settings page"'));
        await until(() => inbox[0].unread === false);
        await key('altKey: true', '4');
        await until(async () => (await rows()).length === 2);
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'all'; select.dispatchEvent(new Event('change')); }`);
        await until(async () => (await rows()).length === 4);
        assert.equal(await js('githubPane.querySelectorAll(".github-row[data-read=true]").length'), 2);
        answer = 0;
        await js(`githubPane.querySelector('.pane-tools [aria-label="Mark All as Read"], .pane-tools [title="Mark All as Read"]').click()`);
        await until(() => /Mark every notification on github\.com as read/.test(prompts.at(-1) || ''));
        await wait(200);
        assert.equal(inbox.some(item => item.unread), true);
        answer = 1;
        await js(`githubPane.querySelector('.pane-tools [aria-label="Mark All as Read"], .pane-tools [title="Mark All as Read"]').click()`);
        await until(async () => (await statusText()).includes('Marked all notifications as read'));
        assert.equal(inbox.some(item => item.unread), false);
        await until(() => js('!githubPane.querySelector(".ui-segmented [data-value=inbox]").dataset.count'));
        // Notify while hidden: off by default; on, a hidden block reads every five minutes (shortened here)
        // and a new review request badges the block.
        await js('githubWatchMs = 300; 0');
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js(`githubPane.querySelector('input[name="notify-while-hidden"]').click()`);
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js('window.githubTab = active; addTab(); 0');
        const reads = ran.filter(item => item.args[2]?.startsWith('notifications?')).length;
        inbox.unshift({ id: '705', unread: true, reason: 'review_requested', updated_at: ago(0), repository: { full_name: 'octo/shop' }, subject: subject('PullRequest', 'Retry flaky payments test', 'octo/shop/pulls/33') });
        await until(() => js('attentionPanes.has(githubPane)'));
        assert.match(await js('attentionPanes.get(githubPane).message'), /Review requested: Retry flaky payments test \(octo\/shop\)/);
        assert.ok(ran.filter(item => item.args[2]?.startsWith('notifications?')).length > reads);
        await js('activate(githubTab); focusPane(active, githubPane)');
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js(`githubPane.querySelector('input[name="notify-while-hidden"]').click()`);
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await js('githubWatchMs = 300000; 0');
        await js(`{ const select = githubPane.querySelector('.github-filter'); select.value = 'unread'; select.dispatchEvent(new Event('change')); }`);

        // Themes, wide and compact, on the pull request list with details.
        await key('altKey: true', '1');
        await until(async () => (await rows()).length === 4);
        await click('Add dark mode');
        await until(() => js('Boolean(githubPane.querySelector(".github-details .github-markdown"))'));
        await js('closePane(active, active.page.querySelector("[data-terminal]")); focusPane(active, githubPane)');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('github-' + name + '-wide');
          win.setSize(700, 560);
          await shot('github-' + name + '-compact');
        }
        await key('altKey: true', '4');
        await until(async () => (await rows()).length === 1);
        await click('Retry flaky');
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          await shot('github-inbox-' + name);
        }
        await key('altKey: true', '1');
        // Files changed in every theme, wide and compact (a file select replaces the list below 720 px).
        await press('Files Changed');
        await until(() => js('githubPane.querySelectorAll(".github-review-line").length > 0'));
        for (const name of ['dark', 'light', 'midnight']) {
          await theme(name);
          win.setSize(1280, 800);
          await shot('github-review-' + name + '-wide');
          win.setSize(700, 560);
          await until(() => js('getComputedStyle(githubPane.querySelector(".github-review-select")).display !== "none"'));
          await shot('github-review-' + name + '-compact');
        }
        await js(`githubPane.querySelector('.github-review-bar [data-icon="back"]').click()`);
        await theme('dark');
        win.setSize(1280, 800);
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);
        await shot('github-settings');
        await js(`githubPane.querySelector('.pane-tools [data-icon="settings"]').click()`);

        // A remote that is not on GitHub names itself and offers Manage Remotes.
        git(repo, 'remote', 'set-url', 'origin', 'https://gitlab.com/octo/shop.git');
        await js(`githubPane.querySelector('.pane-tools [data-icon="refresh"]').click()`);
        await until(async () => (await stateText()).includes('No GitHub remote'));
        assert.match(await stateText(), /origin points to gitlab\.com/);
        await shot('github-not-github');
        git(repo, 'remote', 'set-url', 'origin', 'https://github.com/octo/shop.git');
        await js(`githubPane.querySelector('.pane-tools [data-icon="refresh"]').click()`);
        await until(async () => (await rows()).length === 4);

        // GitHub over SSH: a block on a host reads /srv/repo there with the host's gh, shows the host in a chip,
        // checks out in the folder on the host, and releases its lease when closed. Nothing runs gh on this PC.
        const localCalls = ran.length;
        await js(`window.sshPane = openGithubWidget(active, '/srv/repo', 'pulls', { name: 'build', host: 'build.example', user: 'me' }); 0`);
        const sshRows = () => js('Array.from(sshPane.querySelectorAll(".github-row:not([hidden])")).map(row => row.textContent)');
        await until(async () => (await sshRows()).length === 4);
        assert.equal(await js('sshPane.querySelector(".connection-chip")?.textContent'), 'build');
        assert.equal(await js('sshPane.querySelector(".pane-meta").textContent'), 'octo/shop');
        assert.ok(ghOverSsh.some(call => call.args.slice(0, 2).join(' ') === 'pr list' && call.cwd === undefined));
        // The block's status and list reads all ran with the host's gh (the local block may still be reading).
        assert.deepEqual(['--version', 'api user', 'repo view', 'pr list'].map(verb => ghOverSsh.some(call => [call.args[0], call.args.slice(0, 2).join(' ')].includes(verb))), [true, true, true, true]);
        assert.ok(ran.length > localCalls);
        await js(`Array.from(sshPane.querySelectorAll('.github-row')).find(row => row.textContent.includes('Add dark mode')).click()`);
        await until(() => js(`Array.from(sshPane.querySelectorAll('.github-details button')).some(node => node.textContent === 'Check Out' && !node.disabled)`));
        await js(`Array.from(sshPane.querySelectorAll('.github-details button')).find(node => node.textContent === 'Check Out').click()`);
        await until(() => js('sshPane.querySelector(".widget-status")?.textContent.includes("Checked out #41")'));
        assert.deepEqual([ghOverSsh.at(-1).args, ghOverSsh.at(-1).cwd], [['pr', 'checkout', '41', '--repo=github.com/octo/shop'], '/srv/repo']);
        await shot('github-ssh');
        // Inbox and a run log over SSH.
        await js(`sshPane.dispatchEvent(new KeyboardEvent('keydown', { key: '4', code: 'Digit4', altKey: true, bubbles: true }))`);
        await until(async () => (await sshRows()).length === 1);
        assert.deepEqual(ghOverSsh.at(-1).args, ['api', '--hostname=github.com', 'notifications?per_page=50&all=false']);
        await js(`sshPane.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Digit3', altKey: true, bubbles: true }))`);
        await until(async () => (await sshRows()).length === 6);
        await js(`Array.from(sshPane.querySelectorAll('.github-row')).find(row => row.textContent.includes('#127')).click()`);
        await until(() => js('sshPane.querySelector(".github-logs-note")?.textContent === "Failed steps · last 512 KiB"'));
        assert.deepEqual(await js('workspaceWidgets.get(sshPane).serialize().config.remote'), { name: 'build', host: 'build.example', user: 'me', port: null });
        assert.equal(await js('workspaceWidgets.get(sshPane).serialize().config.directory'), '/srv/repo');
        assert.equal(sshExec.stats().leases, 1);
        await js('closePane(active, sshPane)');
        await until(() => sshExec.stats().leases === 0 && sshExec.stats().hosts === 0);

        // Close, and repeated open/close (some before the first reply) leave nothing running.
        await js('closePane(active, githubPane)');
        for (let round = 0; round < 6; round++) {
          await js(`window.roundPane = openGithubWidget(active, ${JSON.stringify(repo)}); 0`);
          if (round % 2) await until(() => js('roundPane.querySelectorAll(".github-row:not([hidden])").length > 0'));
          await js('closePane(active, roundPane)');
        }
        await wait(300);
        assert.equal(github.stats().operations, 0);
        assert.equal(github.stats().inflight, 0);
        console.log('PASS github states, lists, filters, details, files changed and review, inbox and notify while hidden, GitHub over SSH, checkout, comment, merge, close, new pull request, runs, logs, timer, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.githubPane ? [githubPane.querySelector(".widget-state")?.textContent, githubPane.querySelector(".widget-status")?.textContent, githubPane.querySelectorAll(".github-row:not([hidden])").length, workspaceWidgets.get(githubPane)?.serialize().config.view] : "none"').catch(String));
        console.error('log reads:', logs.children.map(child => child.args.slice(2).join(' ') + (child.killed ? ' (killed)' : '')));
        console.error('gh calls:', ran.slice(-12).map(item => item.args.join(' ')));
        app.exit(1);
      }
    });
  });
  require('../src/main/app.js');
})().catch(error => { console.error(error); app.exit(1); });

// A git process on the scripted host can still hold the folder for a moment; a leftover temporary folder is harmless.
app.on('quit', () => {
  try { if (sshBase) fsSync.rmSync(sshBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
});
