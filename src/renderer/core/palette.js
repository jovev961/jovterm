// Command center and palette (docs/plans/UI-PLAN.md, slice 6): the palette's scopes, match highlighting and
// the selection that glides between rows. chrome.js owns the action catalog, the results and the keys.
const paletteScopes = [['all', 'All'], ['blocks', 'Blocks'], ['tabs', 'Tabs'], ['snippets', 'Snippets']];

// The [start, end) ranges of `text` that the lower-case query `words` match, merged and in order. Text whose
// lower case has another length (a few Unicode letters) gets no ranges rather than misplaced ones.
function matchRanges(text, words) {
  const value = String(text);
  const lower = value.toLowerCase();
  if (lower.length !== value.length) return [];
  const ranges = [];
  for (const word of words) {
    if (!word) continue;
    for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + word.length)) ranges.push([at, at + word.length]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

// Fills `node` with `text`, the matched parts in <mark>. Text nodes only, never HTML.
function markMatches(node, text, words) {
  node.replaceChildren();
  let at = 0;
  for (const [start, end] of matchRanges(text, words)) {
    if (start > at) node.append(text.slice(at, start));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(start, end);
    node.append(mark);
    at = end;
  }
  if (at < text.length) node.append(text.slice(at));
}

// The buttons are made once and then only marked, so the shared tab key can slide between them.
function renderPaletteScopes(current, choose) {
  const track = $('palette-scopes');
  if (!track.childElementCount) track.append(...paletteScopes.map(([mode, label]) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.tabIndex = -1;
    node.dataset.scope = mode;
    // Clicking a scope keeps the caret in the search field.
    node.onmousedown = event => event.preventDefault();
    node.onclick = () => choose(mode);
    return node;
  }));
  for (const node of track.children) node.setAttribute('aria-pressed', String(node.dataset.scope === current));
}

// The scope after (or before) `current`, for Tab and Shift+Tab in the search field.
function nextPaletteScope(current, backwards = false) {
  const index = paletteScopes.findIndex(([mode]) => mode === current);
  const step = backwards ? paletteScopes.length - 1 : 1;
  return paletteScopes[((index < 0 ? 0 : index) + step) % paletteScopes.length][0];
}

// One highlight sits behind the selected row and glides to the next one. The list gets the row's place;
// style.css draws it, and only with Effects on. The first placement after opening appears in place.
function placePaletteGlide(row) {
  const list = $('command-list');
  if (!row || !list.offsetParent) {
    list.style.setProperty('--glide-h', '0px');
    return;
  }
  list.style.setProperty('--glide-y', row.offsetTop + 'px');
  list.style.setProperty('--glide-h', row.offsetHeight + 'px');
  if (!list.hasAttribute('data-glide')) requestAnimationFrame(() => list.setAttribute('data-glide', ''));
}

if (typeof module !== 'undefined') module.exports = { paletteScopes, matchRanges, nextPaletteScope };
