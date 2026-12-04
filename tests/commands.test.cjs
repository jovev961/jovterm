'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const registerTerminals = require('../src/main/terminal');
const { commandLaunch } = registerTerminals;

// commands.js and projects.js are classic renderer scripts, so their few globals are supplied here.
const context = vm.createContext({
  profileNames: { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' },
  spaceIcons: { stack: 'Layers', folder: 'Folder' }, spaceColors: { accent: 'Accent', teal: 'Teal' },
  savedFilePath: value => /^[a-z]:[\\/]/i.test(value) ? value : undefined,
  savedCommands: [], snippets: [], projects: [], space: undefined, registered: {},
});
context.registerWidget = (type, definition) => { context.registered[type] = definition; };
context.initializeTerminal = environment => ({ waiting: environment.waiting });
for (const file of ['commands.js', 'projects.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
context.registerCommandWidget();
const plain = value => JSON.parse(JSON.stringify(value));

test('command entries are validated and keep unknown fields', () => {
  const entry = plain(context.commandEntry({ id: 'a', name: ' Dev ', command: ' npm run dev ', profile: '__proto__', icon: 'constructor', later: 1 }));
  assert.deepEqual(entry, { id: 'a', name: 'Dev', command: 'npm run dev', profile: 'powershell', icon: 'run', later: 1, autorun: false });
  for (const value of [null, {}, { id: 'a' }, { id: 'a', command: 'one\ntwo' }, { id: 'a', command: 'x'.repeat(2001) }, { id: '../a', command: 'x' }]) {
    assert.equal(context.commandEntry(value), null);
  }
});

test('snippets normalize line endings and reject control characters', () => {
  assert.equal(context.snippetText('a\r\nb\r\n\r\n'), 'a\nb');
  for (const value of ['', ' \n ', 'a\x1b[201~b', 'a\x00', 'a\x03', 'x'.repeat(8001), 7]) assert.equal(context.snippetText(value), '');
});

test('inserting never sends a line break to a shell that would run it', () => {
  assert.equal(context.insertsSafely('git status', false), true);
  assert.equal(context.insertsSafely('a\nb', false), false);
  assert.equal(context.insertsSafely('a\tb', false), false);
  assert.equal(context.insertsSafely('a\nb', true), true);
});

test('restored command blocks take library edits and wait unless the library allows running', () => {
  const { validate, create } = context.registered.command;
  const stored = { id: 'dev', name: 'Dev', command: 'old', directory: 'C:\\work', autorun: true };
  const waiting = initialData => create({ record: { config: validate(stored) }, initialData }).waiting;
  assert.equal(validate(stored).command, 'old');
  assert.equal(waiting(), true, 'A layout cannot start a command that the library does not know');
  context.savedCommands.push(context.commandEntry({ id: 'dev', name: 'Dev server', command: 'new' }));
  assert.deepEqual([validate(stored).command, validate(stored).name, validate(stored).directory], ['new', 'Dev server', 'C:\\work']);
  assert.equal(waiting(), true);
  assert.equal(waiting({ run: true }), false);
  context.savedCommands[0].autorun = true;
  assert.equal(waiting(), false);
  assert.throws(() => create({ record: { config: validate({ id: 'x' }) } }));
  context.savedCommands.length = 0;
});

test('projects need a full local folder, and linked items follow the current project', () => {
  assert.equal(context.unquotedPath(' "D:\\Work\\shop" '), 'D:\\Work\\shop');
  assert.equal(context.projectEntry({ id: 'p', name: 'Shop', directory: 'Work\\shop' }), null);
  const entry = context.projectEntry({ id: 'p', name: 'Shop', directory: 'D:\\Work\\shop', color: 'nope', open: 'nope' });
  assert.deepEqual([entry.icon, entry.color, entry.open], ['folder', 'accent', 'terminal']);
  const items = [{ id: 1 }, { id: 2, project: 'p' }, { id: 3, project: 'other' }];
  assert.deepEqual(plain(context.linkedEntries(items, entry).map(item => item.id)), [2, 1]);
  assert.deepEqual(plain(context.linkedEntries(items).map(item => item.id)), [1]);
});

test('saved commands keep their quotes for every shell', () => {
  const command = '"C:\\a b\\tool.exe" "x" & echo %PATH% $HOME';
  const [, encoded] = commandLaunch('powershell', command);
  assert.deepEqual(encoded.slice(0, 2), ['-NoLogo', '-EncodedCommand']);
  assert.ok(Buffer.from(encoded[2], 'base64').toString('utf16le').startsWith(command + '\n'));
  assert.equal(commandLaunch('cmd', command)[1], '/s /c "' + command + '"');
  const { argsToCommandLine } = require('node-pty/lib/windowsPtyAgent');
  const wsl = argsToCommandLine('wsl.exe', commandLaunch('wsl', '"my tool" "x y"')[1]);
  assert.ok(wsl.endsWith('sh " \\"my tool\\" \\"x y\\""'), wsl);
});

test('invalid commands never start a process', async () => {
  for (const value of ['', ' ', 'a\nb', 'a\x00', 'x'.repeat(2001), 5, null]) assert.throws(() => commandLaunch('cmd', value));
  assert.throws(() => commandLaunch('__proto__', 'dir'));
  const handlers = {};
  registerTerminals({ handle: (name, action) => { handlers[name] = action; }, send() {} });
  const id = '00000000-0000-4000-8000-000000000000';
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'dir', ssh: { host: 'example.com' } }));
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'dir\r\ndel x' }));
});
