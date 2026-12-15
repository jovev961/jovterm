'use strict';

// The Jira block's board: one column per status (To do, In progress, Done categories, in that order), one
// card per work item. Dragging a card to another column, or choosing Move to… (M), changes its status
// through the block's transition; the block moves the card at once and back again if Jira refuses. Arrow
// keys move between cards and columns, Enter opens the work item. acli cannot read a board's column
// configuration, so columns are the statuses of the board's work items and of its project.
const jiraCategoryOrder = { new: 0, indeterminate: 1, done: 2 };

// Familiar workflow order inside a category: Backlog before To Do, In Progress before Review and Testing.
function jiraStatusRank(name, category) {
  const value = String(name).toLowerCase();
  if (category === 'new') return /backlog/.test(value) ? 0 : /select|ready|planned/.test(value) ? 1 : /to ?do|open|new/.test(value) ? 2 : 3;
  if (category === 'indeterminate') return /progress|doing|develop/.test(value) ? 0 : /block|wait|hold/.test(value) ? 2 : /review/.test(value) ? 3 : /qa|test|verif/.test(value) ? 4 : 1;
  return /done|closed|resolved|complete/.test(value) ? 0 : 1;
}

function jiraColumns(items, statuses) {
  const columns = new Map();
  const add = (name, category) => {
    if (name && !columns.has(name)) columns.set(name, { name, category: jiraCategoryOrder[category] != null ? category : 'new', items: [], order: columns.size });
  };
  for (const entry of statuses || []) add(entry.name, entry.category);
  for (const item of items) add(item.status, item.category);
  for (const item of items) columns.get(item.status)?.items.push(item);
  return [...columns.values()].sort((a, b) => jiraCategoryOrder[a.category] - jiraCategoryOrder[b.category]
    || jiraStatusRank(a.name, a.category) - jiraStatusRank(b.name, b.category) || a.order - b.order);
}

// handlers: { open(key, focusDetails), move(key, column), menu(key, x, y, moveOnly), toggle(columnName) }.
// render({ items, statuses, selected, pending: Set, collapsed: column => boolean })
function jiraBoard(handlers) {
  const element = uiElement('div', 'jira-board');
  element.setAttribute('role', 'region');
  element.setAttribute('aria-label', 'Board');
  const lanes = uiElement('div', 'jira-lanes');
  element.append(lanes);
  let columns = [];
  let focusKey;
  let dragKey;
  let state = { items: [], statuses: [], selected: undefined, pending: new Set(), collapsed: () => false };
  const isCollapsed = column => Boolean(column && state.collapsed(column));

  function card(item) {
    const node = uiElement('div', 'jira-card');
    node.setAttribute('role', 'listitem');
    node.tabIndex = item.key === focusKey ? 0 : -1;
    node.dataset.key = item.key;
    node.draggable = !state.pending.has(item.key);
    node.setAttribute('aria-label', [item.key, item.summary, item.status, item.assignee ? 'assigned to ' + item.assignee : 'unassigned'].join(', '));
    if (item.key === state.selected) node.setAttribute('aria-current', 'true');
    if (state.pending.has(item.key)) node.dataset.pending = 'true';
    const title = uiElement('span', 'jira-card-title', item.summary || '(no summary)');
    const labels = uiElement('span', 'jira-card-labels');
    for (const label of item.labels.slice(0, 2)) labels.append(uiElement('span', 'jira-chip', label));
    labels.hidden = !item.labels.length;
    const foot = uiElement('span', 'jira-card-foot');
    foot.append(jiraTypeIcon(item.kind, item.type), uiElement('span', 'jira-key', item.key), uiElement('span', 'jira-spacer'),
      jiraPriorityIcon(item.rank, item.priority), jiraAvatar(item.assignee, 'small'));
    node.append(title, labels, foot);
    return node;
  }

  function render(next) {
    state = { ...state, ...next };
    columns = jiraColumns(state.items, state.statuses);
    if (!focusKey || !state.items.some(item => item.key === focusKey)) focusKey = state.selected || columns.find(column => column.items.length)?.items[0]?.key;
    const hadFocus = element.contains(document.activeElement);
    const scrolls = new Map([...lanes.querySelectorAll('.jira-column')].map(node => [node.dataset.status, node.querySelector('.jira-column-cards').scrollTop]));
    const nodes = columns.map(column => {
      const lane = uiElement('section', 'jira-column');
      lane.dataset.status = column.name;
      lane.dataset.category = column.category;
      const collapsed = isCollapsed(column);
      if (collapsed) lane.dataset.collapsed = 'true';
      const head = button('', () => handlers.toggle(column.name), (collapsed ? 'Expand ' : 'Collapse ') + column.name);
      head.className = 'jira-column-head';
      head.setAttribute('aria-expanded', String(!collapsed));
      head.append(uiElement('span', 'jira-column-name', column.name), uiElement('span', 'jira-count', String(column.items.length)));
      const cards = uiElement('div', 'jira-column-cards');
      cards.setAttribute('role', 'list');
      cards.setAttribute('aria-label', column.name + ', ' + column.items.length + (column.items.length === 1 ? ' work item' : ' work items'));
      if (!collapsed) {
        cards.append(...column.items.map(card));
        if (!column.items.length) cards.append(uiElement('p', 'jira-column-empty', 'Drop a card here'));
      }
      lane.append(head, cards);
      return lane;
    });
    lanes.replaceChildren(...nodes);
    for (const lane of lanes.children) {
      const top = scrolls.get(lane.dataset.status);
      if (top) lane.querySelector('.jira-column-cards').scrollTop = top;
    }
    if (hadFocus) focusCard(focusKey, false);
  }

  function cardNode(key) {
    return key ? lanes.querySelector('.jira-card[data-key="' + CSS.escape(key) + '"]') : null;
  }

  function focusCard(key, scroll = true) {
    const node = cardNode(key);
    if (!node) return;
    for (const other of lanes.querySelectorAll('.jira-card[tabindex="0"]')) other.tabIndex = -1;
    node.tabIndex = 0;
    focusKey = key;
    node.focus({ preventScroll: !scroll });
    if (scroll) node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function position(key) {
    for (let c = 0; c < columns.length; c++) {
      const row = isCollapsed(columns[c]) ? -1 : columns[c].items.findIndex(item => item.key === key);
      if (row >= 0) return [c, row];
    }
    return [-1, -1];
  }

  lanes.addEventListener('click', event => {
    const node = event.target.closest('.jira-card');
    if (!node) return;
    focusCard(node.dataset.key, false);
    handlers.open(node.dataset.key, false);
  });
  lanes.addEventListener('contextmenu', event => {
    const node = event.target.closest('.jira-card');
    if (!node) return;
    event.preventDefault();
    focusCard(node.dataset.key, false);
    handlers.menu(node.dataset.key, event.clientX, event.clientY);
  });
  lanes.addEventListener('keydown', event => {
    const node = event.target.closest?.('.jira-card');
    if (!node || event.ctrlKey || event.altKey || event.metaKey) return;
    const key = node.dataset.key;
    const [c, row] = position(key);
    const box = node.getBoundingClientRect();
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handlers.open(key, true);
    } else if (event.key.toLowerCase() === 'm' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      handlers.menu(key, box.left + 12, box.bottom - 4, event.key.toLowerCase() === 'm');
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const list = columns[c]?.items || [];
      const next = list[Math.max(0, Math.min(list.length - 1, row + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) focusCard(next.key);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      for (let at = c + step; at >= 0 && at < columns.length; at += step) {
        const list = isCollapsed(columns[at]) ? [] : columns[at].items;
        if (list.length) { focusCard(list[Math.min(row, list.length - 1)].key); break; }
      }
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const list = columns[c]?.items || [];
      const next = event.key === 'Home' ? list[0] : list[list.length - 1];
      if (next) focusCard(next.key);
    }
  });

  // Drag and drop between columns. Only this board's cards are accepted.
  lanes.addEventListener('dragstart', event => {
    const node = event.target.closest?.('.jira-card');
    if (!node || state.pending.has(node.dataset.key)) return event.preventDefault();
    dragKey = node.dataset.key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragKey);
    node.dataset.dragging = 'true';
    element.dataset.dragging = 'true';
  });
  const clearDrag = () => {
    dragKey = undefined;
    delete element.dataset.dragging;
    for (const node of lanes.querySelectorAll('[data-dragging], [data-drop]')) { delete node.dataset.dragging; delete node.dataset.drop; }
  };
  lanes.addEventListener('dragend', clearDrag);
  lanes.addEventListener('dragover', event => {
    const lane = event.target.closest?.('.jira-column');
    if (!dragKey || !lane) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    for (const other of lanes.querySelectorAll('.jira-column[data-drop]')) if (other !== lane) delete other.dataset.drop;
    const from = state.items.find(item => item.key === dragKey)?.status;
    lane.dataset.drop = lane.dataset.status === from ? 'same' : 'true';
  });
  lanes.addEventListener('dragleave', event => {
    const lane = event.target.closest?.('.jira-column');
    if (lane && !lane.contains(event.relatedTarget)) delete lane.dataset.drop;
  });
  lanes.addEventListener('drop', event => {
    const lane = event.target.closest?.('.jira-column');
    const key = dragKey;
    clearDrag();
    if (!key || !lane) return;
    event.preventDefault();
    const column = columns.find(entry => entry.name === lane.dataset.status);
    const item = state.items.find(entry => entry.key === key);
    if (column && item && item.status !== column.name) handlers.move(key, column);
  });

  return {
    element,
    render,
    columns: () => columns,
    focus() {
      if (cardNode(focusKey)) focusCard(focusKey, false);
      else element.focus();
    },
    focusCard,
  };
}
