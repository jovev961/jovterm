'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const registerGit = require('../src/main/git');
const { baseArgs, chunkPaths, commitRequest, parseBatch, validRelative } = registerGit;
const { confirmation } = require('../src/main/confirm');

let gitInstalled = true;
try { execFileSync('git', ['--version'], { windowsHide: true }); } catch { gitInstalled = false; }

test('base arguments disable configured programs and hooks when asked', () => {
  const args = baseArgs('C:\\repo', { hooks: false, filters: ['lfs'] });
  assert.deepEqual(args.slice(0, 2), ['-C', 'C:\\repo']);
  for (const value of ['core.fsmonitor=false', 'diff.external=', 'core.pager=cat', 'filter.lfs.clean=', 'filter.lfs.process=', 'filter.lfs.required=false']) assert.ok(args.includes(value), value);
  assert.ok(args.some(value => value.startsWith('core.hooksPath=')));
  assert.ok(!baseArgs('C:\\repo').some(value => value.startsWith('core.hooksPath=')));
});

test('paths are split under the command line budget', () => {
  const paths = Array.from({ length: 50 }, (_, index) => 'folder/file-' + index + '.txt');
  const groups = chunkPaths(paths, 200);
  assert.ok(groups.length > 1);
  assert.deepEqual(groups.flat(), paths);
  for (const group of groups) assert.ok(group.join('   ').length <= 200 || group.length === 1);
});

test('relative paths reject drives, parents and line breaks', () => {
  assert.ok(validRelative('extra/'));
  for (const value of ['C:a', 'a\nb', 'a\rb', '..\\x']) assert.equal(validRelative(value), false);
});

test('commit requests are validated and normalized', () => {
  const request = commitRequest({ message: 'Fix\r\nbody', entries: [{ path: 'a.txt', mode: 'whole' }, { path: 'b.txt', mode: 'content', content: 'x' }] });
  assert.equal(request.message, 'Fix\nbody');
  assert.equal(request.hooks, true);
  assert.equal(request.entries[0].content, undefined);
  assert.ok(commitRequest({ message: 'Reword', amend: true, entries: [] }));
  for (const value of [
    null, { message: ' ', entries: [{ path: 'a', mode: 'whole' }] }, { message: 'x', entries: [] },
    { message: 'x', entries: [{ path: '../a', mode: 'whole' }] }, { message: 'x', entries: [{ path: 'a', mode: 'patch' }] },
    { message: 'x', entries: [{ path: 'a', mode: 'content' }] }, { message: 'x', push: 'yes', entries: [{ path: 'a', mode: 'whole' }] },
    { message: 'x', entries: [{ path: 'A', mode: 'whole' }, { path: 'a', mode: 'whole' }] },
  ]) assert.throws(() => commitRequest(value));
});

test('cat-file batch output splits into blobs and missing objects', () => {
  const output = Buffer.concat([Buffer.from('abc blob 3\nhi\n\n'), Buffer.from('HEAD:x missing\n'), Buffer.from('def blob 0\n\n')]);
  const [first, missing, empty] = parseBatch(output, 3);
  assert.equal(first.toString(), 'hi\n');
  assert.equal(missing, null);
  assert.equal(empty.length, 0);
});

test('git confirmations need a count', () => {
  assert.equal(confirmation('git-rollback', 'a.txt', 1).message, 'Roll back changes to a.txt?');
  assert.match(confirmation('git-delete', 'a', 3).message, /3 unversioned items/);
  assert.equal(confirmation('git-rollback', 'a.txt'), null);
});

function service(root, { answer = true, folder } = {}) {
  const handlers = {};
  const trashed = [];
  const asked = [];
  const sent = [];
  const api = registerGit({
    handle: (name, action) => { handlers[name] = action; },
    send: (...args) => sent.push(args),
    grants: { check: async target => fs.realpath(target) },
    confirm: async (...args) => { asked.push(args); return answer; },
    trash: async filename => { trashed.push(filename); await fs.rm(filename, { recursive: true }); },
    chooseFolder: async () => folder ?? null,
  });
  return { handlers, trashed, asked, sent, api, call: (name, ...args) => handlers[name](root, ...args) };
}

async function repository() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-test-')));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo\nthree\n');
  await fs.writeFile(path.join(root, 'b.txt'), 'bee\n');
  await fs.writeFile(path.join(root, 'gone.txt'), 'gone\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial');
  return { root, git };
}

test('commits only the chosen files and chunks and keeps other staged work', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    await fs.writeFile(path.join(root, 'a.txt'), 'ONE\ntwo\nTHREE\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'bee staged\n');
    await fs.writeFile(path.join(root, 'new file.txt'), 'new\n');
    await fs.rm(path.join(root, 'gone.txt'));
    git('add', 'b.txt');
    const { call, api } = service(root);

    const status = await call('git:status');
    assert.equal(status.branch, 'main');
    assert.deepEqual(status.files.map(file => file.path).sort(), ['a.txt', 'b.txt', 'gone.txt', 'new file.txt']);

    const versions = await call('git:versions', 'a.txt');
    assert.equal(versions.head, 'one\ntwo\nthree\n');
    assert.equal(versions.work, 'ONE\ntwo\nTHREE\n');
    assert.equal(versions.binary, false);
    assert.equal(versions.utf8, true);

    const result = await call('git:commit', {
      message: 'Partial',
      entries: [
        { path: 'a.txt', mode: 'content', content: 'ONE\ntwo\nthree\n' },
        { path: 'new file.txt', mode: 'whole' },
        { path: 'gone.txt', mode: 'whole' },
      ],
    });
    assert.equal(result.subject, 'Partial');
    assert.equal(git('show', 'HEAD:a.txt'), 'ONE\ntwo\nthree\n');
    assert.equal(git('show', 'HEAD:new file.txt'), 'new\n');
    assert.equal(git('show', 'HEAD:b.txt'), 'bee\n');
    assert.deepEqual(git('ls-tree', '--name-only', 'HEAD').trim().split('\n').sort(), ['a.txt', 'b.txt', 'new file.txt']);
    // b.txt stays staged; a.txt keeps its uncommitted chunk in the working tree only.
    assert.equal(git('diff', '--cached', '--name-only').trim(), 'b.txt');
    assert.equal(git('diff', '--name-only').trim(), 'a.txt');
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'ONE\ntwo\nTHREE\n');

    assert.equal(await call('git:head-message'), 'Partial');
    const amended = await call('git:commit', { message: 'Partial, reworded', amend: true, entries: [] });
    assert.equal(amended.subject, 'Partial, reworded');
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');
    assert.equal(api.stats().jobs, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('rollback and delete ask first, and keep added files on disk', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    await fs.writeFile(path.join(root, 'a.txt'), 'changed\n');
    await fs.writeFile(path.join(root, 'added.txt'), 'added\n');
    await fs.writeFile(path.join(root, 'loose.txt'), 'loose\n');
    git('add', 'added.txt');

    const declined = service(root, { answer: false });
    assert.equal(await declined.call('git:rollback', ['a.txt']), false);
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'changed\n');

    const { call, asked, trashed } = service(root);
    assert.equal(await call('git:rollback', ['a.txt', 'added.txt']), true);
    assert.deepEqual(asked[0], ['git-rollback', 'a.txt', 2]);
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
    assert.equal(await fs.readFile(path.join(root, 'added.txt'), 'utf8'), 'added\n');
    assert.equal(git('status', '--porcelain', 'added.txt').trim(), '?? added.txt');

    assert.equal(await call('git:delete', ['loose.txt']), true);
    assert.deepEqual(trashed, [path.join(root, 'loose.txt')]);
    await assert.rejects(call('git:delete', ['../outside.txt']));
    await assert.rejects(call('git:rollback', []));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('commit and push sets the upstream on origin', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  const remote = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-remote-'));
  try {
    execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
    git('remote', 'add', 'origin', remote);
    await fs.writeFile(path.join(root, 'b.txt'), 'pushed\n');
    const { call } = service(root);
    const result = await call('git:commit', { message: 'Push me', push: true, entries: [{ path: 'b.txt', mode: 'whole' }] });
    assert.equal(result.pushed, 'origin/main');
    assert.equal(execFileSync('git', ['-C', remote, 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim(), 'Push me');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(remote, { recursive: true, force: true });
  }
});

test('a folder outside a repository reports NOTREPO', { skip: !gitInstalled }, async () => {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-not-repo-')));
  try {
    const { call } = service(folder);
    await assert.rejects(call('git:status'), /NOTREPO/);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

const { parseFetch, redact, consoleText, updateRequest } = registerGit;
const { randomUUID } = require('node:crypto');
const http = require('node:http');

test('fetch output, console text and update options are read safely', () => {
  const stderr = 'From C:/remote\n * [new branch]      feature    -> origin/feature\n   1a2b3c4..5d6e7f8  main       -> origin/main\n + aaaa111...bbbb222 wip -> origin/wip  (forced update)\n - [deleted]         (none)     -> origin/old\n';
  assert.equal(parseFetch(stderr), 4);
  assert.equal(parseFetch('Fetching origin\n'), 0);
  assert.equal(redact('fatal: https://user:token@example.com/repo.git'), 'fatal: https://***@example.com/repo.git');
  assert.equal(consoleText('Receiving objects:  10%\rReceiving objects: 100%, done.\nok\n'), 'Receiving objects: 100%, done.\nok');
  assert.deepEqual(updateRequest({ mode: 'rebase', stash: false }), { mode: 'rebase', stash: false, hooks: true });
  assert.throws(() => updateRequest({ mode: 'pull' }));
  assert.throws(() => updateRequest({ stash: 'yes' }));
});

// A clone that tracks a bare remote, plus a second clone that pushes new work to it.
async function linked() {
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-update-')));
  const remote = path.join(temporary, 'remote.git');
  const run = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { windowsHide: true });
  const clone = async name => {
    const root = path.join(temporary, name);
    execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', remote, root], { windowsHide: true });
    run(root, 'config', 'user.name', 'Test');
    run(root, 'config', 'user.email', 'test@example.invalid');
    run(root, 'config', 'core.autocrlf', 'false');
    return root;
  };
  const mine = await clone('mine');
  await fs.writeFile(path.join(mine, 'a.txt'), 'one\ntwo\nthree\n');
  run(mine, 'add', '.');
  run(mine, 'commit', '-q', '-m', 'Initial');
  run(mine, 'push', '-q', '-u', 'origin', 'main');
  const theirs = await clone('theirs');
  const publish = async (file, text, message) => {
    await fs.writeFile(path.join(theirs, file), text);
    run(theirs, 'add', '.');
    run(theirs, 'commit', '-q', '-m', message);
    run(theirs, 'push', '-q');
  };
  return { temporary, mine, theirs, publish, run };
}

test('fetch and update merge or rebase onto the upstream', { skip: !gitInstalled }, async () => {
  const { temporary, mine, publish, run } = await linked();
  try {
    const { call, sent, api } = service(mine);
    assert.deepEqual(await call('git:update', randomUUID(), { mode: 'merge' }), { result: 'current', upstream: 'origin/main', ahead: 0 });
    await publish('b.txt', 'bee\n', 'Add b');
    const fetched = await call('git:fetch', randomUUID());
    assert.equal(fetched.updated, 1);
    assert.equal((await call('git:status')).behind, 1);

    // Merge keeps a local change that does not overlap; autostash puts it back.
    await fs.writeFile(path.join(mine, 'a.txt'), 'one\ntwo\nthree\nlocal\n');
    const op = randomUUID();
    const merged = await call('git:update', op, { mode: 'merge', stash: true });
    assert.equal(merged.result, 'updated');
    assert.equal(merged.behind, 1);
    assert.equal(await fs.readFile(path.join(mine, 'b.txt'), 'utf8'), 'bee\n');
    assert.equal(await fs.readFile(path.join(mine, 'a.txt'), 'utf8'), 'one\ntwo\nthree\nlocal\n');
    assert.ok(sent.some(([channel, id, progress]) => channel === 'git:progress' && id === op && /Fetching origin/.test(progress.line)));
    assert.equal(api.stats().operations, 0);

    // Rebase replays a local commit on top of new upstream work.
    run(mine, 'commit', '-q', '-am', 'Local line');
    await publish('c.txt', 'sea\n', 'Add c');
    const rebased = await call('git:update', randomUUID(), { mode: 'rebase', stash: true });
    assert.equal(rebased.result, 'updated');
    assert.equal(run(mine, 'log', '--format=%s', '-3').trim().split('\n').join('|'), 'Local line|Add c|Add b');

    // The console records the mutating commands with their output.
    const entries = await call('git:console');
    assert.ok(entries.some(entry => entry.command.startsWith('git fetch --all') && entry.ok));
    assert.ok(entries.some(entry => entry.command.startsWith('git rebase') && entry.ok));
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test('an update that conflicts stops, reports the operation, and can be aborted or continued', { skip: !gitInstalled }, async () => {
  const { temporary, mine, publish, run } = await linked();
  try {
    const { call, asked } = service(mine);
    await publish('a.txt', 'ONE\ntwo\nthree\n', 'Theirs');
    await fs.writeFile(path.join(mine, 'a.txt'), 'uno\ntwo\nthree\n');
    run(mine, 'commit', '-q', '-am', 'Mine');
    const stopped = await call('git:update', randomUUID(), { mode: 'merge' });
    assert.equal(stopped.result, 'conflicts');
    assert.equal(stopped.operation, 'merge');
    const status = await call('git:status');
    assert.equal(status.operation, 'merge');
    assert.deepEqual(status.files.filter(file => file.kind === 'conflict').map(file => file.path), ['a.txt']);
    await assert.rejects(call('git:update', randomUUID(), { mode: 'merge' }), /operation in progress/);
    assert.equal(await call('git:operation', 'abort'), true);
    assert.deepEqual(asked.at(-1), ['git-abort', 'merge']);
    assert.equal((await call('git:status')).operation, null);
    assert.equal(await fs.readFile(path.join(mine, 'a.txt'), 'utf8'), 'uno\ntwo\nthree\n');

    // Resolved and staged, Continue finishes the merge with Git's prepared message.
    await call('git:update', randomUUID(), { mode: 'merge' });
    await fs.writeFile(path.join(mine, 'a.txt'), 'uno ONE\ntwo\nthree\n');
    run(mine, 'add', 'a.txt');
    assert.equal(await call('git:operation', 'continue'), true);
    assert.equal((await call('git:status')).operation, null);
    assert.match(run(mine, 'log', '-1', '--format=%s'), /^Merge/);
    await assert.rejects(call('git:operation', 'abort'), /No merge or rebase/);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

test('updating without an upstream explains what to do', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    await assert.rejects(call('git:update', randomUUID(), { mode: 'merge' }), /main has no upstream branch/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('cancel stops a fetch that is waiting on the network', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  // A local server that accepts connections and never answers.
  const sockets = new Set();
  const server = http.createServer(() => {});
  server.on('connection', socket => sockets.add(socket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    git('remote', 'add', 'origin', 'http://127.0.0.1:' + server.address().port + '/repo.git');
    const { call, handlers, api } = service(root);
    const op = randomUUID();
    const started = Date.now();
    const fetching = call('git:fetch', op);
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(api.stats().operations, 1);
    assert.equal(await handlers['git:cancel'](op), true);
    await assert.rejects(fetching, /Cancelled/);
    assert.ok(Date.now() - started < 15000);
    assert.equal(api.stats().operations, 0);
    assert.equal(await handlers['git:cancel'](op), false);
    const entries = await call('git:console');
    assert.equal(entries.at(-1).ok, false);
    assert.equal(entries.at(-1).output, 'Cancelled.');
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

const { branchName, parseRefs } = registerGit;

test('branch names and ref listings are read safely', () => {
  assert.equal(branchName('fix/login'), true);
  for (const bad of ['', '-x', 'a b', 'a~1', 'a:b', 'a\nb', 'x'.repeat(256)]) assert.equal(branchName(bad), false, bad);
  const refs = parseRefs({
    root: 'C:\\repo',
    heads: ['main\x1forigin/main\x1fahead 2, behind 1\x1f1700000000\x1f*\x1fC:\\repo', 'fix/a\x1f\x1f\x1f1700000001\x1f \x1f', 'old\x1forigin/old\x1fgone\x1f1\x1f \x1f', 'wt\x1f\x1f\x1f1\x1f \x1fC:\\elsewhere'].join('\n'),
    remotes: 'origin/HEAD\x1frefs/remotes/origin/main\norigin/main\x1f\norigin/fix/b\x1f\norigin\x1f',
    tags: 'v2\nv1\n',
    reflog: 'checkout: moving from fix/a to main\ncommit: x\ncheckout: moving from main to fix/a\ncheckout: moving from deleted to main',
  });
  assert.deepEqual(refs.local[0], { name: 'main', upstream: 'origin/main', gone: false, ahead: 2, behind: 1, date: 1700000000000, current: true, worktree: null });
  assert.equal(refs.local[2].gone, true);
  assert.equal(refs.local[3].worktree, 'C:\\elsewhere');
  assert.deepEqual(refs.remote, [{ name: 'origin/main', remote: 'origin' }, { name: 'origin/fix/b', remote: 'origin' }]);
  assert.deepEqual(refs.tags, ['v2', 'v1']);
  assert.deepEqual(refs.recent, ['fix/a']);
});

test('branches: list, create, rename, checkout, smart checkout, compare and delete', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, asked } = service(root);
    const listed = await call('git:branches');
    assert.equal(listed.current, 'main');
    assert.deepEqual(listed.local.map(branch => branch.name), ['main']);
    await assert.rejects(call('git:branch-create', { name: 'bad name' }), /valid branch name/);
    await assert.rejects(call('git:branch-create', { name: 'main' }), /already exists/);
    assert.deepEqual(await call('git:branch-create', { name: 'fix/one', checkout: false }), { name: 'fix/one', checkout: false });
    assert.deepEqual(await call('git:branch-create', { name: 'feature', from: 'main' }), { name: 'feature', checkout: true });
    assert.equal(git('branch', '--show-current').trim(), 'feature');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo\nfeature\n');
    git('commit', '-q', '-am', 'Feature work');
    assert.deepEqual(await call('git:checkout', { kind: 'local', name: 'main' }), { result: 'switched', branch: 'main' });
    const recent = await call('git:branches');
    assert.equal(recent.recent[0], 'feature');

    // A local change that the other branch would overwrite: Smart Checkout stashes, switches and restores.
    await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo\nthree\nmine\n');
    const before = asked.length;
    const smart = await call('git:checkout', { kind: 'local', name: 'feature' });
    assert.equal(asked[before][0], 'git-smart-checkout');
    assert.equal(smart.result, 'switched');
    assert.equal(smart.smart, true);
    assert.equal(smart.stashConflicts, true);
    assert.match(git('stash', 'list'), /JovTerm smart checkout/);
    git('reset', '-q', '--hard');
    git('stash', 'drop', '-q');

    const compared = await call('git:compare', 'main');
    assert.equal(compared.incoming.length, 0);
    assert.deepEqual(compared.outgoing.map(commit => commit.subject), ['Feature work']);
    await assert.rejects(call('git:compare', '--all'), /branch, tag or commit/);

    assert.deepEqual(await call('git:branch-rename', 'fix/one', 'fix/two'), { name: 'fix/two' });
    assert.deepEqual(await call('git:checkout', { kind: 'revision', name: 'main~0' }), { result: 'switched', branch: null });
    assert.equal(git('branch', '--show-current').trim(), '');
    await call('git:checkout', { kind: 'local', name: 'main' });
    // Unmerged: asks twice; declining the second keeps it.
    const service2 = service(root, { answer: true });
    assert.equal(await service2.call('git:branch-delete', null, { kind: 'local', name: 'feature' }), true);
    assert.deepEqual(service2.asked.map(entry => entry[0]), ['git-delete-branch', 'git-delete-unmerged']);
    await assert.rejects(call('git:branch-delete', null, { kind: 'local', name: 'main' }), /Check out another branch/);
    assert.equal(await call('git:branch-delete', null, { kind: 'local', name: 'fix/two' }), true);
    assert.deepEqual((await call('git:branches')).local.map(branch => branch.name), ['main']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('branches: merge, rebase, checkout and rebase, update, push, remote checkout and delete, worktree', { skip: !gitInstalled }, async () => {
  const { temporary, mine, theirs, publish, run } = await linked();
  try {
    const worktree = path.join(temporary, 'worktree');
    const { call, asked } = service(mine, { folder: worktree });
    run(mine, 'switch', '-q', '-c', 'side');
    await fs.writeFile(path.join(mine, 'side.txt'), 'side\n');
    run(mine, 'add', '.');
    run(mine, 'commit', '-q', '-m', 'Side');
    run(mine, 'switch', '-q', 'main');
    await fs.writeFile(path.join(mine, 'main.txt'), 'main\n');
    run(mine, 'add', '.');
    run(mine, 'commit', '-q', '-m', 'Main');
    assert.deepEqual(await call('git:integrate', { action: 'merge', ref: 'side' }), { result: 'updated' });
    assert.match(run(mine, 'log', '-1', '--format=%s'), /Merge branch 'side'/);
    assert.deepEqual(await call('git:integrate', { action: 'merge', ref: 'side' }), { result: 'current' });
    run(mine, 'reset', '-q', '--hard', 'HEAD~1');
    // Checkout and Rebase onto Current: side is replayed on main and checked out.
    assert.deepEqual(await call('git:integrate', { action: 'rebase', ref: 'main', branch: 'side' }), { result: 'updated', branch: 'side' });
    assert.equal(run(mine, 'branch', '--show-current').trim(), 'side');
    assert.equal(run(mine, 'log', '-2', '--format=%s').trim(), 'Side\nMain');
    await assert.rejects(call('git:integrate', { action: 'merge', ref: '--help' }), /branch, tag or commit/);

    // Push a branch without an upstream, then update it from its upstream without checking it out.
    assert.equal(await call('git:branch-push', randomUUID(), 'main'), 'origin/main');
    assert.equal(await call('git:branch-push', randomUUID(), 'side'), 'origin/side');
    run(theirs, 'pull', '-q');
    await publish('theirs.txt', 'theirs\n', 'Theirs');
    run(mine, 'fetch', '-q');
    assert.deepEqual(await call('git:branch-update', randomUUID(), 'main'), { name: 'main' });
    assert.equal(run(mine, 'rev-parse', 'main').trim(), run(mine, 'rev-parse', 'origin/main').trim());
    await assert.rejects(call('git:branch-update', randomUUID(), 'side'), /Update Project/);

    // A remote branch checks out as a tracking branch; deleting it on the remote asks first.
    run(mine, 'push', '-q', 'origin', 'main:refs/heads/topic');
    run(mine, 'fetch', '-q');
    assert.deepEqual(await call('git:checkout', { kind: 'remote', name: 'origin/topic' }), { result: 'switched', branch: 'topic' });
    assert.equal(run(mine, 'rev-parse', '--abbrev-ref', 'topic@{u}').trim(), 'origin/topic');
    run(mine, 'switch', '-q', 'main');
    assert.equal(await call('git:branch-delete', randomUUID(), { kind: 'remote', name: 'origin/topic' }), true);
    assert.equal(asked.at(-1)[0], 'git-delete-remote-branch');
    assert.equal(run(mine, 'ls-remote', '--heads', 'origin', 'topic').trim(), '');

    // New worktree on a new branch, into the folder the picker returns.
    const added = await call('git:worktree-add', { branch: 'wt/one', create: true });
    assert.equal(added.branch, 'wt/one');
    assert.equal(run(added.path, 'branch', '--show-current').trim(), 'wt/one');
    const branches = await call('git:branches');
    assert.ok(branches.local.find(branch => branch.name === 'wt/one').worktree);
    await assert.rejects(call('git:worktree-add', { branch: 'wt/one', create: true }), /already exists/);
    run(mine, 'worktree', 'remove', '--force', added.path);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
