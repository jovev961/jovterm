// Keyboard shortcuts (docs/plans/TERMINAL-PLAN.md, K1 to K3). One table names every action that can have a
// shortcut, with its default. The key handler in renderer.js, the palette, tooltips, the overview, Browser
// blocks and Settings → Keyboard all read the chords from here, so a changed key shows everywhere.
//
// A chord is text such as `Mod+Shift+KeyP`: modifiers in the order of `chordModifiers`, then the physical key
// (`event.code`). `Mod` is Ctrl on Windows and Linux and Cmd on macOS. `Ctrl` is the Control key on macOS and
// the same as `Mod` elsewhere, so a saved chord means the same thing on every platform.
const chordModifiers = ['Mod', 'Ctrl', 'Alt', 'Shift'];
const chordCodes = /^(?:Key[A-Z]|Digit\d|F(?:[1-9]|1\d|2[0-4])|Numpad(?:\d|Add|Subtract|Multiply|Divide|Decimal|Enter)|Arrow(?:Up|Down|Left|Right)|Tab|Space|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Equal|Minus|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash|IntlRo|IntlYen)$/;

// The blocks with shortcuts of their own, by scope, as people see them named.
const blockScopes = { git: 'Git', docker: 'Docker', github: 'GitHub', jira: 'Jira', network: 'Network', browser: 'Browser', explorer: 'File Explorer', viewer: 'File Viewer' };
const shortcutGroups = ['Tabs and workspaces', 'Blocks', 'Terminal', 'Window and library', ...Object.values(blockScopes)];
const blockActions = (scope, rows) => rows.map(([id, title, chord, more]) =>
  ({ id: scope + '.' + id, group: 4 + Object.keys(blockScopes).indexOf(scope), title: blockScopes[scope] + ': ' + title, chord, scope, ...more }));

// Fields: id (saved, never renamed), group, title, default chord (null: none until the user sets one).
// `scope` is `app` (anywhere, the default), `terminal` (only while a terminal has focus) or a block of `blockScopes`
// (only while that block has focus, so two blocks can use one key). A block's own listener asks `blockShortcut` which
// action a key means, and decides whether it applies there. `darwin` is a different default on macOS. `also` lists extra chords that work while the default is in place and give way to
// any other action. `passes` marks an action that leaves the key to the program when it has nothing to do.
const shortcutActions = [
  { id: 'tab.new', group: 0, title: 'New tab', chord: 'Mod+Shift+KeyT' },
  { id: 'tab.new-terminal', group: 0, title: 'New terminal tab', chord: null },
  { id: 'tab.launchpad', group: 0, title: 'New tab page (launchpad)', chord: null },
  { id: 'tab.claude', group: 0, title: 'New Claude session', chord: null },
  { id: 'tab.rename', group: 0, title: 'Rename tab', chord: 'F2' },
  { id: 'tab.window', group: 0, title: 'Move tab to its own window or back', chord: null },
  { id: 'tab.next', group: 0, title: 'Next tab', chord: 'Ctrl+Tab' },
  { id: 'tab.previous', group: 0, title: 'Previous tab', chord: 'Ctrl+Shift+Tab' },
  { id: 'overview.open', group: 0, title: 'Overview of workspaces and tabs', chord: 'Mod+Shift+KeyO' },
  { id: 'workspace.switch', group: 0, title: 'Switch workspace', chord: null },
  { id: 'workspace.new', group: 0, title: 'New workspace', chord: null },
  { id: 'workspace.close', group: 0, title: 'Close workspace', chord: null },
  { id: 'workspace.edit', group: 0, title: 'Save or edit workspace', chord: null },

  { id: 'block.launcher', group: 1, title: 'Open block launcher', chord: 'Mod+Shift+KeyN' },
  { id: 'block.split-right', group: 1, title: 'Split right', chord: 'Mod+Shift+KeyD' },
  { id: 'block.split-below', group: 1, title: 'Split below', chord: 'Mod+Shift+KeyE' },
  { id: 'block.magnify', group: 1, title: 'Magnify or restore block', chord: 'Mod+Shift+KeyM' },
  { id: 'block.close', group: 1, title: 'Close block', chord: 'Mod+Shift+KeyW' },
  { id: 'block.run', group: 1, title: 'Run or restart block', chord: 'Mod+Shift+KeyR' },
  { id: 'block.actions', group: 1, title: 'Widget actions', chord: null },
  { id: 'block.focus-left', group: 1, title: 'Focus block to the left', chord: 'Mod+Shift+ArrowLeft' },
  { id: 'block.focus-right', group: 1, title: 'Focus block to the right', chord: 'Mod+Shift+ArrowRight' },
  { id: 'block.focus-up', group: 1, title: 'Focus block above', chord: 'Mod+Shift+ArrowUp' },
  { id: 'block.focus-down', group: 1, title: 'Focus block below', chord: 'Mod+Shift+ArrowDown' },
  ...Array.from({ length: 9 }, (_, index) => (
    { id: 'block.focus-' + (index + 1), group: 1, title: 'Focus block ' + (index + 1), chord: 'Mod+Shift+Digit' + (index + 1) })),

  { id: 'terminal.find', group: 2, title: 'Find in terminal', chord: 'Mod+Shift+KeyF' },
  { id: 'terminal.copy', group: 2, title: 'Copy terminal selection', chord: 'Mod+Shift+KeyC', passes: true },
  { id: 'terminal.paste', group: 2, title: 'Paste in terminal', chord: 'Mod+Shift+KeyV', scope: 'terminal' },
  { id: 'terminal.clear', group: 2, title: 'Terminal: Clear', chord: null, darwin: 'Mod+KeyK', scope: 'terminal' },
  { id: 'terminal.previous-command', group: 2, title: 'Terminal: Go to Previous Command', chord: 'Mod+ArrowUp', scope: 'terminal' },
  { id: 'terminal.next-command', group: 2, title: 'Terminal: Go to Next Command', chord: 'Mod+ArrowDown', scope: 'terminal' },
  { id: 'terminal.copy-output', group: 2, title: 'Terminal: Copy Last Command Output', chord: null },
  { id: 'terminal.hints', group: 2, title: 'Terminal: Copy by Label…', chord: 'Mod+Shift+KeyH', scope: 'terminal' },
  { id: 'terminal.zoom-in', group: 2, title: 'Terminal: Zoom In', chord: 'Mod+Equal', scope: 'terminal', also: ['Mod+Shift+Equal', 'Mod+NumpadAdd', 'Mod+Shift+NumpadAdd'] },
  { id: 'terminal.zoom-out', group: 2, title: 'Terminal: Zoom Out', chord: 'Mod+Minus', scope: 'terminal', also: ['Mod+Shift+Minus', 'Mod+NumpadSubtract', 'Mod+Shift+NumpadSubtract'] },
  { id: 'terminal.zoom-reset', group: 2, title: 'Terminal: Reset Zoom', chord: 'Mod+Digit0', scope: 'terminal', also: ['Mod+Shift+Digit0', 'Mod+Numpad0', 'Mod+Shift+Numpad0'] },
  { id: 'terminal.broadcast', group: 2, title: 'Terminal: Type in Several Blocks…', chord: 'Mod+Shift+KeyI' },
  { id: 'terminal.connection', group: 2, title: 'Terminal: Change Connection…', chord: null },
  { id: 'terminal.open-folder', group: 2, title: 'Open terminal in folder', chord: null },

  { id: 'palette.open', group: 3, title: 'Command palette', chord: 'Mod+Shift+KeyP' },
  { id: 'snippets.insert', group: 3, title: 'Insert snippet', chord: 'Mod+Shift+KeyS' },
  { id: 'snippets.manage', group: 3, title: 'Manage snippets', chord: null },
  { id: 'bookmarks.manage', group: 3, title: 'Manage bookmarks', chord: null },
  { id: 'projects.open', group: 3, title: 'Open projects', chord: 'Mod+Shift+KeyG' },
  { id: 'app.start', group: 3, title: 'Start app in this project', chord: null },
  { id: 'projects.manage', group: 3, title: 'Manage projects', chord: null },
  { id: 'commands.manage', group: 3, title: 'Manage saved commands', chord: null },
  { id: 'ssh.manage', group: 3, title: 'Manage SSH profiles', chord: null },
  { id: 'file.open', group: 3, title: 'Open File Viewer', chord: null },
  { id: 'widget-bar.toggle', group: 3, title: 'Toggle widget bar', chord: 'Mod+Shift+KeyB' },
  { id: 'status-bar.toggle', group: 3, title: 'Toggle status bar', chord: null },
  { id: 'zen.toggle', group: 3, title: 'Toggle distraction-free mode', chord: 'Mod+Shift+KeyJ' },
  { id: 'settings.open', group: 3, title: 'Settings', chord: null },

  ...blockActions('git', [
    ['commit', 'Commit', 'Mod+Enter', { also: ['Mod+NumpadEnter'] }],
    ['commit-push', 'Commit and Push', 'Mod+Alt+Enter', { also: ['Mod+Alt+NumpadEnter'] }],
    ['message', 'Write Commit Message', 'Mod+KeyK'],
    ['update', 'Update Project…', 'Mod+KeyT'],
    ['push', 'Push', 'Mod+Shift+KeyK'],
    ['new-branch', 'New Branch…', 'Mod+Alt+KeyN'],
    ['changes', 'Show Changes', 'Alt+Digit0'],
    ['log', 'Show Log', 'Alt+Digit9'],
    ['stashes', 'Show Stashes', 'Alt+Digit8'],
    ['previous-change', 'Previous Change', 'Shift+F7'],
    ['next-change', 'Next Change', 'F7'],
    ['previous-file', 'Previous File', 'Alt+ArrowLeft'],
    ['next-file', 'Next File', 'Alt+ArrowRight'],
    ['open-file', 'Open File', 'F4'],
    ['move-changelist', 'Move to Another Changelist…', 'F6'],
  ]),
  ...blockActions('docker', [
    ['containers', 'Show Containers', 'Alt+Digit1'],
    ['images', 'Show Images', 'Alt+Digit2'],
    ['volumes', 'Show Volumes', 'Alt+Digit3'],
    ['networks', 'Show Networks', 'Alt+Digit4'],
  ]),
  ...blockActions('github', [
    ['pulls', 'Show Pull Requests', 'Alt+Digit1'],
    ['issues', 'Show Issues', 'Alt+Digit2'],
    ['actions', 'Show Actions Runs', 'Alt+Digit3'],
    ['inbox', 'Show Notifications', 'Alt+Digit4'],
    ['new-pull', 'New Pull Request…', 'Mod+Alt+KeyN'],
    ['files', 'Show Files Changed', 'Mod+Alt+KeyF'],
    ['review', 'Submit Review…', 'Mod+Alt+KeyR'],
    ['previous-file', 'Previous Changed File', 'Alt+ArrowUp'],
    ['next-file', 'Next Changed File', 'Alt+ArrowDown'],
  ]),
  ...blockActions('jira', [
    ['board', 'Show Board', 'Alt+Digit1'],
    ['assigned', 'Show Assigned to Me', 'Alt+Digit2'],
    ['reported', 'Show Reported by Me', 'Alt+Digit3'],
    ['project', 'Show a Project', 'Alt+Digit4'],
    ['jql', 'Search with JQL', 'Alt+Digit5'],
    ['new', 'New Work Item…', 'Mod+Alt+KeyN'],
  ]),
  ...blockActions('network', [
    ['ports', 'Show Ports', 'Alt+Digit1'],
    ['connections', 'Show Connections', 'Alt+Digit2'],
    ['interfaces', 'Show Interfaces', 'Alt+Digit3'],
  ]),
  ...blockActions('browser', [
    ['address', 'Open Address…', 'Mod+KeyL'],
    ['find', 'Find in Page', 'Mod+KeyF'],
    ['reload', 'Reload', 'F5', { also: ['Mod+KeyR'] }],
    ['back', 'Back', 'Alt+ArrowLeft'],
    ['forward', 'Forward', 'Alt+ArrowRight'],
    // macOS uses F11 to show the desktop.
    ['fullscreen', 'Full Screen', 'F11', { darwin: 'Mod+Shift+Enter' }],
  ]),
  ...blockActions('explorer', [
    ['filter', 'Filter Files', 'Mod+KeyF'],
    ['back', 'Previous Folder', 'Alt+ArrowLeft'],
    ['transfer', 'Copy to Other Side', 'F5'],
  ]),
  ...blockActions('viewer', [
    ['save', 'Save', 'Mod+KeyS'],
    ['quick-open', 'Quick Open…', 'Mod+KeyP'],
    ['close-file', 'Close File', 'Mod+KeyW'],
    ['next-file', 'Next File', 'Ctrl+PageDown'],
    ['previous-file', 'Previous File', 'Ctrl+PageUp'],
  ]),
];
const shortcutById = new Map(shortcutActions.map(action => [action.id, action]));

// Keys inside a block that cannot be changed: the editor's own, and the ones that finish a form or act on a row.
// A new shortcut that uses one of them says so.
const blockShortcuts = [
  ['Move focused tab', 'Alt+← in Tabs'], ['Move focused tab', 'Alt+→ in Tabs'],
  ['Select all files', 'Ctrl+A in File Explorer'],
  ['Find in file', 'Ctrl+F in File Viewer'], ['Replace in file', 'Ctrl+H in File Viewer'],
  ['Go to line', 'Ctrl+G in File Viewer'], ['Add next match', 'Ctrl+D in File Viewer'], ['Toggle comment', 'Ctrl+/ in File Viewer'],
  ['Save your version', 'Ctrl+S in Git'], ['Apply merge or start rebase', 'Ctrl+Enter in Git'], ['Copy commit hash', 'Ctrl+C in Git'],
  ['Move commit up in a rebase', 'Alt+↑ in Git'], ['Move commit down in a rebase', 'Alt+↓ in Git'],
  ['Post comment', 'Ctrl+Enter in GitHub'], ['Post comment', 'Ctrl+Enter in Jira'], ['Save host', 'Ctrl+S in SSH Hosts'],
];

const namedKeys = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'Page Up', PageDown: 'Page Down',
  Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: '\'', Backquote: '`', Comma: ',', Period: '.', Slash: '/',
  IntlBackslash: '\\', IntlRo: '\\', IntlYen: '¥', NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .', NumpadEnter: 'Num Enter' };

// Puts a chord in its one canonical form for this platform, or returns null when it is not a chord.
function canonicalChord(text, platform) {
  if (typeof text !== 'string' || text.length > 60) return null;
  const held = text.split('+');
  const code = held.pop();
  if (!chordCodes.test(code) || new Set(held).size !== held.length || held.some(name => !chordModifiers.includes(name))) return null;
  const names = new Set(platform === 'darwin' ? held : held.map(name => name === 'Ctrl' ? 'Mod' : name));
  return [...chordModifiers.filter(name => names.has(name)), code].join('+');
}

// The chord of a key event, or null for a lone modifier, an unknown key, or a character typed with AltGr
// (which some systems report as Ctrl+Alt). The Windows and Super keys belong to the system.
function eventChord(event, platform) {
  if (!chordCodes.test(event.code) || event.getModifierState?.('AltGraph')) return null;
  const darwin = platform === 'darwin';
  if (event.metaKey && !darwin) return null;
  const held = { Mod: darwin ? event.metaKey : event.ctrlKey, Ctrl: darwin && event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey };
  return [...chordModifiers.filter(name => held[name]), event.code].join('+');
}

// A key's name as text. `layout` maps codes to what the keyboard prints, so the key a German keyboard labels Z
// reads Z. Letters of other alphabets keep the Latin name, and digits stay digits.
function keyName(code, layout) {
  const letter = /^Key(.)$/.exec(code)?.[1];
  const printed = layout?.get(code);
  if (letter) return /^[a-z]$/i.test(printed || '') ? printed.toUpperCase() : letter;
  if (/^Digit/.test(code)) return code.slice(5);
  if (/^Numpad\d/.test(code)) return 'Num ' + code.slice(6);
  if (printed && [...printed].length === 1 && printed.trim() && /^(?:Equal|Minus|Bracket|Back(?:slash|quote)|Semicolon|Quote|Comma|Period|Slash|Intl)/.test(code)) return printed.toUpperCase();
  return namedKeys[code] || code;
}

function modifierLabel(names, platform) {
  if (platform === 'darwin') return [['Ctrl', '⌃'], ['Alt', '⌥'], ['Shift', '⇧'], ['Mod', '⌘']].filter(([name]) => names.includes(name)).map(([, symbol]) => symbol).join('');
  return names.map(name => (name === 'Mod' ? 'Ctrl' : name) + '+').join('');
}

function chordLabel(chord, platform, layout) {
  if (!chord) return '';
  const held = chord.split('+');
  const code = held.pop();
  return modifierLabel(held, platform) + keyName(code, layout);
}

// Reads the "Ctrl+Alt+N" form `blockShortcuts` uses.
function textChord(text, platform) {
  const held = text.split('+');
  const key = held.pop();
  const code = /^[A-Z]$/.test(key) ? 'Key' + key : /^\d$/.test(key) ? 'Digit' + key : Object.keys(namedKeys).find(name => namedKeys[name] === key) || key;
  return canonicalChord([...held.map(name => name === 'Ctrl' ? 'Mod' : name), code].join('+'), platform);
}

// Why a chord cannot be used at all, or an empty string.
const systemChords = {
  win32: ['Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Mod+Alt+Tab', 'Alt+Space', 'Mod+Alt+Delete'],
  linux: ['Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Alt+Space', 'Mod+Alt+Delete', ...Array.from({ length: 12 }, (_, index) => 'Mod+Alt+F' + (index + 1))],
  darwin: ['Mod+KeyQ', 'Mod+Shift+KeyQ', 'Mod+Ctrl+KeyQ', 'Mod+KeyH', 'Mod+Alt+KeyH', 'Mod+KeyM', 'Mod+Tab', 'Mod+Shift+Tab', 'Mod+Space', 'Mod+Alt+Space', 'Ctrl+Space',
    'Mod+Backquote', 'Mod+Ctrl+KeyF', 'Mod+KeyC', 'Mod+KeyV', 'Mod+KeyX', 'Mod+KeyA', 'Mod+KeyZ', 'Mod+Shift+KeyZ'],
};
function refusedChord(chord, platform) {
  const held = chord.split('+');
  const code = held.pop();
  const label = chordLabel(chord, platform);
  if (!/^F\d/.test(code) && !held.some(name => name !== 'Shift')) {
    return (platform === 'darwin' ? 'Add ⌘, ⌃ or ⌥' : 'Add Ctrl or Alt') + ': on its own, ' + label + ' is needed for typing.';
  }
  if (chord === 'Shift+F10') return label + ' opens menus from the keyboard.';
  if ((systemChords[platform] || systemChords.linux).includes(chord)) return label + ' is used by the system.';
  return '';
}

// Whether programs in a terminal read this chord. Ctrl+Shift (or Cmd) chords do not reach them.
function terminalChord(chord, platform) {
  const held = chord.split('+');
  const code = held.pop();
  const darwin = platform === 'darwin';
  if (darwin && held.includes('Mod')) return false;
  const control = held.includes(darwin ? 'Ctrl' : 'Mod');
  if (control && (code === 'Tab' || (held.includes('Shift') && !darwin))) return false;
  if (/^F\d/.test(code) || held.includes('Alt')) return true;
  return control && /^(?:Key.|Digit[2-8]|Arrow.+|Home|End|Page.+|Insert|Delete|Backspace|Enter|Space|Bracket.+|Backslash|Slash|Minus)$/.test(code);
}

// Keys that edit text. An app shortcut on one of them leaves it alone in a text field outside the terminal.
function editingChord(chord) {
  return /^Mod\+(?:Key[ACVXYZ]|Shift\+KeyZ|ArrowLeft|ArrowRight|Home|End|Backspace|Delete)$/.test(chord) || /^Alt\+(?:ArrowLeft|ArrowRight|Backspace|Delete)$/.test(chord);
}

function defaultChord(action, platform) {
  return canonicalChord(platform === 'darwin' && action.darwin ? action.darwin : action.chord, platform);
}

// The saved `keybindings` value: `{ version: 1, bindings: { id: chord | null } }`, holding only changes. Ids this
// version does not know are kept for the one that does; a chord that is not valid here falls back to the default.
const maxSavedShortcuts = 500;
function readShortcuts(value, platform) {
  const custom = new Map();
  if (value?.version !== 1 || !value.bindings || typeof value.bindings !== 'object' || Array.isArray(value.bindings)) return custom;
  for (const [id, saved] of Object.entries(value.bindings).slice(0, maxSavedShortcuts)) {
    if (!/^[a-z][a-z0-9.-]{0,59}$/.test(id)) continue;
    const chord = saved === null ? null : canonicalChord(saved, platform);
    if (saved !== null && (!chord || refusedChord(chord, platform))) continue;
    custom.set(id, chord);
  }
  return custom;
}

const scopeOf = action => action.scope || 'app';
const inBlock = action => Object.hasOwn(blockScopes, scopeOf(action));

// Whether two actions can be reached by the same key press. Two blocks never have focus together, and neither do
// a terminal and a block.
function scopesOverlap(first, second) {
  const [one, other] = [scopeOf(first), scopeOf(second)];
  return one === other || one === 'app' || other === 'app';
}

// Gives every action its chord. Changed shortcuts are placed first, so a default that a later version adds
// never takes a key the user chose. An action whose key is taken keeps it in `chord` but names the winner in
// `clash` and does not answer to it. `chords` maps each working app and terminal chord to its action, and `blocks`
// holds the same map for each block.
function resolveShortcuts(custom, platform) {
  const bindings = new Map();
  const chords = new Map();
  const blocks = new Map(Object.keys(blockScopes).map(scope => [scope, new Map()]));
  const owner = (action, chord) => [chords, ...blocks.values()].map(map => map.get(chord)).find(id => id && scopesOverlap(action, shortcutById.get(id)));
  // A terminal and an app action share one map, where the first keeps the key.
  const put = (action, chord) => (inBlock(action) ? blocks.get(action.scope) : chords).set(chord, action.id);
  const place = (action, chord) => {
    const clash = chord ? owner(action, chord) : undefined;
    if (chord && !clash) put(action, chord);
    bindings.set(action.id, { chord, clash, changed: chord !== defaultChord(action, platform) });
  };
  for (const action of shortcutActions) if (custom.has(action.id)) place(action, custom.get(action.id));
  for (const action of shortcutActions) if (!custom.has(action.id)) place(action, defaultChord(action, platform));
  for (const action of shortcutActions) {
    const { changed, clash } = bindings.get(action.id);
    if (changed || clash) continue;
    for (const extra of action.also || []) {
      const chord = canonicalChord(extra, platform);
      if (!owner(action, chord)) put(action, chord);
    }
  }
  return { bindings, chords, blocks };
}

// The other actions that answer to a chord where this one would.
function chordHolders(id, chord, { bindings }) {
  const action = shortcutById.get(id);
  return [...bindings].filter(([other, binding]) => other !== id && chord && binding.chord === chord && !binding.clash && scopesOverlap(action, shortcutById.get(other)))
    .map(([other]) => shortcutById.get(other));
}

// An app shortcut may cover a block's key: the block's action keeps its key for later and says who has it now.
const covers = (action, other) => !inBlock(action) && inBlock(other);

// What giving `chord` to an action would mean: `refused` (it cannot be used), `taken` (the action that has it now)
// and `warnings` (it works, at a cost). `fixed` lists the blocks' unchangeable keys as [title, block, chord].
function checkShortcut(id, chord, current, fixed, platform, layout) {
  const refused = refusedChord(chord, platform);
  if (refused) return { refused, warnings: [] };
  const label = chordLabel(chord, platform, layout);
  const action = shortcutById.get(id);
  const holders = chordHolders(id, chord, current);
  const taken = holders.find(other => !covers(action, other))?.id;
  const warnings = [];
  if (!inBlock(action) && terminalChord(chord, platform)) {
    if (action.passes) warnings.push('Programs in the terminal get ' + label + ' only while nothing is selected.');
    else warnings.push('Programs in the terminal will no longer get ' + label + '.');
  }
  const reaches = block => inBlock(action) ? block === blockScopes[action.scope] : action.scope !== 'terminal';
  const blocks = [...new Set([
    ...fixed.filter(([, block, key]) => key === chord && reaches(block)).map(([, block]) => block),
    ...holders.filter(other => covers(action, other)).map(other => blockScopes[other.scope]),
  ])];
  if (blocks.length) {
    const names = blocks.length > 1 ? blocks.slice(0, -1).join(', ') + ' and ' + blocks.at(-1) : blocks[0];
    warnings.push(names + (blocks.length > 1 ? ' use ' : names === 'Tabs' ? ' use ' : ' uses ') + label + ' too and will no longer get it.');
  }
  return { refused: '', taken, warnings };
}

// The saved changes after an action gets a chord (null: none). An action that had it loses it, unless it is a
// block's and the new owner is an app action, which only covers it.
function withChord(custom, current, id, chord, platform) {
  const next = new Map(custom);
  const action = shortcutById.get(id);
  const holders = chordHolders(id, chord, current);
  for (const other of holders) {
    if (covers(action, other)) continue;
    if (defaultChord(other, platform) === null) next.delete(other.id);
    else next.set(other.id, null);
  }
  // A default is saved too when a block's changed key would otherwise win over it.
  const contested = holders.some(other => covers(action, other) && custom.has(other.id));
  if (chord === defaultChord(action, platform) && !contested) next.delete(id);
  else next.set(id, chord);
  return next;
}

// The parts below run in the window only.

let customShortcuts = new Map();
let shortcuts = { bindings: new Map(), chords: new Map(), blocks: new Map() };
let keyboardLayout;

function shortcutText(id) {
  const binding = shortcuts.bindings.get(id);
  return binding && !binding.clash ? chordLabel(binding.chord, platform, keyboardLayout) : '';
}

// Text with an action's keys in parentheses, or without them when it has none.
function withShortcut(text, id) {
  const keys = shortcutText(id);
  return keys ? text + ' (' + keys + ')' : text;
}

function shortcutFor(event) {
  const chord = eventChord(event, platform);
  return chord && shortcuts.chords.get(chord);
}

// The action a key means inside a block, or undefined. In a text field, keys that edit text stay with the field;
// Alt with an arrow moves by word on macOS only.
function blockShortcut(event, scope) {
  const chord = eventChord(event, platform);
  const id = chord && shortcuts.blocks.get(scope)?.get(chord);
  if (!id) return undefined;
  if (editingChord(chord) && (mac || chord.startsWith('Mod+')) && event.target?.closest?.('input, textarea, [contenteditable], .monaco-editor')) return undefined;
  return id;
}

// An action's keys for the palette, with the block they work in.
function paletteKeys(id) {
  const keys = shortcutText(id);
  const block = blockScopes[shortcutById.get(id).scope];
  return keys && block ? keys + ' in ' + block : keys;
}

// `blockShortcuts` as [title, block, chord].
function fixedShortcuts() {
  return blockShortcuts.flatMap(([title, text]) => {
    const [, keys, block] = /^(\S+) in (.+)$/.exec(text) || [];
    const chord = keys && textChord(keys, platform);
    return chord ? [[title, block, chord]] : [];
  });
}

// The chords that go to the window while a web page has focus: the app's, except copying and text editing, and
// the Browser block's own.
function pageShortcuts() {
  const own = [...shortcuts.blocks.get('browser')].filter(([, id]) => !pageCommands[id]);
  return [...[...shortcuts.chords].filter(([chord, id]) => id !== 'terminal.copy' && shortcutById.get(id).scope !== 'terminal' && !editingChord(chord)), ...own].map(([chord]) => chord);
}

// The Browser block's keys that act on the page, which keeps the focus.
const pageCommands = { 'browser.back': 'back', 'browser.forward': 'forward', 'browser.reload': 'reload' };
function pageKeys() {
  return Object.fromEntries([...shortcuts.blocks.get('browser')].filter(([, id]) => pageCommands[id]).map(([chord, id]) => [chord, pageCommands[id]]));
}

function applyShortcuts() {
  shortcuts = resolveShortcuts(customShortcuts, platform);
  const key = $('command-center-key');
  key.textContent = shortcutText('palette.open');
  key.hidden = !key.textContent;
  const zoom = ['terminal.zoom-in', 'terminal.zoom-out', 'terminal.zoom-reset'].map(shortcutText);
  $('font-note').textContent = zoom.every(Boolean) ? zoom[0] + ' and ' + zoom[1] + ' change one block\'s size until it closes; ' + zoom[2] + ' resets it.'
    : 'Zoom In and Zoom Out in the command palette change one block\'s size until it closes.';
  renderBroadcastStatus();
  window.jov.browserShortcuts(pageShortcuts(), pageKeys()).catch(report);
}

function storeShortcuts(next) {
  customShortcuts = next;
  try {
    if (next.size) localStorage.setItem('keybindings', JSON.stringify({ version: 1, bindings: Object.fromEntries(next) }));
    else localStorage.removeItem('keybindings');
  } catch (error) { report(error); }
  applyShortcuts();
}

function setShortcut(id, chord) {
  storeShortcuts(withChord(customShortcuts, shortcuts, id, chord, platform));
}

// Settings → Keyboard. One row records at a time; a chord that needs a decision waits in that row's note.
let recording;

function shortcutRow(action) {
  const { chord, changed, clash } = shortcuts.bindings.get(action.id);
  const row = uiElement('li', 'shortcut-row');
  row.dataset.id = action.id;
  // Under a block's own heading its name is not repeated.
  const text = uiElement('span', 'shortcut-title', inBlock(action) ? action.title.slice(blockScopes[action.scope].length + 2) : action.title);
  const keys = button('', () => recordShortcut(row), 'Change shortcut for ' + action.title);
  keys.className = 'shortcut-key';
  delete keys.dataset.tooltip;
  const label = chordLabel(chord, platform, keyboardLayout);
  keys.append(label ? uiElement('kbd', '', label) : uiElement('span', 'shortcut-none', 'Not set'));
  keys.setAttribute('aria-label', action.title + ': ' + (label || 'not set') + '. Change shortcut');
  const reset = iconButton('undo', 'Reset ' + action.title + ' to ' + (chordLabel(defaultChord(action, platform), platform, keyboardLayout) || 'not set'), () => resetShortcut(row));
  reset.className = 'shortcut-reset';
  reset.hidden = !changed;
  const note = uiElement('div', 'shortcut-note');
  note.setAttribute('aria-live', 'polite');
  if (clash) {
    row.dataset.clash = '';
    note.textContent = 'Not working: ' + shortcutById.get(clash).title + ' uses these keys.';
  }
  row.append(text, reset, keys, note);
  row.addEventListener('keydown', event => recordKey(row, event));
  row.addEventListener('focusout', event => { if (recording?.row === row && !row.contains(event.relatedTarget)) stopRecording(); });
  return row;
}

function renderShortcuts(focusId) {
  recording = undefined;
  const words = $('shortcut-query').value.toLowerCase().trim().split(/\s+/);
  const matches = (...texts) => {
    const text = texts.join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  };
  const list = $('shortcut-list');
  const sections = [];
  const section = (title, rows, note) => {
    if (!rows.length) return;
    const items = uiElement('ul', 'shortcut-rows');
    items.setAttribute('aria-label', title);
    items.append(...rows);
    sections.push(uiElement('h4', '', title), ...(note ? [uiElement('p', 'form-note', note)] : []), items);
  };
  const blockNote = 'These work while the block has focus.';
  shortcutGroups.forEach((title, group) => section(title, shortcutActions
    .filter(action => action.group === group && matches(title, action.title, chordLabel(shortcuts.bindings.get(action.id).chord, platform, keyboardLayout)))
    .map(shortcutRow), group > 3 ? blockNote : ''));
  const fixed = [...fixedShortcuts().map(([title, block, chord]) => [title, block, chordLabel(chord, platform, keyboardLayout)]),
    ...(mac ? [['Copy, paste', 'Terminal', '⌘C / ⌘V']] : [])];
  section('Inside a block', fixed.filter(row => matches('inside a block', ...row)).map(([title, block, keys]) => {
    const row = uiElement('li', 'shortcut-row');
    row.append(uiElement('span', 'shortcut-title', title), uiElement('small', 'shortcut-block', block), uiElement('kbd', '', keys));
    return row;
  }), 'These also work while that block has focus. They belong to its editor, forms and lists and cannot be changed.');
  if (!sections.length) sections.push(uiElement('p', 'library-empty', 'No action or key matches.'));
  list.replaceChildren(...sections);
  $('shortcut-reset-all').disabled = !shortcutActions.some(action => shortcuts.bindings.get(action.id).changed);
  if (focusId) list.querySelector('[data-id="' + focusId + '"] .shortcut-key')?.focus({ preventScroll: true });
}

function shortcutNote(row, text, tone = '') {
  const note = row.querySelector('.shortcut-note');
  note.replaceChildren(text);
  note.dataset.tone = tone;
  return note;
}

function recordShortcut(row) {
  if (recording?.row === row) return stopRecording(true);
  stopRecording();
  shortcutStatus('');
  recording = { row };
  const keys = row.querySelector('.shortcut-key');
  keys.setAttribute('data-recording', '');
  keys.replaceChildren('Press keys…');
  shortcutNote(row, 'Escape cancels and Backspace removes the shortcut. If nothing appears, another program may be using the keys.');
  refreshKeyboardLayout();
}

function stopRecording(focus = false) {
  if (!recording) return;
  const { row } = recording;
  recording = undefined;
  const next = shortcutRow(shortcutById.get(row.dataset.id));
  row.replaceWith(next);
  if (focus) next.querySelector('.shortcut-key').focus({ preventScroll: true });
}

function recordKey(row, event) {
  if (recording?.row !== row) return;
  if (event.code === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    return stopRecording(true);
  }
  // Once a chord waits for a decision, its buttons take the keys.
  if (!event.target.matches('.shortcut-key')) return;
  const held = event.ctrlKey || event.altKey || event.metaKey;
  if (event.code === 'Tab' && !held) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (event.code === 'Backspace' && !held && !event.shiftKey) return applyChord(row, null);
  const chord = eventChord(event, platform);
  if (chord) return offerChord(row, chord);
  if (event.metaKey && !mac && !/^(?:Meta|OS)/.test(event.code)) return shortcutNote(row, 'Shortcuts with the ' + (platform === 'win32' ? 'Windows' : 'Super') + ' key belong to the system.', 'error');
  const names = [['Mod', mac ? event.metaKey : event.ctrlKey], ['Ctrl', mac && event.ctrlKey], ['Alt', event.altKey], ['Shift', event.shiftKey]].filter(([, down]) => down).map(([name]) => name);
  if (names.length) row.querySelector('.shortcut-key').replaceChildren(uiElement('kbd', '', modifierLabel(names, platform) + '…'));
}

// Whether a block's changed shortcut sits on a default the user wants back.
function contestedDefault(id, chord) {
  return chordHolders(id, chord, shortcuts).some(other => covers(shortcutById.get(id), other) && shortcuts.bindings.get(other.id).changed);
}

// Saves a chord that is free. One that is taken or has a cost is explained first, with the choice to go on.
function offerChord(row, chord) {
  const { id } = row.dataset;
  const { refused, taken, ...found } = checkShortcut(id, chord, shortcuts, fixedShortcuts(), platform, keyboardLayout);
  const warnings = chord === defaultChord(shortcutById.get(id), platform) && !contestedDefault(id, chord) ? [] : found.warnings;
  row.querySelector('.shortcut-key').replaceChildren(uiElement('kbd', '', chordLabel(chord, platform, keyboardLayout)));
  if (refused) return shortcutNote(row, refused, 'error');
  // Keeping the key an action already has needs no question.
  if (chord === shortcuts.bindings.get(id).chord && !shortcuts.bindings.get(id).clash) return stopRecording(true);
  if (!taken && !warnings.length) return applyChord(row, chord);
  const text = [taken ? 'Already used by ' + shortcutById.get(taken).title + '.' : '', ...warnings].filter(Boolean).join(' ');
  const note = shortcutNote(row, uiElement('span', '', text), 'warning');
  const actions = uiElement('span', 'shortcut-choices');
  const accept = button(taken ? 'Replace' : 'Use Anyway', () => applyChord(row, chord));
  accept.classList.add('primary');
  actions.append(button('Cancel', () => stopRecording(true)), accept);
  note.append(actions);
  accept.scrollIntoView({ block: 'nearest' });
}

function applyChord(row, chord) {
  const { id } = row.dataset;
  const before = shortcuts.bindings;
  recording = undefined;
  setShortcut(id, chord);
  renderShortcuts(id);
  const lost = [...before].find(([other, binding]) => other !== id && binding.chord && !binding.clash && !shortcuts.bindings.get(other).chord)?.[0];
  const title = shortcutById.get(id).title;
  shortcutStatus((chord ? title + ' is now ' + shortcutText(id) + '.' : title + ' has no shortcut.') + (lost ? ' ' + shortcutById.get(lost).title + ' has none.' : ''));
}

function checkTaken(action, chord) {
  return contestedDefault(action.id, chord) || chordHolders(action.id, chord, shortcuts).some(other => !covers(action, other));
}

// Reset gives the default back, asking first when another action uses those keys now.
function resetShortcut(row) {
  const action = shortcutById.get(row.dataset.id);
  const chord = defaultChord(action, platform);
  const taken = checkTaken(action, chord);
  if (!taken) return applyChord(row, chord);
  stopRecording();
  recording = { row };
  offerChord(row, chord);
  row.querySelector('.shortcut-choices button')?.focus({ preventScroll: true });
}

function shortcutStatus(text, action) {
  const status = $('shortcut-status');
  status.replaceChildren(text);
  if (action) status.append(action);
}

function resetAllShortcuts() {
  const before = customShortcuts;
  stopRecording();
  // Entries of another version stay; this only resets the actions listed here.
  storeShortcuts(new Map([...before].filter(([id]) => !shortcutById.has(id))));
  renderShortcuts();
  const undo = button('Undo', () => {
    storeShortcuts(before);
    renderShortcuts();
    shortcutStatus('Your shortcuts are back.');
    $('shortcut-query').focus();
  });
  shortcutStatus('All shortcuts are back to their defaults.', undo);
  undo.focus();
}

// The key names follow the keyboard layout. Chromium reports the layout on request, not when it changes.
async function refreshKeyboardLayout() {
  try { keyboardLayout = await navigator.keyboard?.getLayoutMap(); } catch { keyboardLayout = undefined; }
}

function initShortcuts() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem('keybindings')); } catch {}
  customShortcuts = readShortcuts(saved, platform);
  applyShortcuts();
  refreshKeyboardLayout().then(applyShortcuts);
  $('shortcut-query').oninput = () => { shortcutStatus(''); renderShortcuts(); };
  $('shortcut-reset-all').onclick = resetAllShortcuts;
  $('preferences').addEventListener('close', () => { stopRecording(); shortcutStatus(''); });
}

if (typeof module !== 'undefined') module.exports = { shortcutActions, shortcutGroups, canonicalChord, eventChord, chordLabel, textChord, refusedChord, terminalChord, editingChord, defaultChord, readShortcuts, resolveShortcuts, checkShortcut, withChord, blockScopes };
