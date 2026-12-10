'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');

const revealed = [];
require.cache[require.resolve('electron')] = {
  exports: { dialog: {}, shell: { showItemInFolder: target => revealed.push(target), trashItem: async () => {} } },
};
const registerFiles = require('../src/main/files');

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
