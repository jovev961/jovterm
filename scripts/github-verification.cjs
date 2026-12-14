// Verifies the GitHub block against a scripted GitHub CLI and a real temporary Git repository: the folder,
// missing-gh, signed-out and non-GitHub states, pull request, issue and run lists with filters and search,
// details with Markdown and checks, Check Out, merge, close and reopen with native confirmations,
// comments, New Pull Request, run logs with the 512 KiB tail and Cancel, rerun and cancel, the refresh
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
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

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
    const key = (combo, keyName) => js(`githubPane.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, ${combo}, bubbles: true }))`);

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
        assert.match(await stateText(), /winget install --id GitHub\.cli/);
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

        // Check Out runs in the repository.
        await press('Check Out');
        await until(async () => (await statusText()).includes('Checked out #40 as feature/login'));
        assert.deepEqual(last('pr checkout').args, ['pr', 'checkout', '40', '--repo=github.com/octo/shop']);
        assert.equal(last('pr checkout').cwd.toLowerCase(), repo.toLowerCase());
        await idle();

        // A comment goes on standard input; Ctrl+Enter posts it.
        await until(() => js('Boolean(githubPane.querySelector(".github-comment-box"))'));
        await js(`{ const box = githubPane.querySelector('.github-comment-box'); box.value = 'Added the test --repo=x'; box.dispatchEvent(new Event('input'));
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); }`);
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
        await key('ctrlKey: true, altKey: true', 'n');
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
        await js(`githubPane.querySelector('.github-job-name').click()`);
        await until(() => js('Array.from(githubPane.querySelectorAll(".github-logs-head button")).some(node => node.textContent === "Cancel")'));
        assert.deepEqual(logs.children.at(-1).args.slice(-2), ['--log', '--job=90050']);
        assert.equal(github.stats().operations, 1);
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
        });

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
        console.log('PASS github states, lists, filters, details, checkout, comment, merge, close, new pull request, runs, logs, timer, themes');
        win.close();
      } catch (error) {
        console.error(error);
        console.error('block:', await js('window.githubPane ? [githubPane.querySelector(".widget-state")?.textContent, githubPane.querySelector(".widget-status")?.textContent, githubPane.querySelectorAll(".github-row:not([hidden])").length] : "none"').catch(String));
        console.error('gh calls:', ran.slice(-8).map(item => item.args.join(' ')));
        app.exit(1);
      }
    });
  });
  require('../main.js');
})().catch(error => { console.error(error); app.exit(1); });
