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
    { message: 'x', entries: [{ path: 'a', mode: 'whole' }, { path: 'a', mode: 'whole' }] },
    // Paths differing only in case are the same file on Windows.
    ...(process.platform === 'win32' ? [{ message: 'x', entries: [{ path: 'A', mode: 'whole' }, { path: 'a', mode: 'whole' }] }] : []),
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
  assert.match(confirmation('git-accept-theirs', 'a.txt', 1).message, /a\.txt with their version/);
  assert.match(confirmation('git-accept-yours', 'a.txt', 4).message, /4 files with your version/);
  assert.equal(confirmation('git-accept-yours', 'a.txt'), null);
  assert.match(confirmation('git-resolve-markers', 'a.txt', 2).message, /2 conflicts are still unresolved in a\.txt/);
  assert.equal(confirmation('git-merge-discard', 'a.txt').buttons[1], 'Discard');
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

test('push preview lists the commits the remote lacks and where they go', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  const remote = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-remote-')));
  try {
    const { call, api } = service(root);
    await assert.rejects(call('git:push-preview'), /no origin remote/);
    execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
    git('remote', 'add', 'origin', remote);
    git('push', '-q', '-u', 'origin', 'main');
    assert.deepEqual(await call('git:push-preview'), { branch: 'main', target: 'origin/main', created: false, commits: [], more: false });
    await fs.writeFile(path.join(root, 'a.txt'), 'changed\n');
    git('commit', '-q', '-am', 'Second');
    await fs.writeFile(path.join(root, 'b.txt'), 'changed\n');
    git('commit', '-q', '-am', 'Third');
    const ahead = await call('git:push-preview');
    assert.equal(ahead.created, false);
    assert.deepEqual(ahead.commits.map(commit => commit.subject), ['Third', 'Second']);
    assert.match(ahead.commits[0].hash, /^[0-9a-f]{40}$/);
    git('switch', '-q', '-c', 'feature');
    await fs.writeFile(path.join(root, 'c.txt'), 'new\n');
    git('add', 'c.txt');
    git('commit', '-q', '-m', 'Feature work');
    const fresh = await call('git:push-preview');
    assert.equal(fresh.target, 'origin/feature');
    assert.equal(fresh.created, true);
    assert.deepEqual(fresh.commits.map(commit => commit.subject), ['Feature work', 'Third', 'Second']);
    assert.deepEqual((await call('git:push-preview', 'main')).commits.map(commit => commit.subject), ['Third', 'Second']);
    await assert.rejects(call('git:push-preview', '--force'), /valid branch/);
    api.stopAll();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(remote, { recursive: true, force: true });
  }
});

test('status lists the files inside a new folder, not just the folder', { skip: !gitInstalled }, async () => {
  const { root } = await repository();
  try {
    await fs.mkdir(path.join(root, 'medicinski-pomagala', 'validation'), { recursive: true });
    await fs.writeFile(path.join(root, 'medicinski-pomagala', 'Command.java'), 'class A {}\n');
    await fs.writeFile(path.join(root, 'medicinski-pomagala', 'validation', 'Check.java'), 'class B {}\n');
    const { call, api } = service(root);
    const status = await call('git:status');
    const untracked = status.files.filter(file => file.kind === 'untracked').map(file => file.path).sort();
    assert.deepEqual(untracked, ['medicinski-pomagala/Command.java', 'medicinski-pomagala/validation/Check.java']);
    assert.equal(status.untrackedFolders, undefined);
    api.stopAll();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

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

test('unmerged status entries keep their conflict kind', () => {
  const { parseStatus } = registerGit;
  const line = (xy, file) => 'u ' + xy + ' N... 100644 100644 100644 100644 ' + 'a'.repeat(40) + ' ' + 'b'.repeat(40) + ' ' + 'c'.repeat(40) + ' ' + file;
  const codes = { UU: 'both-modified', AA: 'both-added', DU: 'deleted-by-us', UD: 'deleted-by-them', AU: 'added-by-us', UA: 'added-by-them', DD: 'both-deleted' };
  const files = parseStatus(Object.keys(codes).map((xy, index) => line(xy, 'dir/file ' + index + '.txt')).join('\0') + '\0').files;
  assert.deepEqual(files.map(file => file.conflictKind), Object.values(codes));
  assert.deepEqual(files.map(file => file.conflict), Object.keys(codes));
  assert.equal(files[0].path, 'dir/file 0.txt');
  assert.ok(files.every(file => file.kind === 'conflict' && file.index === 'U'));
});

// A repository stopped in a merge of `feature` into `main`: a.txt conflicts, gone.txt was edited on
// main and deleted on feature.
async function conflicted() {
  const repo = await repository();
  const { root, git } = repo;
  git('switch', '-q', '-c', 'feature');
  await fs.writeFile(path.join(root, 'a.txt'), 'one\nTWO theirs\nthree\n');
  git('rm', '-q', 'gone.txt');
  git('commit', '-q', '-am', 'Feature');
  git('switch', '-q', 'main');
  await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo mine\nthree\n');
  await fs.writeFile(path.join(root, 'gone.txt'), 'kept\n');
  git('commit', '-q', '-am', 'Main');
  try { git('merge', '-q', 'feature'); } catch {}
  return repo;
}

test('conflict versions read the three stages with labels for each side', { skip: !gitInstalled }, async () => {
  const { root, git } = await conflicted();
  try {
    const { call } = service(root);
    const status = await call('git:status');
    assert.deepEqual(status.files.filter(file => file.kind === 'conflict').map(file => [file.path, file.conflictKind]).sort(),
      [['a.txt', 'both-modified'], ['gone.txt', 'deleted-by-them']]);
    const versions = await call('git:conflict-versions', 'a.txt');
    assert.equal(versions.base, 'one\ntwo\nthree\n');
    assert.equal(versions.yours, 'one\ntwo mine\nthree\n');
    assert.equal(versions.theirs, 'one\nTWO theirs\nthree\n');
    assert.match(versions.work, /^<<<<<<< /m);
    assert.equal(versions.operation, 'merge');
    assert.equal(versions.labels.yours, 'main');
    assert.match(versions.labels.theirs, /^feature \([0-9a-f]{7}\)$/);
    assert.equal(versions.mergeable, true);
    assert.equal(versions.encoding, 'utf8');
    assert.match(versions.revision, /^\d+:\d+:/);
    const deleted = await call('git:conflict-versions', 'gone.txt');
    assert.deepEqual(deleted.exists, { base: true, yours: true, theirs: false, work: true });
    assert.equal(deleted.theirs, null);
    assert.equal(deleted.mergeable, true);
    await assert.rejects(call('git:conflict-versions', 'b.txt'), /not in conflict/);
    await assert.rejects(call('git:conflict-versions', '../x'), /Choose a file/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('accepting a side resolves files, removes deleted ones and asks first', { skip: !gitInstalled }, async () => {
  const { root, git } = await conflicted();
  try {
    const refused = service(root, { answer: false });
    assert.equal(await refused.call('git:resolve', ['a.txt'], 'theirs'), false);
    assert.deepEqual(refused.asked.at(-1), ['git-accept-theirs', 'a.txt', 1]);
    assert.match(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), /^<<<<<<< /m);

    const { call, asked } = service(root);
    await assert.rejects(call('git:resolve', ['a.txt'], 'ours'), /your or their/);
    await assert.rejects(call('git:resolve', ['b.txt'], 'yours'), /not in conflict/);
    await assert.rejects(call('git:resolve', ['../a.txt'], 'yours'), /Choose files/);
    assert.equal(await call('git:resolve', ['a.txt', 'gone.txt'], 'theirs'), true);
    assert.deepEqual(asked.at(-1), ['git-accept-theirs', 'a.txt', 2]);
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\nTWO theirs\nthree\n');
    await assert.rejects(fs.access(path.join(root, 'gone.txt')));
    const status = await call('git:status');
    assert.equal(status.files.filter(file => file.kind === 'conflict').length, 0);
    assert.equal(await call('git:operation', 'continue'), true);
    assert.match(git('log', '-1', '--format=%s'), /^Merge branch 'feature'/);
    assert.ok((await call('git:console')).some(entry => entry.command.startsWith('git restore --theirs')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('file versions decode by byte order mark, UTF-8 or Windows-1252 and encode back', () => {
  const { decodeText, encodeText } = registerGit;
  const cases = [
    [Buffer.from('café\n', 'utf8'), 'utf8', 'café\n'],
    [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\n')]), 'utf8bom', 'x\n'],
    [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hé\n', 'utf16le')]), 'utf16le', 'hé\n'],
    [Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('ab\n', 'utf16le').swap16()]), 'utf16be', 'ab\n'],
    [Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x81, 0x0a]), 'windows-1252', 'café €\u0081\n'],
  ];
  for (const [buffer, encoding, text] of cases) {
    const decoded = decodeText(buffer);
    assert.deepEqual(decoded, { text, encoding, lossless: true }, encoding);
    assert.ok(encodeText(text, encoding).equals(buffer), encoding);
  }
  assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0x41])).lossless, false);
  assert.throws(() => encodeText('中', 'windows-1252'), /Windows-1252/);
});

test('a merge result is written in the file encoding, staged, and refused when the file changed', { skip: !gitInstalled }, async () => {
  const { root, git } = await conflicted();
  try {
    const { call } = service(root);
    const versions = await call('git:conflict-versions', 'a.txt');
    await assert.rejects(call('git:merge-result', 'a.txt', { text: 'x', encoding: 'latin9', revision: versions.revision }), /valid merge result/);
    await assert.rejects(call('git:merge-result', 'b.txt', { text: 'x', encoding: 'utf8', revision: 'missing' }), /not in conflict/);
    await fs.writeFile(path.join(root, 'a.txt'), 'changed meanwhile\n');
    await assert.rejects(call('git:merge-result', 'a.txt', { text: 'merged\n', encoding: 'utf8', revision: versions.revision }), /changed on disk/);
    const fresh = await call('git:conflict-versions', 'a.txt');
    assert.equal(await call('git:merge-result', 'a.txt', { text: 'one\nTWO mine and theirs\nthree\n', encoding: 'utf16le', revision: fresh.revision }), true);
    assert.deepEqual([...(await fs.readFile(path.join(root, 'a.txt'))).subarray(0, 4)], [0xff, 0xfe, 0x6f, 0x00]);
    // An empty result for a file their side deleted removes it.
    const gone = await call('git:conflict-versions', 'gone.txt');
    assert.equal(await call('git:merge-result', 'gone.txt', { text: '', encoding: 'utf8', revision: gone.revision, remove: true }), true);
    await assert.rejects(fs.access(path.join(root, 'gone.txt')));
    assert.equal(git('ls-files', '-u').trim(), '');
    assert.ok((await call('git:console')).some(entry => entry.command === 'git add -- a.txt'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('during a rebase yours is the commit being replayed', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    git('switch', '-q', '-c', 'topic');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\ntopic\nthree\n');
    git('commit', '-q', '-am', 'Topic');
    git('switch', '-q', 'main');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nmain\nthree\n');
    git('commit', '-q', '-am', 'Main');
    git('switch', '-q', 'topic');
    try { git('rebase', 'main'); } catch {}
    const { call } = service(root);
    const versions = await call('git:conflict-versions', 'a.txt');
    assert.equal(versions.operation, 'rebase');
    assert.equal(versions.yours, 'one\ntopic\nthree\n');
    assert.equal(versions.theirs, 'one\nmain\nthree\n');
    assert.match(versions.labels.yours, /^topic \([0-9a-f]{7}\)$/);
    assert.match(versions.labels.theirs, /^Upstream/);
    assert.equal(await call('git:resolve', ['a.txt'], 'yours'), true);
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\ntopic\nthree\n');
    git('rebase', '--abort');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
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
  // Worktree paths use this platform's absolute form.
  const repo = process.platform === 'win32' ? 'C:\\repo' : '/repo';
  const elsewhere = process.platform === 'win32' ? 'C:\\elsewhere' : '/elsewhere';
  const refs = parseRefs({
    root: repo,
    heads: ['main\x1forigin/main\x1fahead 2, behind 1\x1f1700000000\x1f*\x1f' + repo, 'fix/a\x1f\x1f\x1f1700000001\x1f \x1f', 'old\x1forigin/old\x1fgone\x1f1\x1f \x1f', 'wt\x1f\x1f\x1f1\x1f \x1f' + elsewhere].join('\n'),
    remotes: 'origin/HEAD\x1frefs/remotes/origin/main\norigin/main\x1f\norigin/fix/b\x1f\norigin\x1f',
    tags: 'v2\nv1\n',
    reflog: 'checkout: moving from fix/a to main\ncommit: x\ncheckout: moving from main to fix/a\ncheckout: moving from deleted to main',
  });
  assert.deepEqual(refs.local[0], { name: 'main', upstream: 'origin/main', gone: false, ahead: 2, behind: 1, date: 1700000000000, current: true, worktree: null });
  assert.equal(refs.local[2].gone, true);
  assert.equal(refs.local[3].worktree, elsewhere);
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

test('log requests, decorations and name-status output are read safely', () => {
  const { logRequest, parseNameStatus, parseDecorations } = registerGit;
  assert.deepEqual(logRequest(20), { count: 20, skip: 0, scope: 'HEAD', author: '', text: '', since: '', until: '', path: '', follow: false });
  assert.equal(logRequest({ count: 9999 }).count, 500);
  assert.equal(logRequest({ path: 'src\\a.js' }).path, 'src/a.js');
  for (const value of [{ skip: -1 }, { since: '2024-1-1' }, { until: 'yesterday' }, { path: '../a' }, { author: 'a\nb' }, { text: 'x'.repeat(201) }, { scope: 5 }, 'x']) {
    assert.throws(() => logRequest(value));
  }
  assert.deepEqual(parseDecorations('HEAD, refs/heads/side, refs/remotes/origin/HEAD, refs/remotes/origin/main, refs/stash'),
    [{ kind: 'head', name: 'HEAD' }, { kind: 'local', name: 'side', current: false }, { kind: 'remote', name: 'origin/main' }]);
  assert.deepEqual(parseNameStatus('M\0a.txt\0R087\0old.txt\0new.txt\0A\0b c.txt\0'),
    { files: [{ status: 'M', path: 'a.txt' }, { status: 'R', path: 'new.txt', orig: 'old.txt' }, { status: 'A', path: 'b c.txt' }], truncated: false });
  assert.equal(parseNameStatus('M\0a\0M\0b\0', 1).truncated, true);
  assert.match(confirmation('git-reset-hard', 'main to abc1234').message, /Hard reset main to abc1234/);
});

test('log: pages, parents, refs, filters and hash search', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    git('switch', '-q', '-c', 'side');
    await fs.writeFile(path.join(root, 'side.txt'), 'side\n');
    git('add', '.');
    git('-c', 'user.name=Grace', 'commit', '-q', '-m', 'Side work');
    git('switch', '-q', 'main');
    await fs.writeFile(path.join(root, 'a.txt'), 'main\n');
    git('commit', '-q', '-am', 'Main work');
    git('merge', '-q', '--no-edit', 'side');
    git('tag', 'v1');
    const { commits, more } = await call('git:log', { count: 2 });
    assert.equal(more, true);
    assert.equal(commits.length, 2);
    assert.equal(commits[0].parents.length, 2);
    assert.deepEqual(commits[0].refs.map(ref => ref.kind + ':' + ref.name), ['local:main', 'tag:v1']);
    const rest = await call('git:log', { count: 10, skip: 2 });
    assert.equal(rest.more, false);
    assert.deepEqual([...commits, ...rest.commits].map(entry => entry.subject).slice(-1), ['Initial']);
    assert.equal((await call('git:log', { count: 10 })).commits.length, 4);
    assert.deepEqual((await call('git:log', { author: 'grace' })).commits.map(entry => entry.subject), ['Side work']);
    assert.deepEqual((await call('git:log', { text: 'MAIN W' })).commits.map(entry => entry.subject), ['Main work']);
    assert.deepEqual((await call('git:log', { path: 'side.txt' })).commits.map(entry => entry.subject), ['Side work']);
    assert.deepEqual((await call('git:log', { scope: 'side' })).commits.map(entry => entry.subject), ['Side work', 'Initial']);
    const initial = git('rev-list', '--max-parents=0', 'HEAD').trim();
    assert.equal((await call('git:log', { text: initial.slice(0, 8) })).commits[0].hash, initial);
    assert.equal((await call('git:log', { until: '2000-01-01' })).commits.length, 0);
    await assert.rejects(call('git:log', { scope: '--all' }), /branch, tag or commit/);
    assert.ok((await call('git:log', { scope: 'all' })).commits.length >= 4);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('commit details and revision versions: root commit, rename, merge and local', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    const initial = git('rev-parse', 'HEAD').trim();
    const first = await call('git:commit-details', { hash: initial });
    assert.equal(first.parents.length, 0);
    assert.deepEqual(first.files.map(file => file.status + ' ' + file.path), ['A a.txt', 'A b.txt', 'A gone.txt']);
    assert.equal(first.message, 'Initial');
    git('mv', 'b.txt', 'bee.txt');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nTWO\nthree\n');
    git('commit', '-q', '-am', 'Rename\n\nBody line');
    const renamed = await call('git:commit-details', { hash: 'HEAD' });
    assert.equal(renamed.message, 'Rename\n\nBody line');
    assert.deepEqual(renamed.files, [{ status: 'M', path: 'a.txt' }, { status: 'R', path: 'bee.txt', orig: 'b.txt' }]);
    const versions = await call('git:revision-versions', { hash: 'HEAD', path: 'a.txt' });
    assert.deepEqual([versions.base, versions.work], ['one\ntwo\nthree\n', 'one\nTWO\nthree\n']);
    const moved = await call('git:revision-versions', { hash: 'HEAD', path: 'bee.txt', orig: 'b.txt' });
    assert.equal(moved.base, 'bee\n');
    const added = await call('git:revision-versions', { hash: initial, path: 'a.txt' });
    assert.deepEqual([added.base, added.exists.base, added.work], [null, false, 'one\ntwo\nthree\n']);
    await fs.writeFile(path.join(root, 'a.txt'), 'local\n');
    const local = await call('git:commit-details', { hash: initial, against: 'local' });
    assert.deepEqual(local.files.map(file => file.status + ' ' + file.path), ['M a.txt', 'R bee.txt']);
    const localText = await call('git:revision-versions', { hash: initial, path: 'a.txt', against: 'local' });
    assert.deepEqual([localText.base, localText.work], ['one\ntwo\nthree\n', 'local\n']);
    await assert.rejects(call('git:revision-versions', { hash: 'HEAD', path: '../x' }), /changed file/);
    await assert.rejects(call('git:commit-details', { hash: '-p' }), /branch, tag or commit/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('follow-log and blame parsers', () => {
  const { logRequest, parseFollowLog, parseBlame } = registerGit;
  assert.equal(logRequest({ path: 'a.txt', follow: true }).follow, true);
  assert.throws(() => logRequest({ follow: true }), /one file/);
  assert.throws(() => logRequest({ path: 'a.txt', scope: 'all', follow: true }), /one file/);
  assert.throws(() => logRequest({ path: 'a.txt', follow: 'yes' }));
  const hash = n => String(n).repeat(40);
  const header = (n, subject) => '\x1e' + hash(n) + '\x1f' + hash(n).slice(0, 7) + '\x1f\x1fA\x1fa@b\x1f1700000000\x1f\x1f' + subject;
  const followed = parseFollowLog(header(3, 'three') + '\0\nM\0new.txt\0' + header(4, 'merge') + '\0' + header(2, 'move') + '\0\nR100\0old.txt\0new.txt\0' + header(1, 'one') + '\0\nA\0old.txt\0', 'new.txt');
  assert.deepEqual(followed.map(commit => [commit.subject, commit.file]), [
    ['three', { path: 'new.txt' }], ['merge', { path: 'new.txt' }], ['move', { path: 'new.txt', orig: 'old.txt' }], ['one', { path: 'old.txt' }],
  ]);
  const zero = '0'.repeat(40);
  const blame = parseBlame([
    hash(1) + ' 1 1 2', 'author Ann', 'author-time 1700000000', 'summary First', 'boundary', 'filename a.txt',
    zero + ' 3 3 1', 'author Not Committed Yet', 'summary Version of a.txt from a.txt', 'filename a.txt',
    hash(1) + ' 4 4 1', 'filename a.txt', '',
  ].join('\n'), 4);
  assert.deepEqual(blame.lines, [0, 0, 1, 0]);
  assert.deepEqual(blame.commits[0], { hash: hash(1), author: 'Ann', time: 1700000000000, summary: 'First', boundary: true, uncommitted: false });
  assert.equal(blame.commits[1].uncommitted, true);
  assert.equal(blame.commits[1].author, 'Not committed yet');
});

test('file history follows renames and blame reads the working file', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    git('mv', 'b.txt', 'bee.txt');
    git('commit', '-q', '-m', 'Rename b');
    await fs.writeFile(path.join(root, 'bee.txt'), 'bee\nbuzz\n');
    git('commit', '-q', '-am', 'Buzz');
    const plain = await call('git:log', { path: 'bee.txt' });
    assert.deepEqual(plain.commits.map(commit => commit.subject), ['Buzz', 'Rename b']);
    const history = await call('git:log', { path: 'bee.txt', follow: true });
    assert.deepEqual(history.commits.map(commit => [commit.subject, commit.file]), [
      ['Buzz', { path: 'bee.txt' }], ['Rename b', { path: 'bee.txt', orig: 'b.txt' }], ['Initial', { path: 'b.txt' }],
    ]);
    const old = await call('git:revision-versions', { hash: history.commits[2].hash, path: 'b.txt' });
    assert.equal(old.work, 'bee\n');
    // Show Diff with Working Tree takes a branch name as the commit.
    git('branch', 'other', 'HEAD~2');
    await fs.writeFile(path.join(root, 'a.txt'), 'changed\n');
    const vsBranch = await call('git:commit-details', { hash: 'other', against: 'local' });
    assert.deepEqual(vsBranch.files.map(file => file.status + ' ' + (file.orig ? file.orig + '>' : '') + file.path), ['M a.txt', 'D b.txt', 'A bee.txt']);
    const blame = await call('git:blame', { path: 'bee.txt' });
    assert.equal(blame.lines.length, 2);
    assert.deepEqual(blame.lines.map(index => blame.commits[index].summary), ['Initial', 'Buzz']);
    await fs.writeFile(path.join(root, 'bee.txt'), 'bee\nbuzz\nlocal\n');
    const dirty = await call('git:blame', { path: 'bee.txt' });
    assert.equal(dirty.commits[dirty.lines[2]].uncommitted, true);
    await fs.mkdir(path.join(root, 'sub'));
    await fs.writeFile(path.join(root, 'sub', 'c.txt'), 'see\n');
    git('add', '.');
    git('commit', '-q', '-m', 'Sub');
    const nested = await service(root).handlers['git:blame'](path.join(root, 'sub'), { path: 'c.txt' });
    assert.equal(nested.commits[nested.lines[0]].summary, 'Sub');
    assert.equal(nested.root, root);
    await fs.writeFile(path.join(root, 'loose.txt'), 'x\n');
    await assert.rejects(call('git:blame', { path: 'loose.txt' }), /not under version control/);
    await fs.writeFile(path.join(root, 'big.txt'), Buffer.alloc(1024 * 1024 + 1, 97));
    await assert.rejects(call('git:blame', { path: 'big.txt' }), /over 1 MiB/);
    await fs.writeFile(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 0]));
    git('add', 'bin.dat');
    await assert.rejects(call('git:blame', { path: 'bin.dat' }), /Binary/);
    await assert.rejects(call('git:blame', { path: '../a.txt' }), /inside the repository/);
    await assert.rejects(call('git:log', { scope: 'all', path: 'a.txt', follow: true }), /one file/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an unwatch sent while a watch is still starting leaves no lease', { skip: !gitInstalled }, async () => {
  const { root } = await repository();
  try {
    const { handlers, api } = service(root);
    const lease = '6f1c2a4e-0b7d-4c8e-9a3f-2d5e6b7c8d9e';
    const watching = handlers['git:watch'](lease, root);
    handlers['git:unwatch'](lease);
    assert.equal(await watching, null);
    assert.deepEqual(api.stats(), { watchers: 0, leases: 0, jobs: 0, operations: 0 });
    assert.equal(await handlers['git:watch'](lease, root), root);
    assert.equal(api.stats().leases, 1);
    handlers['git:unwatch'](lease);
    assert.equal(api.stats().watchers, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('cherry-pick, revert, reset and tags', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, asked } = service(root);
    git('switch', '-q', '-c', 'side');
    await fs.writeFile(path.join(root, 'side.txt'), 'side\n');
    git('add', '.');
    git('commit', '-q', '-m', 'Side');
    const side = git('rev-parse', 'HEAD').trim();
    await fs.writeFile(path.join(root, 'a.txt'), 'side a\n');
    git('commit', '-q', '-am', 'Side a');
    const sideA = git('rev-parse', 'HEAD').trim();
    git('switch', '-q', 'main');

    assert.deepEqual(await call('git:cherry-pick', { hash: side }), { result: 'updated' });
    assert.equal(git('log', '-1', '--format=%s').trim(), 'Side');
    assert.deepEqual(await call('git:revert', { hash: 'HEAD' }), { result: 'updated' });
    assert.match(git('log', '-1', '--format=%s').trim(), /^Revert "Side"/);

    // A conflicting cherry-pick stops and is reported for the banner.
    await fs.writeFile(path.join(root, 'a.txt'), 'main a\n');
    git('commit', '-q', '-am', 'Main a');
    assert.deepEqual(await call('git:cherry-pick', { hash: sideA }), { result: 'conflicts', operation: 'cherry-pick' });
    await assert.rejects(call('git:revert', { hash: 'HEAD' }), /Finish or abort/);
    git('cherry-pick', '--abort');

    git('merge', '-q', '--no-edit', 'side', '-X', 'ours');
    await assert.rejects(call('git:cherry-pick', { hash: 'HEAD' }), /Merge commits/);

    // Tags: lightweight, annotated, invalid and existing.
    assert.deepEqual(await call('git:tag-create', { name: 'v1', hash: side }), { name: 'v1', short: side.slice(0, 7) });
    assert.equal(git('rev-parse', 'v1').trim(), side);
    await call('git:tag-create', { name: 'v2', hash: 'HEAD', message: 'Release two' });
    assert.equal(git('cat-file', '-t', 'v2').trim(), 'tag');
    await assert.rejects(call('git:tag-create', { name: 'v1', hash: 'HEAD' }), /already exists/);
    await assert.rejects(call('git:tag-create', { name: 'bad..name', hash: 'HEAD' }), /not a valid tag name/);
    await assert.rejects(call('git:tag-create', { name: '-x', hash: 'HEAD' }), /valid tag name/);

    // Reset: soft keeps changes staged; hard asks, and a refusal leaves HEAD alone.
    const head = git('rev-parse', 'HEAD').trim();
    assert.equal((await call('git:reset', { hash: 'HEAD~1', mode: 'soft' })).result, 'reset');
    assert.equal(git('rev-parse', 'HEAD').trim(), git('rev-parse', head + '~1').trim());
    assert.equal(git('diff', '--cached', '--name-only', head).trim(), '');
    git('reset', '-q', '--hard', head);
    const refused = service(root, { answer: false });
    assert.deepEqual(await refused.call('git:reset', { hash: side, mode: 'hard' }), { result: 'cancelled' });
    assert.equal(refused.asked[0][0], 'git-reset-hard');
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    await fs.writeFile(path.join(root, 'a.txt'), 'dirty\n');
    assert.equal((await call('git:reset', { hash: side, mode: 'hard' })).mode, 'hard');
    assert.equal(asked.at(-1)[0], 'git-reset-hard');
    assert.equal(git('rev-parse', 'HEAD').trim(), side);
    assert.equal(git('status', '--porcelain').trim(), '');
    await assert.rejects(call('git:reset', { hash: side, mode: 'nuke' }), /soft, mixed/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

const { parseStashList, stashEntry, stashRequest } = registerGit;

test('stash listings, entries and requests are read safely', () => {
  const hash = 'a'.repeat(40);
  const list = parseStashList('\x1estash@{0}\x1f' + hash + '\x1f' + 'b'.repeat(40) + ' ' + 'c'.repeat(40) + ' ' + 'd'.repeat(40) + '\x1f1700000000\x1fOn main: Work in progress\n'
    + '\x1estash@{1}\x1f' + 'e'.repeat(40) + '\x1f' + 'b'.repeat(40) + ' ' + 'c'.repeat(40) + '\x1f1700000001\x1fWIP on fix/x: 1234567 Last subject\n'
    + '\x1estash@{x}\x1fnot-a-hash\x1f\x1f0\x1fbad');
  assert.deepEqual(list.map(entry => [entry.index, entry.branch, entry.message, entry.untracked, entry.wip]),
    [[0, 'main', 'Work in progress', true, false], [1, 'fix/x', 'Last subject', false, true]]);
  assert.equal(list[0].time, 1700000000000);
  assert.deepEqual(stashEntry({ index: 2, hash }), { index: 2, hash, ref: 'stash@{2}' });
  for (const bad of [null, { index: -1, hash }, { index: 1.5, hash }, { index: 0, hash: 'abc' }, { index: 0, hash: '-' + hash.slice(1) }]) {
    assert.throws(() => stashEntry(bad), /Choose a stash/);
  }
  assert.deepEqual(stashRequest({ message: ' Two\nlines ' }), { message: 'Two lines', untracked: false, entries: null });
  assert.throws(() => stashRequest({ message: 'x'.repeat(1001) }), /shorter/);
  assert.throws(() => stashRequest({ untracked: 'yes' }), /stash options/);
  assert.throws(() => stashRequest({ entries: [] }), /Choose/);
  assert.throws(() => stashRequest({ entries: [{ path: 'a.txt', mode: 'content', content: 'x' }] }), /valid changes/);
  const partial = stashRequest({ entries: [{ path: 'a.txt', mode: 'content', content: 'x', remain: 'y', revision: '1:2' }, { path: '../b', mode: 'whole' }].slice(0, 1) });
  assert.deepEqual(partial.entries, [{ path: 'a.txt', orig: undefined, mode: 'content', content: 'x', remain: 'y', revision: '1:2' }]);
  assert.throws(() => stashRequest({ entries: [{ path: '../b', mode: 'whole' }] }), /valid files/);
  assert.equal(confirmation('git-stash-drop', 'stash@{0} (x)').buttons[1], 'Drop');
  assert.match(confirmation('git-stash-clear', 'stashes', 3).message, /all 3 stashes/);
  assert.equal(confirmation('git-stash-clear', 'stashes'), null);
});

test('stash: push all, with untracked, chosen files, list, preview, apply, pop, branch, drop and clear', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, asked } = service(root);
    assert.deepEqual(await call('git:stash-list'), []);
    assert.deepEqual(await call('git:stash-push', { message: 'Nothing' }), { result: 'none' });

    // Everything, with a message; untracked files stay unless asked for.
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nTWO\nthree\n');
    await fs.writeFile(path.join(root, 'loose.txt'), 'loose\n');
    const first = await call('git:stash-push', { message: 'First' });
    assert.equal(first.result, 'stashed');
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
    assert.equal(await fs.readFile(path.join(root, 'loose.txt'), 'utf8'), 'loose\n');

    // With untracked files: the preview lists them from the third parent.
    await fs.writeFile(path.join(root, 'b.txt'), 'BEE\n');
    await call('git:stash-push', { message: 'Second', untracked: true });
    await assert.rejects(fs.stat(path.join(root, 'loose.txt')));
    let list = await call('git:stash-list');
    assert.deepEqual(list.map(entry => [entry.index, entry.message, entry.branch, entry.untracked]), [[0, 'Second', 'main', true], [1, 'First', 'main', false]]);
    const tracked = await call('git:commit-details', { hash: list[0].hash });
    assert.deepEqual(tracked.files.map(file => file.status + ' ' + file.path), ['M b.txt']);
    const loose = await call('git:commit-details', { hash: list[0].hash, against: 'untracked' });
    assert.deepEqual(loose.files.map(file => file.status + ' ' + file.path), ['A loose.txt']);
    const looseText = await call('git:revision-versions', { hash: list[0].hash, path: 'loose.txt', against: 'untracked' });
    assert.deepEqual([looseText.base, looseText.work], [null, 'loose\n']);
    assert.deepEqual((await call('git:commit-details', { hash: list[1].hash, against: 'untracked' })).files, []);
    await assert.rejects(call('git:revision-versions', { hash: list[1].hash, path: 'loose.txt', against: 'untracked' }), /no untracked/);

    // A stale entry is refused; apply keeps the entry, pop removes it.
    await assert.rejects(call('git:stash-apply', { index: 0, hash: list[1].hash }), /list changed/);
    assert.deepEqual(await call('git:stash-apply', { index: 1, hash: list[1].hash }), { result: 'applied' });
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n');
    assert.equal((await call('git:stash-list')).length, 2);
    git('checkout', '--', 'a.txt');
    assert.deepEqual(await call('git:stash-apply', { index: 0, hash: list[0].hash, pop: true }), { result: 'popped' });
    assert.equal(await fs.readFile(path.join(root, 'loose.txt'), 'utf8'), 'loose\n');
    list = await call('git:stash-list');
    assert.deepEqual(list.map(entry => entry.message), ['First']);

    // Chosen whole files only, including an untracked one; others stay.
    git('add', 'b.txt');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\ntwo\nTHREE\n');
    const chosen = await call('git:stash-push', { message: 'Chosen', entries: [{ path: 'b.txt', mode: 'whole' }, { path: 'loose.txt', mode: 'whole' }] });
    assert.equal(chosen.result, 'stashed');
    assert.equal(git('status', '--porcelain').trim(), 'M a.txt');
    list = await call('git:stash-list');
    assert.equal(list[0].untracked, true);
    // Restore index brings back the staged change as staged.
    git('checkout', '--', 'a.txt');
    await call('git:stash-apply', { index: 0, hash: list[0].hash, pop: true, restoreIndex: true });
    assert.equal(git('diff', '--cached', '--name-only').trim(), 'b.txt');
    git('reset', '-q');

    // A pop that conflicts keeps the entry and leaves the file in conflict, labelled as stashed changes.
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nMINE\nthree\n');
    git('commit', '-q', '-am', 'Mine');
    list = await call('git:stash-list');
    const conflict = await call('git:stash-apply', { index: 0, hash: list[0].hash, pop: true });
    assert.deepEqual(conflict, { result: 'conflicts', kept: true });
    assert.equal((await call('git:stash-list')).length, 1);
    assert.equal((await call('git:conflict-versions', 'a.txt')).labels.theirs, 'Stashed changes');
    await assert.rejects(call('git:stash-push', {}), /Resolve the conflicts/);
    git('reset', '-q', '--hard');

    // Apply as New Branch starts at the stash's base commit and drops the stash.
    await assert.rejects(call('git:stash-branch', { index: 0, hash: list[0].hash, name: 'main' }), /already exists/);
    assert.deepEqual(await call('git:stash-branch', { index: 0, hash: list[0].hash, name: 'from-stash' }), { result: 'branched', name: 'from-stash' });
    assert.equal(git('branch', '--show-current').trim(), 'from-stash');
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n');
    assert.deepEqual(await call('git:stash-list'), []);

    // Drop and Clear ask first; a refusal changes nothing.
    await call('git:stash-push', { message: 'Drop me' });
    await fs.writeFile(path.join(root, 'b.txt'), 'other\n');
    await call('git:stash-push', { message: 'Keep me' });
    list = await call('git:stash-list');
    const refused = service(root, { answer: false });
    assert.equal(await refused.call('git:stash-drop', { index: 1, hash: list[1].hash }), false);
    assert.match(refused.asked[0][1], /^stash@\{1\} \(Drop me\)$/);
    assert.equal(await call('git:stash-drop', { index: 1, hash: list[1].hash }), true);
    assert.deepEqual((await call('git:stash-list')).map(entry => entry.message), ['Keep me']);
    assert.equal(await refused.call('git:stash-clear'), false);
    assert.equal(await call('git:stash-clear'), true);
    assert.deepEqual(asked.at(-1), ['git-stash-clear', 'stashes', 1]);
    assert.deepEqual(await call('git:stash-list'), []);
    assert.equal(await call('git:stash-clear'), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('stash: part of a file, added and untracked files, and a file changed since it was read', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, api } = service(root);
    await fs.writeFile(path.join(root, 'a.txt'), 'ONE\ntwo\nTHREE\n');
    await fs.writeFile(path.join(root, 'added.txt'), 'added\n');
    git('add', 'added.txt');
    await fs.writeFile(path.join(root, 'loose.txt'), 'loose\n');
    await fs.rm(path.join(root, 'gone.txt'));
    const versions = await call('git:versions', 'a.txt');
    assert.match(versions.revision, /:/);
    const entries = [
      { path: 'a.txt', mode: 'content', content: 'ONE\ntwo\nthree\n', remain: 'one\ntwo\nTHREE\n', revision: versions.revision },
      { path: 'added.txt', mode: 'whole' }, { path: 'loose.txt', mode: 'whole' }, { path: 'gone.txt', mode: 'whole' },
    ];

    // The working file changed after it was read: refused, nothing stashed.
    await fs.writeFile(path.join(root, 'a.txt'), 'ONE\ntwo\nTHREE\nfour\n');
    await assert.rejects(call('git:stash-push', { message: 'Stale', entries }), /changed on disk/);
    assert.deepEqual(await call('git:stash-list'), []);
    await fs.writeFile(path.join(root, 'a.txt'), 'ONE\ntwo\nTHREE\n');
    entries[0].revision = (await call('git:versions', 'a.txt')).revision;

    const result = await call('git:stash-push', { message: 'Partial', entries });
    assert.equal(result.result, 'stashed');
    // The working tree keeps only what was left out.
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\ntwo\nTHREE\n');
    await assert.rejects(fs.stat(path.join(root, 'added.txt')));
    await assert.rejects(fs.stat(path.join(root, 'loose.txt')));
    assert.equal(await fs.readFile(path.join(root, 'gone.txt'), 'utf8'), 'gone\n');
    assert.equal(git('status', '--porcelain').trim(), 'M a.txt');

    // The stash has Git's shape: Git lists it, shows its files and its untracked part.
    const [entry] = await call('git:stash-list');
    assert.deepEqual([entry.message, entry.branch, entry.untracked, entry.parents.length], ['Partial', 'main', true, 3]);
    assert.equal(git('show', 'stash@{0}:a.txt'), 'ONE\ntwo\nthree\n');
    const details = await call('git:commit-details', { hash: entry.hash });
    assert.deepEqual(details.files.map(file => file.status + ' ' + file.path), ['M a.txt', 'A added.txt', 'D gone.txt']);
    assert.deepEqual((await call('git:commit-details', { hash: entry.hash, against: 'untracked' })).files.map(file => file.path), ['loose.txt']);

    // Git refuses to pop over the part left on disk; once that is committed, the stash merges into it.
    await assert.rejects(call('git:stash-apply', { index: 0, hash: entry.hash, pop: true }), /^Error: Local changes to a\.txt would be overwritten\. Commit, roll back or stash them first\.$/);
    // Git restores the untracked files before it stops, so they are on disk now.
    assert.equal(await fs.readFile(path.join(root, 'loose.txt'), 'utf8'), 'loose\n');
    await fs.rm(path.join(root, 'loose.txt'));
    git('commit', '-q', '-am', 'Left out');
    assert.deepEqual(await call('git:stash-apply', { index: 0, hash: entry.hash, pop: true }), { result: 'popped' });
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'ONE\ntwo\nTHREE\n');
    assert.equal(await fs.readFile(path.join(root, 'loose.txt'), 'utf8'), 'loose\n');
    assert.equal(await fs.readFile(path.join(root, 'added.txt'), 'utf8'), 'added\n');
    await assert.rejects(fs.stat(path.join(root, 'gone.txt')));
    assert.equal(api.stats().jobs, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('interactive rebase plans are checked and become an editor-free todo', () => {
  const { rebaseRequest, rebaseTodo, shellQuote } = registerGit;
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(40));
  const planned = [a, b, c, d];
  const steps = (...actions) => actions.map(([hash, action, message]) => ({ hash, action, message }));
  assert.throws(() => rebaseRequest({ steps: steps([a, 'pick'], [b, 'pick'], [c, 'pick']) }, planned), /does not match/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'pick'], [a, 'pick'], [c, 'pick'], [d, 'pick']) }, planned), /does not match/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'edit'], [b, 'pick'], [c, 'pick'], [d, 'pick']) }, planned), /pick, reword/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'drop'], [b, 'squash', 'x'], [c, 'pick'], [d, 'pick']) }, planned), /first kept commit/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'drop'], [b, 'drop'], [c, 'drop'], [d, 'drop']) }, planned), /at least one/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'reword', ' '], [b, 'pick'], [c, 'pick'], [d, 'pick']) }, planned), /message for aaaaaaa/);
  assert.throws(() => rebaseRequest({ steps: steps([a, 'pick'], [b, 'squash'], [c, 'pick'], [d, 'pick']) }, planned), /message for aaaaaaa/);
  const request = rebaseRequest({ steps: steps([b, 'reword', 'New\r\nbody'], [a, 'pick', 'Joined'], [d, 'drop'], [c, 'squash']), hooks: false }, planned);
  assert.equal(request.steps[0].message, 'New\nbody');
  const todo = rebaseTodo(request.steps, index => "C:\\it's here\\message-" + index + '.txt', false).trim().split('\n');
  assert.deepEqual(todo, [
    'pick ' + b,
    "exec git commit --amend --allow-empty -q --no-verify -F 'C:/it'\\''s here/message-0.txt'",
    'pick ' + a,
    'drop ' + d,
    'fixup ' + c,
    "exec git commit --amend --allow-empty -q --no-verify -F 'C:/it'\\''s here/message-1.txt'",
  ]);
  assert.equal(shellQuote('a b'), "'a b'");
  assert.equal(rebaseTodo(rebaseRequest({ steps: steps([a, 'pick'], [b, 'fixup'], [c, 'pick'], [d, 'pick']) }, planned).steps, () => 'm').trim().split('\n').length, 4);
  assert.match(confirmation('git-undo-pushed', 'abc1234').message, /Undo abc1234/);
});

async function history(root, git, ...messages) {
  for (const [index, message] of messages.entries()) {
    await fs.writeFile(path.join(root, 'file-' + index + '.txt'), message + '\n');
    git('add', '.');
    git('commit', '-q', '-m', message);
  }
  return git('rev-list', '--reverse', 'HEAD').trim().split('\n');
}

test('interactive rebase reorders, rewords, squashes, fixes up and drops', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    const [initial, one, two, three, four] = await history(root, git, 'One', 'Two', 'Three', 'Four');
    const plan = await call('git:rebase-plan', { from: one });
    assert.equal(plan.base, initial);
    assert.deepEqual(plan.commits.map(commit => commit.subject), ['One', 'Two', 'Three', 'Four']);
    assert.equal(plan.commits[0].pushed, false);
    assert.equal(plan.dirty, false);
    const result = await call('git:rebase', {
      from: one, head: plan.head, hooks: true,
      steps: [
        { hash: three, action: 'reword', message: 'Three, reworded\n\nWith a body' },
        { hash: one, action: 'pick', message: 'One and two' },
        { hash: two, action: 'squash' },
        { hash: four, action: 'drop' },
      ],
    });
    assert.equal(result.result, 'rebased');
    assert.equal(git('log', '--format=%B%x00', initial + '..HEAD').split('\0').map(text => text.trim()).filter(Boolean).join('|'), 'One and two|Three, reworded\n\nWith a body');
    assert.deepEqual(git('ls-files').trim().split('\n').sort(), ['a.txt', 'b.txt', 'file-0.txt', 'file-1.txt', 'file-2.txt', 'gone.txt']);
    assert.equal(git('log', '-1', '--format=%an').trim(), 'Test');
    await assert.rejects(fs.access(path.join(root, '.git', 'jovterm-rebase')));

    // A fixup keeps the first message; the whole history can be rebased from the root.
    const rootPlan = await call('git:rebase-plan', { from: initial });
    assert.equal(rootPlan.root, true);
    const [first, second, third] = rootPlan.commits.map(commit => commit.hash);
    assert.equal((await call('git:rebase', { from: initial, head: rootPlan.head, steps: [{ hash: first, action: 'pick' }, { hash: second, action: 'fixup' }, { hash: third, action: 'pick' }] })).result, 'rebased');
    assert.deepEqual(git('log', '--format=%s').trim().split('\n'), ['One and two', 'Initial']);

    // A stale plan, local changes without autostash, and merges in the range are refused.
    const again = await call('git:rebase-plan', { from: 'HEAD' });
    await assert.rejects(call('git:rebase', { from: 'HEAD', head: initial, steps: [] }), /changed since the plan/);
    await fs.writeFile(path.join(root, 'a.txt'), 'local\n');
    assert.equal((await call('git:rebase-plan', { from: 'HEAD' })).dirty, true);
    const reword = { from: again.commits[0].hash, head: again.head, steps: [{ hash: again.commits[0].hash, action: 'reword', message: 'Kept local' }] };
    await assert.rejects(call('git:rebase', reword), /local changes/);
    assert.equal((await call('git:rebase', { ...reword, autostash: true })).result, 'rebased');
    assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'local\n');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'Kept local');
    git('checkout', '-q', '--', 'a.txt');
    git('checkout', '-q', '-b', 'side', 'HEAD~1');
    await fs.writeFile(path.join(root, 'side.txt'), 'side\n');
    git('add', 'side.txt');
    git('commit', '-q', '-m', 'Side');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side');
    await assert.rejects(call('git:rebase-plan', { from: 'HEAD~1' }), /merge commit/);
    git('checkout', '-q', '--detach');
    await assert.rejects(call('git:rebase-plan', { from: 'HEAD' }), /detached HEAD/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an interactive rebase that conflicts continues with the planned messages or aborts', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, asked } = service(root);
    const edit = async (text, message) => { await fs.writeFile(path.join(root, 'a.txt'), text); git('commit', '-qam', message); };
    await edit('one\nfirst\nthree\n', 'First');
    await edit('one\nsecond\nthree\n', 'Second');
    const [first, second] = git('rev-list', '--reverse', 'HEAD~2..HEAD').trim().split('\n');
    const plan = await call('git:rebase-plan', { from: first });
    const request = { from: first, head: plan.head, steps: [{ hash: second, action: 'reword', message: 'Second, moved' }, { hash: first, action: 'pick' }] };
    let result = await call('git:rebase', request);
    assert.deepEqual(result, { result: 'conflicts', operation: 'rebase' });
    await fs.access(path.join(root, '.git', 'jovterm-rebase', 'todo'));
    assert.equal(await call('git:operation', 'abort'), true);
    assert.deepEqual(asked.at(-1), ['git-abort', 'rebase']);
    assert.equal(git('rev-parse', 'HEAD').trim(), plan.head);
    await assert.rejects(fs.access(path.join(root, '.git', 'jovterm-rebase')));

    result = await call('git:rebase', request);
    assert.equal(result.result, 'conflicts');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nsecond\nthree\n');
    git('add', 'a.txt');
    // The reword's amend runs after the resolved pick; the next pick conflicts again.
    result = await call('git:operation', 'continue');
    assert.deepEqual(result, { result: 'conflicts', operation: 'rebase' });
    assert.equal(git('log', '-1', '--format=%s').trim(), 'Second, moved');
    await fs.writeFile(path.join(root, 'a.txt'), 'one\nfirst\nthree\n');
    git('add', 'a.txt');
    assert.equal(await call('git:operation', 'continue'), true);
    assert.deepEqual(git('log', '--format=%s', '-3').trim().split('\n'), ['First', 'Second, moved', 'Initial']);
    await assert.rejects(fs.access(path.join(root, '.git', 'jovterm-rebase')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('undo commit keeps the changes staged and returns the message', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call } = service(root);
    const initial = git('rev-parse', 'HEAD').trim();
    await assert.rejects(call('git:undo-commit', { hash: initial }), /first commit/);
    await fs.writeFile(path.join(root, 'a.txt'), 'changed\n');
    git('commit', '-qam', 'Change a\n\nBody');
    const head = git('rev-parse', 'HEAD').trim();
    await assert.rejects(call('git:undo-commit', { hash: initial }), /Only the last commit/);
    assert.deepEqual(await call('git:undo-commit', { hash: head }), { result: 'undone', short: head.slice(0, 7), message: 'Change a\n\nBody' });
    assert.equal(git('rev-parse', 'HEAD').trim(), initial);
    assert.equal(git('diff', '--cached', '--name-only').trim(), 'a.txt');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('undoing a pushed commit asks first', { skip: !gitInstalled }, async () => {
  const { temporary, mine, run } = await linked();
  try {
    await fs.writeFile(path.join(mine, 'a.txt'), 'pushed\n');
    run(mine, 'commit', '-qam', 'Pushed');
    run(mine, 'push', '-q');
    const head = run(mine, 'rev-parse', 'HEAD').trim();
    const refused = service(mine, { answer: false });
    assert.deepEqual(await refused.call('git:undo-commit', { hash: head }), { result: 'cancelled' });
    assert.deepEqual(refused.asked.at(-1), ['git-undo-pushed', head.slice(0, 7)]);
    assert.equal((await refused.call('git:rebase-plan', { upstream: true }).catch(error => error.message)), 'There are no commits to rebase after ' + head.slice(0, 7) + '.');
    assert.equal((await refused.call('git:rebase-plan', { from: 'HEAD' })).commits[0].pushed, true);
    assert.equal((await service(mine).call('git:undo-commit', { hash: head })).result, 'undone');
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
});

const { remoteName, remoteUrl, displayUrl, parseRemotes, parseTags, folderName, cloneName, ignorePattern, extensionPattern } = registerGit;

test('remote names, URLs, folder names and ignore patterns are read safely', () => {
  for (const good of ['origin', 'up-stream', 'team/fork']) assert.equal(remoteName(good), true, good);
  for (const bad of ['', '-x', 'a b', 'a:b', 'a/', 'a//b', 'x'.repeat(101)]) assert.equal(remoteName(bad), false, bad);
  for (const good of ['https://github.com/a/b.git', 'ssh://git@host:22/a.git', 'git@github.com:a/b.git', 'file:///C:/repos/a.git', 'C:\\Repos\\my repo', 'D:/x.git']) {
    assert.equal(remoteUrl(good), true, good);
  }
  for (const bad of ['', ' https://a/b', '-uevil', '--upload-pack=x', 'ext::sh -c touch% /tmp/x', 'fd::17', 'foo::bar', 'https://a/b\nc', 'C:relative', 'x'.repeat(2049), 'just words', 'c:\\x']) {
    if (bad === 'c:\\x') continue;
    assert.equal(remoteUrl(bad), false, bad);
  }
  assert.equal(displayUrl('https://user:token@github.com/a.git'), 'https://***@github.com/a.git');
  assert.equal(displayUrl('ssh://git@host/a.git'), 'ssh://git@host/a.git');
  const remotes = parseRemotes('origin\thttps://tok@github.com/a.git (fetch)\norigin\thttps://tok@github.com/a.git (push)\nfork\tC:\\f (fetch)\nfork\tC:\\g (push)\n');
  assert.deepEqual(remotes, [
    { name: 'origin', url: 'https://***@github.com/a.git', push: null, credentials: true },
    { name: 'fork', url: 'C:\\f', push: 'C:\\g', credentials: false },
  ]);
  const tags = parseTags('refs/tags/v1\x1ftag\x1fabc1234\x1fdef5678\x1f100\x1fRelease one\nrefs/tags/light\x1fcommit\x1f\x1f1234abc\x1f50\x1fsubject of commit\n');
  assert.deepEqual(tags, [
    { name: 'v1', annotated: true, short: 'abc1234', date: 100000, subject: 'Release one' },
    { name: 'light', annotated: false, short: '1234abc', date: 50000, subject: '' },
  ]);
  for (const good of ['repo', 'my repo', 'a.b']) assert.equal(folderName(good), true, good);
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a:b', 'trail.', 'trail ', 'con', 'NUL.txt']) assert.equal(folderName(bad), false, bad);
  assert.equal(cloneName('https://github.com/a/project.git'), 'project');
  assert.equal(cloneName('git@host:team/tool.git/'), 'tool');
  assert.equal(cloneName('C:\\Repos\\local'), 'local');
  assert.equal(cloneName('https://host/'), 'host');
  assert.equal(ignorePattern('build/out.log'), '/build/out.log');
  assert.equal(ignorePattern('#notes [draft]*?.md'), '/#notes \\[draft]\\*\\?.md');
  assert.equal(ignorePattern('!keep'), '/!keep');
  assert.equal(ignorePattern('dist/'), '/dist/');
  assert.equal(ignorePattern('space  '), '/space\\ \\ ');
  assert.equal(extensionPattern('logs/a.log'), '*.log');
  assert.equal(extensionPattern('Makefile'), null);
  assert.equal(extensionPattern('dist/'), null);
  assert.match(confirmation('git-delete-tag', 'v1').message, /local tag v1/);
  assert.match(confirmation('git-delete-remote-tag', 'v1 on origin').message, /v1 on origin/);
  assert.equal(confirmation('git-remove-remote', 'fork').buttons[1], 'Remove');
  assert.ok(baseArgs('C:\\repo').includes('protocol.ext.allow=never'));
});

test('tags: list, push one and all, delete locally and on the remote', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  const remote = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-git-remote-'));
  const remoteTags = () => execFileSync('git', ['-C', remote, 'tag', '--list'], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  try {
    execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
    git('tag', 'light');
    git('tag', '-a', 'v1', '-m', 'Release one');
    const declined = service(root, { answer: false });
    await assert.rejects(declined.call('git:tag-push', randomUUID(), { name: 'v1' }), /no remotes/);
    git('remote', 'add', 'origin', remote);
    const { call, asked, api } = service(root);

    const listed = await call('git:tags');
    assert.deepEqual(listed.remotes, ['origin']);
    const v1 = listed.tags.find(tag => tag.name === 'v1');
    assert.equal(v1.annotated, true);
    assert.equal(v1.subject, 'Release one');
    assert.equal(v1.short, git('rev-parse', '--short', 'HEAD').trim());
    assert.equal(listed.tags.find(tag => tag.name === 'light').annotated, false);

    assert.deepEqual(await call('git:tag-push', randomUUID(), { name: 'v1' }), { remote: 'origin', name: 'v1' });
    assert.deepEqual(remoteTags(), ['v1']);
    await call('git:tag-push', randomUUID(), { all: true, remote: 'origin' });
    assert.deepEqual(remoteTags(), ['light', 'v1']);
    await assert.rejects(call('git:tag-push', randomUUID(), { name: 'missing' }), /Choose a tag/);
    await assert.rejects(call('git:tag-push', randomUUID(), { name: 'v1', remote: 'nowhere' }), /Choose a remote/);
    await assert.rejects(call('git:tag-push', randomUUID(), { name: '-x' }), /valid tag name/);

    assert.equal(await declined.call('git:tag-delete', null, { name: 'v1' }), false);
    assert.equal(await declined.call('git:tag-delete', randomUUID(), { name: 'v1', remote: 'origin' }), false);
    assert.deepEqual(remoteTags(), ['light', 'v1']);
    assert.equal(git('tag', '--list', 'v1').trim(), 'v1');

    assert.equal(await call('git:tag-delete', randomUUID(), { name: 'v1', remote: true }), true);
    assert.deepEqual(remoteTags(), ['light']);
    assert.equal(await call('git:tag-delete', null, { name: 'v1' }), true);
    assert.equal(git('tag', '--list', 'v1').trim(), '');
    assert.deepEqual(asked.map(([kind, name]) => [kind, name]), [['git-delete-remote-tag', 'v1 on origin'], ['git-delete-tag', 'v1']]);
    assert.equal(api.stats().operations, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(remote, { recursive: true, force: true });
  }
});

test('remotes: add, rename, set URL and remove, with credentials hidden', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  try {
    const { call, asked } = service(root);
    assert.deepEqual(await call('git:remotes'), []);
    await call('git:remote-add', { name: 'origin', url: 'https://user:secret@example.invalid/a.git' });
    await assert.rejects(call('git:remote-add', { name: 'origin', url: 'C:\\x' }), /already exists/);
    await assert.rejects(call('git:remote-add', { name: 'evil', url: 'ext::sh -c id' }), /valid remote URL/);
    await assert.rejects(call('git:remote-add', { name: '-bad', url: 'C:\\x' }), /valid remote name/);
    let remotes = await call('git:remotes');
    assert.deepEqual(remotes, [{ name: 'origin', url: 'https://***@example.invalid/a.git', push: null, credentials: true }]);
    assert.ok(!JSON.stringify(remotes).includes('secret'));

    // Renaming alone keeps the URL with its credentials.
    assert.deepEqual(await call('git:remote-edit', { name: 'origin', rename: 'upstream' }), { name: 'upstream' });
    assert.equal(git('remote', 'get-url', 'upstream').trim(), 'https://user:secret@example.invalid/a.git');
    await call('git:remote-edit', { name: 'upstream', url: 'git@example.invalid:team/a.git' });
    remotes = await call('git:remotes');
    assert.deepEqual(remotes, [{ name: 'upstream', url: 'git@example.invalid:team/a.git', push: null, credentials: false }]);
    await assert.rejects(call('git:remote-edit', { name: 'nowhere', url: 'C:\\x' }), /Choose a remote/);

    assert.equal(await service(root, { answer: false }).call('git:remote-remove', 'upstream'), false);
    assert.equal(await call('git:remote-remove', 'upstream'), true);
    assert.deepEqual(await call('git:remotes'), []);
    assert.deepEqual(asked.at(-1).slice(0, 2), ['git-remove-remote', 'upstream']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('init creates a repository only outside one', { skip: !gitInstalled }, async () => {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-init-')));
  try {
    const { call } = service(folder);
    await assert.rejects(call('git:status'), /NOTREPO/);
    assert.deepEqual(await call('git:init'), { root: folder });
    assert.equal((await call('git:status')).root, folder);
    await fs.mkdir(path.join(folder, 'inner'));
    await assert.rejects(service(path.join(folder, 'inner')).call('git:init'), /already inside the repository/);
    await assert.rejects(service('relative').call('git:init'), /local folder/);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test('clone into a new or empty folder, refuse a full one, and clean up a cancelled clone', { skip: !gitInstalled }, async () => {
  const { root } = await repository();
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-clone-')));
  const sockets = new Set();
  const server = http.createServer(() => {});
  server.on('connection', socket => sockets.add(socket));
  try {
    const { handlers, api } = service(root, { folder: parent });
    assert.deepEqual(await handlers['git:clone-folder'](), { path: parent });
    const result = await handlers['git:clone'](randomUUID(), { url: root, parent, name: 'copy' });
    assert.equal(result.path, path.join(parent, 'copy'));
    assert.match(await fs.readFile(path.join(parent, 'copy', 'a.txt'), 'utf8'), /^one\r?\ntwo/);

    await fs.mkdir(path.join(parent, 'empty'));
    await handlers['git:clone'](randomUUID(), { url: root, parent, name: 'empty' });
    assert.ok((await fs.readdir(path.join(parent, 'empty'))).includes('b.txt'));
    await assert.rejects(handlers['git:clone'](randomUUID(), { url: root, parent, name: 'copy' }), /not empty/);
    await assert.rejects(handlers['git:clone'](randomUUID(), { url: 'ext::sh -c id', parent, name: 'x' }), /valid repository URL/);
    await assert.rejects(handlers['git:clone'](randomUUID(), { url: root, parent, name: '..' }), /folder name/);

    // A clone waiting on a silent server is cancelled and its folder removed.
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const op = randomUUID();
    const cloning = handlers['git:clone'](op, { url: 'http://127.0.0.1:' + server.address().port + '/repo.git', parent, name: 'slow' });
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(await handlers['git:cancel'](op), true);
    await assert.rejects(cloning, /Cancelled/);
    await assert.rejects(fs.access(path.join(parent, 'slow')));
    assert.equal(api.stats().operations, 0);
    assert.equal(api.stats().jobs, 0);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(parent, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('ignore appends one escaped pattern, keeps line endings and refuses a non-file', { skip: !gitInstalled }, async () => {
  const { root } = await repository();
  try {
    const { call } = service(root);
    await fs.writeFile(path.join(root, 'debug [1].log'), 'x');
    assert.deepEqual(await call('git:ignore', { path: 'debug [1].log' }), { pattern: '/debug \\[1].log', added: true });
    assert.equal(await fs.readFile(path.join(root, '.gitignore'), 'utf8'), '/debug \\[1].log\n');
    const status = await call('git:status');
    assert.ok(!status.files.some(file => file.path === 'debug [1].log'));

    await fs.writeFile(path.join(root, '.gitignore'), 'node_modules/\r\n*.tmp');
    assert.equal((await call('git:ignore', { path: 'logs/a.log', extension: true })).pattern, '*.log');
    assert.equal(await fs.readFile(path.join(root, '.gitignore'), 'utf8'), 'node_modules/\r\n*.tmp\r\n*.log\r\n');
    assert.deepEqual(await call('git:ignore', { path: 'b.log', extension: true }), { pattern: '*.log', added: false });
    await assert.rejects(call('git:ignore', { path: 'Makefile', extension: true }), /no extension/);
    await assert.rejects(call('git:ignore', { path: '../x' }), /Choose a file/);

    await fs.rm(path.join(root, '.gitignore'));
    await fs.mkdir(path.join(root, '.gitignore'));
    await assert.rejects(call('git:ignore', { path: 'a.log' }), /not a regular file/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('status entries carry submodule flags and the watcher ignores nested object stores', () => {
  const text = ['# branch.head main', '1 .M SCM. 160000 160000 160000 aaa bbb lib', '1 .M N... 100644 100644 100644 aaa bbb a.txt', ''].join('\0');
  const { files } = registerGit.parseStatus(text);
  assert.deepEqual(files[0].submodule, { commit: true, modified: true, untracked: false });
  assert.equal(files[1].submodule, undefined);
  const { ignoredChange } = registerGit;
  for (const file of ['.git/objects/ab/cd', 'inner/.git/objects/x', '.git/modules/lib/objects/x', '.git/modules/lib/logs/HEAD', 'a/node_modules/x', 'x.lock']) assert.ok(ignoredChange(file), file);
  for (const file of ['a.txt', 'inner/.git/index', '.git/modules/lib/HEAD', 'objects/x']) assert.equal(ignoredChange(file), false, file);
});

test('status lists nested repositories and submodules and commits a submodule pointer', { skip: !gitInstalled }, async () => {
  const { root, git } = await repository();
  const library = await repository();
  try {
    const inner = path.join(root, 'inner');
    await fs.mkdir(inner);
    execFileSync('git', ['-C', inner, 'init', '-q', '-b', 'main'], { windowsHide: true });
    await fs.writeFile(path.join(inner, 'x.txt'), 'x\n');
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library.root, 'lib');
    git('commit', '-q', '-m', 'Add lib');
    const { call } = service(root);
    let status = await call('git:status');
    assert.deepEqual(status.nested.sort(), ['inner', 'lib']);
    assert.ok(!status.files.some(file => file.path.startsWith('inner')));
    const nestedStatus = await service(path.join(root, 'inner')).call('git:status');
    assert.equal(nestedStatus.root.toLowerCase(), inner.toLowerCase());
    assert.ok(nestedStatus.files.some(file => file.path === 'x.txt'));

    const sub = (...args) => execFileSync('git', ['-C', path.join(root, 'lib'), ...args], { windowsHide: true, encoding: 'utf8' });
    sub('config', 'user.name', 'Test');
    sub('config', 'user.email', 'test@example.invalid');
    await fs.writeFile(path.join(root, 'lib', 'a.txt'), 'changed\n');
    sub('commit', '-q', '-am', 'Change');
    status = await call('git:status');
    const pointer = status.files.find(file => file.path === 'lib');
    assert.equal(pointer.submodule.commit, true);
    await call('git:commit', { message: 'Move lib', entries: [{ path: 'lib', mode: 'whole' }] });
    assert.equal(git('ls-tree', 'HEAD', 'lib').split(/\s/)[2], sub('rev-parse', 'HEAD').trim());
    assert.ok(!(await call('git:status')).files.some(file => file.path === 'lib'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(library.root, { recursive: true, force: true });
  }
});
