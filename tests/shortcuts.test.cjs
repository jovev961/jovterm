const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { shortcutActions, shortcutGroups, canonicalChord, eventChord, chordLabel, textChord, refusedChord, terminalChord, editingChord, defaultChord, readShortcuts, resolveShortcuts, checkShortcut, withChord, blockScopes } = require('../src/renderer/core/shortcuts.js');

const platforms = ['win32', 'linux', 'darwin'];
const key = (code, held = '', extra = {}) => ({ code, ctrlKey: held.includes('c'), altKey: held.includes('a'), shiftKey: held.includes('s'), metaKey: held.includes('m'), ...extra });
const custom = (bindings, platform = 'win32') => readShortcuts({ version: 1, bindings }, platform);

test('every action has a unique id and title, a known group and a valid, free default on each platform', () => {
  assert.equal(new Set(shortcutActions.map(action => action.id)).size, shortcutActions.length);
  assert.equal(new Set(shortcutActions.map(action => action.title)).size, shortcutActions.length);
  for (const platform of platforms) {
    for (const action of shortcutActions) {
      assert.ok(shortcutGroups[action.group], action.id);
      assert.match(action.id, /^[a-z][a-z0-9.-]{0,59}$/);
      const chord = defaultChord(action, platform);
      if (action.chord) assert.ok(chord, action.id);
      if (chord) assert.equal(refusedChord(chord, platform), '', action.id + ' on ' + platform);
      for (const extra of action.also || []) assert.ok(canonicalChord(extra, platform), extra);
    }
    const { bindings } = resolveShortcuts(new Map(), platform);
    for (const [id, { clash, changed }] of bindings) assert.ok(!clash && !changed, id + ' on ' + platform);
  }
});

test('chords have one form, and the Control key is Mod everywhere but macOS', () => {
  assert.equal(canonicalChord('Shift+Mod+KeyP', 'win32'), 'Mod+Shift+KeyP');
  assert.equal(canonicalChord('Ctrl+Tab', 'win32'), 'Mod+Tab');
  assert.equal(canonicalChord('Ctrl+Tab', 'linux'), 'Mod+Tab');
  assert.equal(canonicalChord('Ctrl+Tab', 'darwin'), 'Ctrl+Tab');
  assert.equal(canonicalChord('Mod+Ctrl+KeyA', 'win32'), 'Mod+KeyA');
  for (const bad of ['', 'Mod', 'Mod+', 'Mod+Mod+KeyA', 'Hyper+KeyA', 'Mod+KeyÄ', 'Mod+Escape', 'Mod+KeyAA', 'F25', null, 7, {}, 'Mod+' + 'x'.repeat(100)]) assert.equal(canonicalChord(bad, 'win32'), null, String(bad));
});

test('key events become chords by physical key', () => {
  assert.equal(eventChord(key('KeyP', 'cs'), 'win32'), 'Mod+Shift+KeyP');
  assert.equal(eventChord(key('KeyP', 'ms'), 'darwin'), 'Mod+Shift+KeyP');
  assert.equal(eventChord(key('KeyP', 'cs'), 'darwin'), 'Ctrl+Shift+KeyP');
  assert.equal(eventChord(key('F2'), 'linux'), 'F2');
  assert.equal(eventChord(key('KeyP', 'm'), 'win32'), null, 'Windows-key chords belong to the system');
  assert.equal(eventChord(key('KeyP', 'cm'), 'linux'), null);
  assert.equal(eventChord(key('ControlLeft', 'c'), 'win32'), null);
  assert.equal(eventChord(key('KeyE', 'ca', { getModifierState: name => name === 'AltGraph' }), 'win32'), null, 'AltGr types a character');
});

test('labels follow the platform and the keyboard layout', () => {
  assert.equal(chordLabel('Mod+Shift+KeyP', 'win32'), 'Ctrl+Shift+P');
  assert.equal(chordLabel('Mod+Shift+KeyP', 'darwin'), '⇧⌘P');
  assert.equal(chordLabel('Ctrl+Shift+Tab', 'darwin'), '⌃⇧Tab');
  assert.equal(chordLabel('Mod+Alt+KeyN', 'darwin'), '⌥⌘N');
  assert.equal(chordLabel('Mod+ArrowUp', 'linux'), 'Ctrl+↑');
  assert.equal(chordLabel('Mod+NumpadAdd', 'win32'), 'Ctrl+Num +');
  assert.equal(chordLabel(null, 'win32'), '');
  const german = new Map([['KeyY', 'z'], ['Slash', '-'], ['Digit7', '7']]);
  assert.equal(chordLabel('Mod+KeyY', 'win32', german), 'Ctrl+Z');
  assert.equal(chordLabel('Mod+Slash', 'win32', german), 'Ctrl+-');
  assert.equal(chordLabel('Mod+KeyP', 'win32', new Map([['KeyP', 'п']])), 'Ctrl+P', 'letters of other alphabets keep the Latin name');
  assert.equal(chordLabel('Mod+Digit1', 'win32', new Map([['Digit1', '&']])), 'Ctrl+1');
});

test('the palette form of block keys reads back as chords', () => {
  assert.equal(textChord('Alt+1', 'win32'), 'Alt+Digit1');
  assert.equal(textChord('Ctrl+Alt+N', 'darwin'), 'Mod+Alt+KeyN');
  assert.equal(textChord('Alt+←', 'linux'), 'Alt+ArrowLeft');
  assert.equal(textChord('Ctrl+/', 'win32'), 'Mod+Slash');
  assert.equal(textChord('F5', 'win32'), 'F5');
  assert.equal(textChord('Ping', 'win32'), null);
});

test('typing keys and system chords are refused', () => {
  for (const platform of platforms) {
    for (const chord of ['KeyA', 'Shift+KeyA', 'Enter', 'Shift+Tab', 'PageUp', 'Shift+F10']) assert.ok(refusedChord(chord, platform), chord + ' on ' + platform);
    for (const chord of ['F5', 'Shift+F5', 'Mod+Shift+KeyK', 'Alt+KeyK']) assert.equal(refusedChord(chord, platform), '', chord + ' on ' + platform);
  }
  assert.match(refusedChord('Alt+F4', 'win32'), /Alt\+F4 is used by the system/);
  assert.ok(refusedChord('Mod+Alt+F2', 'linux'));
  assert.ok(refusedChord('Mod+KeyQ', 'darwin'));
  assert.ok(refusedChord('Mod+KeyC', 'darwin'));
  assert.equal(refusedChord('Mod+KeyQ', 'win32'), '');
});

test('chords that terminal programs read are recognised', () => {
  for (const chord of ['Mod+KeyR', 'Mod+KeyC', 'Alt+KeyB', 'Mod+ArrowLeft', 'F3', 'Mod+Space']) assert.equal(terminalChord(chord, 'win32'), true, chord);
  for (const chord of ['Mod+Shift+KeyR', 'Mod+Tab', 'Mod+Comma']) assert.equal(terminalChord(chord, 'win32'), false, chord);
  assert.equal(terminalChord('Mod+KeyR', 'darwin'), false);
  assert.equal(terminalChord('Ctrl+KeyR', 'darwin'), true);
  assert.equal(terminalChord('Ctrl+Tab', 'darwin'), false);
  assert.equal(editingChord('Mod+KeyV'), true);
  assert.equal(editingChord('Mod+Shift+ArrowLeft'), false, 'moving between blocks keeps working from a text field');
});

test('saved shortcuts are validated, and unknown ids are kept', () => {
  const read = custom({ 'tab.new': 'Mod+KeyT', 'tab.rename': null, 'later.action': 'Mod+KeyY', 'zen.toggle': 'KeyA', 'block.close': 'nonsense', 'BAD id': 'F4', 'block.run': 9 });
  assert.deepEqual([...read], [['tab.new', 'Mod+KeyT'], ['tab.rename', null], ['later.action', 'Mod+KeyY']]);
  for (const value of [null, undefined, [], 'x', { version: 2, bindings: { 'tab.new': 'F4' } }, { version: 1 }, { version: 1, bindings: [] }]) assert.equal(readShortcuts(value, 'win32').size, 0);
  assert.equal(readShortcuts(JSON.parse('{"version":1,"bindings":{"__proto__":"F4"}}'), 'win32').size, 0);
  assert.equal(custom({ 'tab.new': 'Alt+F4' }).size, 0, 'a system chord falls back to the default');
});

test('a changed shortcut wins over a default and the loser is named, not dropped', () => {
  const { bindings, chords } = resolveShortcuts(custom({ 'zen.toggle': 'Mod+Shift+KeyT' }), 'win32');
  assert.equal(chords.get('Mod+Shift+KeyT'), 'zen.toggle');
  assert.deepEqual(bindings.get('tab.new'), { chord: 'Mod+Shift+KeyT', clash: 'zen.toggle', changed: false });
  assert.equal(chords.has('Mod+Shift+KeyJ'), false);
  const both = resolveShortcuts(custom({ 'zen.toggle': 'F9', 'tab.new': 'F9' }), 'win32');
  assert.equal(both.chords.get('F9'), 'tab.new', 'the first action in the table keeps a shared key');
  assert.equal(both.bindings.get('zen.toggle').clash, 'tab.new');
});

test('extra zoom keys work with the default only and give way to other actions', () => {
  assert.equal(resolveShortcuts(new Map(), 'win32').chords.get('Mod+NumpadAdd'), 'terminal.zoom-in');
  assert.equal(resolveShortcuts(custom({ 'terminal.zoom-in': 'F9' }), 'win32').chords.has('Mod+NumpadAdd'), false);
  assert.equal(resolveShortcuts(custom({ 'zen.toggle': 'Mod+NumpadAdd' }), 'win32').chords.get('Mod+NumpadAdd'), 'zen.toggle');
});

test('Clear has a default on macOS only', () => {
  assert.equal(resolveShortcuts(new Map(), 'darwin').chords.get('Mod+KeyK'), 'terminal.clear');
  assert.equal(resolveShortcuts(new Map(), 'win32').chords.has('Mod+KeyK'), false);
});

test('a new chord is checked against actions, blocks, programs and the system', () => {
  const now = resolveShortcuts(new Map(), 'win32');
  const fixed = [['Update', 'Git', 'Mod+KeyT'], ['Show Containers', 'Docker', 'Alt+Digit1'], ['Show Board', 'Jira', 'Alt+Digit1']];
  const check = (id, chord) => checkShortcut(id, chord, now, fixed, 'win32');
  assert.deepEqual(check('settings.open', 'Mod+Comma'), { refused: '', taken: undefined, warnings: [] });
  assert.equal(check('settings.open', 'Mod+Shift+KeyD').taken, 'block.split-right');
  assert.equal(check('block.split-right', 'Mod+Shift+KeyD').taken, undefined, 'its own key is not a conflict');
  assert.ok(check('settings.open', 'Alt+F4').refused);
  assert.equal(check('tab.new', 'Mod+KeyT').taken, undefined, 'an app shortcut only covers a block key');
  assert.deepEqual(check('tab.new', 'Mod+KeyT').warnings, ['Programs in the terminal will no longer get Ctrl+T.', 'Git uses Ctrl+T too and will no longer get it.']);
  assert.match(check('tab.new', 'Alt+Digit1').warnings[1], /^Docker, Jira, GitHub and Network use Alt\+1 too/);
  assert.deepEqual(check('terminal.clear', 'Mod+KeyT').warnings.length, 1, 'a terminal shortcut leaves blocks alone');
  assert.match(check('terminal.copy', 'Mod+KeyC').warnings[0], /only while nothing is selected/);
});

test('full screen belongs to the Browser block, with another key on macOS', () => {
  assert.equal(resolveShortcuts(new Map(), 'win32').blocks.get('browser').get('F11'), 'browser.fullscreen');
  assert.equal(resolveShortcuts(new Map(), 'linux').blocks.get('browser').get('F11'), 'browser.fullscreen');
  const mac = resolveShortcuts(new Map(), 'darwin').blocks.get('browser');
  assert.equal(mac.has('F11'), false);
  assert.equal(mac.get('Mod+Shift+Enter'), 'browser.fullscreen');
  const fixed = [['Something', 'Browser', 'F8'], ['Refresh', 'Git', 'F8']];
  const check = chord => checkShortcut('browser.fullscreen', chord, resolveShortcuts(new Map(), 'win32'), fixed, 'win32').warnings;
  assert.deepEqual(check('F4'), [], 'terminals and other blocks keep the key');
  assert.deepEqual(check('F8'), ['Browser uses F8 too and will no longer get it.']);
});

test('blocks share keys with each other and with the terminal, not with the app', () => {
  for (const platform of platforms) {
    const { blocks } = resolveShortcuts(new Map(), platform);
    assert.equal(blocks.get('docker').get('Alt+Digit1'), 'docker.containers');
    assert.equal(blocks.get('jira').get('Alt+Digit1'), 'jira.board');
    assert.equal(blocks.get('git').get('Mod+NumpadEnter'), 'git.commit');
    assert.equal(blocks.get('browser').get('Mod+KeyR'), 'browser.reload');
  }
  const mac = resolveShortcuts(new Map(), 'darwin');
  assert.equal(mac.chords.get('Mod+KeyK'), 'terminal.clear');
  assert.equal(mac.blocks.get('git').get('Mod+KeyK'), 'git.message');
  const now = resolveShortcuts(new Map(), 'win32');
  const check = (id, chord) => checkShortcut(id, chord, now, [], 'win32');
  assert.deepEqual(check('docker.images', 'Mod+KeyT'), { refused: '', taken: undefined, warnings: [] }, 'Git and the terminal keep Ctrl+T');
  assert.equal(check('docker.images', 'Alt+Digit3').taken, 'docker.volumes');
  assert.equal(check('git.log', 'Mod+Shift+KeyD').taken, 'block.split-right');
  assert.ok(check('git.log', 'KeyL').refused);
});

test('an app shortcut covers a block key, which works again afterwards', () => {
  const changes = withChord(new Map(), resolveShortcuts(new Map(), 'win32'), 'tab.new', 'Mod+KeyT', 'win32');
  assert.deepEqual([...changes], [['tab.new', 'Mod+KeyT']], 'nothing is saved for the block');
  const covered = resolveShortcuts(changes, 'win32');
  assert.deepEqual(covered.bindings.get('git.update'), { chord: 'Mod+KeyT', clash: 'tab.new', changed: false });
  assert.equal(covered.blocks.get('git').has('Mod+KeyT'), false);
  const back = withChord(changes, covered, 'tab.new', 'Mod+Shift+KeyT', 'win32');
  assert.equal(back.size, 0);
  assert.equal(resolveShortcuts(back, 'win32').blocks.get('git').get('Mod+KeyT'), 'git.update');
});

test('Replace takes a key from the action that has it and leaves other blocks alone', () => {
  const none = resolveShortcuts(new Map(), 'win32');
  assert.deepEqual([...withChord(new Map(), none, 'docker.images', 'Alt+Digit1', 'win32')], [['docker.containers', null], ['docker.images', 'Alt+Digit1']]);
  const changes = withChord(new Map(), none, 'git.log', 'Mod+Shift+KeyD', 'win32');
  assert.deepEqual([...changes], [['block.split-right', null], ['git.log', 'Mod+Shift+KeyD']]);
  // Taking the key back covers the block's changed key, although it is the default.
  const again = withChord(changes, resolveShortcuts(changes, 'win32'), 'block.split-right', 'Mod+Shift+KeyD', 'win32');
  const now = resolveShortcuts(custom(Object.fromEntries(again)), 'win32');
  assert.equal(now.chords.get('Mod+Shift+KeyD'), 'block.split-right');
  assert.equal(now.bindings.get('git.log').clash, 'block.split-right');
  // An app default added later gives way to a block key the user chose.
  assert.equal(resolveShortcuts(custom({ 'git.log': 'Mod+Shift+KeyD' }), 'win32').bindings.get('block.split-right').clash, 'git.log');
});

test('the page loads the table first and has the Keyboard page', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('core/shortcuts.js') > 0 && html.indexOf('core/shortcuts.js') < html.indexOf('core/chrome.js'));
  for (const id of ['shortcut-query', 'shortcut-reset-all', 'shortcut-status', 'shortcut-list', 'font-note']) assert.match(html, new RegExp('id="' + id + '"'));
  const ids = new Set(shortcutActions.map(action => action.id));
  for (const [, id] of html.matchAll(/data-shortcut="([^"]+)"/g)) assert.ok(ids.has(id), id);
});

test('every action has something to run, and every palette id is in the table', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'core', file), 'utf8');
  const catalog = new Set([...read('chrome.js').matchAll(/^  command\('([^']+)'/gm)].map(match => match[1]));
  const runs = new Set([...read('renderer.js').split('const shortcutRuns = {')[1].split('\n};')[0].matchAll(/^  '([a-z.-]+)': /gm)].map(match => match[1]));
  for (const { id, scope } of shortcutActions) if (!blockScopes[scope]) assert.ok(catalog.has(id) || runs.has(id) || /^block\.focus-\d$/.test(id), id);
  const ids = new Set(shortcutActions.map(action => action.id));
  for (const id of [...catalog, ...runs]) assert.ok(ids.has(id), id);
});

test('every block action is handled by its block', () => {
  const widgets = path.join(__dirname, '..', 'src', 'renderer', 'widgets');
  const files = fs.readdirSync(widgets, { recursive: true }).filter(name => name.endsWith('.js'));
  const source = files.map(name => fs.readFileSync(path.join(widgets, name), 'utf8')).join('\n');
  for (const scope of Object.keys(blockScopes)) assert.ok(source.includes("blockShortcut(event, '" + scope + "')"), scope);
  for (const { id, scope } of shortcutActions) if (blockScopes[scope]) {
    const name = id.slice(scope.length + 1);
    assert.ok(source.includes("'" + id + "'") || source.includes("'" + name + "'") || new RegExp('\\b' + name + ':').test(source), id);
  }
  const ids = new Set(shortcutActions.map(action => action.id));
  for (const [, id] of source.matchAll(/keyed\([^\n]*?, '([a-z]+\.[a-z-]+)'\)/g)) assert.ok(ids.has(id), id);
});
