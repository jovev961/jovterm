'use strict';
// The Loadout sheet's own rules: saved environments, the project a folder belongs to and what the dial lists.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(platform) {
  const context = vm.createContext({ platform, pathSeparator: platform === 'win32' ? '\\' : '/', projects: [] });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/loadout.js'), 'utf8'), context);
  return context;
}
const context = load('win32');
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

test('a saved environment keeps valid choices and variables, and nothing when there are none', () => {
  assert.equal(context.loadoutConfig(undefined), undefined);
  assert.equal(context.loadoutConfig({ tools: { java: '..\\x', other: '1' }, variables: [{ name: 'PATH', value: 'x' }] }), undefined);
  assert.deepEqual(plain(context.loadoutConfig({ tools: { java: 'oracle-21.0.12' }, variables: [{ name: 'A', value: '1' }, { name: 'a', value: '2' }, { name: 'B', value: 'x\ny' }, null] })),
    { tools: { java: 'oracle-21.0.12' }, variables: [{ name: 'A', value: '1' }] });
  assert.match(context.loadoutVariableError('jovterm_x', ''), /set by JovTerm/);
  assert.match(context.loadoutVariableError('A-B', ''), /letters, digits/);
});

test('a folder belongs to the closest saved project around it', () => {
  const windows = [{ id: 'work', directory: 'D:\\Work' }, { id: 'shop', directory: 'd:/work/shop/' }];
  const at = (value, saved, where = context) => where.projectAt(value, saved)?.id;
  assert.equal(at('D:\\Work\\Shop\\src', windows), 'shop');
  assert.equal(at('D:\\Work\\Shop', windows), 'shop');
  assert.equal(at('D:\\Work\\shopping', windows), 'work');
  assert.equal(at('C:\\', windows), undefined);
  assert.equal(at(undefined, windows), undefined);
  for (const platform of ['darwin', 'linux']) {
    const posix = load(platform);
    const saved = [{ id: 'shop', directory: '/home/me/shop' }, { id: 'root', directory: '/' }];
    assert.equal(at('/home/me/shop/src', saved, posix), 'shop');
    assert.equal(at('/home/me/Shop', saved, posix), 'root');
  }
});

test('shells on another system do not get the project', () => {
  context.projects.push({ id: 'shop', directory: 'D:\\shop', environment: { tools: {}, variables: [] } });
  const start = options => context.projectForStart({ directory: 'D:\\shop\\src', profile: 'powershell', ...options });
  assert.deepEqual(plain(start({})), { directory: 'D:\\shop', environment: { tools: {}, variables: [] } });
  for (const options of [{ remote: { host: 'box' } }, { container: { id: 'web' } }, { profile: 'wsl' }, { directory: 'E:\\' }]) assert.equal(start(options), undefined);
  assert.ok(start({ profile: 'wsl', claude: {} }), 'Claude Code runs on this computer whatever the shell');
});

test('the dial lists the system, what is installed and what is missing, in order', () => {
  const item = (version, key = 'oracle-' + version) => ({ key, version, short: version.split('.')[0], from: 'Oracle' });
  const installed = [item('8.0.211'), item('21.0.12')];
  const wanted = (text, key) => ({ text, short: text, source: '.java-version', wrapper: false, key });
  const keys = (report, choice) => plain(context.loadoutChoices('java', { installed, ...report }, choice).map(entry => entry.key));
  assert.deepEqual(keys({ wanted: wanted('17', null) }), ['system', 'oracle-8.0.211', 'missing', 'oracle-21.0.12']);
  assert.deepEqual(keys({ wanted: wanted('17', null) }, 'oracle-21.0.12'), ['system', 'oracle-8.0.211', 'missing', 'oracle-21.0.12'], 'what the project asks for stays on the dial');
  assert.deepEqual(keys({ wanted: wanted('21', 'oracle-21.0.12') }), ['system', 'oracle-8.0.211', 'oracle-21.0.12']);
  const state = (report, choice) => { const { kind, short, source } = context.loadoutState('java', { installed, ...report }, choice); return [kind, short, source]; };
  assert.deepEqual(state({ wanted: wanted('21', 'oracle-21.0.12') }), ['set', '21', 'From .java-version']);
  assert.deepEqual(state({ wanted: wanted('21.0.2', 'oracle-21.0.12') }), ['set', '21', '.java-version asks for 21.0.2']);
  assert.deepEqual(state({ wanted: null, hint: { short: '17', source: 'pom.xml' } }), ['system', 'System', 'pom.xml builds for 17']);
  assert.deepEqual(state({ wanted: null }, 'temurin-21.0.12'), ['set', '21', 'Your choice']);
  assert.deepEqual(state({ wanted: null }, 'temurin-11.0.1'), ['missing', '11', 'You chose 11.0.1']);
});
