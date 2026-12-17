'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { editorColor, editorTheme, fileReadOnlyReason, editorIntelligenceConfig, languageForName, editorLanguage } = require('../src/renderer/widgets/file-editor');

// The tokens of each theme as style.css declares them: the dark root, then a theme's own overrides.
function themeTokens(theme) {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
  const block = selector => {
    const start = css.indexOf(selector + ' {');
    if (start < 0) return {};
    const body = css.slice(start, css.indexOf('}', start));
    return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
  };
  const tokens = { ...block(':root'), ...(theme === 'dark' ? {} : block(`:root[data-theme="${theme}"]`)) };
  return name => tokens[name] || '';
}

test('colors become Monaco hex colors, with alpha, and anything else is refused', () => {
  assert.equal(editorColor('#abc'), '#aabbcc');
  assert.equal(editorColor('#16171C'), '#16171c');
  assert.equal(editorColor(' #16171c ', '47'), '#16171c47');
  assert.equal(editorColor('#747e9c55'), '#747e9c55');
  assert.equal(editorColor('#747e9cff', '80'), '#747e9c80');
  assert.equal(editorColor('#ffffff00', 'ff'), '#ffffff00');
  assert.equal(editorColor('color-mix(in srgb, red 5%, blue)'), undefined);
  assert.equal(editorColor('var(--teal)'), undefined);
  assert.equal(editorColor(''), undefined);
  assert.equal(editorColor('#12345'), undefined);
});

test('every theme gives a complete editor theme from its tokens', () => {
  for (const [theme, dark] of [['dark', true], ['light', false], ['midnight', true]]) {
    const tokens = themeTokens(theme);
    const result = editorTheme(tokens, dark);
    assert.equal(result.base, dark ? 'vs-dark' : 'vs');
    assert.equal(result.inherit, true);
    for (const [key, value] of Object.entries(result.colors)) assert.match(value, /^#[0-9a-f]{6}([0-9a-f]{2})?$/, theme + ' ' + key);
    assert.equal(result.colors['editor.background'], editorColor(tokens('bg')), theme);
    assert.equal(result.colors['editor.foreground'], editorColor(tokens('fg')), theme);
    assert.equal(result.colors['editorCursor.foreground'], editorColor(tokens('accent')), theme);
    assert.equal(result.colors['editor.selectionBackground'], editorColor(tokens('accent')) + '47', theme);
    for (const rule of result.rules) if (rule.foreground) assert.match(rule.foreground, /^[0-9a-f]{6}$/, theme + ' ' + rule.token);
    assert.ok(result.rules.some(rule => rule.token === 'keyword' && rule.foreground === editorColor(tokens('ansi-magenta')).slice(1)), theme);
  }
});

test('over a background image the text area is transparent', () => {
  const result = editorTheme(themeTokens('dark'), true, true);
  assert.match(result.colors['editor.background'], /00$/);
  assert.match(result.colors['editorGutter.background'], /00$/);
});

test('read-only reasons follow the file and Follow end of file', () => {
  assert.equal(fileReadOnlyReason(null), '');
  assert.equal(fileReadOnlyReason({ hex: '00' }), '');
  assert.equal(fileReadOnlyReason({ text: 'a', editable: true }), '');
  assert.match(fileReadOnlyReason({ text: 'a', editable: true }, true), /Follow end of file/);
  assert.match(fileReadOnlyReason({ text: 'a', editable: false, offset: 10, truncated: true }), /part of a large file/);
  assert.match(fileReadOnlyReason({ text: 'a', editable: false, offset: 0, truncated: true }), /part of a large file/);
  assert.match(fileReadOnlyReason({ text: 'a', editable: false, offset: 0, truncated: false, encoding: 'windows-1252' }), /not valid UTF-8/);
  assert.equal(fileReadOnlyReason({ text: 'a', editable: false, offset: 0, truncated: false, encoding: 'utf8' }), 'This file is read only.');
});

test('a file name picks its language: exact names first, then the longest extension', () => {
  const languages = [
    { id: 'plaintext', extensions: ['.txt'] },
    { id: 'typescript', extensions: ['.ts', '.tsx', '.cts', '.mts'] },
    { id: 'javascript', extensions: ['.js', '.cjs', '.mjs', '.jsx'], filenames: ['jakefile'] },
    { id: 'json', extensions: ['.json', '.jsonc'] },
    { id: 'dockerfile', extensions: ['.dockerfile'], filenames: ['Dockerfile'] },
    { id: 'jov-plain-typescript', extensions: ['.ts'] },
    { id: 'shorter', extensions: ['.d.ts'] },
  ];
  assert.equal(languageForName('app.TS', languages), 'typescript');
  assert.equal(languageForName('types.d.ts', languages), 'shorter');
  assert.equal(languageForName('main.cjs', languages), 'javascript');
  assert.equal(languageForName('Dockerfile', languages), 'dockerfile');
  assert.equal(languageForName('jakefile', languages), 'javascript');
  assert.equal(languageForName('tsconfig.json', languages), 'json');
  assert.equal(languageForName('README', languages), 'plaintext');
  assert.equal(languageForName('', languages), 'plaintext');
});

test('with Code intelligence off, languages with a service use their plain twin', () => {
  for (const id of ['typescript', 'javascript', 'css', 'scss', 'less', 'html']) {
    assert.equal(editorLanguage(id, false), 'jov-plain-' + id);
    assert.equal(editorLanguage(id, true), id);
  }
  for (const id of ['json', 'python', 'plaintext', 'markdown']) {
    assert.equal(editorLanguage(id, false), id);
    assert.equal(editorLanguage(id, true), id);
  }
});

test('Code intelligence switches popups and the JSON service, never JSON highlighting', () => {
  const off = editorIntelligenceConfig(false);
  const on = editorIntelligenceConfig(true);
  assert.equal(off.editor.quickSuggestions, false);
  assert.equal(off.editor.wordBasedSuggestions, 'off');
  assert.equal(off.editor.hover.enabled, false);
  assert.equal(on.editor.quickSuggestions, true);
  assert.equal(on.editor.hover.enabled, true);
  assert.equal(off.json.tokens, true);
  assert.equal(on.json.tokens, true);
  assert.ok(Object.entries(off.json).every(([key, value]) => key === 'tokens' || value === false));
  assert.ok(Object.values(on.json).every(Boolean));
  assert.deepEqual(on.ignoredCodes, [2307, 2792, 7016]);
});
