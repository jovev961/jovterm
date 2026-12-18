'use strict';
// Platform-aware paths, shell profiles, command launches and the macOS updater. Pure parts run on every
// system; parts that start real shells or macOS tools run where those exist.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { execFile } = require('node:child_process');
const { isLocalPath, pathKey, findExecutable, mergePath, sshProgram, posixToolDirectories } = require('../src/main/util');
const { createAskpass, askpassScript } = require('../src/main/askpass');
const { validSocket } = require('../src/main/askpass-helper');
const shells = require('../src/main/shells');
const { validName, openWithCommand } = require('../src/main/files');
const { commandLaunch } = require('../src/main/terminal');
const updater = require('../src/main/mac-updater');

test('local paths follow the platform and reject parents and control characters', () => {
  for (const value of ['C:\\work', 'd:/a b/c', 'C:\\a..b']) assert.equal(isLocalPath(value, 'win32'), true, value);
  for (const value of ['/Users/me', 'C:a', 'C:\\a\\..\\b', 'C:\\a\nb', '\\\\server\\share']) assert.equal(isLocalPath(value, 'win32'), false, value);
  for (const platform of ['darwin', 'linux']) {
    for (const value of ['/', '/Users/me/a b', '/home/me', '/tmp/ü/C:x', '/a..b']) assert.equal(isLocalPath(value, platform), true, platform + ' ' + value);
    for (const value of ['C:\\work', 'relative', '/a/../b', '/a/..', '/a\x00b', '/a\nb', '', 7, '/' + 'x'.repeat(4096)]) assert.equal(isLocalPath(value, platform), false, platform + ' ' + String(value).slice(0, 20));
  }
  assert.equal(pathKey('C:\\Work', 'win32'), 'c:\\work');
  assert.equal(pathKey('/Users/Me', 'darwin'), '/Users/Me');
  assert.equal(pathKey('/home/Me', 'linux'), '/home/Me');
});

test('file names follow the platform rules', () => {
  for (const name of ['a:b', 'a*b', 'name.', 'con', 'COM1.txt']) {
    assert.equal(validName(name, 'win32'), false, name);
  }
  for (const platform of ['darwin', 'linux']) {
    for (const name of ['a:b', 'a*b', 'name.', 'con', 'what?.txt']) assert.equal(validName(name, platform), true, platform + ' ' + name);
  }
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const name of ['', '.', '..', 'a/b', 'a\x00b', 'a\nb', 'x'.repeat(256)]) assert.equal(validName(name, platform), false, platform + ' ' + JSON.stringify(name));
  }
});

test('executables are found on a search path', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-which-'));
  try {
    const tool = path.join(directory, 'jov-tool');
    fs.writeFileSync(tool, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(directory, 'plain'), 'x', { mode: 0o644 });
    if (process.platform !== 'win32') {
      assert.equal(findExecutable('jov-tool', '/nowhere:' + directory), tool);
      assert.equal(findExecutable('plain', directory), null);
    }
    assert.equal(findExecutable('../jov-tool', directory), null);
    assert.equal(mergePath('/a:/b', 'relative:/a', '/c'), '/a:/b:/c');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('each platform has its own shell profiles and default', () => {
  assert.deepEqual(Object.keys(shells.catalog('win32')), ['powershell', 'cmd', 'wsl']);
  assert.deepEqual(Object.keys(shells.catalog('darwin')), ['shell', 'zsh', 'bash', 'fish', 'nu', 'pwsh']);
  assert.equal(shells.catalog('linux'), shells.catalog('darwin'));
  assert.equal(shells.defaultProfile('win32'), 'powershell');
  assert.equal(shells.defaultProfile('darwin'), 'shell');
  assert.equal(shells.defaultProfile('linux'), 'shell');
  assert.throws(() => shells.resolve('__proto__', 'darwin'), /Unknown/);
  assert.throws(() => shells.resolve('zsh', 'win32'), /Unknown/);
  // The renderer keeps the same catalog so saved profiles validate before the main process answers.
  const chrome = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/chrome.js'), 'utf8');
  for (const [id, label] of [...Object.entries(shells.catalogs.win32), ...Object.entries(shells.catalogs.posix)]) {
    assert.ok(chrome.includes(id + ": '" + label + "'"), id);
  }
});

test('shell detection uses the login shell and installed shells only', () => {
  const installed = new Set(['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/pwsh']);
  const access = file => { if (!installed.has(file)) throw new Error('ENOENT'); };
  const found = shells.detectPosix({
    env: { SHELL: '/opt/homebrew/bin/fish' }, access, user: { shell: '/bin/zsh' },
    readFile: () => '# shells\n/bin/bash\n/bin/zsh\n/opt/homebrew/bin/fish\n',
  });
  assert.deepEqual(found.shell, { exe: '/opt/homebrew/bin/fish', label: 'Login Shell (fish)' });
  assert.equal(found.fish.exe, '/opt/homebrew/bin/fish');
  assert.equal(found.zsh.exe, '/bin/zsh');
  assert.equal(found.pwsh.exe, '/usr/local/bin/pwsh');
  assert.equal(found.nu, undefined);
  const fallback = shells.detectPosix({ env: { SHELL: '/missing/zsh' }, access, user: {}, readFile: () => { throw new Error('none'); } });
  assert.equal(fallback.shell.exe, '/bin/zsh');
});

test('POSIX shells start with folder reports and keep the user ZDOTDIR', () => {
  const zsh = shells.posixLaunch('/bin/zsh', { ZDOTDIR: '/Users/me/.config/zsh' }, '/app/shell-integration');
  assert.deepEqual(zsh, { args: ['-l'], env: { ZDOTDIR: '/app/shell-integration/zsh', JOVTERM_ZDOTDIR: '/Users/me/.config/zsh' } });
  assert.equal(shells.posixLaunch('/bin/zsh', {}, '/i').env.JOVTERM_ZDOTDIR, undefined);
  assert.deepEqual(shells.posixLaunch('/bin/bash', {}, '/i').args, ['--rcfile', '/i/bash/jovterm.bash', '-i']);
  assert.match(shells.posixLaunch('/opt/homebrew/bin/fish').args.join(' '), /--init-command .*fish_prompt.*\]7;file:/);
  assert.match(shells.posixLaunch('/usr/local/bin/pwsh').args.at(-1), /\]7;file:\/\//);
  assert.deepEqual(shells.posixLaunch('/bin/tcsh').args, ['-l']);
  assert.equal(shells.family('/opt/homebrew/bin/bash-5.2'), 'bash');
  for (const file of ['zsh/.zshenv', 'bash/jovterm.bash']) assert.ok(fs.existsSync(path.join(shells.integration, file)), file);
});

test('saved commands run in an interactive login shell on POSIX', () => {
  assert.deepEqual(commandLaunch('zsh', 'echo "a b" && ls', '/bin/zsh'), ['/bin/zsh', ['-l', '-i', '-c', 'echo "a b" && ls']]);
  assert.deepEqual(commandLaunch('shell', 'make', '/bin/bash'), ['/bin/bash', ['-l', '-i', '-c', 'make']]);
  assert.deepEqual(commandLaunch('fish', 'ls', '/opt/homebrew/bin/fish'), ['/opt/homebrew/bin/fish', ['-l', '-c', 'ls']]);
  const [, pwsh] = commandLaunch('pwsh', 'Get-Item x', '/usr/local/bin/pwsh');
  assert.ok(Buffer.from(pwsh[2], 'base64').toString('utf16le').startsWith('Get-Item x\n'));
  assert.throws(() => commandLaunch('zsh', 'ls'), /installed shell/);
  assert.throws(() => commandLaunch('zsh', 'ls', 'zsh'), /installed shell/);
  assert.throws(() => commandLaunch('zsh', 'a\nb', '/bin/zsh'), /one-line/);
});

test('real POSIX shells report their folder and exit status', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const registerTerminals = require('../src/main/terminal');
  const handlers = {};
  const output = new Map();
  const exits = new Map();
  const terminals = registerTerminals({
    handle: (name, action) => { handlers[name] = action; },
    send: (channel, id, value) => {
      if (channel === 'term:data') output.set(id, (output.get(id) || '') + value);
      else exits.get(id)?.(value);
    },
  });
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm shell ü-')));
  try {
    const { profiles } = await handlers['shell:profiles']();
    assert.ok(profiles.some(entry => entry.id === 'shell'));
    for (const { id } of profiles.filter(entry => ['zsh', 'bash'].includes(entry.id))) {
      const command = crypto.randomUUID();
      const exited = new Promise(resolve => exits.set(command, resolve));
      await handlers['term:start'](command, { profile: id, command: 'exit 3', cols: 80, rows: 24 });
      assert.equal(await exited, 3, id);

      const session = crypto.randomUUID();
      assert.equal(await handlers['term:start'](session, { profile: id, cols: 80, rows: 24, directory: folder }), folder);
      const encoded = 'file://' + os.hostname() + folder.split('/').map(encodeURIComponent).join('/');
      for (let i = 0; i < 100 && !(output.get(session) || '').includes(']7;' + encoded); i++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.ok((output.get(session) || '').includes('\x1b]7;' + encoded + '\x07'), id + ' reports ' + encoded);
      handlers['term:close'](session);
    }
  } finally {
    terminals.stopAll();
    await terminals.settled();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

const feed = `version: 0.3.1
files:
  - url: JovTerm-0.3.1-arm64.zip
    sha512: ${'A'.repeat(86)}==
    size: 1234
  - url: JovTerm-0.3.1-arm64.dmg
    sha512: ${'B'.repeat(86)}==
    size: 2000
  - url: ../evil.zip
    sha512: ${'C'.repeat(86)}==
path: JovTerm-0.3.1-arm64.zip
sha512: ${'A'.repeat(86)}==
releaseDate: '2026-12-05T10:00:00.000Z'
`;

test('the macOS update feed picks a verified zip for this architecture', () => {
  const info = updater.parseFeed(feed);
  assert.equal(info.version, '0.3.1');
  assert.equal(info.files.length, 3);
  assert.deepEqual(updater.pickZip(info.files, 'arm64'), { url: 'JovTerm-0.3.1-arm64.zip', sha512: 'A'.repeat(86) + '==', size: '1234' });
  assert.equal(updater.pickZip(info.files, 'x64'), null);
  assert.throws(() => updater.parseFeed('files: []\n'), /version/);
  assert.throws(() => updater.parseFeed('version: 1.0\n'), /version/);
  assert.equal(updater.newer('0.3.1', '0.3.0'), true);
  assert.equal(updater.newer('0.10.0', '0.9.9'), true);
  assert.equal(updater.newer('0.3.0', '0.3.0'), false);
  assert.equal(updater.newer('0.2.9', '0.3.0'), false);
  assert.equal(updater.newer('0.4.0-beta.1', '0.3.0'), false);
});

test('a download that does not match its checksum is rejected', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-update-test-'));
  try {
    const body = Buffer.from('update body');
    const sha512 = crypto.createHash('sha512').update(body).digest('base64');
    const response = () => Object.assign(Readable.from([body]), { headers: { 'content-length': String(body.length) } });
    const file = path.join(directory, 'ok.zip');
    const progress = [];
    await updater.saveVerified(response(), file, { sha512, size: body.length, onProgress: value => progress.push(value) });
    assert.equal(await updater.verifyFile(file, sha512), true);
    assert.equal(progress.at(-1), 100);
    await assert.rejects(updater.saveVerified(response(), path.join(directory, 'bad.zip'), { sha512: 'A'.repeat(86) + '==' }), /checksum/);
    await assert.rejects(updater.saveVerified(response(), path.join(directory, 'size.zip'), { sha512, size: 99 }), /size/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a staged update must be JovTerm at the announced version', { skip: process.platform !== 'darwin' }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-bundle-test-'));
  const bundle = (name, id, version) => {
    const app = path.join(directory, name + '.app');
    fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
    return app;
  };
  try {
    assert.deepEqual(await updater.readBundle(bundle('Good', 'dev.jovterm.app', '0.3.1')), { id: 'dev.jovterm.app', version: '0.3.1' });
    await assert.rejects(updater.checkStaged(bundle('Other', 'com.example.other', '0.3.1'), '0.3.1'), /not JovTerm/);
    await assert.rejects(updater.checkStaged(bundle('Old', 'dev.jovterm.app', '0.3.0'), '0.3.1'), /version 0\.3\.0/);
    // An unsigned bundle does not pass the signature check.
    await assert.rejects(updater.checkStaged(bundle('Unsigned', 'dev.jovterm.app', '0.3.1'), '0.3.1'), /signature/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('only an installed, writable app bundle can update itself', () => {
  assert.match(updater.currentBundle('/usr/local/bin/node').problem, /installed app/);
  assert.match(updater.currentBundle('/Volumes/JovTerm/JovTerm.app/Contents/MacOS/JovTerm').problem, /Applications/);
  assert.match(updater.currentBundle('/private/var/folders/x/AppTranslocation/y/d/JovTerm.app/Contents/MacOS/JovTerm').problem, /Applications/);
});

test('ssh and tool folders follow the platform', () => {
  assert.match(sshProgram('win32'), /\\System32\\OpenSSH\\ssh\.exe$/);
  assert.equal(sshProgram('darwin'), '/usr/bin/ssh');
  assert.equal(sshProgram('linux'), '/usr/bin/ssh');
  assert.deepEqual(posixToolDirectories({ HOME: '/home/me' }), ['/opt/homebrew/bin', '/usr/local/bin', '/home/me/.local/bin', '/home/me/bin']);
  assert.deepEqual(posixToolDirectories({}), ['/opt/homebrew/bin', '/usr/local/bin']);
});

test('Open With uses the Windows chooser, or an app picked on macOS', async () => {
  const [exe, args] = await openWithCommand('C:\\a\\b.txt', { platform: 'win32', chooseApp: () => assert.fail('no picker on Windows') });
  assert.match(exe, /rundll32\.exe$/);
  assert.deepEqual(args, ['shell32.dll,OpenAs_RunDLL', 'C:\\a\\b.txt']);
  assert.deepEqual(await openWithCommand('/Users/me/a b.txt', { platform: 'darwin', chooseApp: async () => '/Applications/TextEdit.app' }),
    ['/usr/bin/open', ['-a', '/Applications/TextEdit.app', '/Users/me/a b.txt']]);
  assert.equal(await openWithCommand('/x', { platform: 'darwin', chooseApp: async () => null }), null);
  await assert.rejects(openWithCommand('/x', { platform: 'darwin', chooseApp: async () => '/bin/sh' }), /Choose an application/);
  await assert.rejects(openWithCommand('/x', { platform: 'linux', chooseApp: async () => null }), /Windows and macOS/);
});

test('the POSIX askpass script quotes its paths and the helper accepts only its own socket', () => {
  const script = askpassScript("/Applications/Jov Term.app/Contents/MacOS/JovTerm", "/a/it's/askpass-helper.js");
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /exec '\/Applications\/Jov Term\.app\/Contents\/MacOS\/JovTerm' '\/a\/it'\\''s\/askpass-helper\.js'\n$/);
  assert.equal(validSocket('/var/folders/x/T/jovterm-askpass-Ab12Cd/socket'), true);
  for (const value of ['relative/jovterm-askpass-Ab12Cd/socket', '/tmp/other/socket', '/tmp/jovterm-askpass-Ab12Cd/sock', undefined]) {
    assert.equal(validSocket(value), false, String(value));
  }
});

// The real round trip OpenSSH makes: run SSH_ASKPASS with the prompt, read the answer from its output. Node stands
// in for the app executable. Windows uses the named pipe instead, covered by verify:sftp.
test('POSIX askpass answers only the connection that asked and cleans up', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const asked = [];
  const askpass = createAskpass({ executable: process.execPath, onPrompt: async (owner, text) => { asked.push([owner, text]); return owner === 'box' ? 's3cret' : null; } });
  const run = env => new Promise(resolve => {
    execFile(env.SSH_ASKPASS, ["me@box's password: "], { env, timeout: 15000 }, (error, stdout) => resolve({ code: error ? error.code : 0, stdout }));
  });
  try {
    const { env, release } = await askpass.environment('box');
    const folder = path.dirname(env.JOVTERM_ASKPASS_SOCKET);
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
    assert.equal(env.SSH_ASKPASS, path.join(folder, 'askpass.sh'));
    assert.equal(env.NODE_OPTIONS, process.env.NODE_OPTIONS, 'ssh itself gets no Node options');
    assert.deepEqual(await run(env), { code: 0, stdout: 's3cret\n' });
    assert.deepEqual(asked, [['box', "me@box's password: "]]);
    // A token that was released, or never given, gets no answer.
    release();
    assert.equal((await run(env)).code, 1);
    assert.equal((await run({ ...env, JOVTERM_ASKPASS_TOKEN: 'guess' })).code, 1);
    assert.equal(asked.length, 1);
    askpass.stop();
    assert.equal(fs.existsSync(folder), false);
  } finally {
    askpass.stop();
  }
});

// chrome.js is a classic renderer script; its platform block is read on its own for each system.
function rendererPlatform(platform) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/chrome.js'), 'utf8');
  const start = source.indexOf('const platform = window.jov?.platform');
  const end = source.indexOf('// Paths join with the platform separator');
  assert.ok(start > 0 && end > start);
  const context = vm.createContext({ window: { jov: { platform } }, document: { documentElement: { dataset: {} } } });
  vm.runInContext(source.slice(start, end) + '\nthis.api = { primaryKey, chordKey, shortcutLabel, defaultShellProfile };', context);
  return context.api;
}

test('app shortcuts use Cmd on macOS and Ctrl elsewhere', () => {
  const ctrl = { ctrlKey: true, metaKey: false };
  const cmd = { ctrlKey: false, metaKey: true };
  const mac = rendererPlatform('darwin');
  assert.equal(mac.primaryKey(cmd), true);
  assert.equal(mac.primaryKey(ctrl), false);
  assert.equal(mac.shortcutLabel('Post (Ctrl+Enter)'), 'Post (⌘Enter)');
  assert.equal(mac.defaultShellProfile, 'shell');
  for (const platform of ['win32', 'linux']) {
    const api = rendererPlatform(platform);
    assert.equal(api.primaryKey(ctrl), true, platform);
    assert.equal(api.primaryKey(cmd), false, platform);
    assert.equal(api.shortcutLabel('Post (Ctrl+Enter)'), 'Post (Ctrl+Enter)');
  }
  assert.equal(rendererPlatform('win32').defaultShellProfile, 'powershell');
  assert.equal(rendererPlatform('linux').defaultShellProfile, 'shell');
});

test('Option chords on macOS read the physical key, AltGr on Windows keeps its character', () => {
  const mac = rendererPlatform('darwin');
  assert.equal(mac.chordKey({ key: '¡', code: 'Digit1', altKey: true }), '1');
  assert.equal(mac.chordKey({ key: 'Dead', code: 'KeyN', altKey: true }), 'n');
  assert.equal(mac.chordKey({ key: 'N', code: 'KeyN', altKey: false }), 'n');
  assert.equal(rendererPlatform('win32').chordKey({ key: 'ń', code: 'KeyN', altKey: true }), 'ń');
});

test('blocks leave the shortcut modifier to primaryKey', () => {
  const renderer = path.join(__dirname, '..', 'src', 'renderer');
  const files = fs.readdirSync(renderer, { recursive: true }).filter(name => name.endsWith('.js') && path.basename(name) !== 'chrome.js');
  assert.ok(files.length > 20);
  for (const file of files) {
    const source = fs.readFileSync(path.join(renderer, file), 'utf8');
    assert.doesNotMatch(source, /'Enter' && event\.ctrlKey|event\.ctrlKey && event\.altKey/, file);
  }
});

test('Windows PATH refresh helpers join, parse and replace the PATH', () => {
  const util = require('../src/main/util');
  assert.equal(util.joinWindowsPath('C:\\A;C:\\B\\', 'c:\\b;;C:\\Tools', ' C:\\a\\ ; C:\\New '), 'C:\\A;C:\\B\\;C:\\Tools;C:\\New');
  const output = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;%MISSING%\\x;C:\\Program Files\\GitHub CLI\\\r\n\r\n';
  assert.equal(util.registryPath(output, { UserProfile: 'C:\\Users\\me' }), 'C:\\Users\\me\\bin;%MISSING%\\x;C:\\Program Files\\GitHub CLI\\');
  assert.equal(util.registryPath('    Path    REG_SZ    C:\\One', {}), 'C:\\One');
  assert.equal(util.registryPath('ERROR: The system was unable to find the specified registry key or value.', {}), '');
  assert.deepEqual(util.withWindowsPath({ Path: 'old', Other: '1' }, 'new'), { Path: 'new', Other: '1' });
  assert.deepEqual(util.withWindowsPath({ PATH: 'old' }, 'new'), { PATH: 'new' });
});

test('refreshWindowsPath picks up folders added to the registry PATH', { skip: process.platform !== 'win32' }, async () => {
  const util = require('../src/main/util');
  await util.refreshWindowsPath();
  const env = util.searchEnv();
  const value = env[Object.keys(env).find(key => key.toLowerCase() === 'path')];
  for (const folder of String(process.env.PATH).split(';').filter(Boolean)) assert.ok(value.toLowerCase().includes(folder.trim().toLowerCase()), folder);
  assert.equal(Object.keys(env).filter(key => key.toLowerCase() === 'path').length, 1);
});
