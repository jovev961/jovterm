'use strict';

// Explorer and Viewer talk to one of three providers with the same method names: the local filesystem
// (window.jov), an SSH host over SFTP, or a running container through docker exec. A
// remote provider holds one lease on the shared connection for its host and releases it when the block closes.
function fileServiceFor(record, signal) {
  if (record.context?.kind === 'container' && record.config.container) return containerFileService(record.config, signal);
  if (record.context?.kind === 'local') return window.jov;
  if (record.context?.kind === 'ssh' && record.config.remote) return remoteFileService(record.config.remote, signal);
  throw new Error('This filesystem context is unavailable.');
}

const sshFileKey = remote => (remote.user || '') + '@' + remote.host + ':' + (remote.port || 22);
// Names the filesystem a block shows: blocks with the same key share a Viewer, moves and refreshes.
function filePlaceKey({ remote, container } = {}) {
  if (container) return 'container:' + (remote ? sshFileKey(remote) : container.context ? 'context:' + container.context : 'local') + '/' + container.id;
  return remote ? 'ssh:' + sshFileKey(remote) : 'local';
}

// Files in a container on this PC, on a Docker context or, through a Docker lease, on an SSH host. Errors carry
// main's code (STOPPED, NOSHELL…) as `code`, and their text without it.
function containerFileService({ remote, container }, signal) {
  const lease = crypto.randomUUID();
  const target = remote ? lease : container.context ? { context: container.context } : null;
  const plain = promise => promise.catch(error => {
    const { code, text } = dockerProblem(error);
    throw Object.assign(new Error(text), { code });
  });
  const service = {
    remote, container, connected: !remote, home: '', listeners: new Set(), pending: undefined,
    connect() {
      // Cancel (or closing the block) ends the wait at once, also while OpenSSH is still connecting.
      service.pending ||= Promise.race([
        plain(window.jov.dockerSshConnect(lease, remote)),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('The connection was cancelled.')), { once: true })),
      ]).then(() => { service.connected = true; }).finally(() => { service.pending = undefined; });
      return service.pending;
    },
    // Without a folder this lists the container's working folder.
    fsList: directory => plain(window.jov.containerList(target, container.id, directory)),
    fsRead: (filename, tail) => plain(window.jov.containerRead(target, container.id, filename, tail)),
    fsInspect: filename => plain(window.jov.containerInspect(target, container.id, filename)),
    fsWrite: async (filename, text, revision, encoding) => {
      const { kept, ...saved } = await plain(window.jov.containerWrite(target, container.id, filename, text, revision, encoding));
      return { ...saved, note: kept ? undefined : 'Saved. The change is lost when ' + container.name + ' is created again.' };
    },
    fsCreate: (directory, name, folder) => plain(window.jov.containerCreate(target, container.id, directory, name, folder)),
    fsRename: (filename, name) => plain(window.jov.containerRename(target, container.id, filename, name)),
    fsTrash: filename => plain(window.jov.containerDelete(target, container.id, filename)),
    // Copies to this PC only; the lease names the copy for cancelCopy.
    fsDownload: (filename, localDirectory) => plain(window.jov.containerDownload(target, lease, container.id, filename, localDirectory)),
    cancelCopy: () => window.jov.containerCancel(lease),
    fsConfirmDiscard: () => window.jov.fsConfirmDiscard(),
    writeClipboard: text => window.jov.writeClipboard(text),
  };
  if (remote) signal.addEventListener('abort', () => { window.jov.dockerSshRelease(lease).catch(() => {}); }, { once: true });
  return service;
}

// What an empty Explorer or Viewer says when its container cannot be read, by main's code.
const containerProblems = {
  STOPPED: 'Container is not running', NOCONTAINER: 'Container not found', NOSHELL: 'No shell in this container',
  NODAEMON: 'Docker engine unavailable', NODOCKER: 'Docker CLI not found', NOCONTEXT: 'Docker context not found',
};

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
    fsUploadDropped: (file, directory) => window.jov.sftpUploadDropped(lease, file, directory),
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

// Local paths compare and join as this system does; paths on a server or in a container are POSIX and
// case-sensitive.
function filePathsFor(away) {
  if (!away) return { fileJoin, fileParent, fileName, sameFilePath, fileSeparator: pathSeparator };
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
    open: () => show(service.container ? 'Shows the files of ' + service.container.name + ' through Docker on this host.' : 'Files open over SFTP with your OpenSSH configuration, keys and known hosts.'),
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
  cancel.className = 'quiet';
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
// Copy/Cut and drag remember the items (`path` and `name`), which filesystem they are on, and the SSH profile for
// a server. Pasting between this PC and a server, or between two servers, copies over SFTP.
let fileTransfer;
let draggedFiles;
const fileDragType = 'application/x-jovterm-file';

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
  const close = button('Close', () => dialog.close());
  close.className = 'quiet';
  foot.append(status, close, submit);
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
  const { remote, container } = config;
  const away = Boolean(remote || container);
  const { fileJoin, fileParent, fileName, sameFilePath, fileSeparator } = filePathsFor(away);
  const contextKey = filePlaceKey(config);
  // Favorites elsewhere are saved as ssh://user@host:port/path or docker://engine/container/path.
  const favoritePrefix = container ? contextKey.replace(/^container:/, 'docker://') : remote ? 'ssh://' + sshFileKey(remote) : '';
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
  const engineName = remote ? remote.name : container?.context ? 'context ' + container.context : 'This PC';
  const connection = iconButton(container ? 'docker' : remote ? 'remote' : 'laptop',
    container ? 'Container ' + container.name + ' on ' + engineName : 'Connection: ' + engineName, () => connectionMenu());
  connection.classList.add('explorer-connection');
  if (away) connection.append(Object.assign(fileElement('span'), { textContent: container ? container.name : remote.name }));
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
  paneTools(pane).append(hiddenToggle, keyed(toolButton('search', 'Show filter', () => showFilter()), 'explorer.filter'),
    toolButton('refresh', 'Refresh folder', () => { if (listing) refresh(listing.directory); }), panel.button);
  panel.button.addEventListener('click', () => updateBookmarks());

  const content = fileElement('div', 'widget-content file-pane explorer-widget');
  const filter = uiSearch({ name: 'filter-files', label: 'Filter files', placeholder: 'Filter files…' });
  const search = filter.input;
  const filterBar = fileElement('div', 'explorer-filter');
  filterBar.hidden = true;
  filterBar.append(filter);
  const mode = uiSelect('Explorer view', [['list', 'Details'], ['tree', 'Tree']]);
  const kind = uiSelect('Filter by type', [['all', 'All items'], ['folders', 'Folders'], ['files', 'Files']]);
  const bookmarks = uiSelect('Favorite folders', [['', 'Go to favorite…']]);
  const favoriteButton = button('Add Current Folder', favorite);
  const setting = (label, key, changed, hint) => uiSwitch(label, config[key], value => { config[key] = value; changed(); layoutChanged(); }, hint);
  panel.element.append(
    uiSetting('View', mode), uiSetting('Show', kind),
    setting('Folders first', 'foldersFirst', () => projection()),
    ...(away ? [] : [setting('Follow terminal', 'followCwd', () => { cwdTarget = undefined; followCwd(); }, 'Opens the folder of the local terminal in this tab.')]),
    uiSetting('Favorites', bookmarks),
    uiActions(...(container ? [] : remote ? [button('Open Transfer View', () => { panel.close(); openTransfer(remote); })] : [button('Browse…', () => { panel.close(); navigate(null, { choose: true }); })]), favoriteButton),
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
  viewport.setAttribute('aria-multiselectable', 'true');
  const canvas = fileElement('div', 'file-canvas');
  viewport.append(canvas);
  const hover = glideHover(viewport, canvas, rowHeight, () => rows.length);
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
  // SFTP and containers have no change events: such a listing refreshes on activation, after its own operations
  // and on Refresh.
  const watcher = away ? { set() {} } : followFileDirectories(fileApi, refresh);
  const observer = new ResizeObserver(draw);
  let listing;
  let rows = [];
  // `selected` is the row the keys move from; `picked` holds the selected paths and `anchor` where a range starts.
  let selected = -1;
  let picked = new Set();
  let anchor;
  let outcome = '';
  let generation = 0;
  let visible = false;
  let refreshing = false;
  let navigating = false;
  let cwdTarget;
  let suggested;
  // Why a container's folder is not shown.
  let problem;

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

  // Favorites share one list; a folder on a server or in a container is listed only there.
  function favoriteFolders() {
    return readList('fileFavorites').filter(path => typeof path === 'string').flatMap(path => {
      if (!away) return /^(?:ssh|docker):\/\//.test(path) ? [] : [path];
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
    const same = away ? (a, b) => a === b : sameFilePath;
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
    const listed = new Set(rows.filter(row => !row.parent).map(row => row.path));
    picked = new Set(reset ? rows.slice(0, 1).map(row => row.path).filter(path => listed.has(path)) : [...picked].filter(path => listed.has(path)));
    if (reset || !listed.has(anchor)) anchor = [...picked][0];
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
    hover.refresh();
    // A running copy keeps its progress and Cancel, and its result stays until the next action.
    if (listing) {
      const limited = listing.truncated || [...expanded.values()].some(folder => folder.truncated);
      if (outcome) setStatus(outcome);
      else if (!copying) setStatus(fileNumber.format(count) + ' items' + (limited ? ' · Listing limit reached' : ''), limited);
    } else if (gate && !gate.ready) {
      setStatus('', false);
    } else if (container) {
      const retry = Object.assign(button('Retry', () => navigate(config.directory || '', { remember: false })), { className: 'primary' });
      const top = button('Go to /', () => navigate('/', { remember: false }));
      if (!navigating) empty.show({ symbol: 'docker', tone: problem ? 'error' : undefined, title: containerProblems[problem?.code] || 'No folder open',
        detail: problem?.message || 'Type a path in the container.', actions: problem?.code ? [retry] : [retry, top] });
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
      const index = Number(row.dataset.index);
      const entry = rows[index];
      const active = picked.has(entry?.path) || (entry?.parent && index === selected && !picked.size);
      row.classList.toggle('selected', Boolean(active));
      row.classList.toggle('current', index === selected);
      row.setAttribute('aria-selected', String(Boolean(active)));
      if (index === selected) current = row.id;
    }
    if (current) viewport.setAttribute('aria-activedescendant', current);
    else viewport.removeAttribute('aria-activedescendant');
  }

  function chooseRow(index, reveal = false, { toggle = false, extend = false } = {}) {
    if (!rows.length) return;
    selected = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[selected];
    if (!row.parent) {
      ({ picked, anchor } = pickPaths({ order: extend ? rows.filter(item => !item.parent).map(item => item.path) : [], picked, anchor, path: row.path, toggle, extend }));
    } else if (!toggle && !extend) {
      picked = new Set();
      anchor = undefined;
    }
    const top = selected * rowHeight;
    if (reveal && (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight)) {
      viewport.scrollTop = top < viewport.scrollTop ? top : top + rowHeight - viewport.clientHeight;
      draw();
    } else paintSelection();
  }

  function chooseAll() {
    picked = new Set(rows.filter(row => !row.parent).map(row => row.path));
    paintSelection();
  }

  // What Copy, Cut, a drag or Upload takes: the selection in listed order. Links are left out and counted.
  function selection(move = false) {
    const chosen = rows.filter(row => picked.has(row.path));
    const items = chosen.filter(row => !row.link).map(({ path, name }) => ({ path, name }));
    return { items, links: chosen.length - items.length, move, context: contextKey, remote, container };
  }

  const selectionName = ({ items }) => items.length === 1 ? items[0].name : items.length + ' items';

  // Where a drag would land: a folder row takes it in, anywhere else is the open folder. Files from the system's
  // file manager can only go to a server. Undefined when the drop would do nothing.
  function dropTarget(event) {
    if (!listing || container) return undefined;
    const types = event.dataTransfer.types;
    const inside = types.includes(fileDragType);
    if (inside ? !draggedFiles : !remote || !types.includes('Files')) return undefined;
    const row = event.target.closest?.('.file-row');
    const entry = row && rows[row.dataset.index];
    const folder = entry?.directory && !entry.link ? entry : undefined;
    const directory = folder ? folder.path : listing.directory;
    const same = inside && draggedFiles.context === contextKey;
    if (same && draggedFiles.items.some(({ path }) => sameFilePath(path, directory) || sameFilePath(fileParent(path), directory) ||
        directory.startsWith(path + fileSeparator))) return undefined;
    if (inside && remote && draggedFiles.container) return undefined;
    // Within one filesystem a drop moves (Ctrl copies); between this PC and a server or a container it copies.
    return { directory, inside, node: folder ? row : viewport, move: same && !copyModifier(event) };
  }

  function paintDrop(node) {
    for (const item of [viewport, ...canvas.children]) item.toggleAttribute('data-file-drop', item === node);
  }

  viewport.ondragover = event => {
    const target = dropTarget(event);
    paintDrop(target?.node);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = target.move ? 'move' : 'copy';
  };
  viewport.ondragleave = event => { if (!viewport.contains(event.relatedTarget)) paintDrop(); };
  viewport.ondrop = event => {
    const target = dropTarget(event);
    paintDrop();
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const source = target.inside ? draggedFiles
      : { items: Array.from(event.dataTransfer.files, file => ({ file, name: file.name })), links: 0, context: 'local', dropped: true };
    if (source.items.length) receive(source, target.directory, target.move);
  };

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
        cell(filePermissions(entry), away ? '' : platform === 'win32' ? 'Windows reports only the read-only attribute' : 'Owner, group and others', 'file-perm'),
        cell(entry.mtime == null ? '—' : compactFileDate(entry.mtime), entry.mtime == null ? '' : fileDate.format(entry.mtime), 'file-modified'),
        cell(entry.size == null ? '-' : compactFileSize(entry.size), entry.size == null ? '' : fileNumber.format(entry.size) + ' bytes', 'file-size'),
        cell(fileType(entry), fileType(entry), 'file-type'));
      row.onclick = event => { viewport.focus(); chooseRow(index, false, { toggle: primaryKey(event), extend: event.shiftKey }); };
      row.ondblclick = () => open(entry);
      row.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        if (picked.has(entry.path)) { selected = index; paintSelection(); } else chooseRow(index);
        actions(event.clientX, event.clientY, entry);
      };
      row.draggable = !entry.link && !entry.parent;
      row.ondragstart = event => {
        if (!picked.has(entry.path)) chooseRow(index);
        draggedFiles = selection();
        event.dataTransfer.setData(fileDragType, entry.path);
        event.dataTransfer.effectAllowed = 'copyMove';
        if (draggedFiles.items.length > 1) {
          const label = Object.assign(fileElement('div', 'file-drag-label'), { textContent: selectionName(draggedFiles) });
          document.body.append(label);
          event.dataTransfer.setDragImage(label, -12, -8);
          setTimeout(() => label.remove());
        }
      };
      row.ondragend = () => { draggedFiles = undefined; };
      fragment.append(row);
    }
    canvas.replaceChildren(fragment);
    paintSelection();
  }

  async function navigate(path, { choose = false, from, remember = true, quiet = false } = {}) {
    if (!visible || (!path && !choose && !container)) return;
    const request = ++generation;
    navigating = true;
    outcome = '';
    if (!copying) setStatus('Loading folder…', false);
    const previous = listing?.directory;
    try {
      const next = await (choose ? fileApi.fsChooseFolder(from || listing?.directory || config.directory || suggested) : fileApi.fsList(path));
      if (!visible || request !== generation || !next) return;
      if (remember && previous && !sameFilePath(previous, next.directory)) {
        history.push(previous);
        if (history.length > 50) history.shift();
      }
      listing = next;
      problem = undefined;
      config.directory = next.directory;
      if (!away && otherExplorer(tab, pane)) localStorage.setItem('transferFolder', next.directory);
      search.value = '';
      filterBar.hidden = true;
      expanded.clear();
      queued.clear();
      navigating = false;
      updateWatches();
      projection(true);
      layoutChanged();
    } catch (error) {
      if (visible && request === generation && !quiet) {
        // A container that cannot be read at all takes the list's place; a folder that cannot leaves the list.
        if (container && (error.code || !listing)) {
          listing = undefined;
          problem = error;
          expanded.clear();
          navigating = false;
          projection();
        } else setStatus(errorText(error));
      }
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
    explorerPanes.delete(pane);
    set?.delete(reloadShown);
    if (set && !set.size) explorerRefreshers.delete(contextKey);
  }, { once: true });

  explorerPanes.set(pane, {
    context: contextKey, remote, container, receive: (source, move) => receive(source, listing.directory, move),
    get open() { return Boolean(visible && listing); },
  });

  async function operation(action) {
    outcome = '';
    try {
      if (await action()) reloadShown();
    } catch (error) {
      if (visible) setStatus(errorText(error));
      // A change in a container can fail partway, or go through although its answer was lost.
      if (container) { outcome = errorText(error); reloadShown(); }
    }
  }

  // Puts the items of `source` into `directory`, one after another: within this filesystem, or between this PC and
  // a server, or two servers, through SFTP leases. The block borrows a lease on the source server for the copy (and
  // a local block one on the destination); connections are shared per host, so an open block's connection on that
  // host is reused. Between servers the data passes through this PC. From a container items only come to this PC,
  // unpacked from `docker cp`. Cancel stops the running item and the rest;
  // one failed item does not. Returns the items that arrived.
  let copying;
  async function receive(source, directory, move = false) {
    if (copying) { setStatus('A copy is already running in this block.'); return []; }
    if (container) { setStatus('Files cannot be copied into a container.'); return []; }
    if (source.container && remote) { setStatus('Files in a container copy to This PC only. Copy them there first, then to the server.'); return []; }
    const { items } = source;
    const cross = source.dropped || source.context !== contextKey;
    const upload = cross && source.context === 'local';
    const relay = cross && !upload && Boolean(remote);
    const host = upload ? remote : source.remote;
    if (cross && !host && !source.container) { setStatus('The server for this item is no longer known. Copy it again.'); return []; }
    const borrowed = new AbortController();
    const origin = source.container ? containerFileService(source, borrowed.signal) : cross && !upload ? remoteFileService(host, borrowed.signal) : undefined;
    const service = upload || relay || !cross ? fileApi : origin;
    const run = copying = { cancelled: false };
    // Releasing the borrowed lease also cancels, including while its connection is still opening.
    const cancel = () => {
      run.cancelled = true;
      if (cross) service.cancelCopy().catch(() => {});
      borrowed.abort();
    };
    signal.addEventListener('abort', cancel, { once: true });
    const place = !cross ? '' : relay ? ' from ' + host.name + ' to ' + remote.name : upload ? ' to ' + host.name : (source.container ? ' from ' + source.container.name : '') + ' to this PC';
    const send = item => !cross ? fileApi.fsTransfer(item.path, directory, move)
      : source.dropped ? fileApi.fsUploadDropped(item.file, directory)
        : relay ? fileApi.fsRelay(origin, item.path, directory, move)
          : upload ? fileApi.fsUpload(item.path, directory, move) : origin.fsDownload(item.path, directory, move);
    const done = [];
    let skipped = 0;
    let failed = 0;
    let links = source.links;
    let error = '';
    outcome = '';
    const end = cross ? startRun(tab, pane, (move ? 'Moving ' : 'Copying ') + selectionName(source) + place) : undefined;
    try {
      for (const [index, item] of items.entries()) {
        if (run.cancelled) break;
        status.set((move ? 'Moving ' : 'Copying ') + item.name + place + '…' + (items.length > 1 ? ' ' + (index + 1) + ' of ' + items.length : ''),
          'notice', ['Cancel', cancel]);
        try {
          if (origin && !origin.connected) await origin.connect();
          if (run.cancelled) break;
          const placed = await send(item);
          if (placed) done.push(item);
          else skipped++;
          // Links inside a folder from a container.
          links += placed?.left || 0;
        } catch (reason) {
          if (run.cancelled) break;
          failed++;
          error ||= errorText(reason);
        }
      }
    } finally {
      copying = undefined;
      signal.removeEventListener('abort', cancel);
      borrowed.abort();
      end?.(failed ? 'fail' : run.cancelled || !done.length ? undefined : 'ok');
    }
    outcome = transferSummary({ total: items.length, done: done.length, skipped, failed, links, cancelled: run.cancelled, move, error });
    if (visible) setStatus(outcome);
    if (done.length) {
      reloadShown();
      if (move && source.context !== 'local') refreshExplorers(source.context, reloadShown);
    }
    return done;
  }

  // Sends the selection to the folder open on the other side of this tab.
  function sendAcross() {
    const other = otherExplorer(tab, pane);
    const source = selection();
    if (!source.items.length) setStatus('Select files or folders to copy first.');
    else if (!other) setStatus(container ? 'Open a File Explorer on This PC in this tab first.' : 'Open a File Explorer on another connection in this tab first.');
    else if (!other.open) setStatus('Open a folder on the other side first.');
    else other.receive(source);
  }

  // A file opens as a tab of the File Viewer used last in this tab; `block` asks for a block of its own.
  function openViewer(entry, block = false) {
    dispatchWidgetCommand('explorer', tab, 'preview.open', { path: entry.path, name: entry.name, block, ...(remote ? { remote } : {}), ...(container ? { container } : {}) });
  }

  // Switches this block between This PC and the SSH profiles by putting a new Explorer in its place.
  function connectionMenu() {
    if (!container) { showConnectionMenu(connection, remote, switchConnection); return; }
    const here = actionRow('docker', container.name, () => {}, engineName);
    here.setAttribute('aria-current', 'true');
    showConnectionMenu(connection, remote, switchConnection, { away: true, extra: [here] });
  }

  function switchConnection(choice) {
    if (!container && (choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
    const { remote: _, container: __, directory, followCwd: follow, ...settings } = config;
    replaceWidget(tab, pane, explorerRecord({ ...settings, ...(choice ? { remote: choice } : {}) }), choice ? { connect: true } : undefined);
  }

  async function open(entry) {
    if (!entry) return;
    if (entry.parent) { goUp(); return; }
    // Container images link whole folders (/bin, /lib), so a link opens as what it points to.
    if (container && entry.link) {
      const request = generation;
      try {
        const { kind } = await fileApi.fsInspect(entry.path);
        if (!visible || request !== generation) return;
        if (kind === 'folder') navigate(entry.path);
        else openViewer(entry);
      } catch (error) { if (visible && request === generation) setStatus(errorText(error)); }
      return;
    }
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
    const add = (symbol, label, action, detail) => menu.push(actionRow(symbol, label, action, detail));
    const source = selection();
    const several = entry && picked.size > 1;
    const other = otherExplorer(tab, pane);
    if (entry && other && source.items.length) {
      add(other.remote ? 'up' : 'down', other.remote ? (remote ? 'Copy to ' : 'Upload to ') + other.remote.name : 'Download to This PC', sendAcross, shortcutText('explorer.transfer'));
    }
    if (several) {
      transferActions();
      showMenu($('widget-menu'), menu, x, y);
      return;
    }
    // Copy, Cut and Paste take the whole selection; the other actions work on one item.
    function transferActions() {
      if (entry && source.items.length) {
        const left = source.links ? ' · ' + source.links + (source.links === 1 ? ' link left out' : ' links left out') : '';
        add('stack', 'Copy', () => { fileTransfer = source; setStatus('Ready to paste ' + selectionName(source) + left); });
        if (!container) add('right', 'Cut', () => { fileTransfer = { ...source, move: true }; setStatus('Ready to move ' + selectionName(source) + left); });
      }
      if (fileTransfer && !container && !(remote && fileTransfer.container)) add('down', 'Paste Here', async () => {
        const transfer = fileTransfer;
        if (!transfer) return;
        const done = await receive(transfer, several ? listing.directory : directory, transfer.move);
        if (!transfer.move || fileTransfer !== transfer || !done.length) return;
        const items = transfer.items.filter(item => !done.includes(item));
        fileTransfer = items.length ? { ...transfer, items } : undefined;
      });
    }
    if (entry?.directory) add('folder', 'Go to Folder', () => navigate(entry.path));
    if (entry && !entry.directory) {
      add('file', container && entry.link ? 'Open' : 'Open in File Viewer', () => open(entry));
      if (!container || !entry.link) add('split', 'Open in New Block', () => openViewer(entry, true));
    }
    if (container) {
      add('copy', 'Copy Path', () => fileApi.writeClipboard(entry ? entry.path : directory).then(() => setStatus('Copied the path.'), error => setStatus(errorText(error))));
    } else if (entry && !entry.directory) add('history', 'Show Git History', () => dispatchWidgetCommand('explorer', tab, 'git.file', { path: entry.path, action: 'history', ...(remote ? { remote } : {}) }));
    if (!away) {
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
    }
    transferActions();
    if (entry && (!entry.link || away)) add('close', away ? 'Delete…' : 'Recycle…', () => operation(() => fileApi.fsTrash(entry.path)));
    showMenu($('widget-menu'), menu, x, y);
  }

  function followCwd() {
    if (!visible || !config.followCwd || away) return;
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
    const action = blockShortcut(event, 'explorer');
    if (action === 'explorer.back') goBack();
    else if (action === 'explorer.filter') showFilter();
    else if (action === 'explorer.transfer') sendAcross();
    else if (key.toLowerCase() === 'a' && primaryKey(event) && !event.shiftKey && !event.altKey) chooseAll();
    else if (key === 'ArrowDown') chooseRow(selected + 1, true, { extend: event.shiftKey });
    else if (key === 'ArrowUp') chooseRow(selected - 1, true, { extend: event.shiftKey });
    else if (key === 'Home') chooseRow(0, true, { extend: event.shiftKey });
    else if (key === 'End') chooseRow(rows.length - 1, true, { extend: event.shiftKey });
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
    hover.clear();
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
      if (container) {
        navigating = true;
        projection();
        navigate(config.directory || '', { remember: false });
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
    activate() { if (away && listing && !navigating) refresh(listing.directory); },
    suspend, dispose: suspend,
    focus: () => listing ? viewport.focus() : gate && !gate.ready ? gate.element.querySelector('button')?.focus() : empty.focus(),
    settings: () => { updateBookmarks(); panel.show(); },
  };
}

const dirtyFilePanes = new Set();
// When each File Viewer was last focused: a file opened from another block goes to the latest one.
const fileViewerUse = new WeakMap();
let fileViewerUses = 0;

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
  const { remote, container } = config;
  const away = Boolean(remote || container);
  const { fileParent, fileName, sameFilePath } = filePathsFor(away);
  const content = fileElement('div', 'widget-content file-pane file-viewer');
  const panel = widgetPanel(pane, 'Viewer settings');
  const region = fileElement('div', 'file-document');
  // Annotate: who last changed each line, beside the editor. Read lazily, never saved.
  const annotation = fileElement('div', 'file-annotate');
  annotation.hidden = true;
  // Text files open in the editor (Monaco, loaded on first use); binary files show a hex dump.
  const surface = fileElement('div', 'file-editor');
  surface.hidden = true;
  const reading = fileElement('pre', 'file-source preview-content');
  reading.tabIndex = 0;
  const rendered = fileElement('div', 'file-rendered');
  rendered.tabIndex = 0;
  const empty = widgetState();
  const status = widgetStatus();
  region.append(annotation, surface, reading, rendered);
  // A remote file reads once its connection is ready and checks for changes when the block is activated.
  const gate = remote && remoteFileGate(fileApi, () => { if (visible && config.path) refresh(true); }, () => {
    doc.message = 'The connection closed. Copy unsaved edits before reconnecting.';
    showStatus();
  });
  const strip = createFileTabs({
    separators: away ? '/' : /[\\/]/,
    onSelect: (id, focus) => { selectFile(docs.find(entry => entry.id === id)); if (focus) focusDocument(); },
    onClose: id => closeFile(docs.find(entry => entry.id === id)),
  });
  content.append(strip.element, panel.element, region, empty.element, ...(gate ? [gate.element] : []), status.element);
  pane.append(content);
  pane.classList.add('viewer-block');

  const watcher = away ? { set() {} } : followFileDirectories(fileApi, () => refresh(), true);
  const observer = new ResizeObserver(() => { host?.layout(); drawAnnotation(); });
  // The editor host, once Monaco has loaded; it keeps one model per open text file.
  let host = null;
  let settingDocument = false;
  let loadingEditor = false;
  let editorError = '';
  let visible = false;
  let generation = 0;
  let annotate = false;
  let blame = null;
  let blameTicket = 0;
  let blameLoading = false;
  let openTicket = 0;
  // The files open in this block, in strip order, and the selected one. There is always at least one entry;
  // one without a path is the empty block. `file` is what was read from disk, `documentFile` the read whose
  // text the editor's model holds, `pendingLine` a { line, column } to show once the text is on screen.
  // Work that waits (reads, saves) keeps its own entry, because another file may be selected meanwhile.
  let docs = (config.files || [config]).map(openFileEntry);
  let doc = docs.find(entry => sameFilePath(entry.path, config.path)) || docs[0];
  if (hasContent(initialData)) doc.file = initialData;
  doc.pendingLine = linePosition(initialData);

  function openFileEntry({ path, name }) {
    return { id: crypto.randomUUID(), path, name, file: null, documentFile: null, viewing: 'read', follow: false, stale: false,
      saving: false, dirty: false, closed: false, readingDisk: false, queued: false, queuedDiscard: false, message: '', pendingLine: undefined };
  }
  function hasContent(value) { return Boolean(value) && ['text', 'image', 'hex'].some(key => typeof value[key] === 'string'); }
  function linePosition(value) {
    if (!Number.isSafeInteger(value?.line) || value.line < 1) return undefined;
    return { line: value.line, column: Number.isSafeInteger(value.column) && value.column > 0 ? value.column : 1 };
  }

  function dirty() { return doc.dirty; }
  function setDirty(target, value) {
    if (target.dirty === value) return;
    target.dirty = value;
    syncDirty();
    strip.update(docs, doc);
  }
  // The pane is marked while any of its files has unsaved edits; closing the block, tab or window asks then.
  function syncDirty() {
    if (docs.some(entry => entry.dirty)) dirtyFilePanes.add(pane);
    else dirtyFilePanes.delete(pane);
  }
  function isText() { return typeof doc.file?.text === 'string'; }

  // The text being edited, with \n line ends: the editor's when it holds this file, else the file's.
  function currentText() {
    if (host && doc.documentFile === doc.file) return host.value();
    return doc.file?.text?.replace(/\r\n/g, '\n') ?? '';
  }

  // Selects a line and scrolls it into view. A preview that starts part-way through a large file
  // (its `offset`) has no line numbers to go to.
  function goToLine({ line, column = 1 }) {
    if (!isText() || doc.file.offset) {
      doc.message = doc.file?.offset ? 'Line ' + fileNumber.format(line) + ' is outside this preview.' : doc.message;
      showStatus();
      return;
    }
    if (doc.viewing !== 'read') setMode('read');
    if (!host?.mounted) { doc.pendingLine = { line, column }; return; }
    if (!host.reveal(line)) {
      const count = host.lineCount();
      doc.message = 'The file has ' + fileNumber.format(count) + (count === 1 ? ' line.' : ' lines.');
      showStatus();
      return;
    }
    doc.message = 'Line ' + fileNumber.format(line) + (column > 1 ? ', column ' + fileNumber.format(column) : '');
    showStatus();
  }

  function documentInfo() {
    return [fileNumber.format(doc.file.size) + ' B', doc.file.encoding,
      doc.file.truncated ? (doc.file.offset ? 'Last 256 KiB' : doc.file.hex ? 'First 8 KiB' : 'First 256 KiB') : '',
      isText() && fileReadOnlyReason(doc.file, doc.follow) ? 'Read only' : '',
      dirty() ? 'Unsaved changes' : '', doc.stale ? 'Changed on disk' : '', doc.message].filter(Boolean).join(' · ');
  }

  function showStatus() {
    saveButton.disabled = !dirty() || doc.saving || doc.stale;
    if (doc.file) {
      if (isText() && !host && editorError) {
        empty.show({ symbol: 'warning', tone: 'error', title: 'The editor could not open', detail: editorError,
          actions: [button('Try Again', () => { editorError = ''; render(); }), button('Copy Text', copyText)] });
      } else if (isText() && !host) empty.show({ symbol: 'file', tone: 'loading', title: 'Opening ' + doc.file.name + '…' });
      else empty.hide();
      const routine = !doc.message || doc.message === 'Saving…' || doc.message === 'Saved' || /^Line /.test(doc.message);
      status.set(documentInfo(), doc.stale || !routine ? 'notice' : 'info');
      return;
    }
    status.set('');
    if (gate && !gate.ready) { empty.hide(); return; }
    const open = Object.assign(button('Open File…', pick), { className: 'primary' });
    if (away) open.hidden = true;
    if (doc.message && container) {
      empty.show({ symbol: 'warning', tone: 'error', title: containerProblems[doc.code] || 'Could not open ' + (doc.name || 'the file'), detail: doc.message,
        actions: [Object.assign(button('Retry', () => refresh(true)), { className: 'primary' })] });
    } else if (doc.message) empty.show({ symbol: 'warning', tone: 'error', title: 'Could not open ' + (doc.name || 'the file'), detail: doc.message, actions: [open] });
    else if (config.path) empty.show({ symbol: 'file', tone: 'loading', title: 'Opening ' + config.name + '…' });
    else empty.show({ symbol: 'file', title: 'No file open', detail: 'Read, edit, search or follow a text, image or binary file.', actions: [open] });
  }

  // Annotate is shown beside the editor for a whole text file without unsaved edits.
  function annotatable() {
    return isText() && !doc.file.offset && !doc.file.truncated && !doc.follow && doc.viewing === 'read' && !config.wrap && !dirty() && Boolean(config.path);
  }

  const annotateDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

  // One row per visible editor line, placed at the line's height: date and author on the first line of
  // each run of the same commit, tinted by age within this file (newest strongest). Folded lines are skipped.
  function drawAnnotation() {
    if (!visible || annotation.hidden || !blame || !host?.mounted) { annotation.replaceChildren(); return; }
    annotation.classList.toggle('narrow', region.clientWidth < 520);
    const height = host.lineHeight() + 'px';
    const rows = fileElement('div');
    const times = blame.commits.filter(commit => !commit.uncommitted && commit.time).map(commit => commit.time);
    const newest = Math.max(...times, 0);
    const oldest = Math.min(...times, newest);
    let previous;
    for (const { line, top } of host.visibleLines()) {
      const index = blame.lines[line - 1] ?? -1;
      const commit = blame.commits[index];
      const row = fileElement('div', 'file-annotate-row');
      row.style.top = top + 'px';
      row.style.height = row.style.lineHeight = height;
      if (commit) {
        const age = commit.uncommitted ? 'new' : String(newest === oldest ? 0 : Math.round(4 * (newest - commit.time) / (newest - oldest)));
        row.dataset.age = age;
        if (previous === undefined || blame.lines[line - 2] !== index) {
          row.append(uiElement('span', 'file-annotate-date', commit.uncommitted ? '' : annotateDate.format(commit.time)), uiElement('span', 'file-annotate-author', commit.author));
        }
        row.title = commit.uncommitted ? 'Not committed yet' : [commit.hash.slice(0, 8) + ' · ' + commit.author, annotateDate.format(commit.time), commit.summary].join('\n');
        if (!commit.uncommitted) row.onclick = () => dispatchWidgetCommand('preview', tab, 'git.file', { path: config.path, action: 'history', hash: commit.hash });
      }
      previous = line;
      rows.append(row);
    }
    annotation.replaceChildren(rows);
  }

  function syncAnnotation() {
    const on = annotate && annotatable();
    annotateButton.hidden = away || !isText() || Boolean(doc.file.offset) || doc.file.truncated;
    annotateButton.setAttribute('aria-pressed', String(annotate));
    const hidden = !on || !blame;
    if (annotation.hidden !== hidden) {
      annotation.hidden = hidden;
      host?.layout();
    }
    if (on && !blame && !blameLoading) loadBlame();
    drawAnnotation();
  }

  async function loadBlame() {
    const ticket = ++blameTicket;
    const target = doc.path;
    blameLoading = true;
    doc.message = 'Reading annotations…';
    showStatus();
    try {
      const next = await fileApi.gitBlame(fileParent(target), { path: fileName(target) });
      if (ticket !== blameTicket || !visible || target !== config.path) return;
      blame = next;
      doc.message = '';
      syncAnnotation();
      showStatus();
    } catch (error) {
      if (ticket !== blameTicket || !visible) return;
      annotate = false;
      doc.message = 'Annotate: ' + errorText(error).replace(/^NOTREPO: /, '');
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
    if (!annotation.hidden) {
      annotation.hidden = true;
      host?.layout();
    }
    annotation.replaceChildren();
  }

  function toggleAnnotate() {
    annotate = !annotate;
    if (annotate && !annotatable()) {
      if (dirty()) { annotate = false; doc.message = 'Save or reload before annotating.'; showStatus(); syncAnnotation(); return; }
      doc.follow = false;
      if (config.wrap) { config.wrap = false; layoutChanged(); }
      doc.viewing = 'read';
      render();
      return;
    }
    if (!annotate) { dropBlame(); if (doc.message === 'Reading annotations…') doc.message = ''; showStatus(); }
    syncAnnotation();
  }

  // After each edit in the editor. Undoing back to the saved text counts as clean.
  function edited() {
    if (settingDocument) return;
    setDirty(doc, host.isDirty());
    if (doc.dirty && blame) dropBlame();
    if (doc.message && !doc.stale) doc.message = '';
    syncAnnotation();
    showStatus();
  }

  function setMode(mode) {
    doc.viewing = mode;
    render();
    if (mode === 'read') host?.focus();
    else rendered.focus();
  }

  function openEditor() {
    if (loadingEditor || editorError) return;
    loadingEditor = true;
    loadMonaco().then(() => {
      if (signal.aborted || host) return;
      host = createFileEditorHost({ pane, onChange: edited, onView: drawAnnotation });
      // The loading state may hold the focus and is about to hide.
      const held = empty.element.contains(document.activeElement);
      render();
      if (held) focusDocument();
    }, error => {
      if (signal.aborted) return;
      editorError = errorText(error);
      showStatus();
    }).finally(() => { loadingEditor = false; });
  }

  // Puts the file's text in the editor, shows it and applies the viewer's options.
  function syncEditor() {
    host.use(doc.id);
    if (doc.documentFile !== doc.file) {
      settingDocument = true;
      try {
        host.setDocument(doc.file.text.replace(/\r\n/g, '\n'), doc.file.name, doc.documentFile?.path === doc.file.path);
      } finally { settingDocument = false; }
      doc.documentFile = doc.file;
    }
    const reason = fileReadOnlyReason(doc.file, doc.follow);
    host.configure({ readOnly: Boolean(reason), readOnlyMessage: reason, wrap: config.wrap, lineNumbers: !doc.file.offset });
    host.mount(surface);
    host.layout();
    if (doc.follow) host.revealEnd();
  }

  function render() {
    strip.update(docs, doc);
    if (!visible) return;
    const text = isText();
    const markdown = text && /\.(md|markdown)$/i.test(doc.file.name);
    if (!markdown) doc.viewing = 'read';
    readButton.hidden = markdownButton.hidden = !markdown;
    readButton.setAttribute('aria-pressed', String(doc.viewing === 'read'));
    markdownButton.setAttribute('aria-pressed', String(doc.viewing === 'markdown'));
    formatButton.hidden = !doc.file?.editable || doc.follow || !/\.(json|xml)$/i.test(doc.file.name);
    followSwitch.hidden = copyButton.hidden = wrapSwitch.hidden = !text;
    followSwitch.input.checked = doc.follow;
    wrapSwitch.input.checked = config.wrap;
    saveButton.hidden = !doc.file?.editable || doc.follow;
    findButton.hidden = !text;
    reloadButton.hidden = openWithButton.hidden = revealButton.hidden = !config.path;
    // Local-only tools: the native picker, Git, Windows shell actions and change following.
    // Git history works over SSH through the Git block; annotate does not yet.
    if (away) openButton.hidden = quickButton.hidden = annotateButton.hidden = openWithButton.hidden = revealButton.hidden = followSwitch.hidden = true;
    historyButton.hidden = Boolean(container);
    panel.button.hidden = !doc.file;
    if (!doc.file) panel.close();
    region.hidden = !doc.file;
    surface.hidden = !text || !host || doc.viewing !== 'read';
    reading.hidden = doc.file?.hex === undefined;
    rendered.hidden = !doc.file?.image && (!markdown || doc.viewing !== 'markdown');
    rendered.replaceChildren();
    reading.replaceChildren();
    if (!doc.file) { syncAnnotation(); showStatus(); return; }
    if (doc.file.image) {
      const image = fileElement('img');
      image.src = doc.file.image;
      image.alt = doc.file.name;
      const target = doc;
      image.onerror = () => { target.message = 'This image could not be decoded.'; if (target === doc) showStatus(); };
      rendered.append(image);
    } else if (doc.file.hex !== undefined) {
      const bytes = doc.file.hex.match(/../g) || [];
      const lines = [];
      for (let offset = 0; offset < bytes.length; offset += 16) {
        const row = bytes.slice(offset, offset + 16);
        const ascii = row.map(byte => { const value = parseInt(byte, 16); return value >= 32 && value <= 126 ? String.fromCharCode(value) : '.'; }).join('');
        lines.push(offset.toString(16).padStart(8, '0') + '  ' + row.join(' ').padEnd(47) + '  ' + ascii);
      }
      reading.textContent = lines.join('\n');
    } else if (text) {
      if (host) syncEditor();
      else openEditor();
      if (doc.viewing === 'markdown') renderFileMarkdown(rendered, currentText());
    }
    syncAnnotation();
    showStatus();
    if (doc.pendingLine && text && host?.mounted) {
      const target = doc;
      const position = doc.pendingLine;
      doc.pendingLine = undefined;
      requestAnimationFrame(() => { if (visible && target === doc) goToLine(position); });
    }
  }

  // Puts what was read from disk in an open file's entry, and on screen when it is the selected one.
  function apply(next, target = doc) {
    target.file = next;
    target.stale = false;
    target.path = next.path;
    target.name = next.name;
    target.message = '';
    setDirty(target, false);
    if (target === doc) {
      dropBlame();
      // The loading state may hold the focus and is about to hide.
      const held = empty.element.contains(document.activeElement);
      render();
      if (held && !(isText() && !host)) focusDocument();
    }
    syncFiles();
  }

  // The block's saved config and title follow the open files: `path` and `name` are the selected file, and
  // `files` lists them all when there are several. Contents are never saved.
  function syncFiles() {
    config.path = doc.path;
    config.name = doc.path ? doc.name : 'File Viewer';
    if (docs.length > 1) config.files = docs.map(({ name, path }) => ({ name, path }));
    else delete config.files;
    const title = pane.querySelector('.pane-title');
    title.querySelector('span').textContent = config.name;
    title.title = (container && doc.path ? container.name + ':' : '') + (doc.path || '');
    strip.update(docs, doc);
  }

  // Shows the selected file. Only it is watched, so its copy on disk is checked now.
  function showSelected() {
    syncFiles();
    render();
    watcher.set(visible && doc.path ? [doc.path] : []);
    if (doc.path && (!gate || fileApi.connected)) refresh(!doc.file);
    layoutChanged();
  }

  function selectFile(target) {
    if (!target || target.closed || target === doc) return;
    if (doc.message === 'Reading annotations…') doc.message = '';
    dropBlame();
    doc = target;
    showSelected();
  }

  function stepFile(step) {
    if (docs.length < 2) return;
    selectFile(docs[(docs.indexOf(doc) + step + docs.length) % docs.length]);
    focusDocument();
  }

  // Closes one file; unsaved edits are shown and asked about first. The last one leaves an empty block.
  async function closeFile(target = doc) {
    if (!target?.path || target.closed) return;
    if (target.dirty || target.saving) selectFile(target);
    if (target.saving || target.dirty && !await confirmFileClose()) return;
    if (target.closed || target.saving || signal.aborted) return;
    const held = strip.element.contains(document.activeElement);
    const inside = content.contains(document.activeElement);
    target.closed = true;
    const index = docs.indexOf(target);
    const next = target === doc ? fileAfterClose(docs, index) : doc;
    docs = docs.filter(entry => entry !== target);
    if (!docs.length) docs = [openFileEntry({})];
    if (target === doc) {
      dropBlame();
      doc = next || docs[0];
      showSelected();
    } else {
      syncFiles();
      layoutChanged();
    }
    host?.drop(target.id);
    syncDirty();
    if (held && docs.length > 1) strip.focus();
    else if (inside) focusDocument();
  }

  async function refresh(force = false, discard = false, target = doc) {
    if (!visible || !target.path || target.closed) return;
    if (target.readingDisk || target.saving) { target.queued = true; target.queuedDiscard ||= discard; return; }
    target.readingDisk = true;
    const ticket = generation;
    const following = target.follow;
    const current = () => visible && ticket === generation && !target.closed;
    try {
      const next = await fileApi.fsRead(target.path, following);
      if (!current()) return;
      const changed = target.file?.revision !== next.revision;
      if ((target.dirty && !discard) || target.saving) {
        if (changed) target.stale = true;
      } else if (force || changed || target.stale) {
        apply(next, target);
      }
      if (target === doc) showStatus();
    } catch (error) {
      if (current()) {
        target.stale = Boolean(target.file);
        target.message = errorText(error);
        target.code = error.code;
        if (target === doc) showStatus();
      }
    } finally {
      target.readingDisk = false;
      drainRead(target);
    }
  }

  function drainRead(target) {
    if (!target.queued || !visible || target.readingDisk || target.saving) return;
    const discard = target.queuedDiscard;
    target.queued = target.queuedDiscard = false;
    refresh(discard, discard, target);
  }

  async function pick() {
    try {
      const next = await fileApi.preview(fileParent(doc.path || '') || currentDirectory(tab));
      if (!signal.aborted && next) await openFile(next);
    } catch (error) { doc.message = errorText(error); showStatus(); }
  }

  const openEntry = path => docs.find(entry => entry.path && sameFilePath(entry.path, path));

  // Opens a file in this block: selects it when it is open already, else adds it after the selected one. A file
  // that arrives without its contents is read first, so one that cannot be read leaves the block as it was.
  async function openFile(next, position) {
    const ticket = ++openTicket;
    try {
      const waiting = gate && !fileApi.connected;
      if (!openEntry(next.path) && !hasContent(next) && !waiting) {
        checkFileLimit();
        next = await fileApi.fsRead(next.path);
        if (signal.aborted) return;
      }
      // When a later open has taken the selection meanwhile, this file is only added.
      const late = ticket !== openTicket && Boolean(doc.path);
      let target = openEntry(next.path);
      if (!target) {
        checkFileLimit();
        target = openFileEntry(next);
        if (hasContent(next)) target.file = next;
        docs = doc.path ? docs.toSpliced(docs.indexOf(doc) + 1, 0, target) : [target];
        if (late) { syncFiles(); layoutChanged(); }
      }
      if (late) return;
      if (position) target.pendingLine = position;
      if (target !== doc) selectFile(target);
      else if (position) render();
      // On a server the file is read once the block's connection opens.
      if (waiting && !fileApi.pending) gate.connect();
      if (visible && pane === tab.current) focusDocument();
    } catch (error) {
      if (signal.aborted) return;
      doc.message = errorText(error);
      showStatus();
    }
  }

  function checkFileLimit() {
    if (docs.length >= openFileLimit) throw new Error('This block has ' + openFileLimit + ' files open. Close one to open another.');
  }

  function openQuick() {
    if (!away) { quick.open(); return; }
    doc.message = 'Quick Open works with files on this computer.';
    showStatus();
  }

  async function save() {
    if (!dirty() || !doc.file?.editable || doc.saving || doc.stale || doc.follow || !host || doc.documentFile !== doc.file) return;
    if (host.length() > 1024 * 1024) { doc.message = 'The text exceeds 1 MiB and cannot be saved.'; showStatus(); return; }
    const snapshot = host.value();
    const version = host.version();
    const target = doc;
    const current = target.file;
    target.saving = true;
    target.message = 'Saving…';
    showStatus();
    try {
      const text = current.eol === 'crlf' ? snapshot.replaceAll('\n', '\r\n') : snapshot;
      const { note, ...result } = await fileApi.fsWrite(current.path, text, current.revision, current.encoding);
      if (signal.aborted) return;
      target.file = { ...current, ...result, text };
      // The editor already holds this text, plus anything typed while saving.
      if (target.documentFile === current) target.documentFile = target.file;
      host.markSaved(version, target.id);
      setDirty(target, host.isDirty(target.id));
      target.message = note || 'Saved';
      if (target === doc) {
        dropBlame();
        syncAnnotation();
      }
    } catch (error) { target.message = errorText(error); }
    finally {
      target.saving = false;
      if (target === doc) showStatus();
      drainRead(target);
    }
  }

  function copyText() { fileApi.writeClipboard(currentText()).catch(report); }

  function openFind() {
    if (!isText()) return;
    if (doc.viewing !== 'read') setMode('read');
    host?.find();
  }

  const openButton = toolButton('open', 'Open file…', pick);
  const quickButton = keyed(toolButton('quickOpen', 'Quick Open…', openQuick), 'viewer.quick-open');
  const quick = createQuickOpen({
    pane, onOpen: path => openFile({ path }), onClose: focusDocument,
    // An empty block searches from the tab's terminal folder.
    locations: () => [config.path || localTerminalDirectory(tab)].filter(Boolean),
  });
  const readButton = toolButton('source', 'Source', () => setMode('read'), true);
  const markdownButton = toolButton('markdownLine', 'Rendered Markdown', () => setMode('markdown'), false);
  const saveButton = keyed(toolButton('save', 'Save', save), 'viewer.save');
  const annotateButton = toolButton('annotate', 'Annotate with Git blame', toggleAnnotate, false);
  const revealButton = button('Show in ' + fileManagerName, () => { if (config.path) fileApi.fsReveal(config.path).catch(report); });
  const openWithButton = button('Open With…', () => { if (config.path) fileApi.fsOpenWith(config.path).catch(report); });
  const historyButton = button('Show Git History', () => { if (config.path) dispatchWidgetCommand('preview', tab, 'git.file', { path: config.path, action: 'history', ...(remote ? { remote } : {}) }); });
  const formatButton = button('Format', () => {
    try {
      if (!host || !doc.file?.editable || doc.follow) return;
      const next = /\.json$/i.test(doc.file.name) ? formatFileJson(currentText()) : formatFileXml(currentText());
      if (next.length > 1024 * 1024) throw new Error('Formatted text exceeds 1 MiB.');
      setMode('read');
      host.replaceText(next);
    } catch (error) { doc.message = errorText(error); showStatus(); }
  }, 'Format JSON or XML');
  const copyButton = button('Copy Text', copyText);
  const wrapSwitch = uiSwitch('Wrap lines', config.wrap, value => { config.wrap = value; render(); layoutChanged(); }, 'Long lines continue on the next row.');
  const followSwitch = uiSwitch('Follow end of file', false, value => {
    if (value && dirty()) {
      followSwitch.input.checked = false;
      doc.message = 'Save or reload before following.';
      showStatus();
      return;
    }
    doc.follow = value;
    if (doc.follow) doc.viewing = 'read';
    render();
    refresh(true);
  }, 'Keeps the newest lines in view as the file grows.');
  const reloadButton = button('Reload', async () => {
    const target = doc;
    try {
      if (target.saving || target.dirty && !await fileApi.fsConfirmDiscard()) return;
      if (!visible || signal.aborted) return;
      refresh(true, true, target);
    } catch (error) { doc.message = errorText(error); showStatus(); }
  }, 'Reload from disk');
  const findButton = toolButton('search', 'Find and Replace (Ctrl+F)', openFind);
  paneTools(pane).append(openButton, quickButton, readButton, markdownButton, saveButton, annotateButton, findButton, panel.button);
  panel.element.append(wrapSwitch, followSwitch, uiActions(reloadButton, formatButton, copyButton, historyButton),
    uiActions(openWithButton, revealButton));
  pane.addEventListener('file-annotate', () => { if (doc.file && !annotateButton.hidden) toggleAnnotate(); });
  pane.addEventListener('file-quick-open', openQuick);
  pane.addEventListener('file-close', () => closeFile());
  pane.addEventListener('file-step', event => stepFile(event.detail));
  function focusDocument() {
    if (doc.file && isText() && host?.mounted && doc.viewing === 'read') host.focus();
    else (doc.file && !(isText() && !host) ? (reading.hidden ? rendered : reading) : empty).focus();
  }
  // The block's keys are taken before the editor sees them, so a changed shortcut wins over the editor's own.
  content.addEventListener('keydown', event => {
    const action = {
      'viewer.save': save, 'viewer.quick-open': openQuick, 'viewer.close-file': () => closeFile(),
      'viewer.next-file': () => stepFile(1), 'viewer.previous-file': () => stepFile(-1),
    }[blockShortcut(event, 'viewer')];
    if (!action) return;
    action();
    event.preventDefault();
    event.stopPropagation();
  }, true);
  // Ctrl+F outside the editor (the rendered Markdown); inside it the editor handles it.
  content.onkeydown = event => {
    if (!primaryKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || !isText()) return;
    openFind();
    event.preventDefault();
    event.stopPropagation();
  };

  function suspend() {
    visible = false;
    panel.close();
    quick.close();
    generation++;
    dropBlame();
    watcher.set([]);
    observer.disconnect();
    for (const entry of docs) entry.queued = entry.queuedDiscard = false;
    // The editor widget goes; its models keep the text, undo history and unsaved edits.
    host?.unmount();
    reading.replaceChildren();
    rendered.replaceChildren();
  }
  return {
    resume() {
      visible = true;
      observer.observe(region);
      observer.observe(surface);
      render();
      if (gate && !fileApi.connected) {
        gate.open();
        if (initialData?.connect) { initialData.connect = false; gate.connect(); }
        return;
      }
      watcher.set(config.path ? [config.path] : []);
      if (config.path) refresh(!doc.file);
    },
    activate() {
      fileViewerUse.set(pane, ++fileViewerUses);
      if (away && visible && fileApi.connected && doc.file) refresh();
    },
    suspend,
    dispose() {
      suspend();
      host?.dispose();
      host = null;
      dirtyFilePanes.delete(pane);
    },
    focus: focusDocument,
    // Opens a file as a tab of this block, at a line when `position` has one.
    openFile(next, position) { openFile(next, linePosition(position)); },
    hasSettings: () => Boolean(doc.file),
    settings: () => panel.show(),
  };
}
