'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { findPathLinks, logicalLine, pathLinkProvider, runPathCommand } = require('../src/renderer/core/terminal-links');
const registerTerminalPaths = require('../src/main/terminal-paths');
const { candidatePaths, isProgram } = registerTerminalPaths;

const found = text => findPathLinks(text).map(link => [text.slice(link.start, link.end), link.path, link.line, link.column]);

test('paths with the locations compilers and tools print', () => {
  assert.deepEqual(found('src/main/app.js:120:5: error TS2304'), [['src/main/app.js:120:5', 'src/main/app.js', 120, 5]]);
  assert.deepEqual(found('C:\\work\\src\\a.ts(12,5): error'), [['C:\\work\\src\\a.ts(12,5)', 'C:\\work\\src\\a.ts', 12, 5]]);
  assert.deepEqual(found('    at Object.<anonymous> (D:\\work\\x.js:13:26)'), [['D:\\work\\x.js:13:26', 'D:\\work\\x.js', 13, 26]]);
  assert.deepEqual(found('  File "/home/me/app.py", line 42, in <module>'), [['/home/me/app.py', '/home/me/app.py', 42, undefined]]);
  assert.deepEqual(found('  File "app.py", line 7'), [['app.py', 'app.py', 7, undefined]]);
  assert.deepEqual(found('app.js:12 index.ts(3,4) README.md'), [['app.js:12', 'app.js', 12, undefined], ['index.ts(3,4)', 'index.ts', 3, 4]]);
  assert.deepEqual(found('modified:   docs/plans/TERMINAL-PLAN.md'), [['docs/plans/TERMINAL-PLAN.md', 'docs/plans/TERMINAL-PLAN.md', undefined, undefined]]);
  assert.deepEqual(found('--- a/src/x.js'), [['a/src/x.js', 'a/src/x.js', undefined, undefined]]);
  assert.deepEqual(found('~/.ssh/config ../x/y.txt src/'), [
    ['~/.ssh/config', '~/.ssh/config', undefined, undefined], ['../x/y.txt', '../x/y.txt', undefined, undefined], ['src/', 'src/', undefined, undefined],
  ]);
  assert.deepEqual(found('PS C:\\Users\\me> ls'), [['C:\\Users\\me', 'C:\\Users\\me', undefined, undefined]]);
  // Quoted: only paths with spaces keep the quotes as their bounds; other quoted text reads as usual.
  assert.deepEqual(found('Write-Output "src/app.js:12:3"'), [['src/app.js:12:3', 'src/app.js', 12, 3]]);
  assert.deepEqual(found('copied "C:\\Program Files\\App\\a.txt" and \'/srv/my app/b.js:4\''), [
    ['C:\\Program Files\\App\\a.txt', 'C:\\Program Files\\App\\a.txt', undefined, undefined],
    ['/srv/my app/b.js:4', '/srv/my app/b.js', 4, undefined],
  ]);
  assert.deepEqual(found('echo "hello world"'), []);
});

test('URLs, numbers and words with slashes are not paths; a full stop after a path is not part of it', () => {
  assert.deepEqual(found('see https://github.com/x/y/blob/main/a.js and www.example.com/a.js'), []);
  assert.deepEqual(found('and/or 12/05/2026 1.2.3 v1/v2 50%'), []);
  assert.deepEqual(found('Saved to ./build/out.txt.'), [['./build/out.txt', './build/out.txt', undefined, undefined]]);
  assert.deepEqual(found(''), []);
  assert.deepEqual(found('x'.repeat(9000) + ' src/a.js'), []);
});

// Rows of cells as xterm gives them; a wide character takes two cells, the second of width 0.
function fakeBuffer(rows) {
  return {
    getLine(index) {
      const row = rows[index];
      if (!row) return undefined;
      const cells = [];
      for (const char of row.text) {
        const wide = /[\u{1F300}-\u{1FAFF}\u4e00-\u9fff]/u.test(char);
        cells.push({ getChars: () => char, getWidth: () => (wide ? 2 : 1) });
        if (wide) cells.push({ getChars: () => '', getWidth: () => 0 });
      }
      return { isWrapped: Boolean(row.wrapped), length: cells.length, getCell: x => cells[x] };
    },
  };
}

test('a wrapped line reads as one, and wide characters keep links on their cells', () => {
  const buffer = fakeBuffer([{ text: '中 error in src/very' }, { text: '/long.js:3 here', wrapped: true }, { text: 'next' }]);
  const whole = logicalLine(buffer, 1);
  assert.equal(whole.text, '中 error in src/very/long.js:3 here');
  const term = { buffer: { active: buffer } };
  const opened = [];
  let links;
  pathLinkProvider(term, { open: (link, row) => opened.push([link.path, link.line, row]), primary: () => true }).provideLinks(2, value => { links = value; });
  assert.equal(links.length, 1);
  // 中 takes cells 1 and 2, so "src" starts at cell 13 of row 1 and the link ends at cell 10 of row 2.
  assert.deepEqual(links[0].range, { start: { x: 13, y: 1 }, end: { x: 10, y: 2 } });
  links[0].activate({});
  assert.deepEqual(opened, [['src/very/long.js', 3, 1]]);
  let none;
  pathLinkProvider(term, { open() {}, primary: () => false }).provideLinks(3, value => { none = value; });
  assert.equal(none, undefined);
});

test('terminal paths resolve against the folder of the command, with git diff prefixes', () => {
  assert.deepEqual(candidatePaths({ path: 'src/a.js', base: 'C:\\work' }, 'win32'), ['C:\\work\\src\\a.js']);
  assert.deepEqual(candidatePaths({ path: 'D:/x/y.txt' }, 'win32'), ['D:\\x\\y.txt']);
  assert.deepEqual(candidatePaths({ path: 'b/lib/c.js', base: '/srv/app' }, 'linux'), ['/srv/app/b/lib/c.js', '/srv/app/lib/c.js']);
  assert.deepEqual(candidatePaths({ path: '~/.ssh/config' }, 'linux', '/home/me'), ['/home/me/.ssh/config']);
  assert.throws(() => candidatePaths({ path: 'src/a.js' }, 'win32'), /folder is not known/);
  assert.throws(() => candidatePaths({ path: 'src/a.js', base: 'relative' }, 'linux'), /folder is not known/);
  // Network paths would make Windows sign in to the named server, so they are refused before any lookup.
  for (const network of ['\\\\server\\share\\a.js', '//server/share/a.js', '\\\\?\\C:\\a.js', '\\\\.\\pipe\\x']) {
    assert.throws(() => candidatePaths({ path: network, base: 'C:\\work' }, 'win32'), /Network paths/, network);
  }
  assert.deepEqual(candidatePaths({ path: '\\top.txt', base: 'C:\\work' }, 'win32'), ['C:\\top.txt']);
  assert.throws(() => candidatePaths({ path: 'a\u0007b' }, 'linux'), /not a file path/);
  assert.throws(() => candidatePaths({ path: '' }, 'linux'), /not a file path/);
});

test('term:open-path opens granted paths at once and asks before anything else', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-paths-')));
  const granted = path.join(root, 'granted');
  const outside = path.join(root, 'outside');
  await fs.mkdir(granted);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(granted, 'a.txt'), 'a');
  await fs.writeFile(path.join(outside, 'b.txt'), 'b');
  const roots = [granted];
  const files = [];
  const inside = target => roots.some(item => target === item || target.startsWith(item + path.sep));
  const grants = {
    rootFor: target => roots.find(item => target === item || target.startsWith(item + path.sep)),
    async check(target) { if (!inside(target) && !files.includes(target)) throw new Error('denied'); return target; },
    addRoot(target) { roots.push(target); return target; },
    addFile(target) { files.push(target); return target; },
  };
  const asked = [];
  let answer = false;
  const handlers = {};
  const kinds = new Map();
  registerTerminalPaths({
    handle: (name, action) => { handlers[name] = action; },
    grants,
    confirm: async (kind, name) => { asked.push([kind, name]); return answer; },
    terminals: { kind: id => kinds.get(id) },
    readFile: async filename => ({ name: path.basename(filename), path: filename, text: await fs.readFile(filename, 'utf8') }),
  });
  const id = '6f1c1d6e-1b7a-4d55-9a53-0e7b8d6a1f00';
  const open = request => handlers['term:open-path'](id, request);
  try {
    kinds.set(id, 'remote');
    await assert.rejects(open({ path: path.join(granted, 'a.txt') }), /not on this PC/);
    kinds.set(id, 'wsl');
    await assert.rejects(open({ path: path.join(granted, 'a.txt') }), /WSL/);
    kinds.set(id, 'local');
    assert.equal(await handlers['term:open-path']('not-an-id', { path: 'a.txt', base: granted }), null);
    const inGrant = await open({ path: 'a.txt', base: granted });
    assert.equal(inGrant.kind, 'file');
    assert.equal(inGrant.file.text, 'a');
    assert.equal(asked.length, 0);
    // Outside the grants: declined, nothing is granted.
    assert.equal(await open({ path: 'b.txt', base: outside }), null);
    assert.deepEqual(asked, [['open-file', path.join(outside, 'b.txt')]]);
    assert.equal(files.length, 0);
    answer = true;
    assert.equal((await open({ path: 'b.txt', base: outside })).file.text, 'b');
    assert.deepEqual(files, [path.join(outside, 'b.txt')]);
    // Once granted, it opens without asking again.
    await open({ path: path.join(outside, 'b.txt') });
    assert.equal(asked.length, 2);
    // A folder outside the grants asks with its own wording and becomes a granted folder.
    assert.deepEqual(await open({ path: './', base: outside }), { kind: 'folder', path: outside });
    assert.deepEqual(asked.at(-1), ['open-folder', outside]);
    assert.ok(roots.includes(outside));
    await assert.rejects(open({ path: 'missing.txt', base: granted }), /No file or folder named missing.txt/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Run in This Terminal quotes the path for each shell and refuses what it cannot quote', () => {
  assert.equal(runPathCommand('C:\\Program Files\\it\'s\\a.exe', 'powershell'), "& 'C:\\Program Files\\it''s\\a.exe'");
  assert.equal(runPathCommand('C:\\x\\it\u2019s.exe', 'pwsh'), "& 'C:\\x\\it\u2019\u2019s.exe'");
  assert.equal(runPathCommand('C:\\Program Files\\a.exe', 'cmd'), '"C:\\Program Files\\a.exe"');
  assert.equal(runPathCommand('C:\\x\\build.ps1', 'cmd'), 'powershell -File "C:\\x\\build.ps1"');
  assert.equal(runPathCommand('C:\\%PATH%\\a.exe', 'cmd'), null);
  assert.equal(runPathCommand('/home/me/my app/it\'s', 'bash'), "'/home/me/my app/it'\\''s'");
  assert.equal(runPathCommand('/srv/$(rm -rf ~)/run', 'zsh'), "'/srv/$(rm -rf ~)/run'");
  assert.equal(runPathCommand('/a\\b/it\'s', 'fish'), "'/a\\\\b/it\\'s'");
  assert.equal(runPathCommand('/opt/tool', 'nu'), "^'/opt/tool'");
  assert.equal(runPathCommand('/opt/it\'s', 'nu'), null);
  assert.equal(runPathCommand('/opt/a\nb', 'bash'), null);
  assert.equal(runPathCommand('/opt/tool', 'wsl'), null);
});

test('programs are told apart by extension on Windows and by the execute bit elsewhere', () => {
  const file = mode => ({ isFile: () => true, mode });
  assert.equal(isProgram('C:\\x\\a.EXE', file(0o644), 'win32'), true);
  assert.equal(isProgram('C:\\x\\run.cmd', file(0o644), 'win32'), true);
  assert.equal(isProgram('C:\\x\\notes.txt', file(0o755), 'win32'), false);
  assert.equal(isProgram('/usr/local/bin/tool', file(0o755), 'linux'), true);
  assert.equal(isProgram('/home/me/notes.txt', file(0o644), 'darwin'), false);
  assert.equal(isProgram('/home/me', { isFile: () => false, mode: 0o755 }, 'linux'), false);
});

test('term:inspect-path and term:path-action find the real path, reveal it and grant Open With after asking', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-path-menu-')));
  // A program by extension on Windows, by the execute bit elsewhere.
  const program = process.platform === 'win32' ? 'tool.cmd' : 'tool';
  await fs.writeFile(path.join(root, program), '', { mode: 0o755 });
  await fs.writeFile(path.join(root, 'notes.txt'), 'n');
  const files = [];
  const asked = [];
  const shown = [];
  let answer = false;
  const handlers = {};
  registerTerminalPaths({
    handle: (name, action) => { handlers[name] = action; },
    grants: {
      rootFor: () => undefined,
      async check(target) { if (!files.includes(target)) throw new Error('denied'); return target; },
      addRoot: target => target,
      addFile(target) { files.push(target); return target; },
    },
    confirm: async (kind, name) => { asked.push([kind, name]); return answer; },
    terminals: { kind: () => 'local' },
    readFile: async () => null,
    shell: { showItemInFolder: target => shown.push(['show', target]), openPath: async target => { shown.push(['open', target]); return ''; } },
  });
  const id = '6f1c1d6e-1b7a-4d55-9a53-0e7b8d6a1f01';
  const inspect = request => handlers['term:inspect-path'](id, request);
  const act = (request, action) => handlers['term:path-action'](id, request, action);
  try {
    assert.deepEqual(await inspect({ path: program, base: root }), { kind: 'file', path: path.join(root, program), program: true });
    assert.equal((await inspect({ path: 'notes.txt', base: root })).program, false);
    assert.equal((await inspect({ path: './', base: root })).kind, 'folder');
    await assert.rejects(inspect({ path: 'missing.exe', base: root }), /No file or folder named missing.exe/);
    assert.equal(await handlers['term:inspect-path']('not-an-id', { path: 'a', base: root }), null);
    // Reveal selects a file in the file manager and opens a folder there; it grants nothing.
    assert.equal(await act({ path: 'notes.txt', base: root }, 'reveal'), true);
    assert.equal(await act({ path: './', base: root }, 'reveal'), true);
    assert.deepEqual(shown, [['show', path.join(root, 'notes.txt')], ['open', root]]);
    assert.equal(files.length, 0);
    // Open With asks for a file outside the grants; declined grants nothing.
    assert.equal(await act({ path: 'notes.txt', base: root }, 'open-with'), null);
    assert.deepEqual(asked, [['open-file', path.join(root, 'notes.txt')]]);
    answer = true;
    assert.deepEqual(await act({ path: 'notes.txt', base: root }, 'open-with'), { path: path.join(root, 'notes.txt') });
    assert.deepEqual(files, [path.join(root, 'notes.txt')]);
    await assert.rejects(act({ path: './', base: root }, 'open-with'), /needs a file/);
    assert.equal(await act({ path: 'notes.txt', base: root }, 'delete'), null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
