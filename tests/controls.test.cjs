'use strict';
// The shared controls (docs/DESIGN.md, Controls): the search field, and text contrast on keys and wells.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const chrome = read('src/renderer/core/chrome.js');
const css = read('src/renderer/style.css');

function makeSearch(options) {
  const node = (tag, name = '') => ({
    tag, className: name, children: [], attributes: {}, events: [], value: '',
    append(...items) { this.children.push(...items); },
    setAttribute(key, value) { this.attributes[key] = value; },
    dispatchEvent(event) { this.events.push(event); },
    focus() { this.focused = true; },
  });
  const context = vm.createContext({
    uiElement: node, icon: name => node('svg', name), Event: class { constructor(type, init) { this.type = type; this.bubbles = init?.bubbles; } },
    iconButton: (name, label, click) => Object.assign(node('button'), { label, click }),
  });
  const start = chrome.indexOf('function uiSearch(');
  assert.ok(start > 0);
  const end = /\r?\n\}\r?\n/.exec(chrome.slice(start));
  vm.runInContext(chrome.slice(start, start + end.index + end[0].length) + '\nthis.uiSearch = uiSearch;', context);
  return context.uiSearch(options);
}

test('the shared search field names its input and clears it with one event, keeping the focus', () => {
  const search = makeSearch({ name: 'hosts', label: 'Filter SSH hosts', placeholder: 'Filter hosts' });
  assert.equal(search.input.type, 'search');
  assert.equal(search.input.name, 'hosts');
  assert.equal(search.input.placeholder, 'Filter hosts');
  assert.equal(search.input.attributes['aria-label'], 'Filter SSH hosts');
  const clear = search.children.at(-1);
  assert.equal(clear.label, 'Clear Search');
  search.input.value = 'build';
  clear.click();
  assert.equal(search.input.value, '');
  assert.deepEqual(search.input.events.map(event => [event.type, event.bubbles]), [['input', true]]);
  assert.equal(search.input.focused, true);
});

test('a filter joins the search field in front of it', () => {
  const filter = { tag: 'select' };
  const joined = makeSearch({ name: 'q', filter });
  assert.equal(joined.children[0], filter);
  assert.equal(joined.children.length, 3);
  assert.equal(makeSearch({ name: 'q' }).children.length, 2);
});

test('every block builds its header search with uiSearch', () => {
  const folder = path.join(__dirname, '..', 'src/renderer/widgets');
  for (const file of fs.readdirSync(folder, { recursive: true }).filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(folder, file), 'utf8'), /uiElement\([^)]*'pane-search'/, file);
  }
});

// Tokens, evaluated from style.css: hex colours, var() and color-mix(in srgb, …).
function tokens(selector) {
  const from = css.indexOf(selector + ' {');
  assert.ok(from >= 0, selector);
  const body = css.slice(from, css.indexOf('}', from));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
}
const channels = hex => {
  const digits = hex.length < 6 ? [...hex].map(digit => digit + digit).join('') : hex;
  return [0, 2, 4, 6].map(at => at < digits.length ? parseInt(digits.slice(at, at + 2), 16) / 255 : 1);
};
function color(text, theme) {
  const value = text.trim();
  if (value === 'transparent') return [0, 0, 0, 0];
  if (value.startsWith('#')) return channels(value.slice(1));
  if (value.startsWith('var(')) return color(theme[value.slice(6, -1)], theme);
  assert.ok(value.startsWith('color-mix(in srgb,'), value);
  const parts = [''];
  let depth = 0;
  for (const char of value.slice(value.indexOf(',') + 1, -1)) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (char === ',' && !depth) parts.push(''); else parts[parts.length - 1] += char;
  }
  const [, first, share] = /^(.*)\s+([\d.]+)%$/.exec(parts[0].trim());
  return blend(color(first, theme), color(parts[1], theme), share / 100);
}
// color-mix in srgb, with premultiplied alpha.
function blend(a, b, share) {
  const alpha = a[3] * share + b[3] * (1 - share);
  return [0, 1, 2].map(at => alpha ? (a[at] * a[3] * share + b[at] * b[3] * (1 - share)) / alpha : 0).concat(alpha);
}
const luminance = rgb => rgb.slice(0, 3).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at], 0);
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

test('text on keys and wells keeps 4.5:1 in every theme and accent', () => {
  const base = tokens(':root');
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    for (const accent of [theme.accent, theme.teal, theme.violet]) {
      const used = { ...theme, accent };
      const paint = token => color(`var(--${token})`, used);
      const check = (text, fill, label) => {
        const ratio = contrast(text, fill);
        assert.ok(ratio >= 4.5, `${name} ${accent} ${label}: ${ratio.toFixed(2)}`);
      };
      check(paint('fg'), paint('cap'), 'plain button');
      check(paint('fg'), blend(paint('accent'), paint('cap-hover'), parseFloat(theme['cap-light']) / 100), 'plain button under the light');
      check(paint('fg'), blend(paint('danger'), paint('cap-hover'), parseFloat(theme['cap-light']) / 100), 'dangerous button under the light');
      check(paint('danger'), paint('cap'), 'dangerous button');
      check(paint('on-accent'), paint('accent'), 'main button');
      check(paint('muted'), paint('well'), 'placeholder');
      check(paint('muted'), paint('well-hover'), 'placeholder, hovered');
      check(paint('fg'), paint('well'), 'field text');
      check(paint('muted'), paint('cap'), 'detail on a selected row');
      check(paint('muted'), paint('side'), 'Settings category');
      check(paint('fg'), blend(paint('fg'), paint('surface'), 0.15), 'quiet button, pressed');
      for (const share of [0.17, 0.26]) {
        const row = blend(paint('accent'), paint('surface'), share);
        check(paint('fg'), row, 'current choice in a menu');
        check(blend(paint('fg'), paint('muted'), 0.55), row, 'detail of the current choice in a menu');
      }
    }
  }
});

test('the Find result and the labels of the command cards keep 4.5:1, and their buttons 3:1, in every theme', () => {
  const base = tokens(':root');
  const share = name => {
    const rule = css.slice(css.indexOf('    .terminal .command-' + name));
    return parseFloat(/var\(--card-foreground\) ([\d.]+)%/.exec(rule)[1]) / 100;
  };
  const cap = parseFloat(/--card-cap: color-mix\(in srgb, var\(--card-foreground\) ([\d.]+)%/.exec(css)[1]) / 100;
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    const paint = token => color(`var(--${token})`, theme);
    const least = (text, fill, floor, label) => assert.ok(contrast(text, fill) >= floor, `${name} ${label}: ${contrast(text, fill).toFixed(2)}`);
    for (const well of ['well', 'well-hover']) {
      least(paint('muted'), paint(well), 4.5, 'match found');
      least(paint('danger'), paint(well), 4.5, 'no matches');
    }
    const fill = amount => blend(paint('fg'), paint('bg'), amount);
    for (const tone of ['ansi-green', 'ansi-red']) {
      const status = blend(paint(tone), paint('fg'), 0.82);
      least(status, paint('bg'), 4.5, tone + ' on the card');
      least(status, fill(share('sticky {')), 4.5, tone + ' on the sticky line');
      least(status, fill(share('sticky:hover')), 4.5, tone + ' on the sticky line, hovered');
    }
    least(paint('fg'), fill(cap), 3, 'card button');
    least(paint('fg'), fill(share('tool:hover')), 3, 'card button, hovered');
  }
});

test('Run, Restart and Connect are shared keys that stay bright beside dimmed header tools', () => {
  assert.equal((css.match(/button\.pane-restart(?=\)? \{)/g) || []).length >= 2, true);
  assert.match(css, /> \.pane-bar > \.pane-actions > :not\(\.pane-restart\) \{ opacity: \.45; \}/);
  assert.doesNotMatch(css, /\.serial-block \.pane-restart/);
  const html = read('src/renderer/index.html');
  assert.doesNotMatch(html, /<input id="query"/);
  assert.match(read('src/renderer/core/renderer.js'), /uiSearch\(\{ name: 'query'/);
});

test('a selected tab reads on its key, and every workspace and tab color shows on it and on the row', () => {
  const base = tokens(':root');
  const names = attribute => [...css.matchAll(new RegExp(`^\\[data-${attribute}="(\\w+)"\\]`, 'gm'))].map(match => match[1]);
  const ink = /--tint-ink: ([^;]+);/.exec(css)[1];
  assert.ok(names('color').length >= 5 && names('background').length >= 5);
  for (const name of ['dark', 'light', 'midnight']) {
    const root = `:root[data-theme="${name}"]`;
    const theme = { ...base, ...(name === 'dark' ? {} : tokens(root)) };
    const lines = { accent: 'var(--accent)' };
    for (const color of names('color')) lines[color] = tokens(`[data-color="${color}"]`).swatch;
    for (const tint of names('background')) {
      const own = `${root} [data-background="${tint}"]`;
      const { tint: value } = tokens(css.includes(own + ' {') ? own : `\n[data-background="${tint}"]`);
      lines[tint] = ink.replace('var(--tint)', value);
    }
    const cap = color(theme.cap, theme);
    assert.ok(contrast(color(theme.fg, theme), cap) >= 4.5, name);
    // Icons and lines need 3:1.
    for (const [label, line] of Object.entries(lines)) {
      for (const [place, fill] of [['key', cap], ['row', color(theme.chrome, theme)]]) {
        const ratio = contrast(color(line, theme), fill);
        assert.ok(ratio >= 3, `${name} ${label} on the ${place}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test('the caption strip dims with every open dialog and stays readable', () => {
  const start = chrome.indexOf('// contrast:start');
  const context = vm.createContext({});
  vm.runInContext(chrome.slice(start, chrome.indexOf('// contrast:end')) + '\nthis.captionColors = captionColors;', context);
  const captions = options => [...context.captionColors(options)];
  const base = tokens(':root');
  for (const own of [{}, tokens(':root[data-theme="light"]'), tokens(':root[data-theme="midnight"]')]) {
    const { chrome: strip, fg, scrim } = { ...base, ...own };
    const colors = depth => captions({ chrome: strip, fg, scrim, depth });
    assert.deepEqual(colors(0), [strip, fg]);
    for (const depth of [1, 2]) {
      const [color, symbol] = colors(depth);
      assert.match(color, /^#[0-9a-f]{6}$/);
      assert.match(symbol, /^#[0-9a-f]{6}$/);
      assert.notEqual(color, colors(depth - 1)[0]);
    }
    const [color, symbol] = colors(1);
    assert.ok(contrast(channels(symbol.slice(1)), channels(color.slice(1))) >= 3, `${color} ${symbol}`);
  }
  // Half of white over black, and a scrim that cannot be read leaves the strip as it is.
  assert.deepEqual(captions({ chrome: '#000000', fg: '#ffffff', scrim: '#ffffff80', depth: 1 }), ['#808080', '#ffffff']);
  assert.deepEqual(captions({ chrome: '#000000', fg: '#ffffff', scrim: 'none', depth: 1 }), ['#000000', '#ffffff']);
});

test('Cancel and Close in dialog footers are quiet, and Settings and the palette scopes share the tab key', () => {
  const html = read('src/renderer/index.html');
  const footers = [...html.matchAll(/<footer class="sheet-foot">[\s\S]*?<\/footer>/g)].map(match => match[0]);
  assert.ok(footers.length > 8);
  for (const footer of footers) {
    for (const [node, label] of footer.matchAll(/<button[^>]*>(Close|Cancel)<\/button>/g)) assert.match(node, /class="quiet"/, label);
    assert.ok((footer.match(/class="primary"/g) || []).length <= 1, 'one main button');
  }
  assert.match(html, /id="palette-scopes" class="palette-scopes ui-segmented"/);
  assert.match(css, /\.ui-segmented::before, \.settings-nav::before \{[^}]*anchor\(top\)/);
  const glyphs = chrome.slice(0, chrome.indexOf('\n};'));
  for (const [, name] of html.matchAll(/<button data-settings="[^"]+"[^>]*><span data-icon="([^"]+)"/g)) assert.match(glyphs, new RegExp('\\n  ' + name + ': '), name);
});

test('launchpad tiles and overview cards take the shared key, with and without Effects', () => {
  const rules = css.split(/\r?\n/).filter(line => /\.jira-preview-notice, \.launchpad\) button:not\(/.test(line));
  assert.equal(rules.length, 2);
  for (const rule of rules) assert.doesNotMatch(rule, /overview-card|launchpad-tile/);
  assert.match(css, /#overview \.overview-card \{ --lit: var\(--swatch\);/);
  assert.match(css, /\.launchpad button\.launchpad-tile \{ --lit: var\(--tone\);/);
});

test('launchpad tiles and overview cards read in every tone, at rest and under the light', () => {
  const base = tokens(':root');
  const names = [...css.matchAll(/^\[data-color="(\w+)"\]/gm)].map(match => match[1]);
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    for (const accent of [theme.accent, theme.teal, theme.violet]) {
      const used = { ...theme, accent };
      const paint = token => color(`var(--${token})`, used);
      const check = (text, fill, least, label) => {
        const ratio = contrast(text, fill);
        assert.ok(ratio >= least, `${name} ${accent} ${label}: ${ratio.toFixed(2)}`);
      };
      const tones = { accent: 'var(--accent)', teal: 'var(--teal)', violet: 'var(--violet)' };
      for (const item of names) tones[item] = tokens(`[data-color="${item}"]`).swatch;
      for (const [label, value] of Object.entries(tones)) {
        const tone = color(value, used);
        const lit = blend(tone, paint('cap-hover'), parseFloat(theme['cap-light']) / 100);
        check(paint('fg'), lit, 4.5, label + ' text under the light');
        check(tone, paint('cap'), 3, label + ' icon and current line');
        check(tone, paint('surface'), 3, label + ' icon in a schematic');
      }
      check(paint('muted'), paint('cap'), 4.5, 'detail');
      check(paint('accent'), paint('cap'), 4.5, 'running count');
      check(paint('muted'), paint('surface'), 4.5, 'block in a schematic');
      check(paint('fg'), blend(paint('accent'), paint('surface'), 0.14), 4.5, 'running block in a schematic');
      check(paint('on-accent'), blend(paint('accent'), paint('fg'), 0.78), 4.5, 'default shell, pressed');
      check(paint('danger'), paint('cap'), 3, 'failed edge');
    }
  }
});

// A block that has moved to the shared controls keeps sizes and layout of its own, and nothing else.
const blockRules = prefix => css.split(/\r?\n/).filter(line => line.trimStart().startsWith(prefix));
const widgetFiles = folder => fs.readdirSync(path.join(__dirname, '..', 'src/renderer/widgets', folder)).map(name => [name, read(`src/renderer/widgets/${folder}/${name}`)]);

test('GitHub: the chosen row is a key, icon buttons and fields are the shared ones, Cancel is quiet', () => {
  const chosen = css.split(/\r?\n/).find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  assert.ok(chosen, 'chosen rows share one rule');
  for (const row of ['.github-review-file[aria-current="true"]', '.github-job-name[aria-pressed="true"]']) assert.ok(chosen.includes(row), row);
  assert.match(css, /\.github-row\[aria-selected="true"\][^{]*\{ outline: 2px solid Highlight/);
  for (const rule of blockRules('.github-')) {
    assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
    if (/^[^{]*(button\[data-icon\]|select)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
  }
  assert.doesNotMatch(css, /\.github-logs-head select\)/);
  for (const [name, source] of widgetFiles('github')) {
    for (const line of source.split(/\r?\n/)) {
      if (/(button|action)\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, name + ': ' + line.trim().slice(0, 60));
    }
  }
  assert.match(read('src/renderer/widgets/github/github-review.js'), /classList\.toggle\('primary', sheet\.hidden && !composer && !replying\.size\)/);
});

test('GitHub: state glyphs and the detail line read on the chosen row in every theme', () => {
  const base = tokens(':root');
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    const paint = token => color(`var(--${token})`, theme);
    for (const tone of ['ansi-green', 'violet', 'danger', 'ansi-yellow', 'muted', 'accent']) {
      const ratio = contrast(paint(tone), paint('cap'));
      assert.ok(ratio >= 3, `${name} ${tone} glyph on the chosen row: ${ratio.toFixed(2)}`);
    }
    assert.ok(contrast(paint('muted'), paint('cap')) >= 4.5, name + ' meta line');
    assert.ok(contrast(paint('fg'), paint('cap')) >= 4.5, name + ' title');
  }
});

test('Git: chosen commits, branches and files are keys, bars and fields are the shared ones, Cancel is quiet', () => {
  const chosen = css.split(/\r?\n/).find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  for (const row of ['.git-branch-row[aria-selected="true"]', '.git-log-row.selected', '.git-log-file.selected', '.git-push-commit.selected']) {
    assert.ok(chosen.includes(row), row);
    assert.ok(css.split(/\r?\n/).some(line => line.includes(row) && line.includes('{ outline: 2px solid Highlight')), row + ' in forced colours');
  }
  // The changes tree can hold several chosen rows, so it keeps the accent fill; the commit lists do not take it.
  assert.match(css, /\.file-row\.selected:not\(\.git-log-row\) \{ background: color-mix/);
  for (const rule of blockRules('.git-')) {
    assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
    // The branch popup's search is a bare line of type, like the palette's.
    if (rule.startsWith('.git-branches-search')) continue;
    if (/^[^{]*(button\[data-icon\]|\bselect\b|\binput\b|textarea)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
  }
  const fields = css.split(/\r?\n/).find(line => line.includes('.browser-find') && line.includes(':is(input:not([type="checkbox"]'));
  for (const place of ['.git-log-filters', '.git-diff-bar', '.git-commit', '.git-rebase-row', '.git-branches-form']) assert.ok(fields.includes(place), place + ' holds wells');
  const icons = css.split(/\r?\n/).find(line => line.startsWith(':is(.pane-bar,') && line.includes('button[data-icon] { min-width'));
  for (const bar of ['.git-diff-bar', '.git-log-filters', '.git-stash-tools', '.git-console-head', '.git-remote']) assert.ok(icons.includes(bar), bar + ' holds quiet icon buttons');
  for (const [name, source] of widgetFiles('git')) {
    for (const line of source.split(/\r?\n/)) {
      if (/button\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, name + ': ' + line.trim().slice(0, 60));
      if (/button\('(Drop…|Abort…)'/.test(line)) assert.match(line, /'danger'/, name + ': ' + line.trim().slice(0, 60));
    }
  }
  const widget = read('src/renderer/widgets/git/git-widget.js');
  assert.match(widget, /amend\.setAttribute\('role', 'switch'\)/);
  assert.match(widget, /commitButton\.classList\.toggle\('primary', !formOpen\(\)\)/);
  assert.match(read('src/renderer/widgets/git/git-stash.js'), /applyButton\.classList\.toggle\('primary', !host\.formOpen\(\)\)/);
});

test('Git: file states, refs and the graph read on a chosen commit or file in every theme', () => {
  const base = tokens(':root');
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    const paint = token => color(`var(--${token})`, theme);
    // File names in the state colours. An unversioned name and the hash change colour on a chosen row.
    for (const tone of ['ansi-blue', 'ansi-green', 'muted', 'teal', 'danger', 'accent', 'fg']) {
      const ratio = contrast(paint(tone), paint('cap'));
      assert.ok(ratio >= 4.5, `${name} ${tone} text on a chosen row: ${ratio.toFixed(2)}`);
    }
    for (const tone of ['violet', 'ansi-yellow', 'ansi-magenta', 'ansi-cyan', 'ansi-red']) {
      const ratio = contrast(paint(tone), paint('cap'));
      assert.ok(ratio >= 3, `${name} ${tone} graph line or ref on a chosen row: ${ratio.toFixed(2)}`);
    }
  }
  assert.match(css, /\.git-log-file\.selected\[data-state="unversioned"\] \.git-name \{ color: var\(--danger\); \}/);
  assert.match(css, /\.git-log-row\.selected \.git-log-hash \{ color: var\(--muted\); \}/);
});

test('Files: the chosen tab and Quick Open row are keys, the path and filter are shared fields', () => {
  const lines = css.split(/\r?\n/);
  const chosen = lines.find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  for (const row of ['.quick-open-row[aria-selected="true"]', '.file-tab:has([aria-selected="true"])']) {
    assert.ok(chosen.includes(row), row);
    assert.ok(lines.some(line => line.includes(row) && line.includes('{ outline: 2px solid Highlight')), row + ' in forced colours');
  }
  for (const prefix of ['.explorer-', '.file-tab', '.file-columns', '.quick-open', '.ssh-prompt']) {
    for (const rule of blockRules(prefix)) {
      assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
      // Quick Open's search is a bare line of type, like the palette's.
      if (rule.startsWith('.quick-open-search')) continue;
      if (/^[^{]*(\bselect\b|\binput\b|textarea)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
    }
  }
  const fields = lines.find(line => line.includes('.browser-find') && line.includes(':is(input:not([type="checkbox"]'));
  assert.ok(fields.includes('.explorer-location)'), 'the folder path is a well');
  assert.doesNotMatch(fields, /\.explorer-location input/, 'and no longer left out of the field rule');
  assert.match(fields, /:not\(:where\([^)]*\.pane-search input/, 'the shared search field keeps its own well');
  assert.match(read('src/renderer/widgets/file-widgets.js'), /const filter = uiSearch\(\{ name: 'filter-files'/);
});

test('Files: a tab name, its folder and the dirty dot read on the chosen tab in every theme', () => {
  const base = tokens(':root');
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    const paint = token => color(`var(--${token})`, theme);
    assert.ok(contrast(paint('fg'), paint('cap')) >= 4.5, name + ' tab name');
    assert.ok(contrast(paint('muted'), paint('cap')) >= 4.5, name + ' tab folder');
    assert.ok(contrast(paint('muted'), paint('panel')) >= 4.5, name + ' unchosen tab on the strip');
    assert.ok(contrast(paint('accent'), paint('cap')) >= 3, name + ' dirty dot');
  }
});

test('Docker: the chosen row is a key, bar icons are the shared ones, Cancel is quiet and Prune is a danger key', () => {
  const lines = css.split(/\r?\n/);
  const chosen = lines.find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  assert.ok(chosen.includes('.docker-row[aria-selected="true"]'));
  assert.ok(lines.some(line => line.includes('.docker-row[aria-selected="true"]') && line.includes('{ outline: 2px solid Highlight')), 'chosen row in forced colours');
  for (const rule of blockRules('.docker-')) {
    assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
    if (rule.includes(':read-only')) continue;
    if (/^[^{]*(button\[data-icon\]|\bselect\b|\binput\b|textarea|-build-args)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
  }
  const icons = lines.find(line => line.startsWith(':is(.pane-bar,') && line.includes('button[data-icon] { min-width'));
  for (const bar of ['.docker-logs-head', '.docker-pull', '.docker-build-row']) assert.ok(icons.includes(bar), bar + ' holds quiet icon buttons');
  const pressed = lines.find(line => line.startsWith(':is(.pane-bar,') && line.includes('button:is([aria-pressed="true"], [aria-expanded="true"])'));
  assert.ok(pressed.includes('.docker-build-row'), 'Build arguments and Build log show as pressed');
  const widget = read('src/renderer/widgets/docker-widget.js');
  for (const line of widget.split(/\r?\n/)) {
    if (/button\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, line.trim().slice(0, 60));
    if (/button\('Prune /.test(line)) assert.match(line, /'danger'/, line.trim().slice(0, 60));
  }
  assert.match(widget, /pullButton\.classList\.toggle\('primary', !\(buildOpen && mainBar === 'build'\)\)/);
});

test('Jira: choosers are wells, the board toggle and Assign are keys, chosen choices and cards are keys', () => {
  const lines = css.split(/\r?\n/);
  const chosen = lines.find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  for (const row of ['.jira-choice[aria-selected="true"]', '.jira-card[aria-current="true"]']) {
    assert.ok(chosen.includes(row), row);
    assert.ok(lines.some(line => line.includes(row) && line.includes('{ outline: 2px solid Highlight')), row + ' in forced colours');
  }
  for (const rule of blockRules('.jira-')) {
    assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
    // The chooser's search is a bare line of type, like the palette's.
    if (rule.startsWith('.jira-choices-search') || rule.slice(0, rule.indexOf('{')).includes(' .icon')) continue;
    if (/^[^{]*(button\[data-icon\]|\bselect\b|\binput\b|-toggle|-quiet|-file-chip)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
  }
  const keys = lines.filter(line => /\.jira-preview-notice, \.launchpad\) button:not\(/.test(line));
  assert.equal(keys.length, 2);
  for (const line of keys) {
    for (const place of ['.jira-jql', '.jira-board-bar', '.jira-detail-bar', 'button.jira-file-chip']) assert.ok(line.includes(place), place + ' holds keys');
    assert.match(line, /:not\([^)]*\.jira-person, \.jira-status-button/, 'avatars and the status lozenge are not keys');
  }
  const icons = lines.find(line => line.startsWith(':is(.pane-bar,') && line.includes('button[data-icon] { min-width'));
  for (const bar of ['.jira-detail-top', '.jira-detail-tools', '.jira-lightbox-bar']) assert.ok(icons.includes(bar), bar + ' holds quiet icon buttons');
  assert.match(css, /\.jira-chip-button \{[^}]*border: 1px solid var\(--well-edge\);[^}]*background: var\(--well\); box-shadow: var\(--well-shade\)/);
  assert.match(css, /\.jira-composer-field \{[^}]*border: 1px solid var\(--well-edge\);[^}]*background: var\(--well\); box-shadow: var\(--well-shade\)/);
  for (const [name, source] of widgetFiles('jira')) {
    for (const line of source.split(/\r?\n/)) {
      if (/button\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, name + ': ' + line.trim().slice(0, 60));
    }
  }
  assert.doesNotMatch(read('src/renderer/widgets/jira/jira-widget.js'), /button\('Search'[^\n]*'primary'/, 'Search is a plain key, so the view keeps one main button');
});

test('Jira: priorities, types and the detail line read on a chosen choice or card in every theme', () => {
  const base = tokens(':root');
  for (const [name, own] of [['dark', {}], ['light', tokens(':root[data-theme="light"]')], ['midnight', tokens(':root[data-theme="midnight"]')]]) {
    const theme = { ...base, ...own };
    const paint = token => color(`var(--${token})`, theme);
    assert.ok(contrast(paint('fg'), paint('cap')) >= 4.5, name + ' title');
    assert.ok(contrast(paint('muted'), paint('cap')) >= 4.5, name + ' detail line');
    assert.ok(contrast(paint('accent'), paint('cap')) >= 4.5, name + ' current choice');
    assert.ok(contrast(paint('fg'), paint('well')) >= 4.5, name + ' chooser text');
    assert.ok(contrast(paint('muted'), paint('well')) >= 4.5, name + ' composer placeholder');
  }
});

test('Monitor and Network: the chosen process or connection is a key, sort headers are quiet labels, Cancel is quiet', () => {
  const lines = css.split(/\r?\n/);
  const chosen = lines.find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  assert.ok(chosen.includes('.process-row[aria-selected="true"]'));
  assert.ok(lines.some(line => line.includes('.process-row[aria-selected="true"]') && line.includes('{ outline: 2px solid Highlight')), 'chosen row in forced colours');
  for (const prefix of ['.process-', '.monitor-', '.network-']) {
    for (const rule of blockRules(prefix)) assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
  }
  assert.match(css, /\.process-header button:hover:not\(:disabled\), \.process-header \[aria-sort\]:not\(\[aria-sort="none"\]\) button \{ color: var\(--fg\); background: transparent; \}/);
  assert.doesNotMatch(lines.find(line => line.startsWith('.monitor-heading h3')), /uppercase|letter-spacing/, 'card labels are plain words');
  for (const file of ['monitoring.js', 'network-widget.js']) {
    for (const line of read('src/renderer/widgets/' + file).split(/\r?\n/)) {
      if (/button\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, file + ': ' + line.trim().slice(0, 60));
    }
  }
});

test('SSH Hosts, Serial and Browser: the chosen host is a key, the address is a well, one main button', () => {
  const lines = css.split(/\r?\n/);
  const chosen = lines.find(line => line.includes('{ background: var(--cap); box-shadow: var(--key-on); }') && line.includes('.github-row[aria-selected="true"]'));
  assert.ok(chosen.includes('.ssh-row[aria-selected="true"]'));
  assert.ok(lines.some(line => line.includes('.ssh-row[aria-selected="true"]') && line.includes('{ outline: 2px solid Highlight')), 'chosen host in forced colours');
  for (const prefix of ['.ssh-', '.serial-', '.browser-']) {
    for (const rule of blockRules(prefix)) {
      assert.doesNotMatch(rule, /var\(--selected\)|var\(--field(-edge|-hover)?\)/, rule.slice(0, 80));
      if (/^[^{]*(button\[data-icon\]|\bselect\b|\.browser-address|-find-input|-field > input)[^{]*\{/.test(rule)) assert.doesNotMatch(rule.slice(rule.indexOf('{')), /(^|[ ;{])(color|background|border|border-color|box-shadow):/, rule.slice(0, 80));
    }
  }
  const fields = lines.find(line => line.startsWith(':is(dialog, .widget-panel, .widget-row, .monitor-widget'));
  for (const place of ['.ssh-field', '.serial-controls', '.browser-controls', '.browser-find']) assert.ok(fields.includes(place), place + ' holds wells');
  const icons = lines.find(line => line.startsWith(':is(.pane-bar,') && line.includes('button[data-icon] { min-width'));
  assert.ok(icons.includes('.ssh-command'));
  assert.doesNotMatch(lines.find(line => line.startsWith('.ssh-section')), /uppercase|letter-spacing/, 'the Open heading is plain words');
  const ssh = read('src/renderer/widgets/ssh-widget.js');
  for (const line of ssh.split(/\r?\n/)) {
    if (/button\('(Cancel|Close)'/.test(line)) assert.match(line, /'quiet'/, line.trim().slice(0, 60));
  }
  assert.match(ssh, /save\.classList\.toggle\('primary', changed \|\| !entry\);/);
  assert.match(ssh, /classList\.toggle\('primary', Boolean\(entry\) && !changed\);/);
  assert.match(ssh, /button\('New Profile', \(\) => startNew\(\)\), \{ className: draft \? '' : 'primary' \}/);
  assert.match(read('src/renderer/widgets/browser-widget.js'), /button\('Clear Browsing Data…'[\s\S]{0,260}\{ className: 'danger' \}/);
});

test('no block paints its own labelled button', () => {
  // Who may give a button a fill, a border or a shadow: the shared controls, the window's own parts,
  // and five things that are not push buttons (column names, a file tab's label, Jira's chooser well and status lozenge,
  // and the versions on a Loadout dial, which are flat radio options).
  const allowed = [
    /^button[:.]/, /^:is\(\.space-tab, \.tab-label\) button/, /^\.terminal \.command-mark/, /^\.settings-nav button/, /^\.widget-bar /,
    /^:is\(\.pane-bar,[^)]*\) button:is\(\[aria-pressed="true"\]/, /^\.ui-segmented > button/,
    /^\.process-header /, /^\.file-columns button/, /^\.file-tab button/, /^\.jira-chip-button/, /^\.jira-status-button/, /^#loadout \.dial-strip button/,
  ];
  const painted = [];
  for (const line of css.split(/\r?\n/)) {
    const rule = line.trim(), at = rule.indexOf('{');
    if (at < 0) continue;
    const selector = rule.slice(0, at), body = rule.slice(at);
    if (/::(before|after)/.test(selector)) continue;
    if (!/\bbutton\b|-button\b/.test(selector.replace(/button\[data-icon\]/g, ''))) continue;
    if (!/(^|[ ;{])(background|background-color|border|border-color|box-shadow):/.test(body)) continue;
    if (!allowed.some(pattern => pattern.test(selector))) painted.push(rule.slice(0, 90));
  }
  assert.deepEqual(painted, []);
  // The status line's action is a shared key, and Cancel there is quiet.
  const keys = css.split(/\r?\n/).filter(line => /\.jira-preview-notice, \.launchpad\) button:not\(/.test(line));
  for (const line of keys) assert.ok(line.includes('.widget-status,'), 'the status line holds keys');
  assert.match(read('src/renderer/core/chrome.js'), /control\.className = action\[0\] === 'Cancel' \? 'widget-status-action quiet' : 'widget-status-action';/);
  // Block settings: space between rows instead of lines, and a plain heading.
  assert.doesNotMatch(css, /\.widget-setting \+ \.widget-setting[^{]*\{[^}]*border-top/);
  assert.doesNotMatch(css.split(/\r?\n/).find(line => line.startsWith('.widget-setting-group legend')), /uppercase|letter-spacing/);
  assert.match(read('src/renderer/core/phone.js'), /button\('Revoke'[\s\S]{0,200}\{ className: 'danger' \}/);
});
