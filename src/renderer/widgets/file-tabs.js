'use strict';
// The files open in one File Viewer block: the strip of file tabs under its header, and the rules for the
// saved list. The viewer owns the files themselves; the strip only shows them and reports what was asked.

const openFileLimit = 20;

// The saved list of open files: valid, unique paths, always with the selected one, or undefined when only one
// file is open. `check` returns a path that may be opened, or undefined.
function savedOpenFiles(files, selected, check, same = (a, b) => a === b) {
  if (!Array.isArray(files) || !selected?.path) return undefined;
  const result = [];
  // An unreasonably long list is not walked to its end.
  for (const entry of files.slice(0, 200)) {
    const path = check(entry?.path);
    if (!path || typeof entry.name !== 'string' || !entry.name || result.some(file => same(file.path, path))) continue;
    result.push(same(path, selected.path) ? { name: selected.name, path: selected.path } : { name: entry.name.slice(0, 255), path });
  }
  const index = result.findIndex(file => file.path === selected.path);
  if (index < 0) result.unshift({ name: selected.name, path: selected.path });
  else if (index >= openFileLimit) result.splice(openFileLimit - 1, 0, ...result.splice(index, 1));
  return result.length > 1 ? result.slice(0, openFileLimit) : undefined;
}

// The file selected after closing the one at `index`: the next one, or the previous one at the end.
function fileAfterClose(files, index) {
  return files[index + 1] || files[index - 1];
}

// The folder shown beside each name: none for a name used once, else as much of the parent path as tells the
// files with that name apart.
function fileTabFolders(files, separators = '/') {
  const parents = files.map(file => String(file.path || '').split(separators).filter(Boolean).slice(0, -1));
  return files.map((file, index) => {
    const others = files.flatMap((other, at) => (at !== index && other.name === file.name ? [parents[at]] : []));
    if (!others.length) return '';
    const own = parents[index];
    const tail = (parts, depth) => parts.slice(-depth).join('/');
    let depth = 1;
    while (depth < own.length && others.some(parts => tail(parts, depth) === tail(own, depth))) depth++;
    return tail(own, depth);
  });
}

// `onSelect(id, focus)`: `focus` asks for the text; the arrow keys keep the focus in the strip.
function createFileTabs({ separators, onSelect, onClose }) {
  const element = uiElement('div', 'file-tabs');
  element.setAttribute('role', 'tablist');
  element.setAttribute('aria-label', 'Open files');
  element.hidden = true;
  const nodes = new Map();
  let order = [];
  let selected;

  function create(id) {
    const node = uiElement('div', 'file-tab');
    node.setAttribute('role', 'presentation');
    const label = uiElement('button');
    label.type = 'button';
    label.setAttribute('role', 'tab');
    label.onclick = () => onSelect(id, true);
    const name = uiElement('span', 'file-tab-name');
    const folder = uiElement('span', 'file-tab-folder');
    label.append(name, folder);
    const close = iconButton('close', 'Close file', () => onClose(id));
    close.tabIndex = -1;
    node.append(label, close);
    bindMiddleClose(node, () => onClose(id));
    return { node, label, name, folder, close, symbol: undefined };
  }

  function update(files, current) {
    const before = selected;
    order = files.map(file => file.id);
    selected = current.id;
    element.hidden = files.length < 2;
    for (const [id, entry] of nodes) {
      if (element.hidden || !order.includes(id)) { entry.node.remove(); nodes.delete(id); }
    }
    if (element.hidden) return;
    const folders = fileTabFolders(files, separators);
    files.forEach((file, index) => {
      let entry = nodes.get(file.id);
      if (!entry) nodes.set(file.id, entry = create(file.id));
      const active = file === current;
      if (entry.symbol !== file.name) {
        entry.label.querySelector('.icon')?.remove();
        entry.label.prepend(fileIcon({ name: file.name }));
        entry.symbol = file.name;
      }
      entry.name.textContent = file.name;
      entry.folder.textContent = folders[index];
      entry.folder.hidden = !folders[index];
      entry.label.title = file.path;
      entry.label.setAttribute('aria-label', [file.name, folders[index], file.dirty ? 'unsaved changes' : ''].filter(Boolean).join(', '));
      entry.label.setAttribute('aria-selected', String(active));
      entry.label.tabIndex = active ? 0 : -1;
      entry.close.setAttribute('aria-label', 'Close ' + file.name);
      entry.node.toggleAttribute('data-dirty', file.dirty);
      if (element.children[index] !== entry.node) element.insertBefore(entry.node, element.children[index] || null);
    });
    if (before !== selected) nodes.get(selected)?.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const focus = () => nodes.get(selected)?.label.focus();

  element.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const index = order.indexOf(selected);
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: order.length - 1 }[event.key];
    if (target !== undefined) {
      onSelect(order[(target + order.length) % order.length], false);
      focus();
    } else if (event.key === 'Delete') onClose(selected);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  // The strip has no scroll bar, so a plain wheel moves it sideways.
  element.addEventListener('wheel', event => {
    if (!event.deltaX && event.deltaY) element.scrollLeft += event.deltaY;
  }, { passive: true });

  return { element, update, focus };
}

if (typeof module !== 'undefined') module.exports = { openFileLimit, savedOpenFiles, fileAfterClose, fileTabFolders };
