'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');

const revealed = [];
require.cache[require.resolve('electron')] = {
  exports: { dialog: {}, shell: { showItemInFolder: target => revealed.push(target), trashItem: async () => {} } },
};
const registerFiles = require('../src/main/files');
const { findFiles } = registerFiles;

async function service() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-files-test-')));
  await fs.writeFile(path.join(root, 'a.txt'), 'a');
  await fs.mkdir(path.join(root, 'folder'));
  const handlers = {};
  const files = registerFiles({
    handle: (name, action) => { handlers[name] = action; },
    send: () => {},
    grants: {
      roots: [root],
      check: async target => {
        const real = await fs.realpath(target);
        const relative = path.relative(root, real);
        if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Choose a granted folder.');
        return real;
      },
      rootFor: target => (path.relative(root, target).startsWith('..') ? undefined : root),
    },
    getWindow: () => null,
  });
  return { root, handlers, files };
}

test('reveal and open-with refuse paths outside a grant', async () => {
  const { root, handlers, files } = await service();
  try {
    const outside = path.join(path.dirname(root), path.basename(root) + '-outside.txt');
    await fs.writeFile(outside, 'x');
    await assert.rejects(handlers['fs:reveal'](outside), /granted/);
    await assert.rejects(handlers['fs:open-with'](outside), /granted/);
    await assert.rejects(handlers['fs:reveal']('relative\\a.txt'), /local path/);
    await assert.rejects(handlers['fs:open-with']('\\\\server\\share\\a.txt'), /local file/);
    await assert.rejects(handlers['fs:open-with'](path.join(root, 'folder')), /Choose a file/);
    await handlers['fs:reveal'](path.join(root, 'a.txt'));
    assert.deepEqual(revealed, [path.join(root, 'a.txt')]);
  } finally {
    files.stopAll();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(root + '-outside.txt', { force: true });
  }
});

// A tree with files at several depths, skipped folders and a folder outside the root.
async function tree() {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-find-test-')));
  const root = path.join(base, 'root');
  for (const file of ['top.txt', 'app/main.js', 'app/deep/er/leaf.js', 'docs/a.md', '.git/config', 'app/node_modules/pkg/index.js', '../outside/secret.txt']) {
    const target = path.join(root, ...file.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, '');
  }
  return { base, root, outside: path.join(base, 'outside'), local: (...files) => files.map(file => path.join(...file.split('/'))) };
}

test('findFiles lists the nearest files first and leaves out .git and node_modules', async () => {
  const { base, root, local } = await tree();
  try {
    assert.deepEqual(await findFiles(root, path.join(root, 'app', 'deep')), { files: local('app/deep/er/leaf.js', 'app/main.js', 'top.txt', 'docs/a.md'), truncated: false });
    assert.deepEqual((await findFiles(root, root)).files, local('top.txt', 'app/main.js', 'docs/a.md', 'app/deep/er/leaf.js'));
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('findFiles never follows a link out of its folder', async () => {
  const { base, root, outside } = await tree();
  try {
    // A junction needs no rights on Windows; the type is ignored elsewhere.
    await fs.symlink(outside, path.join(root, 'link'), 'junction');
    assert.ok(!(await findFiles(root, root)).files.some(file => file.includes('secret')));
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('findFiles stops at its limits and when cancelled', async () => {
  const { base, root, local } = await tree();
  try {
    assert.deepEqual(await findFiles(root, root, { fileLimit: 2 }), { files: local('top.txt', 'app/main.js'), truncated: true });
    assert.equal((await findFiles(root, root, { fileLimit: 4 })).truncated, false);
    assert.equal((await findFiles(root, root, { entryLimit: 2 })).truncated, true);
    const controller = new AbortController();
    const running = findFiles(root, root, { signal: controller.signal });
    controller.abort();
    await assert.rejects(running, { name: 'AbortError' });
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('fs:find searches the granted folder only, one search per lease', async () => {
  const { root, handlers, files } = await service();
  const lease = randomUUID();
  try {
    await fs.writeFile(path.join(root, 'folder', 'b.txt'), '');
    const all = { root, files: [path.join('folder', 'b.txt'), 'a.txt'], truncated: false };
    assert.deepEqual(await handlers['fs:find'](lease, path.join(root, 'folder', 'b.txt')), all);
    assert.deepEqual(await handlers['fs:find'](lease, path.join(root, 'folder', 'deleted.txt')), all);
    assert.deepEqual(await handlers['fs:find'](lease, path.dirname(root)), { root: null });
    await assert.rejects(handlers['fs:find']('x', root), /Invalid/);
    await assert.rejects(handlers['fs:find'](lease, 'relative'), /local path/);
    const first = assert.rejects(handlers['fs:find'](lease, root), /cancelled/);
    const second = handlers['fs:find'](lease, root);
    await first;
    assert.equal((await second).files.length, 2);
    const third = assert.rejects(handlers['fs:find'](lease, root), /cancelled/);
    handlers['fs:find-cancel'](lease);
    await third;
    const fourth = assert.rejects(handlers['fs:find'](lease, root), /cancelled/);
    files.stopAll();
    await fourth;
  } finally {
    files.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('UTF-16 files open as text and save in their encoding', async () => {
  const { readContent, encodeText } = require('../src/main/file-content');
  for (const [encoding, data] of [['utf16le', Buffer.from('\ufeffhéllo\n', 'utf16le')], ['utf16be', Buffer.from('\ufeffhéllo\n', 'utf16le').swap16()]]) {
    const result = await readContent({ name: 'a.txt', path: '/a.txt', size: data.length }, async (buffer, position) => data.copy(buffer, 0, position), false, () => '.txt');
    assert.deepEqual([result.text, result.encoding, result.editable], ['héllo\n', encoding, true]);
    assert.deepEqual(encodeText(result.text, 'r', encoding), data);
  }
});
