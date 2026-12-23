// Quick Open for File Viewer (docs/plans/TERMINAL-PLAN.md, F3): a popup that lists the files under the granted
// folder of a block's file and opens one in the block. The main process walks the folder when the popup opens
// (`fs:find`); closing it cancels the walk and drops the list, so nothing is indexed or watched in between.
const quickOpenRowLimit = 100;

// The files (relative paths, nearest folder first) whose path holds every word of `query`, best first: names
// that start with the first word, then names holding every word, names holding one, and folders. Equal
// matches keep their order. Both separators match, so `src/app` finds `src\app.js`.
function quickOpenMatches(files, query, limit = quickOpenRowLimit) {
  const words = String(query).toLowerCase().replaceAll('\\', '/').split(/\s+/).filter(Boolean);
  if (!words.length) return { rows: files.slice(0, limit), total: files.length };
  const ranks = [[], [], [], []];
  for (const file of files) {
    const text = file.toLowerCase().replaceAll('\\', '/');
    if (!words.every(word => text.includes(word))) continue;
    const name = text.slice(text.lastIndexOf('/') + 1);
    const rank = words.every(word => name.includes(word)) ? (name.startsWith(words[0]) ? 0 : 1)
      : words.some(word => name.includes(word)) ? 2 : 3;
    ranks[rank].push(file);
  }
  const found = ranks.flat();
  return { rows: found.slice(0, limit), total: found.length };
}

// `locations()` gives local paths to search from, tried in order until one is inside a granted folder.
// `onOpen(path)` gets the chosen file, `onClose()` runs when the popup closes with the focus still in it.
function createQuickOpen({ pane, locations, onOpen, onClose }) {
  const id = pane.dataset.id + '-quick-open';
  const popup = uiElement('div', 'popup quick-open');
  popup.popover = 'auto';
  popup.id = id;
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', 'Quick Open');
  const searchRow = uiElement('div', 'quick-open-search');
  const search = fileInput('Search files by name', 'search');
  search.placeholder = 'Search files by name…';
  search.maxLength = 200;
  search.setAttribute('role', 'combobox');
  search.setAttribute('aria-autocomplete', 'list');
  search.setAttribute('aria-expanded', 'true');
  search.setAttribute('aria-controls', id + '-list');
  searchRow.append(icon('search'), search);
  const list = uiElement('div', 'quick-open-list');
  list.id = id + '-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Files');
  const state = widgetState();
  const foot = uiElement('div', 'quick-open-foot');
  const folder = uiElement('span', 'quick-open-root');
  const count = uiElement('span', 'quick-open-count');
  count.setAttribute('role', 'status');
  foot.append(folder, count);
  popup.append(searchRow, list, state.element, foot);

  let lease;
  let result = null;
  let rows = [];
  let current = 0;
  let chosen;

  const isOpen = () => popup.matches(':popover-open');

  function setCurrent(index) {
    rows[current]?.setAttribute('aria-selected', 'false');
    current = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[current];
    if (!row) { search.removeAttribute('aria-activedescendant'); return; }
    row.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function rowNode(file, index, words) {
    const node = uiElement('div', 'quick-open-row');
    node.id = id + '-' + index;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');
    node.title = file;
    node.file = file;
    const name = uiElement('span', 'quick-open-name');
    const parent = uiElement('span', 'quick-open-folder');
    const cut = file.length - fileName(file).length;
    markMatches(name, file.slice(cut), words);
    markMatches(parent, file.slice(0, Math.max(0, cut - 1)), words);
    node.append(icon('file'), name, parent);
    return node;
  }

  function render() {
    if (!result) return;
    const words = search.value.toLowerCase().replace(/[\\/]/g, pathSeparator).split(/\s+/).filter(Boolean);
    const { rows: files, total } = quickOpenMatches(result.files, search.value);
    rows = files.map((file, index) => rowNode(file, index, words));
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    list.scrollTop = 0;
    if (rows.length) state.hide();
    else {
      state.show({ symbol: 'search', title: words.length ? 'No files match' : 'No files in this folder',
        detail: result.truncated ? 'The folder is large, so only the files nearest to this one were searched.' : 'Links, .git and node_modules are left out.' });
    }
    count.textContent = (total > rows.length ? 'First ' + fileNumber.format(rows.length) + ' of ' : '') + fileNumber.format(total) + (total === 1 ? ' file' : ' files')
      + (result.truncated ? ' · partial list' : '');
    count.title = (result.truncated ? 'The folder is large, so only the files nearest to this one are listed. ' : '') + 'Links, .git, .hg, .svn and node_modules are left out.';
    current = 0;
    setCurrent(0);
  }

  function cancel() {
    if (lease) window.jov.fsFindCancel(lease).catch(report);
    lease = undefined;
  }

  function show(options) {
    rows = [];
    list.replaceChildren();
    list.hidden = true;
    search.removeAttribute('aria-activedescendant');
    count.textContent = '';
    state.show(options);
  }

  async function load() {
    cancel();
    const request = lease = crypto.randomUUID();
    result = null;
    folder.textContent = '';
    show({ symbol: 'file', tone: 'loading', title: 'Listing files…' });
    try {
      for (const location of [...locations(), chosen].filter(Boolean)) {
        const next = await window.jov.fsFind(request, location);
        if (request !== lease) return;
        if (!next.root) continue;
        result = next;
        folder.textContent = folder.title = next.root;
        render();
        return;
      }
      show({ symbol: 'folder', title: 'Choose a folder to search', detail: 'Quick Open lists the files of a folder you allow. There is none around this block yet.',
        actions: [Object.assign(button('Choose Folder…', choose), { className: 'primary' })] });
    } catch (error) {
      if (request !== lease) return;
      show({ symbol: 'warning', tone: 'error', title: 'Could not list the files', detail: errorText(error), actions: [button('Try Again', load)] });
    } finally {
      if (request === lease) lease = undefined;
    }
  }

  // The native picker grants the folder, as Browse does in File Explorer.
  async function choose() {
    try {
      const listing = await window.jov.fsChooseFolder(locations()[0] && fileParent(locations()[0]));
      if (!listing || !pane.isConnected) return;
      chosen = listing.directory;
      if (!isOpen()) return;
      search.focus();
      load();
    } catch (error) { report(error); }
  }

  function place() {
    const bounds = pane.getBoundingClientRect();
    const bar = pane.querySelector('.pane-bar').getBoundingClientRect();
    positionPopup(popup, bounds.left + (bounds.width - popup.offsetWidth) / 2, bar.bottom + 4);
  }

  function open() {
    if (isOpen()) { search.focus(); return; }
    document.body.append(popup);
    search.value = '';
    popup.showPopover();
    place();
    search.focus();
    load();
  }

  function close() { if (isOpen()) popup.hidePopover(); }

  function pick(row) {
    if (!row || !result) return;
    const target = fileJoin(result.root, row.file);
    close();
    onOpen(target);
  }

  popup.addEventListener('toggle', event => {
    if (event.newState !== 'closed') return;
    cancel();
    result = null;
    rows = [];
    list.replaceChildren();
    const held = popup.contains(document.activeElement) || document.activeElement === document.body;
    popup.remove();
    if (held && pane.isConnected) onClose();
  });
  search.addEventListener('input', render);
  popup.addEventListener('keydown', event => {
    if (event.isComposing) return;
    // The shortcut that opened the popup closes it.
    if (blockShortcut(event, 'viewer') === 'viewer.quick-open') close();
    else if (event.target !== search) return;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (rows.length) setCurrent((current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if (event.key === 'PageDown' || event.key === 'PageUp') setCurrent(current + (event.key === 'PageDown' ? 10 : -10));
    else if (event.key === 'Enter') pick(rows[current]);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  // The search field keeps the focus while a row is clicked.
  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => pick(event.target.closest('.quick-open-row')));

  return { open, close };
}

if (typeof module !== 'undefined') module.exports = { quickOpenMatches, quickOpenRowLimit };
