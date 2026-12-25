'use strict';

// SSH Hosts block: the saved SSH profiles with inline editing, one-click Terminal, Files and Git on a
// host, and the blocks already open on it. Profiles stay in localStorage `sshProfiles` in their
// existing format; every change goes through saveSshProfile / deleteSshProfile in renderer.js.
// Nothing connects until the user opens something, and nothing polls.
const sshWidgetTypes = { terminal: ['Terminal', 'terminal'], explorer: ['File Explorer', 'folder'], preview: ['File Viewer', 'file'], git: ['Git', 'branch'], github: ['GitHub', 'pullRequest'], command: ['Command', 'run'] };

function registerSshWidget() {
  registerWidget('ssh', {
    label: 'SSH Hosts', short: 'ssh', icon: 'remote', contexts: ['local'], settings: true,
    heading: () => ['SSH Hosts', 'remote'],
    validate: config => ({
      selected: typeof config?.selected === 'string' && /^[\w-]{1,80}$/.test(config.selected) ? config.selected : undefined,
      showCounts: config?.showCounts !== false,
    }),
    create: initializeSshHosts,
    launch: () => openSshWidget(active),
  });
}

function openSshWidget(tab) {
  return addWidget(tab, widgetRecord('ssh', widgetRegistry.get('ssh').validate(), executionContext('local')));
}

// Palette entries reuse an SSH Hosts block in the current tab, or open one.
function sshHostsCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.ssh-block')];
  const pane = panes.includes(active.current) ? active.current : panes[0] || openSshWidget(active);
  focusPane(active, pane);
  if (action) requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('ssh-command', { detail: action })));
}

const sshAddress = entry => (entry.user ? entry.user + '@' : '') + entry.host + (entry.port ? ':' + entry.port : '');
const sshCommandLine = entry => 'ssh ' + (entry.port ? '-p ' + entry.port + ' ' : '') + (entry.user ? entry.user + '@' : '') + entry.host;

// The blocks in every open workspace that run on an SSH host, by `sshFileKey`. Workspaces that have
// not been entered since a restore have no blocks yet and are skipped.
function sshUsage() {
  const usage = new Map();
  for (const item of spaces) {
    for (const tab of item === space ? tabs : item.tabs) {
      for (const pane of tab.page.querySelectorAll('.pane')) {
        const record = workspaceWidgets.get(pane)?.record;
        const remote = sshRemote(record?.config?.remote);
        if (!remote) continue;
        const key = sshFileKey(remote);
        const title = pane.querySelector('.pane-title > span')?.textContent || sshWidgetTypes[record.type]?.[0] || record.type;
        if (!usage.has(key)) usage.set(key, []);
        usage.get(key).push({ space: item, tab, pane, type: record.type, title });
      }
    }
  }
  return usage;
}

function showSshBlock({ space: target, tab, pane }) {
  if (!spaces.includes(target)) return;
  if (target !== space) enterSpace(target, undefined, false);
  if (!tabs.includes(tab) || !tab.page.contains(pane)) return;
  if (active !== tab) activate(tab, false);
  focusPane(tab, pane);
}

function initializeSshHosts({ tab, pane, record, signal }) {
  const config = record.config;
  pane.classList.add('ssh-block');
  const host = uiElement('div', 'ssh-widget');
  const panel = widgetPanel(pane, 'SSH Hosts settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');

  const searchField = uiSearch({ name: 'ssh-search', label: 'Filter SSH hosts', placeholder: 'Filter hosts' });
  const search = searchField.input;
  pane.querySelector('.pane-title').after(searchField);
  paneTools(pane).append(toolButton('plus', 'New Profile', () => startNew()), panel.button);

  panel.element.append(
    uiSwitch('Show open blocks per host', config.showCounts, value => {
      config.showCounts = value;
      layoutChanged();
      renderList();
    }, 'Counts the terminals, files and Git blocks open on each host.'),
    uiActions(button('Import from SSH Config…', () => { panel.close(); showImport(); })),
  );

  // List of profiles on the left, the selected profile on the right.
  const body = uiElement('div', 'ssh-body');
  const list = uiElement('div', 'ssh-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'SSH hosts');
  list.tabIndex = 0;
  const rows = uiElement('div', 'ssh-rows');
  const state = widgetState();
  list.append(rows, state.element);
  const details = uiElement('section', 'ssh-details');
  details.setAttribute('aria-label', 'Selected SSH host');
  body.append(list, details);
  host.append(panel.element, body, status.element);
  pane.append(host);

  let visible = false;
  let usage = new Map();
  let usageTimer;
  let draft;        // {id?, name, host, user, port}: the profile being edited, or a new one
  let importing;    // the import sheet's state while it shows
  let importToken = 0;
  let disposed = false;
  let shown = [];

  const profiles = () => sshProfiles.map(entry => ({ entry, remote: sshRemote(entry) })).filter(item => item.remote);
  const selectedEntry = () => sshProfiles.find(item => item.id === config.selected);
  const countFor = remote => usage.get(sshFileKey(remote))?.length || 0;

  function setStatus(text, tone = 'notice') { status.set(text, tone); }

  function matches(item, words) {
    const text = (item.entry.name + ' ' + sshAddress(item.remote)).toLowerCase();
    return words.every(word => text.includes(word));
  }

  function renderList() {
    if (!visible) return;
    const all = profiles();
    const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    shown = all.filter(item => matches(item, words));
    summary.textContent = all.length === 1 ? '1 host' : all.length + ' hosts';
    const fragment = document.createDocumentFragment();
    for (const item of shown) {
      const row = uiElement('div', 'ssh-row');
      row.id = pane.dataset.id + '-host-' + item.entry.id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(item.entry.id === config.selected && !importing));
      row.dataset.id = item.entry.id;
      const text = uiElement('span', 'ssh-row-text');
      text.append(uiElement('span', 'ssh-row-name', item.entry.name), uiElement('span', 'ssh-row-address', sshAddress(item.remote)));
      row.append(icon('remote'), text);
      const count = countFor(item.remote);
      if (config.showCounts && count) {
        const badge = uiElement('span', 'ssh-row-count', String(count));
        badge.title = count === 1 ? '1 block open on this host' : count + ' blocks open on this host';
        row.append(badge);
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    const current = shown.find(item => item.entry.id === config.selected);
    if (current) list.setAttribute('aria-activedescendant', pane.dataset.id + '-host-' + current.entry.id);
    else list.removeAttribute('aria-activedescendant');
    // An import into an empty list takes the whole block.
    list.hidden = Boolean(importing) && !all.length;
    if (!all.length) {
      state.show({
        symbol: 'remote', title: 'No SSH hosts yet',
        detail: 'Add a host, or import the aliases from your OpenSSH config. Keys and passwords stay with OpenSSH.',
        // One main button: while a new profile is being filled in, Save has it.
        actions: [Object.assign(button('New Profile', () => startNew()), { className: draft ? '' : 'primary' }), button('Import from SSH Config…', () => showImport())],
      });
    } else if (!shown.length) {
      state.show({ symbol: 'search', title: 'No matching hosts', actions: [button('Clear Filter', () => { search.value = ''; renderList(); list.focus(); })] });
    } else state.hide();
  }

  // Selecting another profile drops unsaved edits only after asking in the status line.
  function select(id, focusList = false) {
    if (id === config.selected && !importing && draft?.id === id) return;
    if (dirty() && !confirmDiscard()) return;
    closeImport();
    setStatus('');
    config.selected = id;
    draft = undefined;
    layoutChanged();
    renderList();
    renderDetails();
    rows.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    if (focusList) list.focus({ preventScroll: true });
  }

  let discardArmed = false;
  function confirmDiscard() {
    if (discardArmed) { discardArmed = false; return true; }
    discardArmed = true;
    setStatus('Unsaved changes. Save or Revert them, or choose again to discard them.');
    setTimeout(() => { discardArmed = false; }, 4000);
    return false;
  }

  function startNew(values = {}) {
    if (dirty() && !confirmDiscard()) return;
    closeImport();
    config.selected = undefined;
    draft = { name: '', host: '', user: '', port: null, ...values };
    renderList();
    renderDetails();
    details.querySelector('input')?.focus();
  }

  // Form values as a profile; `port` is NaN when the field holds no valid number.
  function formValues() {
    const value = key => details.querySelector('[name="ssh-host-' + key + '"]')?.value.trim() ?? '';
    const port = details.querySelector('[name="ssh-host-port"]');
    return {
      name: value('name'), host: value('host'), user: value('user'),
      port: port?.value ? Number(port.value) : port?.validity.badInput ? NaN : null,
    };
  }

  function dirty() {
    if (!details.querySelector('form.ssh-form')) return false;
    const values = formValues();
    const base = draft?.id ? sshProfiles.find(item => item.id === draft.id) : draft;
    if (!base) return false;
    if (!draft.id) return Boolean(values.name || values.host || values.user || values.port !== null);
    return values.name !== base.name || values.host !== base.host || values.user !== (base.user || '') ||
      !Object.is(values.port, base.port ?? null);
  }

  function field(key, label, value, attributes = {}) {
    const input = uiElement('input', key === 'name' ? '' : 'mono');
    input.name = 'ssh-host-' + key;
    input.value = value ?? '';
    input.spellcheck = false;
    input.autocomplete = 'off';
    Object.assign(input, attributes);
    const row = uiElement('label', 'ssh-field');
    const error = uiElement('small', 'ssh-field-error');
    error.id = pane.dataset.id + '-error-' + key;
    error.hidden = true;
    input.setAttribute('aria-describedby', error.id);
    row.append(uiElement('span', '', label), input, error);
    return row;
  }

  function renderDetails() {
    if (importing) return;
    const entry = draft?.id === undefined && draft ? undefined : selectedEntry();
    if (!entry && !draft) {
      details.hidden = !sshProfiles.length;
      details.replaceChildren(uiElement('p', 'ssh-details-empty', 'Choose a host to edit it or open something on it.'));
      return;
    }
    details.hidden = false;
    draft = entry ? { ...entry } : draft;
    const remote = entry && sshRemote(entry);
    const head = uiElement('div', 'ssh-detail-head');
    head.append(icon('remote'), uiElement('strong', '', entry ? entry.name : 'New SSH host'));
    if (remote) head.append(uiElement('span', 'ssh-detail-address', sshAddress(remote)));

    const form = uiElement('form', 'ssh-form');
    form.noValidate = true;
    const save = Object.assign(button('Save', () => {}, 'Save (Ctrl+S)'), { type: 'submit', className: 'primary' });
    const revert = button('Revert', () => { draft = entry ? { ...entry } : undefined; setStatus(''); renderDetails(); });
    const remove = Object.assign(button('Delete…', () => removeProfile(entry)), { className: 'danger' });
    remove.hidden = !entry;
    form.append(
      field('name', 'Name', draft.name, { maxLength: 48, required: true }),
      field('host', 'Host or alias', draft.host, { maxLength: 253, required: true, placeholder: 'server.example or alias…' }),
      field('user', 'Username', draft.user, { maxLength: 128, placeholder: 'OpenSSH default' }),
      field('port', 'Port', draft.port ?? '', { type: 'number', min: 1, max: 65535, placeholder: '22' }),
    );
    const formActions = uiElement('div', 'ssh-form-actions');
    formActions.append(remove, uiElement('span', 'ssh-spacer'), revert, save);
    form.append(formActions);
    const refreshButtons = () => {
      const changed = dirty();
      save.disabled = !changed;
      revert.disabled = !changed;
      // One main button: Save while the form has changes or the profile is new, Terminal otherwise.
      save.classList.toggle('primary', changed || !entry);
      openRow.querySelector('button').classList.toggle('primary', Boolean(entry) && !changed);
      for (const control of openRow.querySelectorAll('button')) {
        control.disabled = !entry || changed;
        control.dataset.tooltip = !entry ? 'Save the profile first' : changed ? 'Save or revert your changes first' : control.dataset.base;
      }
    };
    form.addEventListener('input', () => {
      for (const error of form.querySelectorAll('.ssh-field-error')) error.hidden = true;
      for (const input of form.querySelectorAll('input')) input.removeAttribute('aria-invalid');
      refreshButtons();
    });
    form.addEventListener('submit', event => { event.preventDefault(); saveForm(); });
    form.addEventListener('keydown', event => {
      if (event.key === 's' && primaryKey(event) && !event.shiftKey && !event.altKey) { event.preventDefault(); saveForm(); }
      if (event.key === 'Escape' && dirty()) { event.preventDefault(); event.stopPropagation(); revert.click(); }
    });

    const openRow = uiElement('div', 'ssh-open');
    const openButton = (label, symbol, title, action, primary) => {
      const node = button(label, () => entry && action(sshRemote(entry)), title);
      node.dataset.base = title;
      node.prepend(icon(symbol));
      if (primary) node.className = 'primary';
      return node;
    };
    openRow.append(
      openButton('Terminal', 'terminal', 'Open a shell on this host beside the block (Enter)', remote => openOnHost('terminal', remote), true),
      openButton('Files', 'folder', 'Browse this host in File Explorer', remote => openOnHost('files', remote)),
      openButton('Transfer', 'compare', 'Open this PC and this host side by side to copy files between them', openTransfer),
      openButton('Git', 'branch', 'Open a Git block on this host and choose a repository', remote => openOnHost('git', remote)),
      openButton('GitHub', 'pullRequest', 'Open a GitHub block that runs gh on this host', remote => openOnHost('github', remote)),
    );

    const parts = [head, form, uiElement('h3', 'ssh-section', 'Open'), openRow];
    if (remote) {
      const command = uiElement('div', 'ssh-command');
      const code = uiElement('code', '', sshCommandLine(remote));
      command.append(code, iconButton('source', 'Copy ssh command', () => copyCommand(remote)));
      parts.push(command);
      const open = usage.get(sshFileKey(remote)) || [];
      parts.push(uiElement('h3', 'ssh-section', open.length ? 'Open on this host · ' + open.length : 'Open on this host'));
      if (open.length) {
        const blocks = uiElement('div', 'ssh-blocks');
        for (const item of open) {
          const [kind, symbol] = sshWidgetTypes[item.type] || [item.type, 'stack'];
          const where = (item.space === space ? '' : item.space.name + ' · ') + item.tab.title;
          blocks.append(actionRow(symbol, item.title, () => showSshBlock(item), kind + ' · ' + where));
        }
        parts.push(blocks);
      } else parts.push(uiElement('p', 'ssh-none', 'Nothing is open on this host.'));
    }
    details.replaceChildren(...parts);
    refreshButtons();
  }

  function showFieldError([key, message]) {
    const input = details.querySelector('[name="ssh-host-' + key + '"]');
    const error = details.querySelector('#' + CSS.escape(pane.dataset.id + '-error-' + key));
    if (error) { error.textContent = message; error.hidden = false; }
    input?.setAttribute('aria-invalid', 'true');
    input?.focus();
  }

  function saveForm() {
    if (!dirty()) return;
    const values = formValues();
    const problem = sshProfileProblem(values);
    if (problem) return showFieldError(problem);
    const entry = { id: draft?.id || crypto.randomUUID(), ...values };
    try { saveSshProfile(entry); } catch (error) { return setStatus('Could not save. ' + errorText(error), 'error'); }
    config.selected = entry.id;
    draft = undefined;
    layoutChanged();
    setStatus('Saved ' + entry.name + '. Blocks already open keep their connection.', 'info');
    renderList();
    renderDetails();
  }

  async function removeProfile(entry) {
    if (!entry) return;
    // Deleting re-renders the list through `ssh-profiles-changed`, so pick the neighbour from the list as it was.
    const before = shown;
    const index = before.findIndex(item => item.entry.id === entry.id);
    if (!await deleteSshProfile(entry.id) || disposed) return;
    const next = before.filter(item => item.entry.id !== entry.id)[Math.max(0, index - (index === before.length - 1 ? 1 : 0))];
    config.selected = next?.entry.id;
    draft = undefined;
    layoutChanged();
    setStatus('Deleted ' + entry.name + '.', 'info');
    renderList();
    renderDetails();
    list.focus({ preventScroll: true });
  }

  function duplicate(entry) {
    const copy = { ...entry, id: crypto.randomUUID(), name: (entry.name + ' copy').slice(0, 48) };
    try { saveSshProfile(copy); } catch (error) { return setStatus('Could not save. ' + errorText(error), 'error'); }
    select(copy.id);
    details.querySelector('[name="ssh-host-name"]')?.select();
  }

  function copyCommand(remote) {
    window.jov.writeClipboard(sshCommandLine(remote)).then(() => setStatus('Copied ' + sshCommandLine(remote), 'info'), report);
  }

  // Opens beside this block in its own tab, the way the palette's Connect does in block mode.
  function openOnHost(kind, remote) {
    if (!tabs.includes(tab)) return;
    if (kind === 'terminal') addTerminal(tab, undefined, { remote, profile: 'powershell' });
    if (kind === 'files') addWidget(tab, explorerRecord({ remote }), undefined, undefined, { connect: true });
    if (kind === 'git') openGitWidget(tab, undefined, true, remote);
    if (kind === 'github') openGithubWidget(tab, undefined, undefined, remote);
  }

  function rowMenu(entry, x, y) {
    const remote = sshRemote(entry);
    if (!remote) return;
    showMenu($('widget-menu'), [
      actionRow('terminal', 'Open Terminal', () => openOnHost('terminal', remote)),
      actionRow('folder', 'Open Files', () => openOnHost('files', remote)),
      actionRow('compare', 'Transfer Files', () => openTransfer(remote)),
      actionRow('branch', 'Open Git…', () => openOnHost('git', remote)),
      actionRow('pullRequest', 'Open GitHub…', () => openOnHost('github', remote)),
      actionRow('edit', 'Edit', () => { select(entry.id); details.querySelector('[name="ssh-host-name"]')?.focus(); }, 'F2'),
      actionRow('stack', 'Duplicate', () => duplicate(entry)),
      actionRow('source', 'Copy ssh Command', () => copyCommand(remote)),
      actionRow('close', 'Delete…', () => removeProfile(entry), 'Delete'),
    ], x, y);
  }

  // Import: the aliases in ~/.ssh/config, read by main. Each chosen alias becomes a profile whose host
  // is the alias, so OpenSSH keeps applying the config's user, port, keys and options.
  async function showImport() {
    if (dirty() && !confirmDiscard()) return;
    const token = ++importToken;
    importing = { hosts: [], chosen: new Set() };
    details.hidden = false;
    details.replaceChildren(uiElement('p', 'ssh-details-empty', 'Reading your SSH config…'));
    renderList();
    let result;
    try { result = await window.jov.sshConfigHosts(); }
    catch (error) {
      if (token !== importToken || disposed) return;
      return renderImport({ error: errorText(error) });
    }
    if (token !== importToken || disposed || !importing) return;
    renderImport(result);
  }

  function closeImport() {
    if (!importing) return;
    importing = undefined;
    importToken++;
  }

  function renderImport(result) {
    const known = new Set(sshProfiles.map(item => String(item.host).toLowerCase()));
    const head = uiElement('div', 'ssh-detail-head');
    head.append(icon('fetch'), uiElement('strong', '', 'Import from SSH Config'));
    const note = uiElement('p', 'ssh-import-note');
    const cancel = Object.assign(button('Cancel', () => { closeImport(); renderList(); renderDetails(); list.focus(); }), { className: 'quiet' });
    const go = Object.assign(button('Import', () => importChosen(result.hosts)), { className: 'primary' });
    const actions = uiElement('div', 'ssh-form-actions');
    actions.append(uiElement('span', 'ssh-spacer'), cancel, go);
    if (result.error || !result.found) {
      note.textContent = result.error ? 'Could not read the SSH config. ' + result.error : 'No SSH config was found at ' + result.path + '.';
      go.hidden = true;
      details.replaceChildren(head, note, actions);
      cancel.focus();
      return;
    }
    const hosts = result.hosts.filter(entry => !known.has(entry.alias.toLowerCase()));
    note.textContent = (result.hosts.length ? result.hosts.length + (result.hosts.length === 1 ? ' host' : ' hosts') + ' in ' : 'No single-host entries in ') +
      result.path + '. Wildcards, Match and Include are skipped.' + (result.truncated ? ' Only the first 256 KB was read.' : '');
    const choices = uiElement('div', 'ssh-import-list');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Hosts to import');
    for (const entry of result.hosts) {
      const added = known.has(entry.alias.toLowerCase());
      const row = uiElement('label', 'ssh-import-row');
      const box = uiElement('input');
      box.type = 'checkbox';
      box.checked = !added;
      box.disabled = added;
      if (!added) importing.chosen.add(entry.alias);
      box.onchange = () => {
        if (box.checked) importing.chosen.add(entry.alias); else importing.chosen.delete(entry.alias);
        go.disabled = !importing.chosen.size;
      };
      const detail = sshAddress({ user: entry.user, host: entry.hostName || entry.alias, port: entry.port });
      const text = uiElement('span', 'ssh-row-text');
      text.append(uiElement('span', 'ssh-row-name', entry.alias), uiElement('span', 'ssh-row-address', detail));
      row.append(box, text);
      if (added) row.append(uiElement('span', 'ssh-import-added', 'Added'));
      choices.append(row);
    }
    go.disabled = !hosts.length;
    details.replaceChildren(head, note, choices, actions);
    (choices.querySelector('input:not(:disabled)') || cancel).focus();
  }

  function importChosen(hosts) {
    if (!importing) return;
    const known = new Set(sshProfiles.map(item => String(item.host).toLowerCase()));
    let added = 0;
    let first;
    for (const entry of hosts) {
      if (!importing.chosen.has(entry.alias) || known.has(entry.alias.toLowerCase())) continue;
      const profile = { id: crypto.randomUUID(), name: entry.alias.slice(0, 48), host: entry.alias, user: '', port: null };
      if (sshProfileProblem(profile)) continue;
      try { saveSshProfile(profile); } catch (error) { setStatus('Could not save. ' + errorText(error), 'error'); break; }
      known.add(entry.alias.toLowerCase());
      first ??= profile.id;
      added++;
    }
    closeImport();
    if (first) config.selected = first;
    layoutChanged();
    if (added) setStatus('Imported ' + added + (added === 1 ? ' host.' : ' hosts.'), 'info');
    renderList();
    renderDetails();
    list.focus({ preventScroll: true });
  }

  // List keys: arrows move, Enter opens a terminal, F2 edits, Delete deletes, Shift+F10 opens the menu.
  list.addEventListener('keydown', event => {
    if (!shown.length) return;
    const index = shown.findIndex(item => item.entry.id === config.selected);
    const entry = shown[index]?.entry;
    const moves = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: shown.length - 1, PageUp: index - 10, PageDown: index + 10 };
    if (event.key in moves && !event.altKey && !event.ctrlKey) {
      event.preventDefault();
      const target = shown[Math.max(0, Math.min(shown.length - 1, index < 0 ? 0 : moves[event.key]))];
      select(target.entry.id, true);
    } else if (event.key === 'Enter' && entry) {
      event.preventDefault();
      openOnHost('terminal', sshRemote(entry));
    } else if (event.key === 'F2' && entry) {
      event.preventDefault();
      details.querySelector('[name="ssh-host-name"]')?.focus();
    } else if (event.key === 'Delete' && entry) {
      event.preventDefault();
      removeProfile(entry);
    } else if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && entry) {
      event.preventDefault();
      const box = rows.querySelector('[aria-selected="true"]')?.getBoundingClientRect() || list.getBoundingClientRect();
      rowMenu(entry, box.left + 24, box.bottom);
    }
  });
  rows.addEventListener('click', event => {
    const id = event.target.closest('.ssh-row')?.dataset.id;
    if (id) select(id, true);
  });
  rows.addEventListener('dblclick', event => {
    const entry = sshProfiles.find(item => item.id === event.target.closest('.ssh-row')?.dataset.id);
    if (entry) openOnHost('terminal', sshRemote(entry));
  });
  rows.addEventListener('contextmenu', event => {
    const entry = sshProfiles.find(item => item.id === event.target.closest('.ssh-row')?.dataset.id);
    if (!entry) return;
    event.preventDefault();
    select(entry.id);
    if (config.selected === entry.id) rowMenu(entry, event.clientX, event.clientY);
  });
  search.addEventListener('input', () => renderList());
  search.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && shown.length) { event.preventDefault(); select((shown.find(item => item.entry.id === config.selected) || shown[0]).entry.id, true); }
    if (event.key === 'Escape' && search.value) { event.preventDefault(); event.stopPropagation(); search.value = ''; renderList(); }
  });
  pane.addEventListener('ssh-command', event => { if (event.detail === 'import') showImport(); }, { signal });

  // Another block or the dialog changed the profiles: keep edits in progress, drop a deleted selection.
  document.addEventListener('ssh-profiles-changed', () => {
    if (!visible) return;
    if (config.selected && !selectedEntry()) { config.selected = undefined; if (draft?.id) draft = undefined; }
    renderList();
    if (!dirty()) { if (draft?.id) draft = undefined; renderDetails(); }
  }, { signal });

  // Blocks opening and closing anywhere recount the hosts, at most once per 200 ms and only while shown.
  document.addEventListener('layout-changed', () => {
    if (!visible || usageTimer) return;
    usageTimer = setTimeout(() => {
      usageTimer = undefined;
      if (!visible) return;
      rescan();
    }, 200);
  }, { signal });

  function rescan() {
    usage = sshUsage();
    renderList();
    if (!dirty() && !importing) renderDetails();
  }

  return {
    resume() {
      if (visible || signal.aborted) return;
      visible = true;
      if (config.selected && !selectedEntry()) config.selected = undefined;
      if (!config.selected && !draft && sshProfiles.length) config.selected = sshProfiles[0].id;
      usage = sshUsage();
      renderList();
      if (!importing && !dirty()) renderDetails();
    },
    suspend() {
      visible = false;
      panel.close();
      clearTimeout(usageTimer);
      usageTimer = undefined;
    },
    focus: () => (shown.length ? list : (state.element.querySelector('button') || list)).focus({ preventScroll: true }),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      disposed = true;
      visible = false;
      clearTimeout(usageTimer);
      usageTimer = undefined;
      importToken++;
    },
  };
}
