'use strict';

// The Git block's branch popup, after IntelliJ's: one search field over actions and branches, sections
// Recent, Local and Remote with folders by prefix and favourites first, a submenu per branch, and small
// forms for New Branch, Rename, Checkout Tag or Revision, New Worktree and Compare with Current.

const gitBranchRowLimit = 400;

// Valid enough to try; `git check-ref-format --branch` in the service decides.
function gitBranchNameValid(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && !name.startsWith('-') && !name.endsWith('/') && !name.endsWith('.')
    && !name.endsWith('.lock') && !name.includes('..') && !name.includes('//') && !name.includes('@{') && name !== '@' && !/[\x00-\x20~^:?*[\\\x7f]/.test(name);
}

// Flattens branches into popup rows. Without a query: Recent, then Local and Remote, each with
// favourites first and the rest in folders by prefix, then Tags in one folder that starts closed.
// With a query: every match by full name. `toggled` holds folder keys whose default open state the
// user flipped.
function gitBranchRows(refs, { query = '', favorites = [], toggled = new Set() } = {}) {
  const rows = [];
  const favored = new Set(favorites);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = name => words.every(word => name.toLowerCase().includes(word));
  const local = new Map(refs.local.map(branch => [branch.name, branch]));
  const branchRow = (kind, name, depth, label = name) => ({
    type: 'branch', kind, name, label, depth, key: kind + ':' + name,
    favorite: kind !== 'tag' && favored.has(name), current: kind === 'local' && name === refs.current, branch: kind === 'local' ? local.get(name) : undefined,
  });
  const tags = refs.tags || [];
  if (words.length) {
    const found = [['Local', 'local', refs.local.map(branch => branch.name)], ['Remote', 'remote', refs.remote.map(branch => branch.name)], ['Tags', 'tag', tags]];
    for (const [title, kind, names] of found) {
      const hits = names.filter(matches).sort((a, b) => Number(favored.has(b)) - Number(favored.has(a)) || a.localeCompare(b));
      if (!hits.length) continue;
      rows.push({ type: 'section', label: title, key: 'section:' + kind });
      for (const name of hits) rows.push(branchRow(kind, name, 0));
    }
    return rows;
  }
  if (refs.recent.length) {
    rows.push({ type: 'section', label: 'Recent', key: 'section:recent' });
    for (const name of refs.recent) rows.push({ ...branchRow('local', name, 0), key: 'recent:' + name });
  }
  const tree = (kind, names, rootOpen) => {
    const favouriteNames = names.filter(name => favored.has(name)).sort((a, b) => a.localeCompare(b));
    for (const name of favouriteNames) rows.push(branchRow(kind, name, 0));
    const rest = names.filter(name => !favored.has(name));
    const root = { folders: new Map(), leaves: [] };
    for (const name of rest) {
      const parts = name.split('/');
      let node = root;
      for (const part of parts.slice(0, -1)) {
        if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), leaves: [] });
        node = node.folders.get(part);
      }
      node.leaves.push(name);
    }
    const walk = (node, depth, prefix) => {
      for (const [part, child] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
        const path = prefix + part;
        const key = 'folder:' + kind + ':' + path;
        const open = rootOpen(depth) !== toggled.has(key);
        rows.push({ type: 'folder', kind, label: part, depth, key, open, count: count(child) });
        if (open) walk(child, depth + 1, path + '/');
      }
      for (const name of node.leaves.sort((a, b) => a.localeCompare(b))) rows.push(branchRow(kind, name, depth, name.slice(prefix.length)));
    };
    walk(root, 0, '');
  };
  const count = node => node.leaves.length + [...node.folders.values()].reduce((sum, child) => sum + count(child), 0);
  if (refs.local.length) {
    rows.push({ type: 'section', label: 'Local', key: 'section:local' });
    tree('local', refs.local.map(branch => branch.name), () => true);
  }
  if (refs.remote.length) {
    rows.push({ type: 'section', label: 'Remote', key: 'section:remote' });
    // Remotes start open; folders inside them start closed, since remotes often hold many branches.
    tree('remote', refs.remote.map(branch => branch.name), depth => depth === 0);
  }
  if (tags.length) {
    // Repositories often have hundreds of tags, newest first; they stay folded until asked for.
    rows.push({ type: 'section', label: 'Tags', key: 'section:tag' });
    const key = 'folder:tag:';
    const open = toggled.has(key);
    rows.push({ type: 'folder', kind: 'tag', label: 'All tags', depth: 0, key, open, count: tags.length });
    if (open) for (const name of tags) rows.push(branchRow('tag', name, 1));
  }
  return rows;
}

// A compact form: title and detail, an optional mono input with validation, extra controls, an inline
// message, then the primary action and Cancel. `action(value)` returning false keeps the form open;
// a thrown error shows in the message. Used by the branch popup and the Log view.
function gitForm({ id, title, detail, label, value = '', placeholder, hint, submit, action, check, options = [], extra = [], onCancel, onDone }) {
  const element = uiElement('form', 'git-branches-form');
  element.noValidate = true;
  const heading = uiElement('div', 'git-branches-title');
  heading.append(uiElement('strong', '', title));
  if (detail) heading.append(uiElement('small', '', detail));
  element.append(heading);
  let input;
  if (label) {
    input = uiElement('input', 'mono');
    input.value = value;
    input.placeholder = placeholder || '';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', label);
    if (options.length) {
      const datalist = uiElement('datalist');
      datalist.id = id + '-options';
      for (const option of options.slice(0, 600)) datalist.append(new Option(option));
      input.setAttribute('list', datalist.id);
      element.append(datalist);
    }
    const field = uiElement('label', 'git-branches-field');
    field.append(uiElement('span', '', label), input);
    element.append(field);
  }
  const message = uiElement('p', 'form-status');
  message.setAttribute('aria-live', 'polite');
  const go = Object.assign(button(submit, () => {}), { type: 'submit', className: 'primary' });
  const cancel = Object.assign(button('Cancel', () => onCancel()), { className: 'quiet' });
  const current = () => (input ? input.value.trim() : '');
  const validate = () => {
    const problem = check ? check(current()) : '';
    message.textContent = problem || hint?.(current()) || '';
    if (problem) message.dataset.error = '';
    else delete message.dataset.error;
    go.disabled = Boolean(problem) || (input ? !current() : false);
    return !problem;
  };
  input?.addEventListener('input', validate);
  element.addEventListener('submit', async event => {
    event.preventDefault();
    if (!validate() || go.disabled) return;
    go.disabled = true;
    try {
      const done = await action(current(), element);
      if (done !== false) onDone();
      else go.disabled = false;
    } catch (error) {
      message.textContent = errorText(error);
      message.dataset.error = '';
      go.disabled = false;
    }
  });
  element.append(...extra, message, uiActions(go, cancel));
  validate();
  return {
    element, validate,
    focus() {
      if (input) { input.focus(); input.select(); } else go.focus();
    },
  };
}

function gitBranchPopup(host) {
  const { pane, anchor, config, api } = host;
  const id = pane.dataset.id + '-branches';
  const popup = uiElement('div', 'popup git-branches');
  popup.popover = 'auto';
  popup.id = id;
  popup.setAttribute('aria-label', 'Branches');
  const searchRow = uiElement('div', 'git-branches-search');
  const search = uiElement('input');
  search.type = 'search';
  search.placeholder = 'Search branches and actions';
  search.setAttribute('aria-label', 'Search branches and actions');
  search.setAttribute('role', 'combobox');
  search.setAttribute('aria-autocomplete', 'list');
  search.setAttribute('aria-expanded', 'true');
  search.setAttribute('aria-controls', id + '-list');
  search.spellcheck = false;
  searchRow.append(icon('search'), search);
  const list = uiElement('div', 'git-branches-list');
  list.id = id + '-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Branches and actions');
  const view = uiElement('div', 'git-branches-view');
  view.hidden = true;
  popup.append(searchRow, list, view);
  const submenu = uiElement('div', 'popup git-branch-menu');
  submenu.popover = 'auto';
  submenu.setAttribute('role', 'menu');
  submenu.setAttribute('aria-label', 'Branch actions');
  document.body.append(popup, submenu);
  anchor.setAttribute('aria-haspopup', 'listbox');
  anchor.setAttribute('aria-expanded', 'false');
  anchor.setAttribute('aria-controls', id);

  let refs;
  let ticket = 0;
  let rows = [];
  let navigable = [];
  let activeIndex = 0;
  const toggled = new Set();

  const actions = () => [
    { key: 'update', icon: 'update', label: 'Update Project…', shortcut: 'git.update', run: () => host.update(), disabled: !host.canUpdate() },
    { key: 'commit', icon: 'edit', label: 'Commit…', shortcut: 'git.message', run: () => host.commit() },
    { key: 'push', icon: 'push', label: 'Push…', shortcut: 'git.push', run: () => host.push(), disabled: !refs?.current },
    { key: 'stash', icon: 'stack', label: 'Stash Changes…', run: () => host.stash() },
    { key: 'unstash', icon: 'stack', label: 'Unstash…', shortcut: 'git.stashes', run: () => host.unstash() },
    { key: 'new', icon: 'plus', label: 'New Branch…', shortcut: 'git.new-branch', run: () => newBranch() },
    { key: 'worktree', icon: 'folder', label: 'New Worktree…', run: () => newWorktree(), disabled: Boolean(host.sshHost) },
    { key: 'revision', icon: 'tag', label: 'Checkout Tag or Revision…', run: () => checkoutRevision() },
    { key: 'push-tags', icon: 'push', label: 'Push All Tags', run: () => pushTags(), disabled: !refs?.tags?.length || !refs?.remotes?.length },
    { key: 'remotes', icon: 'remote', label: 'Manage Remotes…', run: () => host.manageRemotes() },
  ];

  function render() {
    const query = search.value;
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const actionRows = actions().filter(action => words.every(word => action.label.toLowerCase().includes(word)))
      .map(action => ({ type: 'action', ...action, key: 'action:' + action.key }));
    rows = [...actionRows];
    if (actionRows.length && refs) rows.push({ type: 'separator', key: 'separator' });
    if (refs) rows.push(...gitBranchRows(refs, { query, favorites: config.favorites, toggled }));
    let shown = 0;
    let hidden = 0;
    const nodes = [];
    for (const row of rows) {
      if (row.type === 'branch' && ++shown > gitBranchRowLimit) { hidden++; continue; }
      nodes.push(rowNode(row, words));
    }
    if (hidden) nodes.push(uiElement('p', 'git-branches-note', hidden + ' more branches and tags. Type to narrow the list.'));
    if (!refs) nodes.push(uiElement('p', 'git-branches-note', 'Loading branches…'));
    else if (words.length && rows.every(row => row.type === 'action' || row.type === 'separator')) nodes.push(uiElement('p', 'git-branches-note', 'No branches match.'));
    list.replaceChildren(...nodes);
    navigable = [...list.querySelectorAll('[role="option"]:not([aria-disabled="true"])')];
    setActive(Math.min(activeIndex, navigable.length - 1));
  }

  function highlight(target, text, words) {
    const lower = text.toLowerCase();
    const marks = [];
    for (const word of words) {
      const at = lower.indexOf(word);
      if (at >= 0) marks.push([at, at + word.length]);
    }
    marks.sort((a, b) => a[0] - b[0]);
    let at = 0;
    for (const [start, end] of marks) {
      if (start < at) continue;
      target.append(text.slice(at, start), uiElement('mark', '', text.slice(start, end)));
      at = end;
    }
    target.append(text.slice(at));
  }

  function rowNode(row, words) {
    if (row.type === 'separator') return uiElement('div', 'git-branches-separator');
    if (row.type === 'section') {
      const node = uiElement('div', 'git-branches-section', row.label);
      node.setAttribute('role', 'presentation');
      return node;
    }
    const node = uiElement('div', 'git-branch-row');
    node.id = id + '-' + row.key.replace(/[^\w-]/g, char => '_' + char.charCodeAt(0));
    node.setAttribute('role', 'option');
    node.dataset.type = row.type;
    node.dataset.key = row.key;
    node.style.setProperty('--depth', row.depth || 0);
    node.row = row;
    const text = uiElement('span', 'git-branch-label');
    if (row.type === 'action') {
      node.append(icon(row.icon));
      highlight(text, row.label, words);
      node.append(text);
      const keys = row.shortcut && shortcutText(row.shortcut);
      if (keys) node.append(uiElement('kbd', '', keys));
      if (row.disabled) node.setAttribute('aria-disabled', 'true');
    } else if (row.type === 'folder') {
      node.setAttribute('aria-expanded', String(row.open));
      node.append(icon(row.open ? 'down' : 'right'), icon('folder'));
      text.textContent = row.label;
      node.append(text, uiElement('small', 'git-branch-count', String(row.count)));
    } else if (row.kind === 'tag') {
      node.append(uiElement('span', 'git-branch-star'), icon('tag'));
      highlight(text, row.label, words);
      node.append(text);
      node.setAttribute('aria-label', row.name + ', tag');
    } else {
      const star = uiElement('span', 'git-branch-star');
      star.dataset.on = String(row.favorite);
      star.title = row.favorite ? 'Remove from favourites' : 'Add to favourites';
      star.append(icon('star'));
      star.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation(); });
      star.addEventListener('click', event => { event.stopPropagation(); toggleFavorite(row.name); });
      node.append(star, icon('branch'));
      if (row.current) { node.dataset.current = 'true'; node.setAttribute('aria-current', 'true'); }
      highlight(text, row.label, words);
      node.append(text);
      const branch = row.branch;
      const detail = [];
      if (branch?.worktree) detail.push('worktree');
      if (branch?.gone) detail.push(branch.upstream + ' gone');
      else if (branch?.upstream) detail.push(branch.upstream);
      if (detail.length) {
        const meta = uiElement('small', 'git-branch-detail', detail.join(' · '));
        if (branch.worktree) meta.title = 'Checked out in ' + branch.worktree;
        node.append(meta);
      }
      const sync = [branch?.ahead ? '↑' + branch.ahead : '', branch?.behind ? '↓' + branch.behind : ''].filter(Boolean).join(' ');
      if (sync) node.append(uiElement('small', 'git-branch-sync', sync));
      node.setAttribute('aria-label', [row.name, row.current ? 'current branch' : '', row.favorite ? 'favourite' : '', branch?.upstream ? 'tracks ' + branch.upstream : '', sync].filter(Boolean).join(', '));
    }
    node.addEventListener('pointerdown', event => event.preventDefault());
    node.addEventListener('pointermove', () => { const index = navigable.indexOf(node); if (index >= 0 && index !== activeIndex) setActive(index); });
    node.addEventListener('click', () => { setActive(navigable.indexOf(node)); choose(row, node); });
    return node;
  }

  function setActive(index) {
    for (const node of list.querySelectorAll('[aria-selected="true"]')) node.setAttribute('aria-selected', 'false');
    activeIndex = Math.max(0, index);
    const node = navigable[activeIndex];
    if (!node) { search.removeAttribute('aria-activedescendant'); return; }
    node.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', node.id);
    node.scrollIntoView({ block: 'nearest' });
  }

  function choose(row, node) {
    if (!row || row.disabled) return;
    if (row.type === 'action') { close(); row.run(); }
    else if (row.type === 'folder') toggleFolder(row);
    else if (row.type === 'branch') branchMenu(row, node);
  }

  function toggleFolder(row, open = !row.open) {
    if (open === row.open) return;
    if (toggled.has(row.key)) toggled.delete(row.key);
    else toggled.add(row.key);
    render();
  }

  function toggleFavorite(name) {
    const favorites = new Set(config.favorites);
    if (favorites.has(name)) favorites.delete(name);
    else favorites.add(name);
    config.favorites = [...favorites].slice(0, 200);
    host.layoutChanged();
    render();
  }

  // The submenu for one branch; its items depend on whether it is current, local or remote.
  function branchMenu(row, node) {
    if (row.kind === 'tag') { tagMenu(row, node); return; }
    const current = refs.current;
    const name = row.name;
    const quote = value => '‘' + value + '’';
    const items = [];
    const add = (glyph, label, action, disabled) => {
      const item = actionRow(glyph, label, action);
      item.disabled = Boolean(disabled);
      items.push(item);
    };
    const busy = Boolean(refs.operation);
    if (!row.current) add('branch', 'Checkout', () => checkout(row), busy || row.branch?.worktree);
    add('plus', 'New Branch from ' + quote(name) + '…', () => newBranch(name));
    if (!row.current && current) {
      add('branch', 'Checkout and Rebase onto ' + quote(current), () => integrate({ action: 'rebase', ref: current, branch: row.kind === 'local' ? name : undefined }, row), busy || row.kind === 'remote' || row.branch?.worktree);
      add('compare', 'Compare with ' + quote(current), () => compare(name));
      add('merge', 'Rebase ' + quote(current) + ' onto ' + quote(name), () => integrate({ action: 'rebase', ref: name }), busy);
      add('merge', 'Merge ' + quote(name) + ' into ' + quote(current), () => integrate({ action: 'merge', ref: name }), busy);
    }
    add('compare', 'Show Diff with Working Tree', () => { close(); host.diffWithWorkingTree(name); });
    if (row.kind === 'local') {
      if (row.current) add('update', 'Update', () => host.update(), !host.canUpdate());
      else add('update', 'Update', () => host.remote('Updating ' + name, op => api.gitBranchUpdate(host.root(), op, name), () => 'Updated ' + name + ' from ' + row.branch.upstream + '.'), !row.branch?.upstream || row.branch?.gone);
      add('push', 'Push…', async () => {
        if (!await host.confirmPush(name)) return;
        host.remote('Pushing ' + name, op => api.gitBranchPush(host.root(), op, name, config.hooks), upstream => 'Pushed ' + name + ' to ' + upstream + '.');
      });
      add('edit', 'Rename…', () => rename(name));
    }
    add('star', row.favorite ? 'Remove from Favourites' : 'Add to Favourites', () => toggleFavorite(name));
    if (row.kind === 'local') add('close', 'Delete', () => deleteBranch(row), row.current);
    else add('close', 'Delete on Remote', () => deleteBranch(row));
    const bounds = node.getBoundingClientRect();
    showMenu(submenu, items, bounds.right - 8, bounds.top, node);
    const reopen = () => { if (!submenu.matches(':popover-open') && popup.matches(':popover-open')) search.focus(); };
    submenu.addEventListener('toggle', reopen, { once: true });
  }

  // A tag: check it out, branch from it, push it to or delete it on each remote, or delete it here.
  function tagMenu(row, node) {
    const name = row.name;
    const remotes = refs.remotes || [];
    const items = [];
    const add = (glyph, label, action, disabled) => {
      const item = actionRow(glyph, label, action);
      item.disabled = Boolean(disabled);
      items.push(item);
    };
    add('branch', 'Checkout', () => checkoutTag(name), Boolean(refs.operation));
    add('plus', 'New Branch from ‘' + name + '’…', () => newBranch(name));
    add('compare', 'Show Diff with Working Tree', () => { close(); host.diffWithWorkingTree(name); });
    if (!remotes.length) add('push', 'Push', () => {}, true);
    for (const remote of remotes) add('push', remotes.length > 1 ? 'Push to ' + remote : 'Push', () => pushTag(name, remote));
    add('stack', 'Copy Name', () => { window.jov.writeClipboard(name); host.status('Copied the tag name ' + name + '.', 'info'); });
    add('close', 'Delete…', () => deleteTag(name));
    for (const remote of remotes) add('close', 'Delete on ' + remote + '…', () => deleteTag(name, remote));
    const bounds = node.getBoundingClientRect();
    showMenu(submenu, items, bounds.right - 8, bounds.top, node);
    const reopen = () => { if (!submenu.matches(':popover-open') && popup.matches(':popover-open')) search.focus(); };
    submenu.addEventListener('toggle', reopen, { once: true });
  }

  async function checkoutTag(name) {
    if (!await host.saveEdits()) return;
    const result = await host.run(() => api.gitCheckout(host.root(), { kind: 'revision', name, hooks: config.hooks }));
    if (!result || result.result === 'cancelled') return;
    host.status(checkoutText(result, name + ' (detached HEAD)'), result.stashConflicts ? 'error' : undefined);
  }

  function pushTag(name, remote) {
    return host.remote('Pushing ' + name, op => api.gitTagPush(host.root(), op, { name, remote, hooks: config.hooks }), result => 'Pushed the tag ' + name + ' to ' + result.remote + '.');
  }

  function pushTags() {
    return host.remote('Pushing tags', op => api.gitTagPush(host.root(), op, { all: true, hooks: config.hooks }), result => 'Pushed all tags to ' + result.remote + '.');
  }

  async function deleteTag(name, remote) {
    if (remote) {
      await host.remote('Deleting ' + name + ' on ' + remote, op => api.gitTagDelete(host.root(), op, { name, remote }), done => (done ? 'Deleted the tag ' + name + ' on ' + remote + '.' : ''));
      return;
    }
    const done = await host.run(() => api.gitTagDelete(host.root(), null, { name }));
    if (done) host.status('Deleted the tag ' + name + '.');
  }

  submenu.addEventListener('keydown', event => {
    const items = [...submenu.querySelectorAll('button:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (event.key === 'ArrowLeft') { event.preventDefault(); submenu.hidePopover(); search.focus(); return; }
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  });

  search.addEventListener('input', () => { activeIndex = 0; render(); });
  search.addEventListener('keydown', event => {
    const row = navigable[activeIndex]?.row;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (shortcut(event)) return event.preventDefault();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (navigable.length) setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + navigable.length) % navigable.length);
    } else if ((event.key === 'PageDown' || event.key === 'PageUp') && navigable.length) {
      setActive(Math.max(0, Math.min(navigable.length - 1, activeIndex + (event.key === 'PageDown' ? 10 : -10))));
    } else if (event.key === 'Enter' && plain) choose(row, navigable[activeIndex]);
    else if (event.key === 'ArrowRight' && plain && search.selectionStart === search.value.length && row && row.type !== 'action') {
      if (row.type === 'folder') toggleFolder(row, true);
      else choose(row, navigable[activeIndex]);
    } else if (event.key === 'ArrowLeft' && plain && search.selectionStart === 0 && row?.type === 'folder') toggleFolder(row, false);
    else return;
    event.preventDefault();
  });

  // The block's shortcuts also work while the popup has focus.
  function shortcut(event) {
    const id = blockShortcut(event, 'git');
    let action;
    if (id === 'git.update') action = host.canUpdate() ? () => host.update() : null;
    else if (id === 'git.push') action = () => host.push();
    else if (id === 'git.message') action = () => host.commit();
    else if (id === 'git.new-branch') { newBranch(); return true; }
    else return false;
    if (action) { close(); action(); }
    return true;
  }

  async function load() {
    const request = ++ticket;
    try {
      const result = await api.gitBranches(host.root());
      if (request !== ticket) return;
      refs = result;
      // Prefer the current branch's row so Enter on an empty query acts on the obvious target.
      if (view.hidden) render();
    } catch (error) {
      if (request !== ticket) return;
      list.replaceChildren(uiElement('p', 'git-branches-note error', errorText(error)));
    }
  }

  function place() {
    const bounds = anchor.getBoundingClientRect();
    positionPopup(popup, bounds.left - 8, bounds.bottom + 4);
  }

  function open(then) {
    if (!host.root()) return;
    if (!popup.matches(':popover-open')) {
      search.value = '';
      activeIndex = 0;
      refs = undefined;
      showList();
      popup.showPopover({ source: anchor });
      anchor.setAttribute('aria-expanded', 'true');
    }
    place();
    search.focus();
    const loading = load();
    if (then) loading.then(() => { if (refs && popup.matches(':popover-open')) then(); });
  }

  function close() {
    if (submenu.matches(':popover-open')) submenu.hidePopover();
    if (popup.matches(':popover-open')) popup.hidePopover();
  }

  popup.addEventListener('toggle', event => {
    if (event.newState !== 'closed') return;
    ticket++;
    anchor.setAttribute('aria-expanded', 'false');
    if (!pane.isConnected) return;
    if (document.activeElement === document.body || popup.contains(document.activeElement)) anchor.focus();
  });

  // Forms and the comparison replace the list inside the popup; Escape or Cancel goes back.
  function showList() {
    view.hidden = true;
    view.replaceChildren();
    searchRow.hidden = list.hidden = false;
    render();
    search.focus();
  }

  function showView(...nodes) {
    searchRow.hidden = list.hidden = true;
    view.hidden = false;
    view.replaceChildren(...nodes);
    place();
  }

  view.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    showList();
  });

  function form(options) {
    const built = gitForm({ ...options, id, onCancel: () => showList(), onDone: () => close() });
    showView(built.element);
    built.focus();
    return built.element;
  }

  const localNames = () => new Set(refs.local.map(branch => branch.name));
  const nameProblem = value => {
    if (!value) return '';
    if (!gitBranchNameValid(value)) return 'Branch names cannot contain spaces, ~ ^ : ? * [ \\ or "..", start with "-" or end with "/", "." or ".lock".';
    if (localNames().has(value)) return 'A branch named ' + value + ' already exists.';
    return '';
  };

  function newBranch(from) {
    if (!popup.matches(':popover-open')) { open(() => newBranch(from)); return; }
    if (!refs) return;
    const remote = from && refs.remote.some(branch => branch.name === from);
    const suggestion = remote ? from.slice(from.indexOf('/') + 1) : '';
    const checkout = uiSwitch('Checkout branch', true, () => {});
    form({
      title: 'New Branch', detail: 'From ' + (from || refs.current || refs.head || 'HEAD') + '.', label: 'Name', value: localNames().has(suggestion) ? '' : suggestion,
      placeholder: 'feature/name', submit: 'Create', check: nameProblem, extra: [checkout],
      action: async name => {
        const switching = checkout.input.checked;
        if (switching && !await host.saveEdits()) return false;
        const done = await host.attempt(() => api.gitBranchCreate(host.root(), { name, from: from || null, checkout: switching, hooks: config.hooks }));
        if (!done) return false;
        host.status(switching ? 'Created and checked out ' + name + '.' : 'Created ' + name + '.');
        return true;
      },
    });
  }

  function rename(from) {
    form({
      title: 'Rename Branch', detail: from, label: 'New name', value: from, submit: 'Rename',
      check: value => (value === from ? '' : nameProblem(value)),
      action: async name => {
        if (name === from) return true;
        const done = await host.attempt(() => api.gitBranchRename(host.root(), from, name));
        if (!done) return false;
        if ((config.favorites || []).includes(from)) { config.favorites = config.favorites.map(item => (item === from ? name : item)); host.layoutChanged(); }
        host.status('Renamed ' + from + ' to ' + name + '.');
        return true;
      },
    });
  }

  function checkoutRevision() {
    if (!popup.matches(':popover-open')) { open(checkoutRevision); return; }
    if (!refs) return;
    form({
      title: 'Checkout Tag or Revision', label: 'Tag, branch or commit', placeholder: 'v1.2.0 or 1a2b3c4', submit: 'Checkout',
      options: [...refs.tags, ...refs.local.map(branch => branch.name), ...refs.remote.map(branch => branch.name)],
      check: value => (value && (value.startsWith('-') || /[\x00-\x20\x7f]/.test(value)) ? 'Enter one tag, branch or commit.' : ''),
      hint: () => 'This leaves HEAD detached: new commits belong to no branch until you create one.',
      action: async value => {
        if (!await host.saveEdits()) return false;
        const result = await host.attempt(() => api.gitCheckout(host.root(), { kind: 'revision', name: value, hooks: config.hooks }));
        if (!result) return false;
        if (result.result === 'cancelled') return true;
        host.status(checkoutText(result, value + ' (detached HEAD)'), result.stashConflicts ? 'error' : undefined);
        return true;
      },
    });
  }

  function newWorktree() {
    if (!popup.matches(':popover-open')) { open(newWorktree); return; }
    if (!refs) return;
    form({
      title: 'New Worktree', detail: 'A second working folder for another branch of this repository.', label: 'Branch', placeholder: 'feature/name', submit: 'Choose Folder…',
      options: refs.local.filter(branch => !branch.current && !branch.worktree).map(branch => branch.name),
      check: value => {
        if (!value) return '';
        if (!gitBranchNameValid(value)) return 'Enter a valid branch name.';
        const branch = refs.local.find(item => item.name === value);
        if (branch?.current) return value + ' is checked out here.';
        if (branch?.worktree) return value + ' is already checked out in ' + branch.worktree + '.';
        return '';
      },
      hint: value => (value && !localNames().has(value) ? 'Creates ' + value + ' from ' + (refs.current || 'HEAD') + '.' : value ? 'Checks out ' + value + '.' : ''),
      action: async branch => {
        const created = await host.attempt(() => api.gitWorktreeAdd(host.root(), { branch, create: !localNames().has(branch) }));
        if (!created) return false;
        host.status('Created a worktree for ' + created.branch + ' in ' + created.path + '.');
        host.openWorktree(created.path);
        return true;
      },
    });
  }

  async function compare(ref) {
    showView(uiElement('p', 'git-branches-note', 'Comparing…'));
    let result;
    try {
      result = await api.gitCompare(host.root(), ref);
    } catch (error) {
      showView(uiElement('p', 'git-branches-note error', errorText(error)), uiActions(button('Back', () => showList())));
      return;
    }
    if (!popup.matches(':popover-open')) return;
    const current = refs.current || 'HEAD';
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
    const section = (title, commits) => {
      const block = uiElement('section', 'git-compare-section');
      block.append(uiElement('h3', 'git-branches-section', title + ' · ' + commits.length));
      if (!commits.length) block.append(uiElement('p', 'git-branches-note', 'No commits.'));
      const items = uiElement('ul', 'git-compare-list');
      for (const commit of commits) {
        const item = uiElement('li', 'git-compare-commit');
        item.append(uiElement('code', '', commit.hash), uiElement('span', '', commit.subject));
        const meta = uiElement('small', '', commit.author + ' · ' + date.format(commit.date));
        item.append(meta);
        items.append(item);
      }
      block.append(items);
      return block;
    };
    const heading = uiElement('div', 'git-branches-title');
    heading.append(uiElement('strong', '', 'Compare ' + ref + ' with ' + current));
    if (result.more) heading.append(uiElement('small', '', 'Showing the newest 200 commits on each side.'));
    const back = button('Back', () => showList());
    const body = uiElement('div', 'git-compare');
    body.tabIndex = 0;
    body.append(section('In ' + ref + ', not in ' + current, result.incoming), section('In ' + current + ', not in ' + ref, result.outgoing));
    showView(heading, body, uiActions(back));
    back.focus();
  }

  function checkoutText(result, target) {
    if (result.stashConflicts) return 'Checked out ' + target + '. Your local changes conflict with it and are kept in the stash (see Stashes).';
    return 'Checked out ' + target + (result.smart ? ', keeping local changes.' : '.');
  }

  async function checkout(row) {
    if (!await host.saveEdits()) return;
    const result = await host.run(() => api.gitCheckout(host.root(), { kind: row.kind, name: row.name, hooks: config.hooks }));
    if (!result || result.result === 'cancelled') return;
    host.status(checkoutText(result, result.branch || row.name), result.stashConflicts ? 'error' : undefined);
  }

  async function integrate(request, row) {
    if (!await host.saveEdits()) return;
    const current = refs.current;
    const result = await host.run(() => api.gitIntegrate(host.root(), { ...request, hooks: config.hooks }));
    if (!result) return;
    if (result.result === 'conflicts') host.status((result.operation === 'rebase' ? 'Rebase' : 'Merge') + ' stopped on conflicts. Resolve them, then Continue or Abort.', 'error');
    else if (result.result === 'current') host.status(request.action === 'merge' ? 'Already up to date with ' + request.ref + '.' : (request.branch || current) + ' is already based on ' + request.ref + '.');
    else if (request.action === 'merge') host.status('Merged ' + request.ref + ' into ' + current + '.');
    else host.status('Rebased ' + (request.branch || row?.name || current) + ' onto ' + request.ref + '.');
  }

  async function deleteBranch(row) {
    if (row.kind === 'local') {
      const done = await host.run(() => api.gitBranchDelete(host.root(), null, { kind: 'local', name: row.name }));
      if (done) host.status('Deleted ' + row.name + '.');
    } else {
      await host.remote('Deleting ' + row.name, op => api.gitBranchDelete(host.root(), op, { kind: 'remote', name: row.name }), done => (done ? 'Deleted ' + row.name + ' on the remote.' : ''));
    }
    if ((config.favorites || []).includes(row.name)) { config.favorites = config.favorites.filter(item => item !== row.name); host.layoutChanged(); }
  }

  const onAnchor = event => {
    event.preventDefault();
    if (popup.matches(':popover-open')) close();
    else open();
  };
  anchor.addEventListener('click', onAnchor);

  return {
    open, close, newBranch,
    pushTags: () => pushTags(),
    get isOpen() { return popup.matches(':popover-open'); },
    dispose() {
      ticket++;
      anchor.removeEventListener('click', onAnchor);
      close();
      popup.remove();
      submenu.remove();
    },
  };
}

if (typeof module !== 'undefined') module.exports = { gitBranchRows, gitBranchNameValid };
