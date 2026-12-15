'use strict';

// Docker block: containers and images through the Docker CLI service in src/main/docker.js, on this PC or on
// an SSH host (the CLI there, one ssh process per command). It reads only while visible; one shared
// `docker events` reader per engine in main refreshes it, and nothing polls.
const dockerRowHeight = 28;
const dockerViews = [['containers', 'Containers', 'Containers (Alt+1)'], ['images', 'Images', 'Images (Alt+2)']];
const dockerLogTails = [100, 300, 1000, 5000];
const dockerStateOrder = { running: 0, restarting: 1, paused: 2, created: 3, exited: 4, dead: 5 };

function registerDockerWidget() {
  registerWidget('docker', {
    label: 'Docker', short: 'docker', icon: 'docker', contexts: ['local', 'ssh'], settings: true,
    contextFor: fileContext,
    heading: config => [config.remote ? 'Docker · ' + config.remote.name : 'Docker', 'docker'],
    validate: config => ({
      ...(sshRemote(config?.remote) ? { remote: sshRemote(config.remote) } : {}),
      view: config?.view === 'images' ? 'images' : 'containers',
      showStopped: config?.showStopped !== false,
      groupCompose: config?.groupCompose !== false,
      shell: containerShells.includes(config?.shell) ? config.shell : 'sh',
      tail: dockerLogTails.includes(config?.tail) ? config.tail : 300,
    }),
    create: initializeDocker,
    launch: () => openDockerWidget(active),
  });
}

function dockerRecord(config) {
  const validated = widgetRegistry.get('docker').validate(config);
  return widgetRecord('docker', validated, fileContext(validated));
}

function openDockerWidget(tab, view, remote) {
  return addWidget(tab, dockerRecord({ ...(view ? { view } : {}), ...(remote ? { remote } : {}) }));
}

// The engine a block talks to. On this PC calls go straight to main; on an SSH host each call first opens
// this block's lease on the host (once), and the lease ends with the block. `key` names the engine in
// change events: 'local' or the host's key.
function dockerService(remote, signal) {
  if (!remote) {
    return {
      key: 'local', remote: null, connect: async () => null,
      containers: () => window.jov.dockerContainers(null), images: () => window.jov.dockerImages(null),
      action: (action, id) => window.jov.dockerAction(null, action, id), logs: (id, tail) => window.jov.dockerLogs(null, id, tail),
      subscribe: lease => window.jov.dockerSubscribe(lease, null),
    };
  }
  const lease = crypto.randomUUID();
  let pending;
  const service = {
    key: sshFileKey(remote), remote, info: null,
    connect() {
      pending ||= window.jov.dockerSshConnect(lease, remote).then(info => { service.info = info; return info; }, error => { pending = undefined; throw error; });
      return pending;
    },
    containers: async () => { await service.connect(); return window.jov.dockerContainers(lease); },
    images: async () => { await service.connect(); return window.jov.dockerImages(lease); },
    action: async (action, id) => { await service.connect(); return window.jov.dockerAction(lease, action, id); },
    logs: async (id, tail) => { await service.connect(); return window.jov.dockerLogs(lease, id, tail); },
    subscribe: async subscription => { await service.connect(); return window.jov.dockerSubscribe(subscription, lease); },
  };
  signal?.addEventListener('abort', () => { window.jov.dockerSshRelease(lease).catch(() => {}); }, { once: true });
  return service;
}

// Palette entries reuse the block in view, or open one.
function dockerCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.docker-block')];
  const pane = panes.includes(active.current) ? active.current : panes[0] || openDockerWidget(active, action);
  focusPane(active, pane);
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('docker-command', { detail: action })));
}

// Docker reports errors as text; main prefixes the two it can name.
function dockerProblem(error) {
  const text = errorText(error);
  const code = /^(NODOCKER|NODAEMON): /.exec(text)?.[1];
  return { code, text: code ? text.slice(code.length + 2) : text };
}

function initializeDocker({ tab, pane, record, signal }) {
  const config = record.config;
  const remote = config.remote;
  const service = dockerService(remote, signal);
  pane.classList.add('docker-block');
  const host = uiElement('div', 'docker-widget');
  const panel = widgetPanel(pane, 'Docker settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');

  const switcher = uiSegmented('Docker view', dockerViews, config.view, value => setView(value));
  const search = uiElement('input');
  search.type = 'search';
  search.name = 'docker-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  const searchField = uiElement('label', 'pane-search');
  searchField.append(icon('search'), search);
  // Over SSH a chip names the host; on This PC the connection choice is a plain header tool.
  const connection = remote ? connectionChip(remote, chip => connectionMenu(chip)) : toolButton('laptop', 'Connection: This PC', () => connectionMenu());
  if (remote) pane.querySelector('.pane-title').after(connection, switcher, searchField);
  else pane.querySelector('.pane-title').after(switcher, searchField);
  const refresh = toolButton('refresh', 'Refresh', () => load(true));
  paneTools(pane).append(...(remote ? [] : [connection]), refresh, panel.button);

  const stoppedSwitch = uiSwitch('Show stopped containers', config.showStopped, value => {
    config.showStopped = value;
    layoutChanged();
    rebuild(false);
  });
  const composeSwitch = uiSwitch('Group by Compose project', config.groupCompose, value => {
    config.groupCompose = value;
    layoutChanged();
    rebuild(false);
  }, 'Containers started by Compose sit under their project.');
  panel.element.append(stoppedSwitch, composeSwitch,
    uiActions(button('Connection…', () => connectionMenu(panel.button), 'This PC or an SSH profile')),
    uiSetting('Log lines', uiSelect('Log lines', dockerLogTails.map(lines => [lines, 'Last ' + lines]), config.tail, value => {
      config.tail = Number(value);
      layoutChanged();
      loadLogs();
    })));

  // List: a sticky column row over a virtualized viewport.
  const body = uiElement('div', 'docker-body');
  const table = uiElement('div', 'docker-table');
  table.setAttribute('role', 'grid');
  table.tabIndex = 0;
  const header = uiElement('div', 'docker-columns docker-header');
  header.setAttribute('role', 'row');
  const viewport = uiElement('div', 'docker-viewport');
  viewport.setAttribute('role', 'rowgroup');
  const spacer = uiElement('div', 'docker-spacer');
  const windowRows = uiElement('div', 'docker-window');
  spacer.setAttribute('role', 'presentation');
  windowRows.setAttribute('role', 'presentation');
  const state = widgetState();
  viewport.append(spacer, windowRows, state.element);
  table.append(header, viewport);

  // Details: facts, actions and, for containers, the latest log lines.
  const details = uiElement('section', 'docker-details');
  details.setAttribute('aria-label', 'Selected item');
  const detailHead = uiElement('div', 'docker-detail-head');
  const detailDot = uiElement('span', 'docker-dot');
  const detailName = uiElement('strong');
  const detailState = uiElement('span', 'docker-detail-state');
  detailHead.append(detailDot, detailName, detailState);
  const facts = uiElement('dl', 'docker-facts');
  const actions = uiElement('div', 'docker-actions');
  const shellRow = uiElement('div', 'docker-actions docker-shell');
  const shellSelect = uiSelect('Shell', containerShells.map(shell => [shell, shell]), config.shell, value => { config.shell = value; layoutChanged(); });
  const openShell = button('Open Shell', () => openContainerShell(), 'Open a shell in this container beside the block');
  shellRow.append(shellSelect, openShell);
  const logs = uiElement('div', 'docker-logs');
  const logHead = uiElement('div', 'docker-logs-head');
  const logTitle = uiElement('span', '', 'Logs');
  const logNote = uiElement('span', 'docker-logs-note');
  const logRefresh = iconButton('refresh', 'Read logs again', () => loadLogs());
  logHead.append(logTitle, logNote, logRefresh);
  const logText = uiElement('pre', 'docker-log-text');
  logText.tabIndex = 0;
  logText.setAttribute('aria-label', 'Container logs');
  logs.append(logHead, logText);
  details.append(detailHead, facts, actions, shellRow, logs);
  details.hidden = true;
  body.append(table, details);
  host.append(panel.element, body, status.element);
  pane.append(host);

  let visible = false;
  let lease;
  let notedSecret = false;
  let removeListener;
  let loadToken = 0;
  let logToken = 0;
  let loaded = { containers: false, images: false };
  let problem;
  let data = { containers: [], images: [] };
  let items = [];
  let selected = { containers: undefined, images: undefined };
  const collapsed = new Set();
  const busy = new Set();
  let viewportHeight = 0;
  let focusIndex = -1;
  let frame;
  const pool = [];

  const live = () => visible && !signal.aborted;
  const keyOf = item => item.kind === 'group' ? 'group:' + item.name : config.view === 'images' ? item.row.ref : item.row.id;
  const selectedItem = () => items.find(item => item.kind !== 'group' && keyOf(item) === selected[config.view]);

  function setView(view) {
    if (config.view === view) return;
    config.view = view;
    switcher.set(view);
    search.value = '';
    layoutChanged();
    rebuild(true);
    load(false);
  }

  function columns() {
    const labels = config.view === 'images' ? ['Image', 'ID', 'Size', 'Created'] : ['', 'Name', 'Image', 'Status', 'Ports'];
    header.dataset.view = config.view;
    header.replaceChildren(...labels.map(label => {
      const cell = uiElement('span', '', label);
      cell.setAttribute('role', 'columnheader');
      return cell;
    }));
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    search.placeholder = config.view === 'images' ? 'Repository, tag or ID…' : 'Name, image or port…';
    search.setAttribute('aria-label', config.view === 'images' ? 'Search images' : 'Search containers');
    table.setAttribute('aria-label', config.view === 'images' ? 'Docker images' : 'Docker containers');
    columns();
    if (config.view === 'images') {
      items = data.images
        .filter(row => !query || [row.repository, row.tag, row.id].some(value => value.toLowerCase().includes(query)))
        .sort((a, b) => Number(a.ref === a.id) - Number(b.ref === b.id) || a.repository.localeCompare(b.repository) || a.tag.localeCompare(b.tag))
        .map(row => ({ kind: 'image', row }));
    } else {
      const rows = data.containers
        .filter(row => config.showStopped || ['running', 'restarting', 'paused'].includes(row.state))
        .filter(row => !query || [row.name, row.image, row.ports, row.id, row.compose || ''].some(value => value.toLowerCase().includes(query)))
        .sort((a, b) => (dockerStateOrder[a.state] ?? 9) - (dockerStateOrder[b.state] ?? 9) || a.name.localeCompare(b.name));
      items = [];
      if (config.groupCompose) {
        const groups = new Map();
        for (const row of rows) if (row.compose) groups.set(row.compose, [...(groups.get(row.compose) || []), row]);
        for (const [name, members] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
          const running = members.filter(row => row.state === 'running').length;
          items.push({ kind: 'group', name, count: members.length, running });
          if (!collapsed.has(name)) items.push(...members.map(row => ({ kind: 'container', row, depth: 1 })));
        }
        items.push(...rows.filter(row => !row.compose).map(row => ({ kind: 'container', row, depth: 0 })));
      } else items = rows.map(row => ({ kind: 'container', row, depth: 0 }));
    }
    if (resetScroll) viewport.scrollTop = 0;
    focusIndex = items.findIndex(item => item.kind !== 'group' && keyOf(item) === selected[config.view]);
    spacer.style.height = items.length * dockerRowHeight + 'px';
    table.setAttribute('aria-rowcount', items.length + 1);
    describe(query);
    updateDetails();
    schedule();
  }

  function describe(query) {
    const view = config.view;
    const containers = data.containers;
    const running = containers.filter(row => row.state === 'running').length;
    const text = !loaded[view] || problem ? '' : view === 'images' ? data.images.length + (data.images.length === 1 ? ' image' : ' images')
      : running + ' running · ' + containers.length + ' total';
    if (summary.textContent !== text) summary.textContent = text;
    if (problem) {
      const retry = button('Retry', () => load(true));
      retry.className = 'primary';
      if (problem.code === 'NODOCKER' && remote) {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker CLI not found on ' + remote.name, detail: 'Install Docker on the host, or put docker on the login shell’s PATH, then choose Retry.', actions: [retry] });
      } else if (problem.code === 'NODOCKER') {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker CLI not found', detail: 'Install Docker Desktop or put ' + (platform === 'win32' ? 'docker.exe' : 'docker') + ' on PATH, then restart JovTerm.' });
      } else if (problem.code === 'NODAEMON' && remote) {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker engine unavailable on ' + remote.name, detail: 'Start the engine there, or add this user to the docker group, then choose Retry.', actions: [retry] });
      } else if (problem.code === 'NODAEMON') {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker engine is not running', detail: 'Start Docker Desktop, then choose Retry.', actions: [retry] });
      } else if (remote && !service.info) {
        state.show({ symbol: 'warning', tone: 'error', title: 'Could not connect to ' + remote.name, detail: problem.text, actions: [retry] });
      } else {
        state.show({ symbol: 'warning', tone: 'error', title: 'Docker could not list ' + view, detail: problem.text, actions: [retry] });
      }
    } else if (!loaded[view]) {
      state.show({ symbol: 'docker', tone: 'loading', title: remote && !service.info ? 'Connecting to ' + remote.name + '…' : view === 'images' ? 'Reading images…' : 'Reading containers…' });
    } else if (items.length) {
      state.hide();
    } else if (query) {
      state.show({ symbol: 'search', title: 'No matching ' + view, detail: 'Nothing matches “' + query + '”.', actions: [button('Clear Search', () => { search.value = ''; rebuild(true); search.focus(); })] });
    } else if (view === 'containers' && containers.length && !config.showStopped) {
      state.show({ symbol: 'docker', title: 'No running containers', detail: containers.length + ' stopped ' + (containers.length === 1 ? 'container is' : 'containers are') + ' hidden.',
        actions: [button('Show Stopped', () => { stoppedSwitch.input.checked = config.showStopped = true; layoutChanged(); rebuild(false); })] });
    } else {
      state.show({ symbol: 'docker', title: view === 'images' ? 'No images' : 'No containers',
        detail: view === 'images' ? 'Images you pull or build appear here.' : 'Containers started with docker run or Compose appear here.' });
    }
    header.hidden = !items.length;
  }

  function fact(term, value, mono) {
    if (!value) return;
    const dt = uiElement('dt', '', term);
    const dd = uiElement('dd', mono ? 'mono' : '', value);
    dd.title = value;
    facts.append(dt, dd);
  }

  // The ID copies on click.
  function idFact(text, value, label) {
    const node = button(text, () => copyValue(value, label), 'Copy ' + label);
    node.className = 'docker-copy';
    const dd = uiElement('dd', 'mono');
    dd.append(node);
    facts.append(uiElement('dt', '', 'ID'), dd);
  }

  function actionButton(label, action, title, tone) {
    const node = button(label, action, title || label);
    if (tone) node.className = tone;
    return node;
  }

  let shownKey;
  function updateDetails() {
    const item = selectedItem();
    details.hidden = !item;
    body.classList.toggle('with-details', Boolean(item));
    if (!item) {
      shownKey = undefined;
      return;
    }
    const row = item.row;
    const key = keyOf(item);
    const pending = busy.has(key);
    facts.replaceChildren();
    if (item.kind === 'image') {
      detailDot.dataset.state = 'image';
      detailName.textContent = row.ref;
      detailState.textContent = '';
      fact('Repository', row.repository);
      fact('Tag', row.tag);
      fact('Size', row.size);
      fact('Created', row.created);
      idFact(row.id.replace(/^sha256:/, '').slice(0, 12), row.id, 'image ID');
      actions.replaceChildren(actionButton('Remove…', () => act('remove-image', row.ref, row.ref), 'Remove image (Delete)', 'danger'));
      actions.lastChild.disabled = pending;
      shellRow.hidden = logs.hidden = true;
      shownKey = key;
      return;
    }
    detailDot.dataset.state = row.state;
    detailName.textContent = row.name || row.id.slice(0, 12);
    detailState.textContent = row.status || row.state;
    fact('Image', row.image, true);
    fact('Ports', row.ports, true);
    fact('Command', row.command, true);
    fact('Created', row.created);
    fact('Compose', row.compose);
    idFact(row.id.slice(0, 12), row.id, 'container ID');
    const name = row.name || row.id.slice(0, 12);
    const running = row.state === 'running';
    const paused = row.state === 'paused';
    const list = [];
    if (!running && !paused) list.push(actionButton('Start', () => act('start', row.id, name), 'Start ' + name, 'primary'));
    if (running || paused || row.state === 'restarting') list.push(actionButton('Stop', () => act('stop', row.id, name), 'Stop ' + name));
    if (running || paused) list.push(actionButton('Restart', () => act('restart', row.id, name), 'Restart ' + name));
    if (running) list.push(actionButton('Pause', () => act('pause', row.id, name), 'Pause ' + name));
    if (paused) list.push(actionButton('Resume', () => act('unpause', row.id, name), 'Resume ' + name));
    list.push(actionButton('Remove…', () => act('remove', row.id, name), 'Remove ' + name + ' (Delete)', 'danger'));
    for (const node of list) node.disabled = pending;
    actions.replaceChildren(...list);
    shellRow.hidden = !running;
    openShell.disabled = pending;
    logs.hidden = false;
    if (shownKey !== key) {
      shownKey = key;
      loadLogs();
    }
  }

  function copyValue(value, label) {
    window.jov.writeClipboard(value).then(() => { if (live()) status.set('Copied the ' + label + '.'); }).catch(error => status.set(errorText(error), 'error'));
  }

  async function act(action, id, name) {
    if (busy.has(id) || !live()) return;
    const verbs = { start: 'Starting', stop: 'Stopping', restart: 'Restarting', pause: 'Pausing', unpause: 'Resuming', remove: 'Removing', 'remove-image': 'Removing' };
    const done = { start: 'Started', stop: 'Stopped', restart: 'Restarted', pause: 'Paused', unpause: 'Resumed', remove: 'Removed', 'remove-image': 'Removed' };
    busy.add(id);
    updateDetails();
    if (!action.startsWith('remove')) status.set(verbs[action] + ' ' + name + '…');
    try {
      const applied = await service.action(action, id);
      if (signal.aborted) return;
      if (applied) {
        status.set(done[action] + ' ' + name + '.');
        await load(false);
      } else status.set('');
    } catch (error) {
      if (!signal.aborted) status.set(dockerProblem(error).text, 'error');
    } finally {
      busy.delete(id);
      if (!signal.aborted) updateDetails();
    }
  }

  async function loadLogs() {
    const item = selectedItem();
    const token = ++logToken;
    if (item?.kind !== 'container' || !live()) return;
    logNote.textContent = 'Reading…';
    try {
      const result = await service.logs(item.row.id, config.tail);
      if (token !== logToken || !live()) return;
      logText.textContent = result.text || '';
      logNote.textContent = result.text ? (result.truncated ? 'Last 512 KiB' : 'Last ' + config.tail + ' lines') : 'No output yet';
      logText.scrollTop = logText.scrollHeight;
    } catch (error) {
      if (token !== logToken || !live()) return;
      logText.textContent = '';
      logNote.textContent = dockerProblem(error).text;
    }
  }

  function openContainerShell() {
    const item = selectedItem();
    if (item?.kind !== 'container' || item.row.state !== 'running') return;
    layoutChanged();
    addTerminal(tab, 'horizontal', { profile: 'powershell', ...(remote ? { remote } : {}), container: { id: item.row.id, name: item.row.name || item.row.id.slice(0, 12), shell: config.shell } });
  }

  // This PC or an SSH profile: switching puts a new Docker block in this one's place.
  function connectionMenu(anchor) {
    showConnectionMenu(anchor?.isConnected ? anchor : panel.button, remote, choice => {
      if ((choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
      const { remote: _, ...settings } = config;
      replaceWidget(tab, pane, dockerRecord({ ...settings, ...(choice ? { remote: choice } : {}) }));
    });
  }

  // Reads the list for the current view. Replies for an older request or a hidden block are dropped.
  async function load(manual) {
    if (!live()) return;
    const view = config.view;
    const token = ++loadToken;
    const recovering = Boolean(problem);
    refresh.disabled = true;
    try {
      const rows = view === 'images' ? await service.images() : await service.containers();
      if (token !== loadToken || !live()) return;
      data[view] = rows;
      loaded[view] = true;
      problem = undefined;
      if (manual) status.set('');
      // main starts no events reader on a host that asks for a password, so it would ask again.
      if (remote && service.info?.askedSecret && !notedSecret) {
        notedSecret = true;
        status.set(remote.name + ' asks for a password, so changes made elsewhere show on Refresh.');
      }
      // The events reader stops with the engine; take the lease again once Docker answers.
      if (recovering && lease) service.subscribe(lease).catch(() => {});
    } catch (error) {
      if (token !== loadToken || !live()) return;
      problem = dockerProblem(error);
      status.set('');
      data = { containers: [], images: [] };
      loaded = { containers: false, images: false };
    } finally {
      if (token === loadToken) refresh.disabled = false;
    }
    rebuild(false);
    if (manual && config.view === 'containers' && selectedItem()) loadLogs();
  }

  function choose(index, scroll) {
    const item = items[index];
    if (!item) return;
    selected[config.view] = item.kind === 'group' ? selected[config.view] : keyOf(item);
    focusIndex = index;
    if (scroll) {
      const top = index * dockerRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + dockerRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + dockerRowHeight - viewportHeight;
    }
    updateDetails();
    schedule();
  }

  function toggleGroup(name) {
    if (collapsed.has(name)) collapsed.delete(name);
    else collapsed.add(name);
    rebuild(false);
  }

  function draw() {
    frame = undefined;
    if (!visible) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / dockerRowHeight) - 3);
    const count = Math.max(0, Math.min(items.length - first, Math.ceil(viewportHeight / dockerRowHeight) + 7));
    windowRows.style.transform = 'translateY(' + first * dockerRowHeight + 'px)';
    table.removeAttribute('aria-activedescendant');
    const current = selected[config.view];
    for (let i = 0; i < count; i++) {
      if (!pool[i]) {
        const node = uiElement('div', 'docker-columns docker-row');
        node.setAttribute('role', 'row');
        node.addEventListener('click', () => {
          const index = Number(node.dataset.index);
          if (items[index]?.kind === 'group') toggleGroup(items[index].name);
          choose(index);
          table.focus({ preventScroll: true });
        });
        windowRows.append(node);
        pool.push(node);
      }
      const index = first + i;
      const item = items[index];
      const node = pool[i];
      node.hidden = false;
      node.dataset.index = index;
      node.dataset.kind = item.kind;
      node.dataset.view = config.view;
      node.id = pane.dataset.id + '-docker-row-' + index;
      node.setAttribute('aria-rowindex', index + 2);
      const isSelected = item.kind !== 'group' && keyOf(item) === current;
      const isFocused = index === focusIndex;
      node.setAttribute('aria-selected', String(isSelected));
      node.classList.toggle('focused', isFocused && !isSelected);
      if (isSelected || (isFocused && item.kind === 'group')) table.setAttribute('aria-activedescendant', node.id);
      node.replaceChildren(...cells(item));
    }
    for (let i = count; i < pool.length; i++) pool[i].hidden = true;
  }

  function cell(text, className) {
    const node = uiElement('span', className || '', text);
    node.setAttribute('role', 'gridcell');
    if (text) node.title = text;
    return node;
  }

  function cells(item) {
    if (item.kind === 'group') {
      const chevron = icon('chevron');
      chevron.classList.add('docker-chevron');
      const label = cell('', 'docker-group');
      label.append(chevron, icon('stack'), uiElement('span', '', item.name), uiElement('small', '', item.running + ' of ' + item.count + ' running'));
      label.setAttribute('aria-expanded', String(!collapsed.has(item.name)));
      return [label];
    }
    if (item.kind === 'image') {
      const { row } = item;
      const name = row.repository === '<none>' ? '<none>' : row.repository + (row.tag && row.tag !== '<none>' ? ':' + row.tag : '');
      return [cell(name, 'docker-name'), cell(row.id.replace(/^sha256:/, '').slice(0, 12), 'mono'), cell(row.size, 'mono'), cell(row.created)];
    }
    const { row, depth } = item;
    const dot = cell('', 'docker-dot');
    dot.dataset.state = row.state;
    dot.title = row.state;
    const name = cell(row.name || row.id.slice(0, 12), 'docker-name');
    name.style.setProperty('--docker-depth', depth);
    return [dot, name, cell(row.image, 'mono'), cell(row.status), cell(row.ports, 'mono')];
  }

  function schedule() {
    if (visible && frame == null) frame = requestAnimationFrame(draw);
  }

  const observer = new ResizeObserver(([entry]) => { viewportHeight = entry.contentRect.height; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  table.addEventListener('keydown', event => {
    if (event.target !== table) return;
    const current = focusIndex >= 0 ? focusIndex : items.findIndex(item => item.kind !== 'group' && keyOf(item) === selected[config.view]);
    const item = items[current];
    if ((event.key === 'Enter' || event.key === ' ') && item?.kind === 'group') {
      event.preventDefault();
      return toggleGroup(item.name);
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (item?.kind === 'group' && collapsed.has(item.name) === (event.key === 'ArrowRight')) toggleGroup(item.name);
      return event.preventDefault();
    }
    if (event.key === 'Delete' && item && item.kind !== 'group') {
      event.preventDefault();
      return config.view === 'images' ? act('remove-image', item.row.ref, item.row.ref) : act('remove', item.row.id, item.row.name || item.row.id.slice(0, 12));
    }
    const page = Math.max(1, Math.floor(viewportHeight / dockerRowHeight));
    const indices = { ArrowDown: current + 1, ArrowUp: current < 0 ? 0 : current - 1, Home: 0, End: items.length - 1, PageUp: current - page, PageDown: current + page };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    choose(Math.min(items.length - 1, Math.max(0, indices[event.key])), true);
  });
  search.addEventListener('input', () => rebuild(true));
  search.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      table.focus();
      if (focusIndex < 0) choose(0, true);
    }
  });
  pane.addEventListener('keydown', event => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const view = { 1: 'containers', 2: 'images' }[chordKey(event)];
    if (!view) return;
    event.preventDefault();
    setView(view);
  });
  pane.addEventListener('docker-command', event => {
    if (['containers', 'images'].includes(event.detail)) setView(event.detail);
    table.focus({ preventScroll: true });
  });

  function subscribe() {
    lease = crypto.randomUUID();
    removeListener = window.jov.onDockerChanged(key => { if (key === service.key) load(false); });
    service.subscribe(lease).catch(() => {});
  }

  function unsubscribe() {
    removeListener?.();
    removeListener = undefined;
    if (lease) window.jov.dockerUnsubscribe(lease).catch(() => {});
    lease = undefined;
  }

  rebuild(false);
  return {
    resume() {
      if (visible || signal.aborted) return;
      visible = true;
      observer.observe(viewport);
      subscribe();
      load(false);
      schedule();
    },
    suspend() {
      if (!visible) return;
      visible = false;
      loadToken++;
      logToken++;
      panel.close();
      observer.disconnect();
      cancelAnimationFrame(frame);
      frame = undefined;
      unsubscribe();
    },
    focus: () => table.focus({ preventScroll: true }),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      visible = false;
      observer.disconnect();
      cancelAnimationFrame(frame);
      unsubscribe();
    },
  };
}
