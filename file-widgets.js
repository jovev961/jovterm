'use strict';

function fileServiceFor(context) {
  if (context?.kind === 'local') return window.jov;
  throw new Error('This filesystem context is unavailable.');
}
const fileJoin = (directory, name) => directory.replace(/[\\/]$/, '') + '\\' + name;
const fileParent = filename => filename.replace(/[^\\/]+$/, '').replace(/(.)[\\/]$/, (all, last) => last === ':' ? all : last);
const fileName = filename => filename.split(/[\\/]/).pop();
const sameFilePath = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const fileCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const fileNumber = new Intl.NumberFormat();
const fileSizeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
function displayFileSize(bytes) {
  if (bytes < 1024) return fileNumber.format(bytes) + ' B';
  const unit = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return fileSizeNumber.format(bytes / 1024 ** unit) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit];
}
const fileDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
let fileTransfer;
let draggedFilePath;

function fileElement(tag, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

function fileInput(label, type = 'text') {
  const input = fileElement('input');
  input.type = type;
  input.name = label.toLowerCase().replaceAll(' ', '-');
  input.setAttribute('aria-label', label);
  input.autocomplete = 'off';
  input.spellcheck = false;
  return input;
}

function fileSelect(label, options) {
  const select = fileElement('select');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) select.add(new Option(text, value));
  return select;
}

function fileOptions(label, controls) {
  const details = fileElement('details', 'file-options');
  const summary = fileElement('summary');
  summary.textContent = label;
  details.append(summary, controls);
  return details;
}

function fileStatus() {
  const status = fileElement('div', 'file-status');
  status.setAttribute('role', 'status');
  return status;
}

function fileError(error) {
  return error.message?.replace(/^Error invoking remote method '[^']+': Error: /, '') || String(error);
}

function fileDialog(label, value = '') {
  const dialog = fileElement('dialog');
  const form = fileElement('form');
  form.method = 'dialog';
  const field = fileInput(label);
  field.value = value;
  field.required = true;
  const caption = fileElement('label');
  caption.append(label, field);
  const submit = fileElement('button');
  submit.type = 'submit';
  submit.textContent = 'Apply';
  form.append(caption, button('Cancel', () => dialog.close()), submit);
  dialog.append(form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === 'apply' ? field.value : null);
    };
    form.onsubmit = event => { event.preventDefault(); dialog.close('apply'); };
    dialog.showModal();
    field.select();
  });
}

function followFileDirectories(fileApi, callback, file = false) {
  let unsubscribe;
  const paths = new Map();
  return {
    set(directories) {
      const next = new Map(directories.filter(Boolean).map(directory => [directory.toLowerCase(), directory]));
      for (const [key, id] of paths) {
        if (!next.has(key)) {
          paths.delete(key);
          fileApi.fsUnwatch(id).catch(report);
        }
      }
      for (const [key, directory] of next) {
        if (paths.has(key)) continue;
        const id = crypto.randomUUID();
        paths.set(key, id);
        fileApi.fsWatch(id, directory, file).catch(error => {
          if (paths.get(key) !== id) return;
          paths.delete(key);
          report(error);
        });
      }
      if (paths.size && !unsubscribe) unsubscribe = fileApi.onFileChange((directory, names) => {
        for (const key of paths.keys()) {
          if (!sameFilePath(file ? fileParent(key) : key, directory)) continue;
          if (!file || !names || names.includes(fileName(key))) callback(directory);
          break;
        }
      });
      if (!paths.size && unsubscribe) {
        unsubscribe();
        unsubscribe = undefined;
      }
    },
  };
}

function initializeFileExplorer({ pane, tab, record, signal }) {
  const fileApi = fileServiceFor(record.context);
  const config = record.config;
  const content = fileElement('div', 'widget-content file-pane explorer-widget');
  const toolbar = fileElement('div', 'file-toolbar');
  const breadcrumbs = fileElement('nav', 'file-breadcrumbs');
  breadcrumbs.setAttribute('aria-label', 'Folder breadcrumbs');
  const pathInput = fileInput('Folder path');
  pathInput.placeholder = 'Folder path…';
  const search = fileInput('Filter files', 'search');
  search.placeholder = 'Filter files…';
  const mode = fileSelect('Explorer view', [['list', 'Details'], ['tree', 'Tree']]);
  const sort = fileSelect('Sort entries', [['name', 'Name'], ['size', 'Size'], ['modified', 'Modified'], ['type', 'Type']]);
  const kind = fileSelect('Filter by type', [['all', 'All items'], ['folders', 'Folders'], ['files', 'Files']]);
  const bookmarks = fileSelect('Favorite folders', [['', 'Favorites']]);
  const hidden = fileElement('label');
  const hiddenCheck = fileInput('Show hidden files', 'checkbox');
  hidden.append(hiddenCheck, 'Hidden');
  const sync = fileElement('label');
  const syncCheck = fileInput('Follow local terminal directory', 'checkbox');
  sync.append(syncCheck, 'Follow CWD');
  const tools = fileElement('div', 'file-toolbar');
  const filterTools = fileElement('div', 'file-toolbar');
  const options = fileOptions('Options', filterTools);
  const columns = fileElement('div', 'file-columns file-entry');
  for (const title of ['Name', 'Size', 'Modified']) {
    const label = fileElement('span');
    label.textContent = title;
    columns.append(label);
  }
  const viewport = fileElement('div', 'file-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', 'Directory entries');
  const canvas = fileElement('div', 'file-canvas');
  const status = fileStatus();
  status.textContent = 'Browse to grant access to a folder.';
  const menu = fileElement('div', 'file-action-menu file-toolbar');
  menu.hidden = true;
  viewport.append(canvas);
  content.append(toolbar, breadcrumbs, pathInput, tools, menu, columns, viewport, status);
  pane.append(content);

  viewport.setAttribute('role', 'listbox');
  const rowHeight = 26;
  const expanded = new Map();
  const queued = new Set();
  const watcher = followFileDirectories(fileApi, refresh);
  const observer = new ResizeObserver(draw);
  let listing;
  let rows = [];
  let selected = -1;
  let generation = 0;
  let visible = false;
  let refreshing = false;
  let navigating = false;
  let cwdTarget;

  function updateBookmarks() {
    bookmarks.replaceChildren(new Option('Favorites', ''));
    for (const path of readList('fileFavorites').slice(0, 32)) {
      if (typeof path === 'string') bookmarks.add(new Option(path, path));
    }
  }

  function favorite() {
    if (!listing) return;
    const directory = listing.directory;
    const entries = readList('fileFavorites').filter(path => typeof path === 'string');
    const exists = entries.some(path => sameFilePath(path, directory));
    localStorage.setItem('fileFavorites', JSON.stringify((exists
      ? entries.filter(path => !sameFilePath(path, directory)) : [directory, ...entries]).slice(0, 32)));
    updateBookmarks();
    status.textContent = exists ? 'Removed from favorites.' : 'Added to favorites.';
  }

  function updateBreadcrumbs() {
    breadcrumbs.replaceChildren();
    if (!listing) return;
    let directory = listing.directory;
    const paths = [directory];
    while (!sameFilePath(directory, listing.root) && !sameFilePath(directory, fileParent(directory)) && paths.length < 64) {
      directory = fileParent(directory);
      paths.unshift(directory);
    }
    for (const path of paths) breadcrumbs.append(button(fileName(path) || path, () => navigate(path), path));
    breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
  }

  function updateWatches() {
    watcher.set(visible && listing ? [listing.directory, ...expanded.keys()] : []);
  }

  function projection(reset = false) {
    const previous = rows[selected]?.path;
    const query = search.value.toLowerCase();
    const order = sort.value;
    const compareName = (a, b) => fileCollator.compare(a.name, b.name);
    const extension = entry => entry.name.includes('.') ? entry.name.split('.').pop().toLowerCase() : '';
    const compare = (a, b) => Number(b.directory) - Number(a.directory) ||
      (order === 'size' ? (b.size ?? 0) - (a.size ?? 0) : order === 'modified' ? (b.mtime ?? 0) - (a.mtime ?? 0)
        : order === 'type' ? extension(a).localeCompare(extension(b)) : 0) || compareName(a, b);
    rows = [];
    function append(snapshot, level) {
      for (const entry of snapshot.entries.filter(entry => config.showHidden || !entry.hidden).sort(compare)) {
        const path = fileJoin(snapshot.directory, entry.name);
        if ((!query || entry.name.toLowerCase().includes(query)) &&
            (kind.value === 'all' || (kind.value === 'folders') === entry.directory)) {
          rows.push({ ...entry, path, level });
        }
        if (mode.value === 'tree' && expanded.has(path)) append(expanded.get(path), level + 1);
      }
    }
    if (listing) append(listing, 0);
    selected = reset ? -1 : rows.findIndex(row => row.path === previous);
    if (reset) viewport.scrollTop = 0;
    columns.hidden = mode.value === 'tree';
    canvas.style.height = rows.length * rowHeight + 'px';
    status.textContent = listing ? fileNumber.format(rows.length) + ' items' +
      (listing.truncated || [...expanded.values()].some(folder => folder.truncated) ? ' · Listing limit reached' : '') : 'Browse to grant access to a folder.';
    draw();
  }

  function chooseRow(index, reveal = false) {
    if (!rows.length) return;
    selected = Math.max(0, Math.min(rows.length - 1, index));
    if (reveal) {
      const top = selected * rowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      else if (top + rowHeight > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = top + rowHeight - viewport.clientHeight;
    }
    draw();
  }

  function draw() {
    if (!visible) return;
    const start = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - 5);
    const end = Math.min(rows.length, start + Math.ceil(viewport.clientHeight / rowHeight) + 11);
    const fragment = document.createDocumentFragment();
    const tree = mode.value === 'tree';
    for (let index = start; index < end; index++) {
      const entry = rows[index];
      const row = fileElement('div', 'file-entry file-row' + (tree ? ' tree' : ''));
      row.style.top = index * rowHeight + 'px';
      row.id = pane.dataset.id + '-file-' + index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-label', entry.name);
      row.setAttribute('aria-selected', String(index === selected));
      row.setAttribute('aria-posinset', String(index + 1));
      row.setAttribute('aria-setsize', String(rows.length));
      row.classList.toggle('selected', index === selected);
      const name = button('', () => { viewport.focus(); chooseRow(index); }, entry.name);
      name.tabIndex = -1;
      name.style.paddingInlineStart = 5 + entry.level * 14 + 'px';
      name.append(icon(entry.directory ? 'folder' : entry.link ? 'remote' : /\.(png|jpe?g|webp|gif)$/i.test(entry.name) ? 'grid' : /\.(js|ts|py|json|xml|css)$/i.test(entry.name) ? 'terminal' : 'file'));
      if (tree && entry.directory) {
        name.setAttribute('aria-expanded', String(expanded.has(entry.path)));
        name.append(expanded.has(entry.path) ? '▾ ' : '▸ ');
      }
      name.append(entry.name);
      row.append(name);
      row.ondblclick = () => open(entry);
      row.oncontextmenu = event => {
        event.preventDefault();
        viewport.focus();
        chooseRow(index);
        actions(entry);
      };
      row.draggable = !entry.link;
      row.ondragstart = event => {
        draggedFilePath = entry.path;
        event.dataTransfer.setData('application/x-jovterm-file', entry.path);
        event.dataTransfer.effectAllowed = 'copyMove';
      };
      row.ondragend = () => { draggedFilePath = undefined; };
      if (entry.directory) {
        row.ondragover = event => {
          if (!draggedFilePath || draggedFilePath === entry.path) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
        };
        row.ondrop = event => {
          if (!draggedFilePath) return;
          event.preventDefault();
          event.stopPropagation();
          operation(() => fileApi.fsTransfer(draggedFilePath, entry.path, !event.ctrlKey));
        };
      }
      if (!tree) {
        const size = fileElement('span');
        size.textContent = entry.size == null ? '—' : displayFileSize(entry.size);
        if (entry.size != null) size.title = fileNumber.format(entry.size) + ' bytes';
        const modified = fileElement('span');
        modified.textContent = entry.mtime == null ? '—' : fileDate.format(entry.mtime);
        row.append(size, modified);
      }
      fragment.append(row);
    }
    canvas.replaceChildren(fragment);
    if (selected >= start && selected < end) viewport.setAttribute('aria-activedescendant', pane.dataset.id + '-file-' + selected);
    else viewport.removeAttribute('aria-activedescendant');
  }

  async function navigate(path, choose = false) {
    if (!visible || (!path && !choose)) return;
    const request = ++generation;
    navigating = true;
    status.textContent = 'Loading folder…';
    menu.hidden = true;
    try {
      const next = await (choose ? fileApi.fsChooseFolder(listing?.directory || currentDirectory(tab)) : fileApi.fsList(path));
      if (!visible || request !== generation || !next) return;
      listing = next;
      config.directory = next.directory;
      expanded.clear();
      queued.clear();
      pathInput.value = next.directory;
      updateBreadcrumbs();
      updateWatches();
      projection(true);
    } catch (error) {
      if (visible && request === generation) status.textContent = fileError(error);
    } finally {
      if (request === generation) {
        navigating = false;
        if (queued.size) refresh();
      }
    }
  }

  async function refresh(directory) {
    if (!visible || !listing) return;
    if (directory) queued.add(directory);
    if (refreshing || navigating) return;
    refreshing = true;
    const request = generation;
    try {
      while (visible && request === generation && queued.size) {
        const target = queued.values().next().value;
        queued.delete(target);
        try {
          const next = await fileApi.fsList(target);
          if (!visible || request !== generation) break;
          if (sameFilePath(target, listing.directory)) listing = next;
          else if (expanded.has(target)) expanded.set(target, next);
          projection();
        } catch (error) {
          if (visible && request === generation) status.textContent = fileError(error);
        }
      }
    } finally {
      refreshing = false;
      if (visible && queued.size && !navigating) refresh();
    }
  }

  async function operation(action) {
    try {
      const result = await action();
      if (result && visible) {
        if (listing) queued.add(listing.directory);
        for (const path of expanded.keys()) queued.add(path);
        refresh();
      }
    } catch (error) { if (visible) status.textContent = fileError(error); }
  }

  function openViewer(entry) {
    dispatchWidgetCommand('explorer', tab, 'preview.open', { path: entry.path, name: entry.name });
  }

  async function open(entry) {
    if (!entry) return;
    if (!entry.directory) { openViewer(entry); return; }
    if (mode.value === 'list') { navigate(entry.path); return; }
    if (expanded.has(entry.path)) {
      for (const key of expanded.keys()) {
        if (key === entry.path || key.startsWith(entry.path + '\\')) expanded.delete(key);
      }
    } else {
      if (expanded.size >= 16) { status.textContent = 'Collapse a folder before expanding another.'; return; }
      const request = generation;
      try {
        const next = await fileApi.fsList(entry.path);
        if (!visible || request !== generation || mode.value !== 'tree') return;
        if (expanded.size >= 16) return;
        expanded.set(entry.path, next);
      } catch (error) { if (visible) status.textContent = fileError(error); return; }
    }
    updateWatches();
    projection();
  }

  function actions(entry = rows[selected]) {
    const directory = entry?.directory ? entry.path : listing?.directory;
    if (!directory) return;
    menu.replaceChildren();
    function add(label, action) {
      menu.append(button(label, () => { menu.hidden = true; viewport.focus(); action(); }));
    }
    if (entry?.directory) add('Go to Folder', () => navigate(entry.path));
    if (entry && !entry.directory) add('Open in File Viewer', () => openViewer(entry));
    add('Open in Terminal', () => dispatchWidgetCommand('explorer', tab, 'terminal.openFolder', directory));
    for (const [label, folder] of [['New File', false], ['New Folder', true]]) {
      add(label, () => operation(async () => {
        const name = await fileDialog(label);
        return name && !signal.aborted && fileApi.fsCreate(directory, name, folder);
      }));
    }
    if (entry && !entry.link) {
      add('Rename', () => operation(async () => {
        const name = await fileDialog('Rename item', entry.name);
        return name && name !== entry.name && !signal.aborted && fileApi.fsRename(entry.path, name);
      }));
      add('Copy', () => { fileTransfer = { path: entry.path, move: false }; status.textContent = 'Ready to paste ' + entry.name; });
      add('Cut', () => { fileTransfer = { path: entry.path, move: true }; status.textContent = 'Ready to move ' + entry.name; });
      add('Recycle…', () => operation(() => fileApi.fsTrash(entry.path)));
    }
    if (fileTransfer) add('Paste Here', () => operation(async () => {
      const transfer = fileTransfer;
      if (!transfer) return;
      const result = await fileApi.fsTransfer(transfer.path, directory, transfer.move);
      if (result && transfer.move && fileTransfer === transfer) fileTransfer = undefined;
      return result;
    }));
    menu.hidden = false;
    options.open = false;
    menu.firstElementChild.focus();
  }

  function followCwd() {
    if (!visible || !syncCheck.checked) return;
    const directory = localTerminalDirectory(tab);
    if (!directory || sameFilePath(directory, cwdTarget)) return;
    cwdTarget = directory;
    if (!sameFilePath(directory, listing?.directory)) navigate(directory);
  }

  toolbar.append(button('Browse…', () => navigate(null, true)), button('Up', () => navigate(listing?.parent)),
    button('Actions', () => actions()));
  tools.append(search, options);
  filterTools.append(mode, sort, kind, hidden, sync, bookmarks,
    button('Favorite', favorite, 'Toggle current folder as a favorite'));
  mode.value = config.view;
  hiddenCheck.checked = config.showHidden;
  syncCheck.checked = config.followCwd;
  hiddenCheck.onchange = () => { config.showHidden = hiddenCheck.checked; projection(true); };
  syncCheck.onchange = () => { config.followCwd = syncCheck.checked; cwdTarget = undefined; followCwd(); };
  mode.onchange = () => { config.view = mode.value; generation++; navigating = false; expanded.clear(); updateWatches(); projection(true); };
  sort.onchange = kind.onchange = search.oninput = () => projection(true);
  bookmarks.onchange = () => { navigate(bookmarks.value); bookmarks.value = ''; };
  pathInput.onkeydown = event => { if (event.key === 'Enter') navigate(pathInput.value.trim()); };
  viewport.onscroll = draw;
  viewport.onkeydown = event => {
    const key = event.key;
    if (key === 'ArrowDown') chooseRow(selected + 1, true);
    else if (key === 'ArrowUp') chooseRow(selected - 1, true);
    else if (key === 'Home') chooseRow(0, true);
    else if (key === 'End') chooseRow(rows.length - 1, true);
    else if (key === 'Enter') open(rows[selected]);
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) actions();
    else return;
    event.preventDefault();
  };
  content.onkeydown = event => {
    if (event.key === 'Escape' && !menu.hidden) { menu.hidden = true; viewport.focus(); }
  };

  function suspend() {
    visible = false;
    generation++;
    navigating = false;
    observer.disconnect();
    options.open = false;
    watcher.set([]);
    tab.page.removeEventListener('local-directory-changed', followCwd);
    queued.clear();
    expanded.clear();
    rows = [];
    listing = undefined;
    canvas.replaceChildren();
    menu.hidden = true;
  }
  return {
    resume() {
      visible = true;
      observer.observe(viewport);
      updateBookmarks();
      projection();
      tab.page.addEventListener('local-directory-changed', followCwd);
      cwdTarget = undefined;
      if (config.followCwd && localTerminalDirectory(tab)) followCwd();
      else if (config.directory) navigate(config.directory);
    },
    suspend, dispose: suspend,
    focus: () => viewport.focus(),
    settings: () => { options.open = true; hiddenCheck.focus(); },
  };
}

const dirtyFilePanes = new Set();

function formatFileJson(source) {
  JSON.parse(source);
  const tokens = source.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) || [];
  const result = [];
  let depth = 0;
  let length = 0;
  function append(value) {
    length += value.length;
    if (length > 1024 * 1024) throw new Error('Formatted JSON exceeds 1 MiB.');
    result.push(value);
  }
  const indent = () => append('\n' + '  '.repeat(depth));
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === '{' || token === '[') {
      append(token);
      if (++depth > 80) throw new Error('JSON exceeds the formatting depth limit.');
      if (tokens[index + 1] !== (token === '{' ? '}' : ']')) indent();
    } else if (token === '}' || token === ']') {
      depth--;
      if (tokens[index - 1] !== (token === '}' ? '{' : '[')) indent();
      append(token);
    } else if (token === ',') {
      append(',');
      indent();
    } else {
      append(token === ':' ? ': ' : token);
    }
  }
  return result.join('') + '\n';
}

function formatFileXml(source) {
  if (/<!DOCTYPE/i.test(source)) throw new Error('XML with a document type cannot be formatted.');
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('Fix the XML syntax before formatting.');
  const serializer = new XMLSerializer();
  let remaining = 10000;
  function format(node, depth) {
    if (--remaining < 0 || depth > 80) throw new Error('XML exceeds the formatting limit.');
    if (node.nodeType !== Node.ELEMENT_NODE || node.hasAttributeNS('http://www.w3.org/XML/1998/namespace', 'space')) {
      return serializer.serializeToString(node);
    }
    const children = [...node.childNodes];
    if (!children.some(child => child.nodeType === Node.ELEMENT_NODE) ||
        children.some(child => child.nodeType === Node.CDATA_SECTION_NODE ||
          (child.nodeType === Node.TEXT_NODE && child.data.trim()))) return serializer.serializeToString(node);
    const shell = node.cloneNode(false);
    const opening = serializer.serializeToString(shell).replace(/\/>$/, '>');
    const indent = '  '.repeat(depth);
    return opening + '\n' + children.filter(child => child.nodeType !== Node.TEXT_NODE)
      .map(child => indent + '  ' + format(child, depth + 1)).join('\n') + '\n' + indent + '</' + node.nodeName + '>';
  }
  const declaration = source.match(/^<\?xml\s.*?\?>/);
  return [...(declaration || []), ...[...document.childNodes].map(node => format(node, 0))].join('\n');
}

function renderFileMarkdown(container, text) {
  let code = null;
  let list = null;
  let paragraph = null;
  let count = 0;
  let inlineBudget = 3000;
  function inline(element, text) {
    const expression = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let offset = 0;
    for (const match of text.matchAll(expression)) {
      if (inlineBudget <= 0) break;
      inlineBudget--;
      element.append(text.slice(offset, match.index));
      const marker = match[0].startsWith('**') ? 2 : 1;
      const span = fileElement(match[0].startsWith('`') ? 'code' : marker === 2 ? 'strong' : 'em');
      span.textContent = match[0].slice(marker, -marker);
      element.append(span);
      offset = match.index + match[0].length;
    }
    element.append(text.slice(offset));
  }
  for (const line of text.split('\n', 3001)) {
    if (++count > 3000) { container.append('Markdown preview limited to 3,000 lines.'); break; }
    if (/^\s*```/.test(line)) {
      if (code) code = null;
      else {
        code = fileElement('pre');
        container.append(code);
      }
      list = paragraph = null;
      continue;
    }
    if (code) { code.append(line + '\n'); continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*(?:[-+*]|\d+\.)\s+(.*)$/.exec(line);
    if (!item) list = null;
    if (!line.trim()) { paragraph = null; continue; }
    if (heading || item || /^>\s?/.test(line)) {
      paragraph = null;
      if (item && !list) { list = fileElement(/^\s*\d/.test(line) ? 'ol' : 'ul'); container.append(list); }
      const block = fileElement(heading ? 'h' + heading[1].length : item ? 'li' : 'blockquote');
      inline(block, heading ? heading[2] : item ? item[1] : line.replace(/^>\s?/, ''));
      (item ? list : container).append(block);
    } else {
      if (!paragraph) { paragraph = fileElement('p'); container.append(paragraph); }
      else paragraph.append(' ');
      inline(paragraph, line);
    }
  }
}

function highlightFileSource(element, source) {
  const expression = /\/\/[^\n]*|#[^\n]*|<!--[^]*?-->|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b(?:const|let|var|function|return|class|import|export|from|if|else|new|async|await|true|false|null|def|self|public|private)\b|\b\d+(?:\.\d+)?\b/g;
  let offset = 0;
  let count = 0;
  for (const token of source.matchAll(expression)) {
    if (++count > 3000) break;
    element.append(source.slice(offset, token.index));
    const start = token[0][0];
    const span = fileElement('span', 'file-token-' + ('/#<'.includes(start) ? 'comment'
      : '"\''.includes(start) ? 'string' : /\d/.test(start) ? 'number' : 'keyword'));
    span.textContent = token[0];
    element.append(span);
    offset = token.index + token[0].length;
  }
  element.append(source.slice(offset));
}

function initializeFileViewer({ tab, pane, record, initialData, signal }) {
  const fileApi = fileServiceFor(record.context);
  const config = record.config;
  const content = fileElement('div', 'widget-content file-pane file-viewer');
  const toolbar = fileElement('div', 'file-toolbar');
  const moreTools = fileElement('div', 'file-toolbar');
  const more = fileOptions('Options', moreTools);
  const findBar = fileElement('div', 'file-toolbar');
  const field = fileInput('Find in file', 'search');
  field.placeholder = 'Find in file…';
  field.maxLength = 4096;
  const replacement = fileInput('Replacement text');
  replacement.placeholder = 'Replace with…';
  replacement.maxLength = 4096;
  const region = fileElement('div', 'file-document');
  const gutter = fileElement('div', 'file-gutter');
  gutter.setAttribute('aria-hidden', 'true');
  const reading = fileElement('pre', 'file-source preview-content');
  reading.tabIndex = 0;
  const editor = fileElement('textarea', 'file-source');
  editor.setAttribute('aria-label', 'File contents');
  editor.spellcheck = false;
  editor.autocomplete = 'off';
  editor.wrap = 'off';
  editor.maxLength = 1024 * 1024;
  const rendered = fileElement('div', 'file-rendered');
  rendered.tabIndex = 0;
  const status = fileStatus();
  region.append(gutter, reading, editor, rendered);
  content.append(toolbar, findBar, region, status);
  pane.append(content);

  const watcher = followFileDirectories(fileApi, () => refresh(), true);
  const observer = new ResizeObserver(drawGutter);
  let file = initialData && ['text', 'image', 'hex'].some(key => typeof initialData[key] === 'string') ? initialData : null;
  let draft = '';
  let viewing = 'read';
  let visible = false;
  let follow = false;
  let stale = false;
  let saving = false;
  let readingDisk = false;
  let queued = false;
  let queuedDiscard = false;
  let generation = 0;
  let lineCount = 0;
  let findOffset = 0;
  let message = '';
  if (file?.text !== undefined) draft = file.text.replace(/\r\n/g, '\n');

  function dirty() { return dirtyFilePanes.has(pane); }

  function documentInfo() {
    if (!file) return 'Choose a file to view.';
    return [fileNumber.format(file.size) + ' B', file.encoding,
      file.truncated ? (file.offset ? 'Last 256 KiB' : file.hex ? 'First 8 KiB' : 'First 256 KiB') : '',
      dirty() ? 'Unsaved changes' : '', stale ? 'Changed on disk' : '', message].filter(Boolean).join(' · ');
  }

  function showStatus() {
    status.textContent = file ? documentInfo() : message || documentInfo();
    status.title = status.textContent;
    saveButton.disabled = !dirty() || saving || stale;
  }

  function recount() {
    lineCount = 1;
    for (let index = draft.indexOf('\n'); index !== -1; index = draft.indexOf('\n', index + 1)) lineCount++;
  }

  function drawGutter() {
    if (!visible || gutter.hidden) return;
    const source = viewing === 'edit' ? editor : reading;
    const first = Math.floor(source.scrollTop / 20);
    const last = Math.min(lineCount, first + Math.ceil(source.clientHeight / 20) + 1);
    const numbers = fileElement('div');
    numbers.style.transform = 'translateY(' + (4 - source.scrollTop % 20) + 'px)';
    numbers.textContent = Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index + 1).join('\n');
    gutter.replaceChildren(numbers);
  }

  function updateDraft(value) {
    draft = value;
    if (draft === file?.text?.replace(/\r\n/g, '\n')) dirtyFilePanes.delete(pane);
    else dirtyFilePanes.add(pane);
    message = '';
    recount();
    drawGutter();
    showStatus();
  }

  function setMode(mode) {
    viewing = mode;
    render();
    (mode === 'edit' ? editor : mode === 'read' ? reading : rendered).focus();
  }

  function render() {
    if (!visible) return;
    const text = typeof file?.text === 'string';
    const markdown = text && /\.(md|markdown)$/i.test(file.name);
    editButton.hidden = !file?.editable || viewing === 'edit' || follow;
    readButton.hidden = !text || viewing === 'read';
    markdownButton.hidden = !markdown || viewing === 'markdown';
    formatButton.hidden = !file?.editable || follow || !/\.(json|xml)$/i.test(file.name);
    followButton.hidden = copyButton.hidden = !text;
    followButton.setAttribute('aria-pressed', String(follow));
    wrapButton.hidden = !text || viewing !== 'read';
    wrapButton.setAttribute('aria-pressed', String(config.wrap));
    saveButton.hidden = !file?.editable || (viewing !== 'edit' && !dirty());
    findButton.hidden = !text;
    if (!text) findBar.hidden = true;
    replaceButton.hidden = replacement.hidden = !file?.editable;
    reloadButton.hidden = !config.path;
    more.hidden = !file && !config.path;
    region.hidden = !file;
    editor.hidden = !text || viewing !== 'edit';
    reading.hidden = !(file?.hex !== undefined) && (!text || viewing !== 'read');
    rendered.hidden = !file?.image && (!markdown || viewing !== 'markdown');
    gutter.hidden = !text || (viewing === 'read' && config.wrap) || viewing === 'markdown' || Boolean(file.offset);
    reading.classList.toggle('wrap', config.wrap && text);
    rendered.replaceChildren();
    reading.replaceChildren();
    if (!file) { showStatus(); return; }
    if (file.image) {
      const image = fileElement('img');
      image.src = file.image;
      image.alt = file.name;
      image.onerror = () => { message = 'This image could not be decoded.'; showStatus(); };
      rendered.append(image);
    } else if (file.hex !== undefined) {
      const bytes = file.hex.match(/../g) || [];
      const lines = [];
      for (let offset = 0; offset < bytes.length; offset += 16) {
        const row = bytes.slice(offset, offset + 16);
        const ascii = row.map(byte => { const value = parseInt(byte, 16); return value >= 32 && value <= 126 ? String.fromCharCode(value) : '.'; }).join('');
        lines.push(offset.toString(16).padStart(8, '0') + '  ' + row.join(' ').padEnd(47) + '  ' + ascii);
      }
      reading.textContent = lines.join('\n');
    } else if (viewing === 'markdown' && markdown) {
      renderFileMarkdown(rendered, draft);
    } else if (viewing === 'edit') {
      if (editor.value !== draft) editor.value = draft;
    } else {
      if (/\.(?:js|cjs|ts|jsx|tsx|json|xml|html|css|py|ps1|sh|go|rs|java|cpp|c|h|rb|ya?ml)$/i.test(file.name)) highlightFileSource(reading, draft);
      else reading.textContent = draft;
      if (follow) reading.scrollTop = reading.scrollHeight;
    }
    recount();
    drawGutter();
    showStatus();
  }

  function apply(next) {
    file = next;
    draft = next.text?.replace(/\r\n/g, '\n') ?? '';
    stale = false;
    dirtyFilePanes.delete(pane);
    config.path = next.path;
    config.name = next.name;
    const title = pane.querySelector('.pane-title');
    title.querySelector('span').textContent = next.name;
    title.title = next.path;
    message = '';
    render();
  }

  async function refresh(force = false, discard = false) {
    if (!visible || !config.path) return;
    if (readingDisk || saving) { queued = true; queuedDiscard ||= discard; return; }
    readingDisk = true;
    const ticket = generation;
    try {
      const next = await fileApi.fsRead(config.path, follow);
      if (!visible || ticket !== generation) return;
      const changed = file?.revision !== next.revision;
      if ((dirty() && !discard) || saving) {
        if (changed) { stale = true; showStatus(); }
      } else if (force || changed || stale) {
        if (!next.editable && viewing === 'edit') viewing = 'read';
        apply(next);
      }
    } catch (error) {
      if (visible && ticket === generation) {
        stale = Boolean(file);
        message = fileError(error);
        showStatus();
      }
    } finally {
      readingDisk = false;
      drainRead();
    }
  }

  function drainRead() {
    if (!queued || !visible || readingDisk || saving) return;
    const discard = queuedDiscard;
    queued = queuedDiscard = false;
    refresh(discard, discard);
  }

  async function pick() {
    try {
      if (saving || dirty() && !await fileApi.fsConfirmDiscard()) return;
      const next = await fileApi.preview(fileParent(config.path || '') || currentDirectory(tab));
      if (signal.aborted || !next) return;
      generation++;
      queued = queuedDiscard = false;
      viewing = 'read';
      follow = false;
      apply(next);
      watcher.set(visible ? [next.path] : []);
    } catch (error) { message = fileError(error); showStatus(); }
  }

  async function save() {
    if (!dirty() || !file?.editable || saving || stale) return;
    const snapshot = draft;
    const current = file;
    saving = true;
    message = 'Saving…';
    showStatus();
    try {
      const text = current.eol === 'crlf' ? snapshot.replaceAll('\n', '\r\n') : snapshot;
      const result = await fileApi.fsWrite(current.path, text, current.revision, current.encoding);
      file = { ...current, ...result, text };
      updateDraft(draft);
      message = 'Saved';
    } catch (error) { message = fileError(error); }
    finally {
      saving = false;
      showStatus();
      drainRead();
    }
  }

  function find() {
    const query = field.value;
    if (!query || !file?.text && !draft) return;
    const start = draft.indexOf(query, findOffset);
    const index = start < 0 ? draft.indexOf(query) : start;
    if (index >= 0) {
      findOffset = index + query.length;
      if (viewing === 'edit') {
        editor.focus();
        editor.setSelectionRange(index, index + query.length);
        editor.scrollTop = (draft.slice(0, index).split('\n').length - 1) * 20;
      } else {
        if (viewing !== 'read') setMode('read');
        const walker = document.createTreeWalker(reading, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let offset = 0;
        let startSet = false;
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const end = offset + node.length;
          if (!startSet && index < end) { range.setStart(node, index - offset); startSet = true; }
          if (startSet && findOffset <= end) { range.setEnd(node, findOffset - offset); break; }
          offset = end;
        }
        if (startSet) {
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          reading.scrollTop += range.getBoundingClientRect().top - reading.getBoundingClientRect().top;
        }
      }
    }
    message = index >= 0 ? 'Match at character ' + fileNumber.format(index + 1) : 'No matches';
    showStatus();
  }

  const openButton = button('Open…', pick);
  const editButton = button('Edit', () => setMode('edit'));
  const readButton = button('Source', () => setMode('read'));
  const saveButton = button('Save', save);
  const markdownButton = button('Markdown', () => setMode('markdown'));
  const formatButton = button('Format', () => {
    try {
      const next = /\.json$/i.test(file.name) ? formatFileJson(draft) : formatFileXml(draft);
      if (next.length > 1024 * 1024) throw new Error('Formatted text exceeds 1 MiB.');
      updateDraft(next);
      setMode('edit');
    } catch (error) { message = fileError(error); showStatus(); }
  });
  const copyButton = button('Copy Text', () => fileApi.writeClipboard(draft).catch(report));
  const wrapButton = button('Wrap', () => { config.wrap = !config.wrap; render(); });
  const followButton = button('Follow', () => {
    if (dirty()) { message = 'Save or reload before following.'; showStatus(); return; }
    follow = !follow;
    if (follow) viewing = 'read';
    more.open = false;
    render();
    refresh(true);
  });
  const reloadButton = button('Reload', async () => {
    try {
      if (saving || dirty() && !await fileApi.fsConfirmDiscard()) return;
      if (!visible || signal.aborted) return;
      refresh(true, true);
    } catch (error) { message = fileError(error); showStatus(); }
  });
  const nextButton = button('Next', find);
  const replaceButton = button('Replace All', () => {
    if (!file?.editable || !field.value) return;
    const query = field.value;
    const value = replacement.value;
    let length = draft.length;
    if (value.length > query.length) {
      for (let index = draft.indexOf(query); index >= 0; index = draft.indexOf(query, index + query.length)) {
        length += value.length - query.length;
        if (length > 1024 * 1024) { message = 'Replacement would exceed 1 MiB.'; showStatus(); return; }
      }
    }
    updateDraft(draft.replaceAll(query, () => value));
    setMode('edit');
  });
  function toggleFind() {
    findBar.hidden = !findBar.hidden;
    if (!findBar.hidden) {
      replaceButton.hidden = replacement.hidden = !file?.editable;
      field.focus();
    }
  }
  const findButton = button('Find', toggleFind);
  toolbar.append(openButton, editButton, readButton, saveButton, findButton, markdownButton, more);
  moreTools.append(reloadButton, wrapButton, formatButton, followButton, copyButton);
  findBar.append(field, nextButton, replacement, replaceButton);
  findBar.hidden = true;
  field.oninput = () => { findOffset = 0; };
  field.onkeydown = event => { if (event.key === 'Enter') find(); };
  editor.oninput = () => updateDraft(editor.value);
  editor.onscroll = reading.onscroll = drawGutter;
  content.onkeydown = event => {
    if (!event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() === 's') save();
    else if (event.key.toLowerCase() === 'f' && file?.text !== undefined) {
      if (findBar.hidden) toggleFind();
      else field.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  function suspend() {
    visible = false;
    generation++;
    watcher.set([]);
    observer.disconnect();
    queued = queuedDiscard = false;
    reading.replaceChildren();
    rendered.replaceChildren();
  }
  return {
    resume() {
      visible = true;
      observer.observe(region);
      render();
      watcher.set(config.path ? [config.path] : []);
      if (config.path) refresh(!file);
    },
    suspend,
    dispose() { suspend(); dirtyFilePanes.delete(pane); },
    focus: () => (file ? (viewing === 'edit' ? editor : reading.hidden ? rendered : reading) : openButton).focus(),
    settings: () => toolbar.querySelector('button').focus(),
  };
}

