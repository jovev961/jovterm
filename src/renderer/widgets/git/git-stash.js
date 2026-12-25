'use strict';

// The Git block's Stashes view: the repository's stash list beside a preview of the chosen entry (its
// tracked changes against the commit it was made on, and its unversioned files), with Apply, Pop,
// Apply as New Branch, Drop and Clear. The list is read only while the view shows.

const gitStashRow = 24;

function gitStashView(host) {
  const { pane, config, api } = host;
  const element = uiElement('div', 'git-stash');
  element.hidden = true;

  // Toolbar: Stash Changes, then the actions on the chosen entry.
  const tools = uiElement('div', 'git-stash-tools');
  const stashButton = button('Stash Changes…', () => host.stashChanges(), 'Set local changes aside');
  const applyButton = button('Apply', () => unstash(current(), false), 'Apply the stash and keep it in the list (Enter)');
  applyButton.className = 'primary';
  const popButton = button('Pop', () => unstash(current(), true), 'Apply the stash and drop it');
  const dropButton = Object.assign(button('Drop…', () => drop(current()), 'Drop the stash (Delete)'), { className: 'danger' });
  const restoreIndex = uiSwitch('Restore index', config.stashIndex, value => { config.stashIndex = value; host.layoutChanged(); });
  restoreIndex.classList.add('git-stash-index');
  restoreIndex.title = 'Apply and Pop stage again what was staged when the changes were stashed.';
  const more = iconButton('options', 'More stash actions', () => {
    const box = more.getBoundingClientRect();
    actions(box.left, box.bottom + 2, current());
  });
  tools.append(stashButton, uiElement('span', 'git-stash-gap'), restoreIndex, applyButton, popButton, dropButton, more);

  // Forms (Apply as New Branch) open in a panel under the toolbar.
  const formPanel = uiElement('div', 'widget-panel git-log-form');
  formPanel.hidden = true;
  formPanel.setAttribute('role', 'group');
  formPanel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeForm(true);
  });

  const body = uiElement('div', 'git-log-main');
  const listColumn = uiElement('div', 'git-log-list');
  const viewport = uiElement('div', 'file-scroll git-log-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'listbox');
  viewport.setAttribute('aria-label', 'Stashes');
  const canvas = uiElement('div', 'file-canvas');
  viewport.append(canvas);
  const hover = glideHover(viewport, canvas, gitStashRow, () => stashes.length);
  const listState = widgetState();
  listColumn.append(viewport, listState.element);

  const divider = uiElement('div', 'git-split');
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', 'Resize stashes and preview');
  divider.setAttribute('aria-valuemin', '25');
  divider.setAttribute('aria-valuemax', '80');

  const details = uiElement('div', 'git-log-details');
  const info = uiElement('div', 'git-log-info');
  info.tabIndex = 0;
  info.setAttribute('aria-label', 'Stash details');
  const filesHead = uiElement('div', 'git-log-files-head');
  const detailState = widgetState();
  const changed = gitCommitFiles({
    pane, id: 'stash', api, root: () => host.root(), config: config.stashDiff, layoutChanged: () => host.layoutChanged(),
    live: () => !disposed && visible,
    onBack: () => viewport.focus(),
    describe: (file, versions) => {
      const base = detail?.parents[0]?.slice(0, 7);
      if (file.against === 'untracked') return { openable: false, baseLabel: 'Unversioned', workLabel: 'Stashed · ' + file.path };
      return {
        openable: false,
        baseLabel: versions.exists.base ? base + ' · ' + (file.orig || file.path) : 'New file · ' + file.path,
        workLabel: versions.exists.work ? 'Stashed · ' + file.path : 'Deleted',
      };
    },
  });
  changed.list.setAttribute('aria-label', 'Stashed files');
  details.append(info, filesHead, changed.list, detailState.element, changed.diffView.element);
  body.append(listColumn, divider, details);
  element.append(tools, formPanel, body);

  const observer = new ResizeObserver(() => arrange());
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let stashes = [];
  let listed = '';
  let selected = -1;
  let selectedHash;
  let detail;
  let detailTicket = 0;
  let detailTimer;
  let ticket = 0;
  let visible = false;
  let disposed = false;
  let loaded = false;
  let stacked = false;

  const current = () => stashes[selected];
  const label = entry => 'stash@{' + entry.index + '}';
  const quote = entry => label(entry) + ' “' + (entry.message.length > 48 ? entry.message.slice(0, 47) + '…' : entry.message) + '”';

  // Reads the list again. The selection follows its stash, not its position.
  async function load() {
    if (!visible || element.hidden || !host.root()) return;
    const mine = ++ticket;
    if (!loaded) listState.show({ symbol: 'refresh', tone: 'loading', title: 'Reading stashes…' });
    try {
      const next = await api.gitStashList(host.root());
      if (mine !== ticket || disposed || !visible) return;
      loaded = true;
      const signature = next.map(entry => entry.index + ':' + entry.hash).join(',');
      const changedList = signature !== listed;
      listed = signature;
      stashes = next;
      if (changedList) {
        const keep = stashes.findIndex(entry => entry.hash === selectedHash);
        selected = keep >= 0 ? keep : stashes.length ? 0 : -1;
      }
      if (!stashes.length) {
        listState.show({ symbol: 'stack', title: 'No stashes', detail: 'Stash Changes sets local changes aside, so you can switch tasks and bring them back later.', actions: [button('Stash Changes…', () => host.stashChanges())] });
      } else listState.hide();
      draw();
      announce();
      if (changedList || !detail) queueDetails(true);
    } catch (error) {
      if (mine !== ticket || disposed) return;
      stashes = [];
      listed = '';
      canvas.replaceChildren();
      listState.show({ symbol: 'warning', tone: 'error', title: 'Could not read stashes', detail: errorText(error), actions: [button('Try Again', () => load())] });
      showDetailState({ symbol: 'stack', title: 'No stash selected' });
      syncTools();
    }
  }

  function announce() {
    const count = stashes.length;
    viewport.setAttribute('aria-label', count ? 'Stashes (' + count + ')' : 'No stashes');
    host.status(count ? count + (count === 1 ? ' stash' : ' stashes') : 'No stashes', 'quiet');
  }

  function syncTools() {
    const busy = host.busy();
    const entry = current();
    applyButton.disabled = popButton.disabled = dropButton.disabled = busy || !entry;
    // One main button: Apply steps back while a form above the list shows its own.
    applyButton.classList.toggle('primary', !host.formOpen());
    more.disabled = !entry;
    stashButton.disabled = busy || !host.snapshot();
  }

  function arrange() {
    const next = element.clientWidth > 0 && element.clientWidth < 640;
    if (next !== stacked) {
      stacked = next;
      body.classList.toggle('stacked', stacked);
      divider.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    }
    listColumn.style.flexBasis = config.stashSplit + '%';
    divider.setAttribute('aria-valuenow', String(config.stashSplit));
  }

  function resize(value) {
    config.stashSplit = Math.max(25, Math.min(80, Math.round(value)));
    arrange();
    host.layoutChanged();
  }

  function formatDate(time) {
    const date = new Date(time);
    if (date.toDateString() === new Date().toDateString()) return 'Today ' + timeFormat.format(date);
    return dateFormat.format(date);
  }

  // At most 500 entries, so every row is drawn.
  function draw() {
    canvas.style.height = stashes.length * gitStashRow + 'px';
    hover.refresh();
    const fragment = document.createDocumentFragment();
    stashes.forEach((entry, index) => {
      const node = uiElement('div', 'file-row git-log-row git-stash-row');
      node.style.top = index * gitStashRow + 'px';
      node.dataset.index = index;
      node.id = pane.dataset.id + '-stash-' + index;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-label', entry.message + (entry.branch ? ', on ' + entry.branch : '') + ', ' + fullDate.format(entry.time) + ', ' + label(entry) + (entry.untracked ? ', with unversioned files' : ''));
      const subject = uiElement('span', 'git-log-subject');
      subject.append(uiElement('span', 'git-log-text', entry.message));
      if (entry.untracked) {
        const chip = uiElement('span', 'git-ref', 'unversioned');
        chip.dataset.kind = 'stash';
        chip.title = 'Includes unversioned files';
        subject.append(chip);
      }
      subject.title = entry.message;
      const branch = uiElement('span', 'git-log-author', entry.branch || 'detached');
      branch.title = entry.branch ? 'Made on ' + entry.branch : 'Made on a detached HEAD';
      const when = uiElement('span', 'git-log-date', formatDate(entry.time));
      when.title = fullDate.format(entry.time);
      node.append(subject, branch, when, uiElement('span', 'git-log-hash git-stash-ref mono', label(entry)));
      node.onclick = () => { viewport.focus(); choose(index); };
      node.ondblclick = () => unstash(entry, false);
      node.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        choose(index);
        actions(event.clientX, event.clientY, entry);
      };
      fragment.append(node);
    });
    canvas.replaceChildren(fragment);
    paintSelection();
  }

  function paintSelection() {
    let node;
    for (const row of canvas.children) {
      const on = Number(row.dataset.index) === selected;
      row.classList.toggle('selected', on);
      row.setAttribute('aria-selected', String(on));
      if (on) node = row;
    }
    if (node) viewport.setAttribute('aria-activedescendant', node.id);
    else viewport.removeAttribute('aria-activedescendant');
    syncTools();
  }

  function choose(index, reveal = false) {
    if (!stashes.length) return;
    selected = Math.max(0, Math.min(stashes.length - 1, index));
    const top = selected * gitStashRow;
    if (reveal && (top < viewport.scrollTop || top + gitStashRow > viewport.scrollTop + viewport.clientHeight)) {
      viewport.scrollTop = top < viewport.scrollTop ? top : top + gitStashRow - viewport.clientHeight;
    }
    paintSelection();
    queueDetails();
  }

  function queueDetails(force = false) {
    const entry = current();
    if (!force && entry?.hash === selectedHash && detail) return;
    selectedHash = entry?.hash;
    clearTimeout(detailTimer);
    detailTimer = setTimeout(() => loadDetails(), force ? 0 : 80);
  }

  function showDetailState(options) {
    detail = undefined;
    info.replaceChildren();
    filesHead.replaceChildren();
    changed.clear();
    info.hidden = filesHead.hidden = changed.list.hidden = true;
    changed.diffView.element.hidden = true;
    detailState.show(options);
  }

  // The stash's tracked changes against the commit it was made on, then its unversioned files.
  async function loadDetails() {
    const mine = ++detailTicket;
    const entry = current();
    if (!entry) { showDetailState({ symbol: 'stack', title: 'No stash selected', detail: stashes.length ? 'Choose a stash to see its changes.' : '' }); return; }
    if (detail?.hash !== entry.hash) showDetailState({ symbol: 'refresh', tone: 'loading', title: 'Reading stash…' });
    try {
      const [tracked, loose] = await Promise.all([
        api.gitCommitDetails(host.root(), { hash: entry.hash, against: 'parent' }),
        entry.untracked ? api.gitCommitDetails(host.root(), { hash: entry.hash, against: 'untracked' }) : Promise.resolve({ files: [], truncated: false }),
      ]);
      if (mine !== detailTicket || disposed || !visible) return;
      detail = { ...tracked, entry, untrackedFiles: loose.files, truncated: tracked.truncated || loose.truncated };
      renderDetails();
    } catch (error) {
      if (mine !== detailTicket || disposed) return;
      showDetailState({ symbol: 'warning', tone: 'error', title: 'Could not read this stash', detail: errorText(error) });
    }
  }

  function renderDetails() {
    detailState.hide();
    info.hidden = filesHead.hidden = changed.list.hidden = false;
    changed.diffView.element.hidden = false;
    const { entry } = detail;
    const heading = uiElement('div', 'git-log-title');
    heading.append(uiElement('strong', '', entry.message));
    const meta = uiElement('div', 'git-log-meta');
    const hash = button(label(entry), () => copy(entry.hash), 'Copy commit id ' + entry.hash);
    hash.className = 'git-log-link mono';
    meta.append(hash, uiElement('span', '', fullDate.format(entry.time)));
    const base = detail.parents[0];
    if (base) meta.append(uiElement('span', 'git-log-muted', 'Made on ' + (entry.branch || 'a detached HEAD') + ' at ' + base.slice(0, 7)));
    info.replaceChildren(heading, meta);
    const count = detail.files.length + detail.untrackedFiles.length;
    filesHead.replaceChildren(uiElement('span', '', (count === 1 ? '1 file' : count + ' files') + (detail.untrackedFiles.length ? ' · ' + detail.untrackedFiles.length + ' unversioned' : '') + (detail.truncated ? ' · list shortened' : '')));
    changed.set({
      hash: entry.hash,
      groups: [
        { against: 'parent', label: 'Changes', files: detail.files },
        { against: 'untracked', label: 'Unversioned Files', state: 'unversioned', files: detail.untrackedFiles },
      ],
    }, 'This stash has no changes.');
  }

  function copy(text) {
    window.jov.writeClipboard(text);
    host.status('Copied the commit id ' + text.slice(0, 12) + '….', 'info');
  }

  function actions(x, y, entry) {
    if (!entry || !host.root()) return;
    const busy = host.busy();
    const menu = [
      actionRow('down', 'Apply', () => unstash(entry, false)),
      actionRow('up', 'Pop', () => unstash(entry, true)),
      actionRow('branch', 'Apply as New Branch…', () => branch(entry)),
      actionRow('close', 'Drop…', () => drop(entry)),
      actionRow('stack', 'Copy Commit Id', () => copy(entry.hash)),
      actionRow('close', 'Clear All…', () => clearAll()),
    ];
    for (const row of menu) if (busy && !/^Copy/.test(row.textContent)) row.disabled = true;
    showMenu($('widget-menu'), menu, x, y);
  }

  async function unstash(entry, pop) {
    if (!entry || host.busy()) return;
    if (!await host.saveEdits()) return;
    const restore = config.stashIndex;
    const result = await host.run(() => api.gitStashApply(host.root(), { index: entry.index, hash: entry.hash, pop, restoreIndex: restore }));
    if (!result) return;
    if (result.result === 'conflicts') {
      host.status((pop ? 'Popping ' : 'Applying ') + quote(entry) + ' stopped on conflicts. Resolve them in the Commit view.' + (result.kept ? ' The stash stays in the list.' : ''), 'error');
    } else host.status((pop ? 'Popped ' : 'Applied ') + quote(entry) + '.');
  }

  async function drop(entry) {
    if (!entry || host.busy()) return;
    const done = await host.run(() => api.gitStashDrop(host.root(), { index: entry.index, hash: entry.hash }));
    if (done) host.status('Dropped ' + quote(entry) + '.');
  }

  async function clearAll() {
    if (!stashes.length || host.busy()) return;
    const done = await host.run(() => api.gitStashClear(host.root()));
    if (done) host.status('Cleared every stash.');
  }

  async function branch(entry) {
    let names = new Set();
    try { names = new Set((await api.gitBranches(host.root())).local.map(item => item.name)); } catch {}
    openForm({
      title: 'Apply as New Branch', detail: 'Checks out a new branch at the commit ' + quote(entry) + ' was made on, applies it and drops it.',
      label: 'Name', placeholder: 'feature/name', submit: 'Create Branch',
      check: value => {
        if (!value) return '';
        if (!gitBranchNameValid(value)) return 'Branch names cannot contain spaces, ~ ^ : ? * [ \\ or "..", start with "-" or end with "/", "." or ".lock".';
        return names.has(value) ? 'A branch named ' + value + ' already exists.' : '';
      },
      action: async name => {
        if (!await host.saveEdits()) return false;
        const result = await host.attempt(() => api.gitStashBranch(host.root(), { index: entry.index, hash: entry.hash, name }));
        if (!result) return false;
        host.status(result.result === 'conflicts'
          ? 'Created ' + name + ', but applying ' + quote(entry) + ' stopped on conflicts. The stash stays in the list.'
          : 'Created ' + name + ' from ' + quote(entry) + '.', result.result === 'conflicts' ? 'error' : undefined);
        return true;
      },
    });
  }

  function openForm(options) {
    closeForm(false);
    const built = gitForm({ ...options, id: pane.dataset.id + '-stash-form', onCancel: () => closeForm(true), onDone: () => closeForm(true) });
    formPanel.setAttribute('aria-label', options.title);
    formPanel.replaceChildren(built.element);
    formPanel.hidden = false;
    document.addEventListener('pointerdown', outsideForm, true);
    built.focus();
  }

  const outsideForm = event => { if (!formPanel.contains(event.target)) closeForm(false); };

  function closeForm(focus) {
    if (formPanel.hidden) return;
    formPanel.hidden = true;
    formPanel.replaceChildren();
    document.removeEventListener('pointerdown', outsideForm, true);
    if (focus) viewport.focus();
  }

  // Keyboard: arrows, Home and End move; Enter applies; Delete drops; Tab reaches the files.
  viewport.onkeydown = event => {
    if (blockShortcut(event, 'git')) return;
    const key = event.key;
    if (key === 'ArrowDown') choose(selected + 1, true);
    else if (key === 'ArrowUp') choose(selected - 1, true);
    else if (key === 'Home') choose(0, true);
    else if (key === 'End') choose(stashes.length - 1, true);
    else if (key === 'Enter') unstash(current(), false);
    else if (key === 'Delete') drop(current());
    else if (key === 'ArrowRight') { if (!changed.list.hidden) changed.focus(); }
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      const box = (canvas.querySelector('.selected') || viewport).getBoundingClientRect();
      actions(box.left + 24, Math.min(box.bottom, innerHeight), current());
    } else return;
    event.preventDefault();
  };
  details.addEventListener('keydown', event => {
    const action = blockShortcut(event, 'git');
    const direction = action?.startsWith('git.previous-') ? -1 : 1;
    if (action === 'git.previous-change' || action === 'git.next-change') {
      if (!changed.diffView.step(direction)) changed.step(direction);
    } else if (action === 'git.previous-file' || action === 'git.next-file') changed.step(direction);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const box = body.getBoundingClientRect();
    const move = moved => resize(stacked ? (moved.clientY - box.top) / box.height * 100 : (moved.clientX - box.left) / box.width * 100);
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', () => divider.removeEventListener('pointermove', move), { once: true });
  });
  divider.addEventListener('keydown', event => {
    const back = stacked ? 'ArrowUp' : 'ArrowLeft';
    const forward = stacked ? 'ArrowDown' : 'ArrowRight';
    if (event.key === back || event.key === forward) resize(config.stashSplit + (event.key === back ? -2 : 2));
    else if (event.key === 'Home' || event.key === 'End') resize(event.key === 'Home' ? 25 : 80);
    else return;
    event.preventDefault();
  });

  function start() {
    observer.observe(element);
    changed.resume();
    arrange();
  }

  function stop() {
    observer.disconnect();
    changed.suspend();
    hover.clear();
    clearTimeout(detailTimer);
    ticket++;
    detailTicket++;
    closeForm(false);
  }

  return {
    element,
    // The block calls sync after every status read; the list is read again while the view shows,
    // since stashing, applying and dropping change the working tree or the stash reflog.
    sync() {
      syncTools();
      if (visible && !element.hidden) load();
    },
    show() {
      if (!element.hidden) return;
      element.hidden = false;
      if (visible) { start(); load(); }
    },
    hide() {
      if (element.hidden) return;
      element.hidden = true;
      if (visible) stop();
    },
    resume() {
      visible = true;
      if (!element.hidden) start();
    },
    suspend() {
      if (!visible) return;
      if (!element.hidden) stop();
      visible = false;
    },
    dispose() {
      if (disposed) return;
      this.suspend();
      disposed = true;
    },
    // The newest stash after Stash Changes, so the result is in view.
    reveal() { selectedHash = undefined; selected = 0; listed = ''; },
    focus() { (formPanel.hidden ? viewport : formPanel.querySelector('input, select, button') || viewport).focus(); },
    syncTools,
  };
}
