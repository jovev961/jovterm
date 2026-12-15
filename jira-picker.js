'use strict';

// Searchable choice lists for the Jira block: projects, boards and sprints. `jiraChoiceList` is the list
// itself (a search field over grouped rows, ↑/↓ and Enter, type to narrow); the block shows it in its body
// when nothing is chosen yet, and `jiraPicker` shows it in a popover under a header chip.
const jiraChoiceRowLimit = 300;

// options: { label, placeholder, rows: async () => [item], describe: item => { key, lead, title, detail, badge, section },
//   current, onPick(item), footer: { label, icon, run } , empty }
function jiraChoiceList(options) {
  const element = uiElement('div', 'jira-choices');
  const id = 'jira-choices-' + Math.random().toString(36).slice(2, 10);
  const searchRow = uiElement('label', 'jira-choices-search');
  const search = uiElement('input');
  search.type = 'search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = options.placeholder || 'Filter';
  search.setAttribute('aria-label', options.placeholder || 'Filter');
  search.setAttribute('role', 'combobox');
  search.setAttribute('aria-expanded', 'true');
  search.setAttribute('aria-controls', id);
  searchRow.append(icon('search'), search);
  const list = uiElement('div', 'jira-choices-list');
  list.id = id;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', options.label);
  element.append(searchRow, list);
  let items = null;
  let problem = '';
  let shown = [];
  let activeIndex = 0;
  let ticket = 0;

  function render() {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const nodes = [];
    shown = [];
    if (problem) nodes.push(uiElement('p', 'jira-choices-note error', problem));
    else if (!items) nodes.push(uiElement('p', 'jira-choices-note', 'Loading…'));
    else {
      let section;
      let hidden = 0;
      for (const item of items) {
        const row = options.describe(item);
        const haystack = (row.title + ' ' + (row.detail || '') + ' ' + (row.key || '') + ' ' + (row.section || '')).toLowerCase();
        if (!words.every(word => haystack.includes(word))) continue;
        if (shown.length >= jiraChoiceRowLimit) { hidden++; continue; }
        if (row.section && row.section !== section) {
          section = row.section;
          nodes.push(uiElement('div', 'jira-choices-section', section));
        }
        const node = uiElement('div', 'jira-choice');
        node.id = id + '-' + shown.length;
        node.setAttribute('role', 'option');
        node.dataset.index = shown.length;
        if (row.key != null && row.key === options.current) node.dataset.current = 'true';
        const text = uiElement('span', 'jira-choice-text');
        text.append(uiElement('span', 'jira-choice-title', row.title));
        if (row.detail) text.append(uiElement('span', 'jira-choice-detail', row.detail));
        node.append(...(row.lead ? [row.lead] : []), text);
        if (row.badge) node.append(uiElement('span', 'jira-choice-badge', row.badge));
        if (row.key != null && row.key === options.current) node.append(icon('check'));
        node.addEventListener('click', () => pick(Number(node.dataset.index)));
        node.addEventListener('pointermove', () => setActive(Number(node.dataset.index), false));
        nodes.push(node);
        shown.push(item);
      }
      if (hidden) nodes.push(uiElement('p', 'jira-choices-note', hidden + ' more. Type to narrow the list.'));
      if (!shown.length) nodes.push(uiElement('p', 'jira-choices-note', words.length ? 'Nothing matches “' + search.value.trim() + '”.' : options.empty || 'Nothing to show.'));
    }
    if (options.footer && items) {
      const footer = button('', () => options.footer.run(), options.footer.label);
      footer.className = 'jira-choices-footer';
      footer.append(icon(options.footer.icon || 'plus'), uiElement('span', '', options.footer.label));
      nodes.push(footer);
    }
    list.replaceChildren(...nodes);
    const current = shown.findIndex(item => options.describe(item).key === options.current);
    setActive(activeIndex > 0 ? Math.min(activeIndex, shown.length - 1) : Math.max(0, current), true);
  }

  function setActive(index, scroll) {
    activeIndex = index;
    let active;
    for (const node of list.querySelectorAll('.jira-choice')) {
      const on = Number(node.dataset.index) === index;
      node.setAttribute('aria-selected', String(on));
      if (on) active = node;
    }
    if (active) {
      search.setAttribute('aria-activedescendant', active.id);
      if (scroll) active.scrollIntoView({ block: 'nearest' });
    } else search.removeAttribute('aria-activedescendant');
  }

  function pick(index) {
    const item = shown[index];
    if (item) options.onPick(item);
  }

  search.addEventListener('input', () => { activeIndex = 0; render(); });
  search.addEventListener('keydown', event => {
    const moves = { ArrowDown: activeIndex + 1, ArrowUp: activeIndex - 1, PageDown: activeIndex + 8, PageUp: activeIndex - 8 };
    if (event.key in moves) {
      event.preventDefault();
      if (shown.length) setActive(Math.max(0, Math.min(shown.length - 1, moves[event.key])), true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      pick(activeIndex);
    }
  });

  async function load() {
    const token = ++ticket;
    problem = '';
    render();
    try {
      const rows = await options.rows();
      if (token !== ticket) return;
      items = rows || [];
    } catch (error) {
      if (token !== ticket) return;
      problem = jiraProblem(error).text;
      items = null;
    }
    render();
  }

  return {
    element,
    load,
    focus() { search.focus(); },
    set current(value) { options.current = value; },
    cancel() { ticket++; },
  };
}

// The choice list in a popover under `anchor`. Closing it or picking a row hides it; the popover is
// removed with the block (`dispose`).
function jiraPicker(pane) {
  const popup = uiElement('div', 'popup jira-picker');
  popup.popover = 'auto';
  popup.id = pane.dataset.id + '-jira-picker';
  document.body.append(popup);
  let list;
  let anchor;
  popup.addEventListener('toggle', event => {
    anchor?.setAttribute('aria-expanded', String(event.newState === 'open'));
    if (event.newState === 'closed') {
      list?.cancel();
      if (popup.contains(document.activeElement) || document.activeElement === document.body) anchor?.focus({ preventScroll: true });
    }
  });
  popup.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    popup.hidePopover();
  });
  return {
    open(from, options) {
      anchor = from;
      anchor.setAttribute('aria-haspopup', 'listbox');
      anchor.setAttribute('aria-controls', popup.id);
      popup.setAttribute('aria-label', options.label);
      list = jiraChoiceList({ ...options, onPick: item => { popup.hidePopover(); options.onPick(item); },
        // A footer marked `keep` changes the rows (Show All Projects) and reloads them in place.
        footer: options.footer && { ...options.footer, run: () => {
          if (options.footer.keep) { options.footer.run(); list.load(); list.focus(); } else { popup.hidePopover(); options.footer.run(); }
        } } });
      popup.replaceChildren(list.element);
      if (!popup.matches(':popover-open')) popup.showPopover();
      const box = anchor.getBoundingClientRect();
      positionPopup(popup, box.left, box.bottom + 4);
      list.focus();
      list.load().then(() => { if (popup.matches(':popover-open')) positionPopup(popup, box.left, box.bottom + 4); });
    },
    close() { if (popup.matches(':popover-open')) popup.hidePopover(); },
    dispose() { popup.remove(); },
  };
}
