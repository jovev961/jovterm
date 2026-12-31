'use strict';
// Project environments: what a project's files ask for, which versions are installed, and what a new terminal gets.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const toolchains = require('../src/main/toolchains');
const shells = require('../src/main/shells');
const registerTerminals = require('../src/main/terminal');

const windows = process.platform === 'win32';
const exe = windows ? '.exe' : '';

function temporary(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jovterm-tools-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return directory;
}

function write(directory, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(directory, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return directory;
}

test('version files are read the way their tools write them', () => {
  const want = (tool, text) => toolchains.wantedVersion(tool, text);
  for (const [text, prefix] of [['21', '21'], ['1.8', '8'], ['1.8.0_211', '8.0.211'], ['21.0.2-tem', '21.0.2'], ['temurin-21.0.2+13', '21.0.2'], ['openjdk64-11.0.2', '11.0.2'], ['graalvm-community-17', '17']]) {
    assert.equal(want('java', text)?.prefix, prefix, text);
  }
  for (const [text, prefix, min] of [['v22.1.0', '22.1.0'], ['22', '22'], ['22.x', '22'], ['^20.11.0', '20', '20.11.0'], ['~20.11.1', '20.11', '20.11.1'], ['>=18', '', '18'], ['lts/iron', '20']]) {
    const found = want('node', text);
    assert.equal(found?.prefix, prefix, text);
    assert.equal(found.min, min, text);
  }
  assert.equal(want('node', 'lts/*').lts, true);
  for (const text of ['', 'system', '18 || 20', '>=18 <21', '$(whoami)', 'x'.repeat(65)]) assert.equal(want('node', text), null, text);
});

test('an installed version is matched to what the project asks for', () => {
  const list = versions => versions.map(version => ({ version }));
  const match = (tool, text, versions) => toolchains.matchVersion(tool, toolchains.wantedVersion(tool, text), list(versions))?.version;
  assert.equal(match('node', '22', ['20.15.0', '22.1.0', '22.23.3']), '22.23.3');
  assert.equal(match('node', '2', ['20.15.0', '22.1.0']), undefined);
  assert.equal(match('node', '22.1.0', ['22.23.3']), undefined, 'Node patches are exact');
  assert.equal(match('node', '^22.5.0', ['22.1.0', '22.23.3']), '22.23.3');
  assert.equal(match('node', '>=18', ['16.0.0', '20.15.0']), '20.15.0');
  assert.equal(match('node', 'lts/*', ['20.15.0', '23.1.0']), '20.15.0');
  assert.equal(match('java', '21.0.2-tem', ['17.0.1', '21.0.12']), '21.0.12', 'Java updates are interchangeable');
  assert.equal(match('java', '17', ['21.0.12']), undefined);
  assert.equal(match('maven', '3.9', ['3.6.3', '3.9.9']), '3.9.9');
  // A full JDK goes before a newer runtime without a compiler.
  assert.equal(toolchains.matchVersion('java', toolchains.wantedVersion('java', '21'), [{ version: '21.0.1' }, { version: '21.0.3', jre: true }]).version, '21.0.1');
});

test('a project is read from its own files, build files only as a hint', async t => {
  const root = temporary(t);
  const shop = write(path.join(root, 'shop'), {
    '.sdkmanrc': '# versions\njava=21.0.2-tem\nmaven=3.9.9\n', '.nvmrc': 'v22\r\n', 'package.json': '{"engines":{"node":"18"}}',
    gradlew: '#!/bin/sh\n', 'gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.7-bin.zip\n',
  });
  const read = await toolchains.readProject(shop);
  assert.deepEqual([read.java.short, read.java.source, read.node.short, read.node.source], ['21', '.sdkmanrc', '22', '.nvmrc']);
  assert.deepEqual([read.maven.prefix, read.gradle.wrapper, read.gradle.text, read.gradle.short], ['3.9.9', true, '8.7', '8.7']);
  const old = write(path.join(root, 'old'), { '.tool-versions': 'java temurin-17.0.9+9\nnodejs 20.1.0 18.0.0\n', 'pom.xml': '<java.version>8</java.version>', 'mvnw.cmd': '' });
  const second = await toolchains.readProject(old);
  assert.deepEqual([second.java.prefix, second.node.prefix, second.maven.short, second.hint], ['17.0.9', '20.1.0', 'Wrapper', undefined]);
  const hinted = await toolchains.readProject(write(path.join(root, 'hinted'), { 'build.gradle.kts': 'languageVersion = JavaLanguageVersion.of(17)', 'package.json': '{"volta":{"node":"20.15.0"},"engines":{"node":"18"}}' }));
  assert.equal(hinted.java, undefined);
  assert.deepEqual(hinted.hint, { tool: 'java', short: '17', source: 'build.gradle.kts' });
  assert.equal(hinted.node.prefix, '20.15.0');
  assert.deepEqual(await toolchains.readProject(path.join(root, 'nowhere')), {});
});

test('project settings keep valid choices and variables only', () => {
  const { tools, variables } = toolchains.projectEnvironment({
    tools: { java: 'oracle-21.0.12', node: '../../evil', maven: 'system', other: '1', gradle: 7 },
    variables: [{ name: 'SPRING_PROFILES_ACTIVE', value: 'local' }, { name: 'spring_profiles_active', value: 'twice' }, { name: 'Path', value: 'x' }, { name: 'JAVA_HOME', value: 'x' },
      { name: 'JOVTERM_PROJECT', value: 'x' }, { name: 'A B', value: 'x' }, { name: 'A;rm', value: 'x' }, { name: 'LINES', value: 'a\nPATH=/evil' }, { name: 'EMPTY', value: '' }, null],
  });
  assert.deepEqual(tools, { java: 'oracle-21.0.12', maven: 'system' });
  assert.deepEqual(variables, [{ name: 'SPRING_PROFILES_ACTIVE', value: 'local' }, { name: 'EMPTY', value: '' }]);
  assert.equal(toolchains.projectEnvironment({ variables: Array.from({ length: 80 }, (_, index) => ({ name: 'V' + index, value: 'x' })) }).variables.length, 64);
  assert.deepEqual(toolchains.projectEnvironment(null), { tools: {}, variables: [] });
});

test('each platform is searched in its own places', () => {
  const at = (platform, home, env = {}) => toolchains.toolPatterns({ platform, home, env, managed: platform === 'win32' ? 'C:\\Data\\toolchains' : '/data/toolchains' });
  const win = at('win32', 'C:\\Users\\me', { nvm_home: 'D:\\nvm', ProgramFiles: 'C:\\Program Files', JAVA_HOME_17_X64: 'C:\\hosted\\17', GRADLE_HOME: 'relative' });
  for (const [tool, pattern] of [['java', 'C:\\Program Files\\Eclipse Adoptium\\*'], ['java', 'C:\\Users\\me\\.jdks\\*'], ['java', 'C:\\hosted\\17'], ['java', 'C:\\Data\\toolchains\\java-*'], ['node', 'D:\\nvm\\v*'], ['node', 'D:\\nvm\\installs\\v*'], ['node', 'C:\\Program Files\\nodejs']]) assert.ok(win[tool].includes(pattern), pattern);
  assert.ok(!win.gradle.includes('relative'));
  const mac = at('darwin', '/Users/me');
  for (const [tool, pattern] of [['java', '/Library/Java/JavaVirtualMachines/*/Contents/Home'], ['java', '/opt/homebrew/opt/openjdk*/libexec/openjdk.jdk/Contents/Home'], ['node', '/Users/me/.nvm/versions/node/*'], ['maven', '/Users/me/.sdkman/candidates/maven/*']]) assert.ok(mac[tool].includes(pattern), pattern);
  const linux = at('linux', '/home/me', { SDKMAN_DIR: '/opt/sdkman' });
  for (const [tool, pattern] of [['java', '/usr/lib/jvm/*'], ['java', '/opt/sdkman/candidates/java/*'], ['node', '/home/me/.local/share/fnm/node-versions/*/installation'], ['gradle', '/opt/gradle-*']]) assert.ok(linux[tool].includes(pattern), pattern);
});

// Installed tools as they look on disk; the programs are empty files, because nothing may run them.
function installs(root) {
  write(root, {
    [`jdks/jdk1.8.0_211/bin/java${exe}`]: '', [`jdks/jdk1.8.0_211/bin/javac${exe}`]: '', 'jdks/jdk1.8.0_211/release': 'JAVA_VERSION="1.8.0_211"\r\nBUILD_TYPE="commercial"\r\n',
    [`jdks/temurin-21/bin/java${exe}`]: '', [`jdks/temurin-21/bin/javac${exe}`]: '', 'jdks/temurin-21/release': 'IMPLEMENTOR="Eclipse Adoptium"\nJAVA_VERSION="21.0.3"\n',
    'jdks/broken/release': 'JAVA_VERSION="17"\n',
    'maven/apache-maven-3.9.9/lib/maven-core-3.9.9.jar': '', [`maven/apache-maven-3.9.9/bin/mvn${windows ? '.cmd' : ''}`]: '',
    'gradle/gradle-8.7/lib/gradle-core-api-8.7.jar': '', 'gradle/gradle-8.7/lib/gradle-core-8.7.jar': '', [`gradle/gradle-8.7/bin/gradle${windows ? '.bat' : ''}`]: '',
  });
  for (const version of ['20.15.0', '22.1.0']) write(root, { [windows ? `node/v${version}/node.exe` : `node/v${version}/bin/node`]: '' });
  return { java: [path.join(root, 'jdks', '*')], node: [path.join(root, 'node', '*')], maven: [path.join(root, 'maven', '*')], gradle: [path.join(root, 'gradle', '*')] };
}

test('installed versions come from files alone', async t => {
  const patterns = installs(temporary(t));
  const keys = async tool => (await toolchains.findInstalled(tool, { patterns })).map(item => item.key);
  assert.deepEqual(await keys('java'), ['oracle-8.0.211', 'temurin-21.0.3']);
  assert.deepEqual(await keys('node'), ['20.15.0', '22.1.0']);
  assert.deepEqual(await keys('maven'), ['3.9.9']);
  assert.deepEqual(await keys('gradle'), ['8.7']);
});

test('a Windows program names its version in its resources', async t => {
  const data = Buffer.alloc(1024);
  data.writeUInt32LE(64, 0x3c);
  data.write('PE\0\0', 64, 'latin1');
  data.writeUInt16LE(1, 70);
  data.writeUInt16LE(16, 84);
  data.write('.rsrc', 104, 'latin1');
  data.writeUInt32LE(256, 120);
  data.writeUInt32LE(512, 124);
  data.writeUInt32LE(0xfeef04bd, 560);
  data.writeUInt32LE((22 << 16) | 23, 568);
  data.writeUInt32LE(3 << 16, 572);
  const file = path.join(temporary(t), 'node.exe');
  fs.writeFileSync(file, data);
  assert.equal(await toolchains.programVersion(file), '22.23.3');
  fs.writeFileSync(file, 'not a program');
  assert.equal(await toolchains.programVersion(file), null);
});

test('choices, wrappers and missing versions each say what they are', async t => {
  const installed = await toolchains.findInstalled('java', { patterns: installs(temporary(t)) });
  const want = text => ({ ...toolchains.wantedVersion('java', text), source: '.java-version' });
  const state = (...args) => { const { state, short, source } = toolchains.resolveTool('java', ...args); return [state, short, source]; };
  assert.deepEqual(state(want('21'), undefined, installed), ['set', '21', 'From .java-version']);
  assert.deepEqual(state(want('21.0.2'), undefined, installed), ['set', '21', '.java-version asks for 21.0.2']);
  assert.deepEqual(state(want('17'), undefined, installed), ['missing', '17', '.java-version asks for 17']);
  assert.deepEqual(state(want('21'), 'oracle-8.0.211', installed), ['set', '8', 'Your choice']);
  assert.deepEqual(state(want('21'), 'zulu-21.0.3', installed), ['set', '21', 'Your choice'], 'the same version from another vendor');
  assert.deepEqual(state(want('21'), 'temurin-11.0.1', installed), ['missing', '11', 'You chose 11.0.1']);
  assert.deepEqual(state(want('21'), 'system', installed), ['system', undefined, 'Your choice']);
  assert.deepEqual(state(undefined, undefined, installed), ['system', undefined, 'No version in this project']);
  const gradle = toolchains.resolveTool('gradle', { wrapper: true, text: '8.7', short: '8.7', source: 'gradlew' }, undefined, []);
  assert.equal(gradle.state, 'wrapper');
  const changes = toolchains.terminalChanges({ gradle, java: toolchains.resolveTool('java', want('21'), undefined, installed) }, [{ name: 'A', value: 'b' }]);
  assert.deepEqual(changes.variables.map(item => item.name), ['JAVA_HOME', 'A']);
  assert.equal(changes.folders.length, 1);
});

test('a wrapper’s own version serves plain gradle and mvn once it is on this computer', async t => {
  const project = temporary(t);
  const home = temporary(t);
  const write = (root, name, text = '') => { const file = path.join(root, ...name.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const download = version => {
    write(home, `wrapper/dists/gradle-${version}-bin/x/gradle-${version}/bin/gradle${process.platform === 'win32' ? '.bat' : ''}`);
    write(home, `wrapper/dists/gradle-${version}-bin/x/gradle-${version}/lib/gradle-core-${version}.jar`);
    return path.join(home, 'wrapper', 'dists', `gradle-${version}-bin`, 'x', 'gradle-' + version);
  };
  write(project, 'gradlew');
  write(project, 'gradle/wrapper/gradle-wrapper.properties', 'distributionUrl=https\\://services.gradle.org/distributions/gradle-2.0-bin.zip\n');
  const other = download('2.0.1');
  const { inspect, resolve } = toolchains.createToolchains({ environment: () => ({ GRADLE_USER_HOME: home }) });
  const before = await resolve({ directory: project });
  assert.deepEqual([before.tools.gradle.state, before.tools.gradle.short, before.tools.gradle.bin, before.folders], ['wrapper', '2.0', undefined, []], 'another version does not stand in');
  assert.equal((await inspect(project)).tools.gradle.wanted.key, null);
  // Downloaded by gradlew in the meantime: the next terminal finds it.
  const gradle = download('2.0');
  const after = await resolve({ directory: project });
  assert.deepEqual([after.tools.gradle.state, after.tools.gradle.full, after.folders], ['wrapper', '2.0', [path.join(gradle, 'bin')]]);
  assert.deepEqual(after.variables, [{ name: 'GRADLE_HOME', value: gradle }]);
  assert.equal((await inspect(project)).tools.gradle.wanted.key, '2.0');
  // A choice still wins, and System still changes nothing.
  assert.deepEqual((await resolve({ directory: project, environment: { tools: { gradle: '2.0.1' } } })).folders, [path.join(other, 'bin')]);
  assert.deepEqual((await resolve({ directory: project, environment: { tools: { gradle: 'system' } } })).folders, []);
});

test('the project environment replaces names the way the platform compares them', () => {
  const project = { variables: [{ name: 'JAVA_HOME', value: 'new' }], folders: ['one', 'two'] };
  assert.deepEqual(registerTerminals.projectEnv({ Path: 'old', java_home: 'x' }, project, 'win32'), { Path: 'one;two;old', java_home: 'new' });
  assert.deepEqual(registerTerminals.projectEnv({ PATH: 'old', java_home: 'x' }, project, 'linux'), { PATH: 'one:two:old', java_home: 'x', JAVA_HOME: 'new' });
});

test('every shell gets the project as data after its startup files', () => {
  const project = { variables: [{ name: 'A', value: `it's "$(id)" & %PATH%` }, { name: 'B', value: 'two words' }], folders: ['/jdk/bin'] };
  const data = 'PATH=/jdk/bin\nA=' + project.variables[0].value + '\nB=two words';
  const launch = (program, args, options) => shells.withProject(program, args, {}, project, { platform: 'linux', env: {}, directory: '/app/it\'s', ...options });
  for (const [program, args] of [['/bin/bash', ['-i']], ['/bin/zsh', ['-l']]]) assert.deepEqual(launch(program, args), [program, args, { JOVTERM_PROJECT: data }]);
  assert.deepEqual(launch('/bin/dash', ['-l'], { env: { ENV: '/home/me/.shrc' } })[2], { JOVTERM_PROJECT: data, JOVTERM_INTEGRATION: '/app/it\'s', JOVTERM_ENV: '/home/me/.shrc', ENV: '/app/it\'s/sh/env.sh' });
  assert.deepEqual(launch('/bin/bash', ['-l', '-i', '-c', 'npm test'], { command: true })[1], ['-l', '-i', '-c', `. '/app/it'\\''s/project.sh'\nnpm test`]);
  for (const [program, args] of [['/usr/bin/fish', ['-l', '--init-command', 'marks']], ['/usr/bin/pwsh', ['-NoExit', '-Command', 'marks']]]) {
    const words = launch(program, args)[1];
    assert.match(words.at(-1), /JOVTERM_PROJECT.*marks$/);
    assert.ok(!words.join(' ').includes('$(id)'), 'values never reach a command line');
  }
  const [, nu] = launch('/usr/bin/nu', ['-l']);
  assert.equal(nu.at(-2), '-e');
  const system = 'C:\\Windows\\System32\\';
  const cmd = shells.withProject(system + 'cmd.exe', '/s /c "npm test"', {}, { ...project, folders: ['C:\\jdk\\bin'] }, { command: true, platform: 'win32', env: { Path: 'C:\\Windows' } });
  assert.equal(cmd[1], '/s /c "set "PATH=%JOVTERM_P1%%PATH%"&set "JOVTERM_P1="&set "B=%JOVTERM_P2%"&set "JOVTERM_P2="&npm test"');
  assert.deepEqual(cmd[2], { JOVTERM_P1: 'C:\\jdk\\bin;', JOVTERM_P2: 'two words' });
  // Nothing to set leaves the launch as it was.
  assert.deepEqual(shells.withProject('/bin/bash', ['-i'], { X: '1' }, { variables: [], folders: [] }, { platform: 'linux' }), ['/bin/bash', ['-i'], { X: '1' }]);
});

// Real shells: two projects at once, over startup files that choose another version.
async function terminalOutput(t, projectFor, starts) {
  const handlers = {};
  const sessions = new Map();
  const terminals = registerTerminals({
    projectFor, handle: (name, action) => { handlers[name] = action; },
    send: (channel, id, value) => {
      const session = sessions.get(id);
      if (channel === 'term:data') { session.text += value; session.check(); }
      if (channel === 'term:exit') session.finish();
    },
  });
  t.after(async () => { terminals.stopAll(); await terminals.settled(); });
  return Promise.all(starts.map(async ({ input, ...options }) => {
    const id = randomUUID();
    const ended = new Promise(resolve => {
      sessions.set(id, { text: '', finish: resolve, check() { if (/END>.*<END/s.test(this.text)) resolve(); } });
    });
    await handlers['term:start'](id, { cols: 400, rows: 40, directory: os.tmpdir(), ...options });
    if (input) handlers['term:input'](id, input);
    await ended;
    return sessions.get(id).text;
  }));
}

const project = name => ({ tools: {}, folders: [path.join(os.tmpdir(), name + '-bin')], variables: [{ name: 'JAVA_HOME', value: '/java/' + name }, { name: 'JOV_TEST', value: "it's " + name + ' & $HOME' }] });
const projectFor = async ({ directory }) => project(path.basename(directory));

test('Windows shells and commands get their own project', { skip: !windows && 'Windows shells', timeout: 60000 }, async t => {
  const one = { directory: 'C:\\one' };
  const two = { directory: 'C:\\two' };
  const powershell = '"EN" + "D>$env:JAVA_HOME|$env:JOV_TEST|$(($env:PATH -split ";")[0])|$env:JOVTERM_PROJECT<END"';
  const cmd = 'echo EN^D^>%JAVA_HOME%^|%JOV_TEST:&=+%^|%PATH%^<END';
  const [a, b, c, d] = await terminalOutput(t, projectFor, [
    { profile: 'powershell', project: one, input: powershell + '\r' }, { profile: 'cmd', project: two, input: cmd + '\r' },
    { profile: 'powershell', project: two, command: powershell }, { profile: 'cmd', project: one, command: cmd },
  ]);
  const bin = name => path.join(os.tmpdir(), name + '-bin');
  assert.ok(a.includes(`END>/java/one|it's one & $HOME|${bin('one')}|<END`), a);
  assert.ok(b.includes(`END>/java/two|it's two + $HOME|${bin('two')};`), b);
  assert.ok(c.includes(`END>/java/two|it's two & $HOME|${bin('two')}|<END`), c);
  assert.ok(d.includes(`END>/java/one|it's one + $HOME|${bin('one')};`), d);
});

test('a project wins over the startup files of every installed POSIX shell', { skip: windows && 'POSIX shells', timeout: 60000 }, async t => {
  const home = temporary(t);
  const other = 'export JAVA_HOME=/java/startup\nexport PATH="/startup/bin:$PATH"\n';
  write(home, { '.bash_profile': other, '.zshrc': other, '.zlogin': other, '.profile': other, '.config/fish/config.fish': 'set -gx JAVA_HOME /java/startup\nset -gx PATH /startup/bin $PATH\n' });
  const { HOME, ZDOTDIR, XDG_CONFIG_HOME } = process.env;
  Object.assign(process.env, { HOME: home });
  delete process.env.ZDOTDIR;
  delete process.env.XDG_CONFIG_HOME;
  t.after(() => { for (const [name, value] of Object.entries({ HOME, ZDOTDIR, XDG_CONFIG_HOME })) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  const installed = Object.keys(shells.detect()).filter(id => ['shell', 'bash', 'zsh', 'fish'].includes(id));
  const line = 'printf \'%s>%s|%s|%s|%s<END\\n\' END "$JAVA_HOME" "$JOV_TEST" "$PATH" "$JOVTERM_PROJECT"';
  const starts = installed.flatMap(profile => [{ profile, project: { directory: '/one' }, input: line + '\r' }, { profile, project: { directory: '/two' }, command: line }]);
  const outputs = await terminalOutput(t, projectFor, starts);
  starts.forEach(({ profile, command }, index) => {
    const name = command ? 'two' : 'one';
    assert.ok(outputs[index].includes(`END>/java/${name}|it's ${name} & $HOME|${path.join(os.tmpdir(), name + '-bin')}:`), profile + (command ? ' command' : '') + '\n' + outputs[index]);
    assert.match(outputs[index], /\|<END/, 'the data is gone once used');
  });
});

test('dash and other plain shells read the project after their login files', { skip: (windows || !fs.existsSync('/bin/sh')) && 'needs /bin/sh' }, async t => {
  const { execFileSync } = require('node:child_process');
  const directory = temporary(t);
  write(directory, { '.shrc': 'MINE=yes\n' });
  const [file, args, env] = shells.withProject('/bin/dash', ['-i', '-c', '. "$ENV"; echo "$JAVA_HOME|$PATH|${JOVTERM_PROJECT-gone}|$MINE|$ENV"'], {}, { variables: [{ name: 'JAVA_HOME', value: '/java/a b' }], folders: ['/a b/bin'] }, { env: { ENV: path.join(directory, '.shrc') } });
  assert.equal(file, '/bin/dash');
  const output = execFileSync('/bin/sh', args.slice(1), { env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8' });
  assert.equal(output.trim(), `/java/a b|/a b/bin:/usr/bin:/bin|gone|yes|${path.join(directory, '.shrc')}`);
});

test('a project that cannot be read still starts its terminal', { timeout: 30000 }, async t => {
  const quiet = t.mock.method(console, 'error', () => {});
  const options = windows ? { profile: 'cmd', command: 'echo END^>ok^<END' } : { profile: 'shell', command: "echo 'END>ok<END'" };
  const [output] = await terminalOutput(t, async () => { throw new Error('no'); }, [{ ...options, project: { directory: '/x' } }]);
  assert.match(output, /END>ok<END/);
  assert.equal(quiet.mock.callCount(), 1);
});
