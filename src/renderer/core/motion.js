// Signal effects (docs/plans/UI-PLAN.md): the Effects level, the selection pill that slides along the two
// tab rows, and the run light that shows a block's command running, passing or failing. Every style these
// drive is behind `data-fx` in style.css, so Effects: Off keeps the still interface.
const effectLevels = ['full', 'subtle', 'off'];

function effectLevel(value) {
  return effectLevels.includes(value) ? value : 'full';
}

function applyEffects() {
  document.documentElement.dataset.fx = settings.effects;
  queueTabPills();
}

// One pill per tab row sits behind the selected item and slides when the selection changes. The row gets
// the item's place and color as custom properties; style.css draws and animates the pill.
let pillFrame = 0;
function placeTabPills() {
  pillFrame = 0;
  if (settings.effects === 'off') return;
  for (const strip of [$('space-tabs'), $('tabs')]) {
    const item = strip.querySelector(':scope > :has(> [aria-selected="true"])');
    if (!item?.offsetWidth) {
      strip.style.setProperty('--pill-w', '0px');
      continue;
    }
    strip.style.setProperty('--pill-x', item.offsetLeft + 2 + 'px');
    strip.style.setProperty('--pill-w', item.offsetWidth - 4 + 'px');
    strip.style.setProperty('--pill-rule', getComputedStyle(item).getPropertyValue('--rule').trim() || 'var(--accent)');
    // The first placement appears in place; later ones slide.
    if (!strip.hasAttribute('data-pill')) requestAnimationFrame(() => strip.setAttribute('data-pill', ''));
  }
}

function queueTabPills() {
  if (!pillFrame) pillFrame = requestAnimationFrame(placeTabPills);
}

// The rows live as long as the window, so these observers are never released. They fire only when tabs
// change (selection, name, color, order, count) or a row changes size.
function watchTabPills() {
  const changes = new MutationObserver(queueTabPills);
  const sizes = new ResizeObserver(queueTabPills);
  for (const strip of [$('space-tabs'), $('tabs')]) {
    changes.observe(strip, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-selected', 'hidden', 'data-background', 'data-color'] });
    sizes.observe(strip);
  }
  queueTabPills();
}

// Run light. `state` is 'running', 'ok', 'fail' or nothing. An ending shows for a moment, then clears.
const runEndings = new WeakMap();
function setRunState(tab, pane, state) {
  clearTimeout(runEndings.get(pane));
  runEndings.delete(pane);
  if (state) pane.dataset.run = state;
  else delete pane.dataset.run;
  if (state === 'ok' || state === 'fail') {
    runEndings.set(pane, setTimeout(() => {
      runEndings.delete(pane);
      if (pane.dataset.run === state) delete pane.dataset.run;
    }, 1800));
  }
  refreshTabRun(tab, state);
}

// A tab shows that one of its blocks is running, and keeps a failure that ended out of sight until the
// tab is opened.
function refreshTabRun(tab, ended) {
  const item = tab?.label?.parentElement;
  if (!item) return;
  if (tab.page.querySelector('.pane[data-run="running"]')) item.dataset.run = 'running';
  else if (ended === 'fail' && tab !== active) item.dataset.run = 'fail';
  else if (item.dataset.run !== 'fail' || tab === active) delete item.dataset.run;
}

if (typeof module !== 'undefined') module.exports = { effectLevels, effectLevel };
