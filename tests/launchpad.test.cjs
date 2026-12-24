const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the launchpad loads as a block before renderer.js and stays out of the widget bar', () => {
  const html = read('src/renderer/index.html');
  assert.ok(html.indexOf('widgets/launchpad-widget.js') > 0 && html.indexOf('widgets/launchpad-widget.js') < html.indexOf('core/renderer.js'));
  const source = read('src/renderer/widgets/launchpad-widget.js');
  assert.match(source, /registerWidget\('launchpad', \{[^}]*bar: false/);
  assert.match(read('src/renderer/core/chrome.js'), /definition\.bar !== false/);
  assert.match(read('src/renderer/core/renderer.js'), /registerLaunchpadWidget\(\);/);
});

test('Settings chooses what a new tab opens, and a shell stays the default', () => {
  const html = read('src/renderer/index.html');
  assert.match(html, /<select id="new-tab" name="new-tab"><option value="shell">Default shell<\/option><option value="launchpad">Launchpad<\/option><\/select>/);
  const renderer = read('src/renderer/core/renderer.js');
  assert.match(renderer, /newTab: 'shell'/);
  assert.match(renderer, /if \(!\['shell', 'launchpad'\]\.includes\(settings\.newTab\)\) settings\.newTab = defaults\.newTab;/);
});

test('only the default shell is a main tile, and only details that are code are mono', () => {
  const source = read('src/renderer/widgets/launchpad-widget.js');
  const start = source.indexOf('function launchpadSections(');
  const context = vm.createContext({
    settings: { profile: 'cmd' }, defaultShellProfile: 'cmd',
    shownProfiles: () => [['powershell', 'PowerShell'], ['cmd', 'Command Prompt'], ['wsl', 'WSL']],
    currentDirectory: () => undefined, sshAddress: entry => entry.host, linkedEntries: list => list,
    sshProfiles: [{ name: 'edge', host: 'deploy@edge' }], projects: [{ name: 'shop', directory: '/work/shop', icon: 'folder', color: 'teal' }],
    savedCommands: [{ name: 'Tests', command: 'npm test', icon: 'play' }], bookmarks: [],
    widgetRegistry: new Map([['git', { label: 'Git', icon: 'git' }]]), launchpadNotes: {},
  });
  vm.runInContext(source.slice(start, source.indexOf('function initializeLaunchpad(')) + '\nthis.sections = launchpadSections({});', context);
  const main = [...context.sections].flatMap(([, , tiles]) => tiles).filter(tile => tile[5]);
  assert.deepEqual([...main].map(tile => tile[0]), ['Command Prompt']);
  assert.match(source, /className = main \? 'launchpad-tile primary' : 'launchpad-tile'/);
  assert.match(source, /kind !== 'block' && detail !== 'Default shell'/);
});
