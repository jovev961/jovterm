'use strict';

// Explorer and Viewer talk to one of two providers with the same method names: the local filesystem
// (window.jov) or an SSH host over SFTP. A remote provider holds one lease on the shared connection for its
// host and releases it when the block closes.
function fileServiceFor(record, signal) {
  if (record.context?.kind === 'local') return window.jov;
  if (record.context?.kind === 'ssh' && record.config.remote) return remoteFileService(record.config.remote, signal);
  throw new Error('This filesystem context is unavailable.');
}

const sshFileKey = remote => (remote.user || '') + '@' + remote.host + ':' + (remote.port || 22);
const remoteFileServices = new Set();
let remoteStateListener;

function remoteFileService(remote, signal) {
  const lease = crypto.randomUUID();
  const service = {
    remote, key: sshFileKey(remote), connected: false, home: null, listeners: new Set(), pending: undefined,
    connect() {
      service.pending ||= window.jov.sftpConnect(lease, remote).then(result => {
        service.connected = true;
        service.home = result.home;
        return result;
      }).finally(() => { service.pending = undefined; });
      return service.pending;
    },
    fsList: directory => window.jov.sftpList(lease, directory),
    fsRead: (filename, tail) => window.jov.sftpRead(lease, filename, tail),
    fsWrite: (filename, text, revision, encoding) => window.jov.sftpWrite(lease, filename, text, revision, encoding),
    fsCreate: (directory, name, folder) => window.jov.sftpCreate(lease, directory, name, folder),
    fsRename: (filename, name) => window.jov.sftpRename(lease, filename, name),
    fsTransfer: (filename, directory, move) => window.jov.sftpTransfer(lease, filename, directory, move),
    fsTrash: filename => window.jov.sftpDelete(lease, filename),
    // Copies between this PC and this host, which cancelCopy stops.
    fsUpload: (localPath, directory, move) => window.jov.sftpUpload(lease, localPath, directory, move),
    fsDownload: (filename, localDirectory, move) => window.jov.sftpDownload(lease, filename, localDirectory, move),
    // Copies an item from another host's service (connected) into this host through this PC.
    fsRelay: (source, filename, directory, move) => window.jov.sftpRelay(lease, source.relayLease(), filename, directory, move),
    relayLease: () => lease,
    cancelCopy: () => window.jov.sftpCancel(lease),
    fsConfirmDiscard: () => window.jov.fsConfirmDiscard(),
    writeClipboard: text => window.jov.writeClipboard(text),
  };
  remoteFileServices.add(service);
  remoteStateListener ||= window.jov.onSshState((key, state, message) => {
    for (const entry of remoteFileServices) {
      if (entry.key !== key) continue;
      if (state === 'closed' || state === 'failed') entry.connected = false;
      for (const listener of entry.listeners) listener(state, message);
    }
  });
  signal.addEventListener('abort', () => {
    remoteFileServices.delete(service);
    service.listeners.clear();
    window.jov.sftpRelease(lease).catch(() => {});
  }, { once: true });
  return service;
}

// Local paths compare and join as this system does; server paths are POSIX and case-sensitive.
function filePathsFor(remote) {
  if (!remote) return { fileJoin, fileParent, fileName, sameFilePath, fileSeparator: pathSeparator };
  return {
    fileJoin: (directory, name) => (directory === '/' ? '' : directory.replace(/\/+$/, '')) + '/' + name,
    fileParent: filename => filename === '/' ? '/' : filename.replace(/\/[^/]*$/, '') || '/',
    fileName: filename => filename.split('/').pop(),
    sameFilePath: (a, b) => a === b,
    fileSeparator: '/',
  };
}

// Covers a remote block until its connection is ready: Connect, progress, prompts and failures.
// `onReady` runs after each successful connect; `onClosed` when the connection ends.
function remoteFileGate(service, onReady, onClosed) {
  const state = widgetState();
  const host = service.remote.name || service.remote.host;
  const connecting = 'OpenSSH is connecting. Passwords and new host keys are asked for here.';
  function show(detail, busy = false, tone) {
    state.show({
      symbol: tone === 'error' ? 'warning' : 'remote', tone, title: busy ? 'Connecting to ' + host + '…' : host,
      detail, actions: busy ? [] : [Object.assign(button(tone === 'error' ? 'Retry' : 'Connect', connect), { className: 'primary' })],
    });
  }
  async function connect() {
    show(connecting, true);
    try {
      await service.connect();
      state.hide();
      onReady();
    } catch (error) {
      show(errorText(error), false, 'error');
    }
  }
  // Only the block that asked to connect shows progress; every block on the host sees it close.
  service.listeners.add((value, message) => {
    if (value === 'prompt' && service.pending) show('Waiting for your answer in the SSH prompt.', true);
    else if (value === 'connecting' && service.pending) show(connecting, true);
    else if (value === 'closed' && !service.pending) {
      show(message || 'The connection closed.');
      onClosed();
    }
  });
  return {
    element: state.element,
    open: () => show('Files open over SFTP with your OpenSSH configuration, keys and known hosts.'),
    connect,
    get ready() { return service.connected; },
  };
}
// OpenSSH questions from SSH_ASKPASS, one at a time. The prompt is the server's or ssh's text, shown as
// plain text. A host-key question is answered with Trust Host or Cancel (focused); anything else is a
// masked field. Answers go to main once and are not kept.
const sshPromptQueue = [];
let sshPromptOpen;

function showNextSshPrompt() {
  if (sshPromptOpen || !sshPromptQueue.length) return;
  const { id, request } = sshPromptQueue.shift();
  const confirmHost = request.kind === 'confirm';
  const dialog = uiElement('dialog', 'sheet compact ssh-prompt');
  const labelId = 'ssh-prompt-' + id;
  dialog.setAttribute('aria-labelledby', labelId + '-title');
  dialog.setAttribute('aria-describedby', labelId + '-text');
  const form = uiElement('form');
  form.noValidate = true;
  form.autocomplete = 'off';
  const head = uiElement('header', 'sheet-head');
  const heading = uiElement('div');
  heading.append(
    Object.assign(uiElement('h2', '', confirmHost ? 'Unknown host key' : 'SSH sign-in'), { id: labelId + '-title' }),
    uiElement('p', '', String(request.name || request.key).slice(0, 120)),
  );
  head.append(heading, iconButton('close', 'Cancel', () => dialog.close()));
  const text = Object.assign(uiElement('p', 'ssh-prompt-text', String(request.text).slice(0, 4096)), { id: labelId + '-text' });
  const fields = uiElement('div', 'sheet-fields');
  fields.append(text);
  const field = fileInput('Answer', 'password');
  field.maxLength = 4096;
  if (!confirmHost) {
    const caption = uiElement('label', 'row stacked', 'Answer');
    caption.append(field);
    fields.append(caption);
  }
  const cancel = button('Cancel', () => dialog.close());
  const submit = uiElement('button', 'primary', confirmHost ? 'Trust Host' : 'Continue');
  submit.type = 'submit';
  const foot = uiElement('footer', 'sheet-foot');
  foot.append(uiElement('output', 'form-status'), cancel, submit);
  form.append(head, fields, foot);
  dialog.append(form);
  document.body.append(dialog);
  let answer = null;
  form.onsubmit = event => {
    event.preventDefault();
    answer = confirmHost ? 'yes' : field.value;
    dialog.close();
  };
  dialog.onclose = () => {
    field.value = '';
    dialog.remove();
    sshPromptOpen = undefined;
    window.jov.sshAnswer(id, answer).catch(report);
    answer = null;
    showNextSshPrompt();
  };
  sshPromptOpen = { id, dialog };
  dialog.showModal();
  (confirmHost ? cancel : field).focus();
}

if (window.jov?.onSshPrompt) {
  window.jov.onSshPrompt((id, request) => {
    if (typeof id !== 'string' || !request || typeof request.text !== 'string') return;
    sshPromptQueue.push({ id, request });
    showNextSshPrompt();
  });
  window.jov.onSshPromptDone(id => {
    const index = sshPromptQueue.findIndex(entry => entry.id === id);
    if (index >= 0) sshPromptQueue.splice(index, 1);
    if (sshPromptOpen?.id === id) sshPromptOpen.dialog.close();
  });
}

const fileJoin = (directory, name) => directory.replace(/[\\/]$/, '') + pathSeparator + name;
const fileParent = filename => filename.replace(/[^\\/]+$/, '').replace(/(.)[\\/]$/, (all, last) => last === ':' ? all : last);
const fileName = filename => filename.split(/[\\/]/).pop();
// Local paths compare as this system does (without case on Windows); paths on an SSH host (`/…` or a Git
// block's `ssh://…`) keep their case.
const sameFilePath = (a, b) => (/^(\/|ssh:\/\/)/.test(a || '') ? a === b : pathKeyText(a) === pathKeyText(b));
const fileCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const fileNumber = new Intl.NumberFormat();
const fileDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
// Copy/Cut and drag remember which filesystem the item is on, and the SSH profile for a server. Pasting
// between this PC and a server copies over SFTP; between two servers it is refused.
let fileTransfer;
let draggedFilePath;
let draggedFileContext;
let draggedFileRemote;

const fileElement = (tag, className) => uiElement(tag, className);

function fileInput(label, type = 'text') {
  const input = fileElement('input');
  input.type = type;
  input.name = label.toLowerCase().replaceAll(' ', '-');
  input.setAttribute('aria-label', label);
  input.autocomplete = 'off';
  input.spellcheck = false;
  return input;
}

// New File, New Folder and Rename use a compact sheet like the app's other dialogs.
function fileDialog({ title, description, label, action, value = '' }) {
  const dialog = uiElement('dialog', 'sheet compact');
  const id = 'file-dialog-' + crypto.randomUUID();
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.setAttribute('aria-describedby', id + '-description');
  const form = uiElement('form');
  form.noValidate = true;
  form.autocomplete = 'off';
  const head = uiElement('header', 'sheet-head');
  const heading = uiElement('div');
  heading.append(Object.assign(uiElement('h2', '', title), { id: id + '-title' }), Object.assign(uiElement('p', '', description), { id: id + '-description' }));
  head.append(heading, iconButton('close', 'Close', () => dialog.close()));
  const field = fileInput(label);
  field.value = value;
  field.maxLength = 255;
  const caption = uiElement('label', 'row stacked', label);
  caption.append(field);
  const fields = uiElement('div', 'sheet-fields');
  fields.append(caption);
  const status = uiElement('output', 'form-status');
  status.setAttribute('role', 'status');
  const submit = uiElement('button', 'primary', action);
  submit.type = 'submit';
  const foot = uiElement('footer', 'sheet-foot');
  foot.append(status, button('Close', () => dialog.close()), submit);
  form.append(head, fields, foot);
  dialog.append(form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === 'apply' ? field.value.trim() : null);
    };
    field.oninput = () => { status.textContent = ''; delete status.dataset.error; field.removeAttribute('aria-invalid'); };
    form.onsubmit = event => {
      event.preventDefault();
      const name = field.value.trim();
      const problem = !name ? 'Enter a name.' : invalidNameText[0].test(name) || /^\.\.?$/.test(name) ? invalidNameText[1] : '';
      if (problem) {
        status.textContent = problem;
        status.dataset.error = '';
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        return;
      }
      dialog.close('apply');
    };
    dialog.showModal();
    field.focus();
    const dot = value.lastIndexOf('.');
    field.setSelectionRange(0, dot > 0 ? dot : value.length);
  });
}

function followFileDirectories(fileApi, callback, file = false) {
  let unsubscribe;
  const paths = new Map();
  return {
    set(directories) {
      const next = new Map(directories.filter(Boolean).map(directory => [pathKeyText(directory), directory]));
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

const fileDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fileYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fileTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fileTypes = {
  md: 'text/markdown', txt: 'text/plain', log: 'text/plain', csv: 'text/csv', html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', jsx: 'text/javascript', ts: 'text/typescript', tsx: 'text/typescript',
  json: 'application/json', xml: 'application/xml', yml: 'application/yaml', yaml: 'application/yaml', toml: 'application/toml',
  py: 'text/x-python', rs: 'text/x-rust', go: 'text/x-go', java: 'text/x-java', cs: 'text/x-csharp', c: 'text/x-c', h: 'text/x-c', cpp: 'text/x-c++',
  ps1: 'text/x-powershell', sh: 'text/x-shellscript', bat: 'text/x-bat', cmd: 'text/x-bat', sql: 'text/x-sql',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', '7z': 'application/x-7z-compressed',
  exe: 'application/x-msdownload', dll: 'application/x-msdownload', ttf: 'font/ttf', woff2: 'font/woff2', mp4: 'video/mp4', mp3: 'audio/mpeg',
};
const fileBadges = {
  md: 'markdown', js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JS', ts: 'TS', tsx: 'TS', json: '{}', html: '<>', htm: '<>', xml: '<>',
  css: '#', py: 'PY', rs: 'RS', go: 'GO', java: 'JV', cs: 'C#', c: 'C', h: 'H', cpp: 'C+', sql: 'DB',
  ps1: '>_', sh: '>_', bat: '>_', cmd: '>_', yml: 'YM', yaml: 'YM', toml: 'TM', zip: 'ZIP', gz: 'ZIP', '7z': 'ZIP', pdf: 'PDF',
};
const fileColumns = [['name', 'Name'], ['perm', 'Perm'], ['modified', 'Last Modified'], ['size', 'Size'], ['type', 'Type']];

function fileExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function fileType(entry) {
  if (entry.directory) return 'directory';
  return entry.link ? 'link' : Object.hasOwn(fileTypes, fileExtension(entry.name)) ? fileTypes[fileExtension(entry.name)] : '';
}

function compactFileSize(bytes) {
  let unit = 0;
  while (bytes >= 1024 && unit < 4) { bytes /= 1024; unit++; }
  return (unit ? Number(bytes.toPrecision(3)) : bytes) + ['b', 'k', 'm', 'g', 't'][unit];
}

function compactFileDate(time) {
  const date = new Date(time);
  return date.getFullYear() === new Date().getFullYear() ? fileDay.format(date) + ' ' + fileTime.format(date) : fileYear.format(date);
}

// Windows exposes only the read-only attribute through these bits.
function filePermissions(entry) {
  if (!Number.isInteger(entry.mode)) return '—';
  return (entry.link ? 'l' : entry.directory ? 'd' : '-') +
    [8, 7, 6, 5, 4, 3, 2, 1, 0].map((bit, index) => entry.mode & (1 << bit) ? 'rwx'[index % 3] : '-').join('');
}

function fileIcon(entry) {
  if (entry.directory) return icon('folderSolid');
  if (entry.link) return icon('remote');
  const type = fileType(entry);
  if (type.startsWith('image/')) return icon('image');
  const badge = Object.hasOwn(fileBadges, fileExtension(entry.name)) && fileBadges[fileExtension(entry.name)];
  if (badge === 'markdown') return icon('markdown');
  const symbol = icon(badge ? 'fileBadge' : 'fileSolid');
  if (badge) symbol.querySelector('text').textContent = badge;
  return symbol;
}

// Server Explorers have no filesystem events, so a copy that moves an item away from a server refreshes the
// other open Explorers on that server. Keys are Explorer context keys; each block removes itself on close.
const explorerRefreshers = new Map();

function refreshExplorers(context, except) {
  for (const reload of explorerRefreshers.get(context) || []) if (reload !== except) reload();
}

function initializeFileExplorer({ pane, tab, record, signal, initialData }) {
  const fileApi = fileServiceFor(record, signal);
  const config = record.config;
  const remote = config.remote;
  const { fileJoin, fileParent, fileName, sameFilePath, fileSeparator } = filePathsFor(remote);
  const contextKey = remote ? 'ssh:' + sshFileKey(remote) : 'local';
  const favoritePrefix = remote ? 'ssh://' + sshFileKey(remote) : '';
  const rowHeight = 24;
  pane.classList.add('explorer-block');

  // The block header carries navigation, so the list starts directly below it.
  const bar = pane.querySelector('.pane-bar');
  const back = iconButton('back', 'Back', () => goBack());
  const location = fileElement('div', 'explorer-location');
  const pathButton = button('', () => editPath(), 'Edit folder path');
  pathButton.className = 'explorer-path';
  enableTooltip(pathButton);
  const pathInput = fileInput('Folder path');
  pathInput.placeholder = 'Folder path…';
  pathInput.hidden = true;
  const connection = iconButton(remote ? 'remote' : 'laptop', 'Connection: ' + (remote ? remote.name : 'This PC'), () => connectionMenu());
  connection.classList.add('explorer-connection');
  if (remote) connection.append(Object.assign(fileElement('span'), { textContent: remote.name }));
  location.append(connection, pathButton, pathInput);
  bar.prepend(back);
  bar.querySelector('.pane-title').after(location);
  const hiddenToggle = toolButton('eye', 'Show hidden files', () => {
    config.showHidden = !config.showHidden;
    syncHidden();
    projection(true);
    layoutChanged();
  }, config.showHidden);
  const panel = widgetPanel(pane, 'Explorer settings');
  paneTools(pane).append(hiddenToggle, toolButton('search', 'Filter files (Ctrl+F)', () => showFilter()),
    toolButton('refresh', 'Refresh folder', () => { if (listing) refresh(listing.directory); }), panel.button);
  panel.button.addEventListener('click', () => updateBookmarks());

  const content = fileElement('div', 'widget-content file-pane explorer-widget');
  const search = fileInput('Filter files', 'search');
  search.placeholder = 'Filter files…';
  const filterBar = fileElement('div', 'explorer-filter');
  filterBar.hidden = true;
  filterBar.append(icon('search'), search);
  const mode = uiSelect('Explorer view', [['list', 'Details'], ['tree', 'Tree']]);
  const kind = uiSelect('Filter by type', [['all', 'All items'], ['folders', 'Folders'], ['files', 'Files']]);
  const bookmarks = uiSelect('Favorite folders', [['', 'Go to favorite…']]);
  const favoriteButton = button('Add Current Folder', favorite);
  const setting = (label, key, changed, hint) => uiSwitch(label, config[key], value => { config[key] = value; changed(); layoutChanged(); }, hint);
  panel.element.append(
    uiSetting('View', mode), uiSetting('Show', kind),
    setting('Folders first', 'foldersFirst', () => projection()),
    ...(remote ? [] : [setting('Follow terminal', 'followCwd', () => { cwdTarget = undefined; followCwd(); }, 'Opens the folder of the local terminal in this tab.')]),
    uiSetting('Favorites', bookmarks),
    uiActions(...(remote ? [] : [button('Browse…', () => { panel.close(); navigate(null, { choose: true }); })]), favoriteButton),
  );

  const columns = fileElement('div', 'file-columns file-entry');
  const headers = fileColumns.map(([key, label]) => {
    const control = button(label, () => {
      config.descending = config.sort === key ? !config.descending : false;
      config.sort = key;
      projection();
      layoutChanged();
    }, 'Sort by ' + label.toLowerCase());
    control.dataset.column = key;
    enableTooltip(control);
    columns.append(control);
    return control;
  });
  const viewport = fileElement('div', 'file-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'listbox');
  viewport.setAttribute('aria-label', 'Directory entries');
  const canvas = fileElement('div', 'file-canvas');
  viewport.append(canvas);
  const empty = widgetState();
  const status = widgetStatus();
  // A remote Explorer opens on Connect: right away when the connection was just chosen, otherwise when asked.
  const gate = remote && remoteFileGate(fileApi, () => {
    if (!visible) return;
    navigating = true;
    projection();
    navigate(config.directory || fileApi.home, { remember: false });
  }, () => {
    generation++;
    navigating = false;
    listing = undefined;
    expanded.clear();
    if (visible) projection();
  });
  content.append(panel.element, filterBar, columns, viewport, empty.element, ...(gate ? [gate.element] : []), status.element);
  pane.append(content);

  const expanded = new Map();
  const queued = new Set();
  const history = [];
  // SFTP has no change events: a remote listing refreshes on activation, after its own operations and on Refresh.
  const watcher = remote ? { set() {} } : followFileDirectories(fileApi, refresh);
  const observer = new ResizeObserver(draw);
  let listing;
  let rows = [];
  let selected = -1;
  let generation = 0;
  let visible = false;
  let refreshing = false;
  let navigating = false;
  let cwdTarget;
  let suggested;

  // Counts stay available to assistive technology. Only notices and errors take space.
  function setStatus(text, notice = true) {
    status.set(text, notice ? 'notice' : 'quiet');
  }

  function syncHidden() {
    hiddenToggle.setAttribute('aria-pressed', String(config.showHidden));
    hiddenToggle.querySelector('.icon').replaceWith(icon(config.showHidden ? 'eye' : 'eyeOff'));
  }

  function showFilter(text = '') {
    filterBar.hidden = false;
    search.focus();
    if (!text) return;
    search.value += text;
    projection(true);
  }

  function editPath() {
    pathInput.value = listing?.directory || suggested || '';
    pathButton.hidden = true;
    pathInput.hidden = false;
    pathInput.focus();
    pathInput.select();
  }

  function finishPath() {
    pathInput.hidden = true;
    pathButton.hidden = false;
  }

  // Favorites share one list; a remote folder is saved as ssh://user@host:port/path and listed only on that host.
  function favoriteFolders() {
    return readList('fileFavorites').filter(path => typeof path === 'string').flatMap(path => {
      if (!remote) return path.startsWith('ssh://') ? [] : [path];
      return path.startsWith(favoritePrefix + '/') ? [path.slice(favoritePrefix.length)] : [];
    }).slice(0, 32);
  }

  function updateBookmarks() {
    const saved = favoriteFolders();
    bookmarks.replaceChildren(new Option(saved.length ? 'Go to favorite…' : 'No favorites yet', ''));
    for (const path of saved) bookmarks.add(new Option(path, path));
    bookmarks.disabled = !saved.length;
    const current = saved.some(path => sameFilePath(path, listing?.directory));
    favoriteButton.textContent = current ? 'Remove from Favorites' : 'Add to Favorites';
    favoriteButton.disabled = !listing;
  }

  function favorite() {
    if (!listing) return;
    const directory = favoritePrefix + listing.directory;
    const entries = readList('fileFavorites').filter(path => typeof path === 'string');
    const same = remote ? (a, b) => a === b : sameFilePath;
    const exists = entries.some(path => same(path, directory));
    localStorage.setItem('fileFavorites', JSON.stringify((exists
      ? entries.filter(path => !same(path, directory)) : [directory, ...entries]).slice(0, 64)));
    updateBookmarks();
    setStatus(exists ? 'Removed from favorites.' : 'Added to favorites.');
  }

  function updateWatches() {
    watcher.set(visible && listing ? [listing.directory, ...expanded.keys()] : []);
  }

  function projection(reset = false) {
    const previous = rows[selected]?.path;
    const query = search.value.toLowerCase();
    const direction = config.descending ? -1 : 1;
    const compareName = (a, b) => fileCollator.compare(a.name, b.name);
    const value = {
      perm: (a, b) => filePermissions(a).localeCompare(filePermissions(b)),
      modified: (a, b) => (a.mtime ?? 0) - (b.mtime ?? 0),
      size: (a, b) => (a.size ?? -1) - (b.size ?? -1),
      type: (a, b) => fileType(a).localeCompare(fileType(b)),
    }[config.sort] || (() => 0);
    const compare = (a, b) => (config.foldersFirst ? Number(b.directory) - Number(a.directory) : 0) ||
      direction * (value(a, b) || compareName(a, b));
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
    const count = rows.length;
    const parent = listing && fileParent(listing.directory);
    if (listing && !sameFilePath(parent, listing.directory)) {
      rows.unshift({ name: '..', path: parent, level: 0, directory: true, parent: true, size: null, mtime: listing.parentMtime, mode: listing.parentMode });
    }
    selected = reset ? (rows.length ? 0 : -1) : rows.findIndex(row => row.path === previous);
    if (reset) viewport.scrollTop = 0;
    for (const control of headers) {
      const active = control.dataset.column === config.sort;
      control.setAttribute('aria-pressed', String(active));
      control.dataset.direction = active ? config.descending ? 'down' : 'up' : '';
    }
    columns.classList.toggle('tree', mode.value === 'tree');
    columns.hidden = viewport.hidden = !listing;
    if (listing || navigating || (gate && !gate.ready)) empty.hide();
    back.disabled = !history.length;
    pathButton.textContent = listing?.directory || 'No folder open';
    pathButton.dataset.tooltip = 'Edit path: ' + pathButton.textContent;
    pathButton.setAttribute('aria-label', pathButton.dataset.tooltip);
    canvas.style.height = rows.length * rowHeight + 'px';
    if (listing) {
      const limited = listing.truncated || [...expanded.values()].some(folder => folder.truncated);
      setStatus(fileNumber.format(count) + ' items' + (limited ? ' · Listing limit reached' : ''), limited);
    } else if (gate && !gate.ready) {
      setStatus('', false);
    } else if (remote) {
      if (!navigating) empty.show({
        symbol: 'folderSolid', title: 'No folder open', detail: 'Type a path on ' + remote.name + ' or go to the home folder.',
        actions: [Object.assign(button('Home Folder', () => navigate(fileApi.home || '/')), { className: 'primary' })],
      });
    } else {
      if (!navigating) empty.show({
        symbol: 'folderSolid', title: 'No folder open',
        detail: config.directory ? 'Choose ' + config.directory + ' to allow access.' : suggested ? 'Choose a folder to allow access. Your terminal is in ' + suggested + '.' : 'Choose a folder to allow access.',
        actions: [Object.assign(button('Browse…', () => navigate(null, { choose: true })), { className: 'primary' })],
      });
    }
    draw();
  }

  // Selection repaints in place so a double-click keeps its target row.
  function paintSelection() {
    let current;
    for (const row of canvas.children) {
      const active = Number(row.dataset.index) === selected;
      row.classList.toggle('selected', active);
      row.setAttribute('aria-selected', String(active));
      if (active) current = row.id;
    }
    if (current) viewport.setAttribute('aria-activedescendant', current);
    else viewport.removeAttribute('aria-activedescendant');
  }

  function chooseRow(index, reveal = false) {
    if (!rows.length) return;
    selected = Math.max(0, Math.min(rows.length - 1, index));
    const top = selected * rowHeight;
    if (reveal && (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight)) {
      viewport.scrollTop = top < viewport.scrollTop ? top : top + rowHeight - viewport.clientHeight;
      draw();
    } else paintSelection();
  }

  function cell(text, title, className) {
    const node = fileElement('span', className);
    node.textContent = text;
    if (title) node.title = title;
    return node;
  }

  function draw() {
    if (!visible) return;
    const start = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - 5);
    const end = Math.min(rows.length, start + Math.ceil(viewport.clientHeight / rowHeight) + 11);
    const fragment = document.createDocumentFragment();
    const tree = mode.value === 'tree';
    for (let index = start; index < end; index++) {
      const entry = rows[index];
      const row = fileElement('div', 'file-entry file-row' + (tree ? ' tree' : '') + (index % 2 ? ' odd' : ''));
      row.style.top = index * rowHeight + 'px';
      row.dataset.index = index;
      if (entry.directory) row.dataset.directory = '';
      row.id = pane.dataset.id + '-file-' + index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-label', entry.parent ? 'Parent folder' : entry.name);
      row.setAttribute('aria-posinset', String(index + 1));
      row.setAttribute('aria-setsize', String(rows.length));
      const name = cell('', entry.parent ? 'Parent folder' : entry.name, 'file-name');
      name.style.paddingInlineStart = entry.level * 14 + 'px';
      if (tree && entry.directory && !entry.parent) {
        row.setAttribute('aria-expanded', String(expanded.has(entry.path)));
        name.append(cell(expanded.has(entry.path) ? '▾' : '▸', '', 'file-twist'));
      }
      name.append(fileIcon(entry), cell(entry.name, '', 'file-label'));
      row.append(name,
        cell(filePermissions(entry), remote ? '' : platform === 'win32' ? 'Windows reports only the read-only attribute' : 'Owner, group and others', 'file-perm'),
        cell(entry.mtime == null ? '—' : compactFileDate(entry.mtime), entry.mtime == null ? '' : fileDate.format(entry.mtime), 'file-modified'),
        cell(entry.size == null ? '-' : compactFileSize(entry.size), entry.size == null ? '' : fileNumber.format(entry.size) + ' bytes', 'file-size'),
        cell(fileType(entry), fileType(entry), 'file-type'));
      row.onclick = () => { viewport.focus(); chooseRow(index); };
      row.ondblclick = () => open(entry);
      row.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        chooseRow(index);
        actions(event.clientX, event.clientY, entry);
      };
      row.draggable = !entry.link && !entry.parent;
      row.ondragstart = event => {
        draggedFilePath = entry.path;
        draggedFileContext = contextKey;
        draggedFileRemote = remote;
        event.dataTransfer.setData('application/x-jovterm-file', entry.path);
        event.dataTransfer.effectAllowed = 'copyMove';
      };
      row.ondragend = () => { draggedFilePath = draggedFileContext = draggedFileRemote = undefined; };
      if (entry.directory) {
        // Within one filesystem a drop moves (Ctrl copies); between this PC and a server it copies.
        row.ondragover = event => {
          if (!draggedFilePath || draggedFilePath === entry.path) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = draggedFileContext !== contextKey ? 'copy' : copyModifier(event) ? 'copy' : 'move';
        };
        row.ondrop = event => {
          if (!draggedFilePath) return;
          event.preventDefault();
          event.stopPropagation();
          const source = { path: draggedFilePath, context: draggedFileContext, remote: draggedFileRemote };
          if (source.context !== contextKey) operation(() => crossTransfer(source, entry.path, false));
          else operation(() => fileApi.fsTransfer(source.path, entry.path, !copyModifier(event)));
        };
      }
      fragment.append(row);
    }
    canvas.replaceChildren(fragment);
    paintSelection();
  }

  async function navigate(path, { choose = false, from, remember = true, quiet = false } = {}) {
    if (!visible || (!path && !choose)) return;
    const request = ++generation;
    navigating = true;
    setStatus('Loading folder…', false);
    const previous = listing?.directory;
    try {
      const next = await (choose ? fileApi.fsChooseFolder(from || listing?.directory || config.directory || suggested) : fileApi.fsList(path));
      if (!visible || request !== generation || !next) return;
      if (remember && previous && !sameFilePath(previous, next.directory)) {
        history.push(previous);
        if (history.length > 50) history.shift();
      }
      listing = next;
      config.directory = next.directory;
      search.value = '';
      filterBar.hidden = true;
      expanded.clear();
      queued.clear();
      navigating = false;
      updateWatches();
      projection(true);
      layoutChanged();
    } catch (error) {
      if (visible && request === generation && !quiet) setStatus(errorText(error));
    } finally {
      if (request === generation) {
        navigating = false;
        if (!listing && visible) projection();
        if (queued.size) refresh();
      }
    }
  }

  function goBack() {
    const path = history.pop();
    if (path) navigate(path, { remember: false });
    back.disabled = !history.length;
  }

  // A parent outside the granted folders opens the native picker instead of widening access.
  function goUp() {
    if (!listing) return;
    const parent = fileParent(listing.directory);
    if (sameFilePath(parent, listing.directory)) return;
    if (listing.parent) navigate(listing.parent);
    else navigate(null, { choose: true, from: parent });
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
          if (visible && request === generation) setStatus(errorText(error));
        }
      }
    } finally {
      refreshing = false;
      if (visible && queued.size && !navigating) refresh();
    }
  }

  function reloadShown() {
    if (!visible) return;
    if (listing) queued.add(listing.directory);
    for (const path of expanded.keys()) queued.add(path);
    refresh();
  }
  if (!explorerRefreshers.has(contextKey)) explorerRefreshers.set(contextKey, new Set());
  explorerRefreshers.get(contextKey).add(reloadShown);
  signal.addEventListener('abort', () => {
    const set = explorerRefreshers.get(contextKey);
    set?.delete(reloadShown);
    if (set && !set.size) explorerRefreshers.delete(contextKey);
  }, { once: true });

  async function operation(action) {
    try {
      if (await action()) reloadShown();
    } catch (error) { if (visible) setStatus(errorText(error)); }
  }

  // Copies between this PC and a server, or between two servers, through SFTP leases. The block borrows a
  // lease on the source server for the copy (and a local block one on the destination); connections are
  // shared per host, so an open block's connection on that host is reused. Between servers the data passes
  // through this PC, and the destination block's Cancel stops it.
  let copying;
  async function crossTransfer(source, directory, move) {
    if (copying) throw new Error('A copy is already running in this block.');
    const upload = source.context === 'local';
    const relay = !upload && contextKey !== 'local';
    const name = upload ? source.path.split(/[\\/]/).pop() : source.path.split('/').pop();
    const host = upload ? remote : source.remote;
    if (!host) throw new Error('The server for this item is no longer known. Copy it again.');
    const borrowed = new AbortController();
    const stop = () => borrowed.abort();
    const origin = upload ? undefined : remoteFileService(host, borrowed.signal);
    const service = relay || upload ? fileApi : origin;
    copying = service;
    signal.addEventListener('abort', stop, { once: true });
    const destination = relay ? ' from ' + host.name + ' to ' + remote.name : upload ? ' to ' + host.name : ' to this PC';
    status.set((move ? 'Moving ' : 'Copying ') + name + destination + '…', 'notice',
      // Releasing the borrowed lease also cancels, including while its connection is still opening.
      ['Cancel', () => { service.cancelCopy().catch(() => {}); borrowed.abort(); }]);
    try {
      if (origin) await origin.connect();
      if (borrowed.signal.aborted) throw new Error('The copy was cancelled.');
      const result = relay ? await fileApi.fsRelay(origin, source.path, directory, move)
        : upload ? await service.fsUpload(source.path, directory, move) : await service.fsDownload(source.path, directory, move);
      // The refreshed listing shows the new item; a declined move just clears the progress line.
      if (!result && visible) setStatus('');
      if (result && move && !upload) refreshExplorers(source.context, reloadShown);
      return result;
    } finally {
      copying = undefined;
      signal.removeEventListener('abort', stop);
      borrowed.abort();
    }
  }

  function openViewer(entry) {
    dispatchWidgetCommand('explorer', tab, 'preview.open', { path: entry.path, name: entry.name, ...(remote ? { remote } : {}) });
  }

  // Switches this block between This PC and the SSH profiles by putting a new Explorer in its place.
  function connectionMenu() {
    showConnectionMenu(connection, remote, switchConnection);
  }

  function switchConnection(choice) {
    if ((choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
    const { remote: _, directory, followCwd: follow, ...settings } = config;
    replaceWidget(tab, pane, explorerRecord({ ...settings, ...(choice ? { remote: choice } : {}) }), choice ? { connect: true } : undefined);
  }

  async function open(entry) {
    if (!entry) return;
    if (entry.parent) { goUp(); return; }
    if (!entry.directory) { openViewer(entry); return; }
    if (mode.value === 'list') { navigate(entry.path); return; }
    if (expanded.has(entry.path)) {
      for (const key of expanded.keys()) {
        if (key === entry.path || key.startsWith(entry.path + fileSeparator)) expanded.delete(key);
      }
    } else {
      if (expanded.size >= 16) { setStatus('Collapse a folder before expanding another.'); return; }
      const request = generation;
      try {
        const next = await fileApi.fsList(entry.path);
        if (!visible || request !== generation || mode.value !== 'tree') return;
        if (expanded.size >= 16) return;
        expanded.set(entry.path, next);
      } catch (error) { if (visible) setStatus(errorText(error)); return; }
    }
    updateWatches();
    projection();
  }

  function actions(x, y, target) {
    const entry = target?.parent ? undefined : target;
    const directory = entry?.directory ? entry.path : listing?.directory;
    if (!directory) return;
    const menu = [];
    const add = (symbol, label, action) => menu.push(actionRow(symbol, label, action));
    if (entry?.directory) add('folder', 'Go to Folder', () => navigate(entry.path));
    if (entry && !entry.directory) add('file', 'Open in File Viewer', () => openViewer(entry));
    if (entry && !entry.directory) add('history', 'Show Git History', () => dispatchWidgetCommand('explorer', tab, 'git.file', { path: entry.path, action: 'history', ...(remote ? { remote } : {}) }));
    if (!remote) {
      if (entry && !entry.directory) add('open', 'Open With…', () => fileApi.fsOpenWith(entry.path).catch(error => setStatus(errorText(error))));
      add('folder', 'Show in ' + fileManagerName, () => fileApi.fsReveal(entry ? entry.path : directory).catch(error => setStatus(errorText(error))));
      add('terminal', 'Open in Terminal', () => dispatchWidgetCommand('explorer', tab, 'terminal.openFolder', directory));
    }
    for (const [label, folder] of [['New File', false], ['New Folder', true]]) {
      add('plus', label, () => operation(async () => {
        const name = await fileDialog({
          title: label, description: 'In ' + directory, label: 'Name', action: 'Create ' + (folder ? 'Folder' : 'File'),
        });
        return name && !signal.aborted && fileApi.fsCreate(directory, name, folder);
      }));
    }
    if (entry && !entry.link) {
      add('edit', 'Rename', () => operation(async () => {
        const name = await fileDialog({ title: 'Rename', description: 'Renames ' + entry.name + '.', label: 'New name', action: 'Rename', value: entry.name });
        return name && name !== entry.name && !signal.aborted && fileApi.fsRename(entry.path, name);
      }));
      add('stack', 'Copy', () => { fileTransfer = { path: entry.path, move: false, context: contextKey, remote }; setStatus('Ready to paste ' + entry.name); });
      add('right', 'Cut', () => { fileTransfer = { path: entry.path, move: true, context: contextKey, remote }; setStatus('Ready to move ' + entry.name); });
    }
    if (fileTransfer) add('down', 'Paste Here', () => operation(async () => {
      const transfer = fileTransfer;
      if (!transfer) return;
      const result = transfer.context !== contextKey ? await crossTransfer(transfer, directory, transfer.move)
        : await fileApi.fsTransfer(transfer.path, directory, transfer.move);
      if (result && transfer.move && fileTransfer === transfer) fileTransfer = undefined;
      return result;
    }));
    if (entry && (!entry.link || remote)) add('close', remote ? 'Delete…' : 'Recycle…', () => operation(() => fileApi.fsTrash(entry.path)));
    showMenu($('widget-menu'), menu, x, y);
  }

  function followCwd() {
    if (!visible || !config.followCwd || remote) return;
    const directory = localTerminalDirectory(tab);
    if (!directory || sameFilePath(directory, cwdTarget)) return;
    cwdTarget = directory;
    if (!sameFilePath(directory, listing?.directory)) navigate(directory);
  }

  mode.value = config.view;
  syncHidden();
  mode.onchange = () => {
    config.view = mode.value;
    generation++;
    navigating = false;
    expanded.clear();
    updateWatches();
    projection(true);
    layoutChanged();
  };
  kind.onchange = search.oninput = () => projection(true);
  bookmarks.onchange = () => { navigate(bookmarks.value); bookmarks.value = ''; };
  pathInput.onblur = finishPath;
  pathInput.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    const path = pathInput.value.trim();
    finishPath();
    viewport.focus();
    if (event.key === 'Enter') navigate(path);
  };
  search.onkeydown = event => {
    if (event.key === 'Escape') {
      search.value = '';
      filterBar.hidden = true;
      projection(true);
    } else if (event.key !== 'Enter' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    viewport.focus();
    if (event.key !== 'Escape') chooseRow(rows[0]?.parent && rows.length > 1 ? 1 : 0, true);
  };
  viewport.onscroll = draw;
  viewport.oncontextmenu = event => { event.preventDefault(); actions(event.clientX, event.clientY); };
  viewport.onkeydown = event => {
    const key = event.key;
    if (key === 'ArrowLeft' && event.altKey) goBack();
    else if (primaryKey(event) && !event.shiftKey && key.toLowerCase() === 'f') showFilter();
    else if (key === 'ArrowDown') chooseRow(selected + 1, true);
    else if (key === 'ArrowUp') chooseRow(selected - 1, true);
    else if (key === 'Home') chooseRow(0, true);
    else if (key === 'End') chooseRow(rows.length - 1, true);
    else if (key === 'Enter') open(rows[selected]);
    else if (key === 'Backspace') goUp();
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      const box = (canvas.querySelector('.selected') || viewport).getBoundingClientRect();
      actions(box.left + 24, Math.min(box.bottom, innerHeight), rows[selected]);
    } else if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) showFilter(key);
    else return;
    event.preventDefault();
  };
  function suspend() {
    visible = false;
    generation++;
    navigating = false;
    observer.disconnect();
    panel.close();
    finishPath();
    watcher.set([]);
    tab.page.removeEventListener('local-directory-changed', followCwd);
    queued.clear();
    expanded.clear();
    rows = [];
    listing = undefined;
    canvas.replaceChildren();
  }
  return {
    resume() {
      visible = true;
      observer.observe(viewport);
      updateBookmarks();
      if (gate) {
        if (fileApi.connected) {
          navigating = true;
          projection();
          navigate(config.directory || fileApi.home, { remember: false });
        } else {
          projection();
          gate.open();
          if (initialData?.connect) { initialData.connect = false; gate.connect(); }
        }
        return;
      }
      cwdTarget = undefined;
      suggested = localTerminalDirectory(tab);
      navigating = Boolean(config.directory || suggested);
      projection();
      tab.page.addEventListener('local-directory-changed', followCwd);
      if (config.followCwd && suggested) followCwd();
      else if (config.directory) navigate(config.directory, { remember: false });
      else if (suggested) navigate(suggested, { remember: false, quiet: true });
    },
    activate() { if (remote && listing && !navigating) refresh(listing.directory); },
    suspend, dispose: suspend,
    focus: () => listing ? viewport.focus() : gate && !gate.ready ? gate.element.querySelector('button')?.focus() : empty.focus(),
    settings: () => { updateBookmarks(); panel.show(); },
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
  const fileApi = fileServiceFor(record, signal);
  const config = record.config;
  const remote = config.remote;
  const { fileParent, fileName } = filePathsFor(remote);
  const content = fileElement('div', 'widget-content file-pane file-viewer');
  const panel = widgetPanel(pane, 'Viewer settings');
  const findBar = fileElement('div', 'widget-row file-find');
  const field = fileInput('Find in file', 'search');
  field.placeholder = 'Find in file…';
  field.maxLength = 4096;
  const replacement = fileInput('Replacement text');
  replacement.placeholder = 'Replace with…';
  replacement.maxLength = 4096;
  const region = fileElement('div', 'file-document');
  const gutter = fileElement('div', 'file-gutter');
  gutter.setAttribute('aria-hidden', 'true');
  // Annotate: who last changed each line, beside the line numbers. Read lazily, never saved.
  const annotation = fileElement('div', 'file-annotate');
  annotation.hidden = true;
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
  const empty = widgetState();
  const status = widgetStatus();
  region.append(annotation, gutter, reading, editor, rendered);
  // A remote file reads once its connection is ready and checks for changes when the block is activated.
  const gate = remote && remoteFileGate(fileApi, () => { if (visible && config.path) refresh(true); }, () => {
    message = 'The connection closed. Copy unsaved edits before reconnecting.';
    showStatus();
  });
  content.append(panel.element, findBar, region, empty.element, ...(gate ? [gate.element] : []), status.element);
  pane.append(content);

  const watcher = remote ? { set() {} } : followFileDirectories(fileApi, () => refresh(), true);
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
  let annotate = false;
  let blame = null;
  let blameTicket = 0;
  let blameLoading = false;
  if (file?.text !== undefined) draft = file.text.replace(/\r\n/g, '\n');
  // A line to show once the text is on screen, as { line, column } (from a file path in a terminal).
  let pendingLine = Number.isSafeInteger(initialData?.line) && initialData.line > 0
    ? { line: initialData.line, column: Number.isSafeInteger(initialData.column) && initialData.column > 0 ? initialData.column : 1 } : undefined;

  function dirty() { return dirtyFilePanes.has(pane); }

  // Selects a line and scrolls it to a third of the way down. A preview that starts part-way through a
  // large file (its `offset`) has no line numbers to go to.
  function goToLine({ line, column = 1 }) {
    if (typeof file?.text !== 'string' || file.offset) {
      message = file?.offset ? 'Line ' + fileNumber.format(line) + ' is outside this preview.' : message;
      showStatus();
      return;
    }
    let start = 0;
    for (let current = 1; current < line; current++) {
      const next = draft.indexOf('\n', start);
      if (next < 0) {
        message = 'The file has ' + fileNumber.format(current) + (current === 1 ? ' line.' : ' lines.');
        showStatus();
        return;
      }
      start = next + 1;
    }
    const lineEnd = draft.indexOf('\n', start) < 0 ? draft.length : draft.indexOf('\n', start);
    const caret = Math.min(start + column - 1, lineEnd);
    if (viewing === 'markdown') setMode('read');
    if (viewing === 'edit') {
      editor.focus();
      editor.setSelectionRange(caret, caret);
      editor.scrollTop = Math.max(0, (line - 1) * 20 - editor.clientHeight / 3);
    } else {
      const walker = document.createTreeWalker(reading, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let offset = 0;
      let startSet = false;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const end = offset + node.length;
        if (!startSet && start <= end) { range.setStart(node, start - offset); startSet = true; }
        if (startSet && lineEnd <= end) { range.setEnd(node, lineEnd - offset); break; }
        offset = end;
      }
      if (startSet) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const top = (range.getClientRects()[0] || range.getBoundingClientRect()).top;
        reading.scrollTop += top - reading.getBoundingClientRect().top - reading.clientHeight / 3;
      }
      reading.focus({ preventScroll: true });
    }
    findOffset = caret;
    message = 'Line ' + fileNumber.format(line) + (column > 1 ? ', column ' + fileNumber.format(column) : '');
    showStatus();
  }

  function documentInfo() {
    return [fileNumber.format(file.size) + ' B', file.encoding,
      file.truncated ? (file.offset ? 'Last 256 KiB' : file.hex ? 'First 8 KiB' : 'First 256 KiB') : '',
      dirty() ? 'Unsaved changes' : '', stale ? 'Changed on disk' : '', message].filter(Boolean).join(' · ');
  }

  function showStatus() {
    saveButton.disabled = !dirty() || saving || stale;
    if (file) {
      empty.hide();
      const routine = !message || message === 'Saving…' || message === 'Saved' || /^(Match at|No matches)/.test(message);
      status.set(documentInfo(), stale || !routine ? 'notice' : 'info');
      return;
    }
    status.set('');
    if (gate && !gate.ready) { empty.hide(); return; }
    const open = Object.assign(button('Open File…', pick), { className: 'primary' });
    if (remote) open.hidden = true;
    if (message) empty.show({ symbol: 'warning', tone: 'error', title: 'Could not open ' + (config.name || 'the file'), detail: message, actions: [open] });
    else if (config.path) empty.show({ symbol: 'file', tone: 'loading', title: 'Opening ' + config.name + '…' });
    else empty.show({ symbol: 'file', title: 'No file open', detail: 'Read, edit, search or follow a text, image or binary file.', actions: [open] });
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
    drawAnnotation(source, first, last);
  }

  // Annotate is shown in the Source view of a whole text file without unsaved edits.
  function annotatable() {
    return typeof file?.text === 'string' && !file.offset && !file.truncated && !follow && viewing === 'read' && !config.wrap && !dirty() && Boolean(config.path);
  }

  const annotateDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

  // One row per visible line: date and author on the first line of each run of the same commit,
  // tinted by age within this file (newest strongest).
  function drawAnnotation(source, first, last) {
    if (annotation.hidden || !blame) { annotation.replaceChildren(); return; }
    annotation.classList.toggle('narrow', region.clientWidth < 520);
    const rows = fileElement('div');
    rows.style.transform = 'translateY(' + (4 - source.scrollTop % 20) + 'px)';
    const times = blame.commits.filter(commit => !commit.uncommitted && commit.time).map(commit => commit.time);
    const newest = Math.max(...times, 0);
    const oldest = Math.min(...times, newest);
    for (let line = first; line < last; line++) {
      const index = blame.lines[line] ?? -1;
      const commit = blame.commits[index];
      const row = fileElement('div', 'file-annotate-row');
      if (commit) {
        const age = commit.uncommitted ? 'new' : String(newest === oldest ? 0 : Math.round(4 * (newest - commit.time) / (newest - oldest)));
        row.dataset.age = age;
        if (line === first || blame.lines[line - 1] !== index) {
          row.append(uiElement('span', 'file-annotate-date', commit.uncommitted ? '' : annotateDate.format(commit.time)), uiElement('span', 'file-annotate-author', commit.author));
        }
        row.title = commit.uncommitted ? 'Not committed yet' : [commit.hash.slice(0, 8) + ' · ' + commit.author, annotateDate.format(commit.time), commit.summary].join('\n');
        if (!commit.uncommitted) row.onclick = () => dispatchWidgetCommand('preview', tab, 'git.file', { path: config.path, action: 'history', hash: commit.hash });
      }
      rows.append(row);
    }
    annotation.replaceChildren(rows);
  }

  function syncAnnotation() {
    const on = annotate && annotatable();
    annotateButton.hidden = Boolean(remote) || typeof file?.text !== 'string' || Boolean(file.offset) || file.truncated;
    annotateButton.setAttribute('aria-pressed', String(annotate));
    annotation.hidden = !on || !blame;
    if (on && !blame && !blameLoading) loadBlame();
  }

  async function loadBlame() {
    const ticket = ++blameTicket;
    const target = config.path;
    blameLoading = true;
    message = 'Reading annotations…';
    showStatus();
    try {
      const next = await fileApi.gitBlame(fileParent(target), { path: fileName(target) });
      if (ticket !== blameTicket || !visible || target !== config.path) return;
      blame = next;
      message = '';
      syncAnnotation();
      drawGutter();
      showStatus();
    } catch (error) {
      if (ticket !== blameTicket || !visible) return;
      annotate = false;
      message = 'Annotate: ' + errorText(error).replace(/^NOTREPO: /, '');
      syncAnnotation();
      showStatus();
    } finally {
      if (ticket === blameTicket) blameLoading = false;
    }
  }

  function dropBlame() {
    blameTicket++;
    blameLoading = false;
    blame = null;
    annotation.hidden = true;
    annotation.replaceChildren();
  }

  function toggleAnnotate() {
    annotate = !annotate;
    if (annotate && !annotatable()) {
      if (dirty()) { annotate = false; message = 'Save or reload before annotating.'; showStatus(); syncAnnotation(); return; }
      follow = false;
      if (config.wrap) { config.wrap = false; layoutChanged(); }
      viewing = 'read';
      render();
      return;
    }
    if (!annotate) { dropBlame(); if (message === 'Reading annotations…') message = ''; showStatus(); }
    syncAnnotation();
    drawGutter();
  }

  function updateDraft(value) {
    draft = value;
    if (draft === file?.text?.replace(/\r\n/g, '\n')) dirtyFilePanes.delete(pane);
    else { dirtyFilePanes.add(pane); if (blame) dropBlame(); }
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
    const modes = [[readButton, 'read', text], [markdownButton, 'markdown', markdown], [editButton, 'edit', file?.editable && !follow]];
    const choices = modes.filter(([, , available]) => available).length;
    for (const [control, mode, available] of modes) {
      control.hidden = !available || choices < 2;
      control.setAttribute('aria-pressed', String(viewing === mode));
    }
    formatButton.hidden = !file?.editable || follow || !/\.(json|xml)$/i.test(file.name);
    followSwitch.hidden = copyButton.hidden = wrapSwitch.hidden = !text;
    followSwitch.input.checked = follow;
    wrapSwitch.input.checked = config.wrap;
    saveButton.hidden = !file?.editable || (viewing !== 'edit' && !dirty());
    findButton.hidden = !text;
    if (!text) findBar.hidden = true;
    findButton.setAttribute('aria-pressed', String(!findBar.hidden));
    replaceButton.hidden = replacement.hidden = !file?.editable;
    reloadButton.hidden = openWithButton.hidden = revealButton.hidden = !config.path;
    // Local-only tools: the native picker, Git, Windows shell actions and change following.
    // Git history works over SSH through the Git block; annotate does not yet.
    if (remote) openButton.hidden = annotateButton.hidden = openWithButton.hidden = revealButton.hidden = followSwitch.hidden = true;
    panel.button.hidden = !file;
    if (!file) panel.close();
    region.hidden = !file;
    editor.hidden = !text || viewing !== 'edit';
    reading.hidden = !(file?.hex !== undefined) && (!text || viewing !== 'read');
    rendered.hidden = !file?.image && (!markdown || viewing !== 'markdown');
    gutter.hidden = !text || (viewing === 'read' && config.wrap) || viewing === 'markdown' || Boolean(file.offset);
    reading.classList.toggle('wrap', config.wrap && text);
    rendered.replaceChildren();
    reading.replaceChildren();
    if (!file) { syncAnnotation(); showStatus(); return; }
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
    syncAnnotation();
    drawGutter();
    showStatus();
    if (pendingLine && typeof file.text === 'string') {
      const target = pendingLine;
      pendingLine = undefined;
      requestAnimationFrame(() => { if (visible) goToLine(target); });
    }
  }

  function apply(next) {
    dropBlame();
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
        message = errorText(error);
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
    } catch (error) { message = errorText(error); showStatus(); }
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
      dropBlame();
      updateDraft(draft);
      message = 'Saved';
      syncAnnotation();
    } catch (error) { message = errorText(error); }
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

  const openButton = toolButton('open', 'Open file…', pick);
  const readButton = toolButton('source', 'Source', () => setMode('read'), true);
  const markdownButton = toolButton('markdownLine', 'Rendered Markdown', () => setMode('markdown'), false);
  const editButton = toolButton('edit', 'Edit', () => setMode('edit'), false);
  const saveButton = toolButton('save', 'Save (Ctrl+S)', save);
  const annotateButton = toolButton('annotate', 'Annotate with Git blame', toggleAnnotate, false);
  const revealButton = button('Show in ' + fileManagerName, () => { if (config.path) fileApi.fsReveal(config.path).catch(report); });
  const openWithButton = button('Open With…', () => { if (config.path) fileApi.fsOpenWith(config.path).catch(report); });
  const historyButton = button('Show Git History', () => { if (config.path) dispatchWidgetCommand('preview', tab, 'git.file', { path: config.path, action: 'history', ...(remote ? { remote } : {}) }); });
  const formatButton = button('Format', () => {
    try {
      const next = /\.json$/i.test(file.name) ? formatFileJson(draft) : formatFileXml(draft);
      if (next.length > 1024 * 1024) throw new Error('Formatted text exceeds 1 MiB.');
      updateDraft(next);
      setMode('edit');
    } catch (error) { message = errorText(error); showStatus(); }
  }, 'Format JSON or XML');
  const copyButton = button('Copy Text', () => fileApi.writeClipboard(draft).catch(report));
  const wrapSwitch = uiSwitch('Wrap lines', config.wrap, value => { config.wrap = value; render(); layoutChanged(); }, 'Applies to the Source view.');
  const followSwitch = uiSwitch('Follow end of file', false, value => {
    if (value && dirty()) {
      followSwitch.input.checked = false;
      message = 'Save or reload before following.';
      showStatus();
      return;
    }
    follow = value;
    if (follow) viewing = 'read';
    render();
    refresh(true);
  }, 'Keeps the newest lines in view as the file grows.');
  const reloadButton = button('Reload', async () => {
    try {
      if (saving || dirty() && !await fileApi.fsConfirmDiscard()) return;
      if (!visible || signal.aborted) return;
      refresh(true, true);
    } catch (error) { message = errorText(error); showStatus(); }
  }, 'Reload from disk');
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
    findButton.setAttribute('aria-pressed', String(!findBar.hidden));
    if (!findBar.hidden) {
      replaceButton.hidden = replacement.hidden = !file?.editable;
      field.focus();
    }
  }
  const findButton = toolButton('search', 'Find (Ctrl+F)', toggleFind, false);
  const closeFind = toolButton('close', 'Close find (Escape)', () => { toggleFind(); focusDocument(); });
  paneTools(pane).append(openButton, readButton, markdownButton, editButton, saveButton, annotateButton, findButton, panel.button);
  panel.element.append(wrapSwitch, followSwitch, uiActions(reloadButton, formatButton, copyButton, historyButton),
    uiActions(openWithButton, revealButton));
  pane.addEventListener('file-annotate', () => { if (file && !annotateButton.hidden) toggleAnnotate(); });
  findBar.append(icon('search'), field, nextButton, replacement, replaceButton, closeFind);
  findBar.hidden = true;
  field.oninput = () => { findOffset = 0; };
  field.onkeydown = event => {
    if (event.key === 'Enter') find();
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); toggleFind(); focusDocument(); }
  };
  replacement.onkeydown = field.onkeydown;
  function focusDocument() {
    (file ? (viewing === 'edit' ? editor : reading.hidden ? rendered : reading) : empty).focus();
  }
  editor.oninput = () => updateDraft(editor.value);
  editor.onscroll = reading.onscroll = drawGutter;
  content.onkeydown = event => {
    if (!primaryKey(event) || event.altKey || event.shiftKey) return;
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
    panel.close();
    generation++;
    dropBlame();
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
      if (gate && !fileApi.connected) {
        gate.open();
        if (initialData?.connect) { initialData.connect = false; gate.connect(); }
        return;
      }
      watcher.set(config.path ? [config.path] : []);
      if (config.path) refresh(!file);
    },
    activate() { if (remote && visible && fileApi.connected && file) refresh(); },
    suspend,
    dispose() { suspend(); dirtyFilePanes.delete(pane); },
    focus: focusDocument,
    // Shows a line of the file, now if it is on screen or once it is.
    reveal(line, column) {
      if (!Number.isSafeInteger(line) || line < 1) return;
      const target = { line, column: Number.isSafeInteger(column) && column > 0 ? column : 1 };
      if (visible && typeof file?.text === 'string') goToLine(target);
      else pendingLine = target;
    },
    path: () => config.path,
    hasSettings: () => Boolean(file),
    settings: () => panel.show(),
  };
}

