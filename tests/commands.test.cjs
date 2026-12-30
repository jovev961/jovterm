'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const registerTerminals = require('../src/main/terminal');
const { sshProgram } = require('../src/main/util');
const { commandLaunch, remoteCommandLaunch } = registerTerminals;

// commands.js and projects.js are classic renderer scripts, so their few globals are supplied here.
const context = vm.createContext({
  profileNames: { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' },
  defaultShellProfile: 'powershell',
  spaceIcons: { stack: 'Layers', folder: 'Folder' }, spaceColors: { accent: 'Accent', teal: 'Teal' },
  savedFilePath: value => /^[a-z]:[\\/]/i.test(value) ? value : undefined,
  savedCommands: [], snippets: [], projects: [], sshProfiles: [], space: undefined, registered: {},
  containerShells: ['sh', 'bash', 'ash', 'zsh'],
  executionContext: (kind, reference) => kind === 'local' ? { kind } : { kind, reference },
});
// The same profile copy check the renderer uses (renderer.js).
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/renderer.js'), 'utf8').match(/^function sshRemote[\s\S]*?^}$/m)[0], context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/chrome.js'), 'utf8').match(/^const dockerContextName = .*$/m)[0], context);
context.registerWidget = (type, definition) => { context.registered[type] = definition; };
context.initializeTerminal = environment => ({ waiting: environment.waiting });
for (const file of ['commands.js', 'loadout.js', 'projects.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'core', file), 'utf8'), context);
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
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'dir', container: { id: '-x', shell: 'sh' } }));
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'a\nb', container: { id: 'web', shell: 'sh' }, ssh: { host: 'box' } }));
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'ls\nrm x', ssh: { host: 'example.com' } }));
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'ls', ssh: { host: '-oProxyCommand=x' } }));
  await assert.rejects(handlers['term:start'](id, { profile: 'cmd', command: 'dir\r\ndel x' }));
});

test('commands over SSH go to the host as one argument after the host name', () => {
  const [exe, args] = remoteCommandLaunch({ host: 'build.example.com', user: 'ci', port: 2222 }, 'cd app && npm test "a b"');
  assert.equal(exe, sshProgram());
  assert.deepEqual(args, ['-t', '-p', '2222', '-l', 'ci', '--', 'build.example.com', 'cd app && npm test "a b"']);
  for (const value of ['', 'a\nb', 'a\x1b', 'x'.repeat(2001), 5]) assert.throws(() => remoteCommandLaunch({ host: 'h' }, value));
  assert.throws(() => remoteCommandLaunch({ host: '-oProxyCommand=calc' }, 'ls'));
});

test('command blocks keep a valid SSH host and its context', () => {
  const remote = { id: 'p1', name: 'Build', host: 'build.example.com', user: 'ci', port: 22 };
  const entry = plain(context.commandEntry({ id: 'b', name: 'Test', command: 'make test', remote }));
  assert.deepEqual(entry.remote, remote);
  assert.equal(context.commandEntry({ id: 'b', command: 'x', remote: { host: 7 } }).remote, undefined);
  assert.equal(plain(context.commandConfig({ command: 'x' })).remote, undefined);
  const { validate, contextFor } = context.registered.command;
  assert.deepEqual(plain(contextFor(validate({ id: 'b', command: 'x', remote }))), { kind: 'ssh', reference: 'build.example.com' });
  assert.deepEqual(plain(contextFor(validate({ id: 'b', command: 'x' }))), { kind: 'local' });
  // A restored block stays on the host its context names, even after the library entry moves.
  context.savedCommands.push(context.commandEntry({ id: 'b', name: 'Test', command: 'make test' }));
  assert.deepEqual(plain(validate({ id: 'b', command: 'old', remote }).remote), remote);
  context.savedCommands.length = 0;
});

test('a container shell on an SSH host runs docker exec there from quoted words', () => {
  const { remoteContainerLaunch } = registerTerminals;
  const [exe, args] = remoteContainerLaunch({ host: 'box', user: 'me' }, 'web_1', 'bash');
  assert.equal(exe, sshProgram());
  assert.deepEqual(args, ['-t', '-l', 'me', '--', 'box', "exec 'docker' 'exec' '-it' 'web_1' 'bash'"]);
  assert.throws(() => remoteContainerLaunch({ host: 'box' }, '-x', 'bash'), /valid container/);
  assert.throws(() => remoteContainerLaunch({ host: 'box' }, 'web', 'fish'), /valid container/);
});

test('saved commands can run in a container, on this PC or an SSH host', () => {
  const entry = plain(context.commandEntry({ id: 'a', name: 'Migrate', command: 'npm run migrate', container: { id: 'shop-web-1', shell: 'bash', extra: 1 } }));
  assert.deepEqual(entry.container, { id: 'shop-web-1', name: 'shop-web-1', shell: 'bash' });
  for (const container of [{ id: '-x', shell: 'sh' }, { id: 'web', shell: 'fish' }, { id: '', shell: 'sh' }, 'web']) {
    assert.equal(plain(context.commandEntry({ id: 'a', command: 'x', container })).container, undefined);
  }
  assert.deepEqual(plain(context.commandContext(context.commandConfig({ command: 'x', container: { id: 'web', shell: 'sh' } }))), { kind: 'container', reference: 'web' });
  const remote = { id: 'p', name: 'Box', host: 'box', user: 'me', port: null };
  context.sshProfiles.push(remote);
  assert.deepEqual(plain(context.commandContext(context.commandConfig({ command: 'x', remote, container: { id: 'web', shell: 'sh' } }))), { kind: 'container', reference: 'box/web' });
  context.sshProfiles.pop();
  assert.deepEqual(plain(context.registered.command.heading({ name: 'Migrate', icon: 'run', container: { name: 'web' } })), ['Migrate · web', 'run']);
});

test('a restored block stays in the container it was opened on when the library entry moves', () => {
  const { validate, contextFor } = context.registered.command;
  const stored = { id: 'm', name: 'Migrate', command: 'old', container: { id: 'web', shell: 'sh' } };
  // What mountWidget compares: the saved context and the one of the validated settings.
  const saved = plain(contextFor(validate(stored)));
  assert.deepEqual(saved, { kind: 'container', reference: 'web' });
  for (const container of [{ id: 'db', shell: 'bash' }, undefined]) {
    context.savedCommands.push(context.commandEntry({ id: 'm', name: 'Migrate', command: 'new', container }));
    assert.deepEqual(plain(contextFor(validate(stored))), saved);
    assert.equal(validate(stored).command, 'new');
    context.savedCommands.length = 0;
  }
});

test('a saved command can name a container on a Docker context, never with an SSH host', () => {
  const container = { id: 'web', shell: 'sh', context: 'lab-tls' };
  const entry = plain(context.commandEntry({ id: 'a', name: 'Migrate', command: 'x', container }));
  assert.deepEqual(entry.container, { id: 'web', name: 'web', shell: 'sh', context: 'lab-tls' });
  assert.deepEqual(plain(context.commandContext(entry)), { kind: 'container', reference: 'lab-tls/web' });
  assert.equal(plain(context.commandConfig({ command: 'x', container: { ...container, context: '-H' } })).container.context, undefined);
  const config = plain(context.commandConfig({ command: 'x', container, remote: { host: 'box' } }));
  assert.equal(config.container.context, undefined);
  assert.deepEqual(plain(context.commandContext(config)), { kind: 'container', reference: 'box/web' });
  // A layout cannot start it: only the library entry may.
  const { validate, create } = context.registered.command;
  const waiting = () => create({ record: { config: validate({ ...entry, autorun: true }) } }).waiting;
  assert.equal(waiting(), true);
  context.savedCommands.push(context.commandEntry({ ...entry, autorun: true }));
  assert.equal(waiting(), false);
  context.savedCommands.length = 0;
});

test('container commands go to docker exec as one shell argument', () => {
  const { containerCommandLaunch, remoteContainerCommandLaunch } = registerTerminals;
  assert.deepEqual(containerCommandLaunch('docker', 'web', 'sh', 'ls', 'lab-tls')[1], ['--context', 'lab-tls', 'exec', '-it', 'web', 'sh', '-c', 'ls']);
  for (const name of ['-H', '', 'a b', null]) assert.throws(() => containerCommandLaunch('docker', 'web', 'sh', 'ls', name), /valid Docker context/);
  assert.deepEqual(containerCommandLaunch('C:\\docker.exe', 'web', 'sh', 'echo "$HOME" && ls'), ['C:\\docker.exe', ['exec', '-it', 'web', 'sh', '-c', 'echo "$HOME" && ls']]);
  const [exe, args] = remoteContainerCommandLaunch({ host: 'box', user: 'me' }, 'web', 'bash', "echo 'hi'; id");
  assert.match(exe, /ssh(\.exe)?$/);
  assert.deepEqual(args, ['-t', '-l', 'me', '--', 'box', "exec 'docker' 'exec' '-it' 'web' 'bash' '-c' 'echo '\\''hi'\\''; id'"]);
  assert.throws(() => containerCommandLaunch('d', '-x', 'sh', 'ls'), /valid container/);
  assert.throws(() => remoteContainerCommandLaunch({ host: 'box' }, 'web', 'sh', 'a\nb'), /one-line command/);
});
