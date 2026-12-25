'use strict';

// Docker block: containers, images, volumes and networks through the Docker CLI service in src/main/docker.js, on this PC or on
// an SSH host (the CLI there, one ssh process per command). It reads only while visible; one shared
// `docker events` reader per engine in main refreshes it, and nothing polls.
const dockerRowHeight = 28;
const dockerViews = [['containers', 'Containers', 'Containers', 'docker.containers'], ['images', 'Images', 'Images', 'docker.images'],
  ['volumes', 'Volumes', 'Volumes', 'docker.volumes'], ['networks', 'Networks', 'Networks', 'docker.networks']];
const dockerViewNames = dockerViews.map(([view]) => view);
const dockerNetworkDrivers = ['bridge', 'overlay', 'macvlan', 'ipvlan'];
const dockerLogTails = [100, 300, 1000, 5000];
const dockerStateOrder = { running: 0, restarting: 1, paused: 2, created: 3, exited: 4, dead: 5 };
const dockerSizeUnits = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };

// Docker prints sizes as text ("12.3MiB", "1.5GB"); this reads them back to bytes, or NaN.
function dockerBytes(text) {
  const match = /^([\d.]+)\s*([a-z]+)$/i.exec(String(text || '').trim());
  const unit = match && dockerSizeUnits[match[2].toLowerCase()];
  return unit ? Number(match[1]) * unit : NaN;
}

// Sums in the units Docker prints for memory.
function dockerSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  const mib = bytes / 1024 ** 2;
  return mib < 1024 ? (mib < 100 ? mib.toFixed(1) : Math.round(mib)) + 'MiB' : (mib / 1024).toFixed(2) + 'GiB';
}

const dockerPercent = value => (Number.isFinite(value) ? (value < 10 ? value.toFixed(1) : Math.round(value)) + '%' : '');

function registerDockerWidget() {
  registerWidget('docker', {
    label: 'Docker', short: 'docker', icon: 'docker', contexts: ['local', 'ssh'], settings: true,
    contextFor: fileContext,
    heading: config => [config.remote ? 'Docker · ' + config.remote.name : config.context ? 'Docker · ' + config.context : 'Docker', 'docker'],
    validate: config => ({
      ...(sshRemote(config?.remote) ? { remote: sshRemote(config.remote) } : {}),
      // A Docker context of this PC's CLI: another engine, such as a remote TCP or TLS daemon.
      ...(!sshRemote(config?.remote) && dockerContextName(config?.context) ? { context: config.context } : {}),
      view: dockerViewNames.includes(config?.view) ? config.view : 'containers',
      showStopped: config?.showStopped !== false,
      groupCompose: config?.groupCompose !== false,
      stats: config?.stats !== false,
      shell: containerShells.includes(config?.shell) ? config.shell : 'sh',
      tail: dockerLogTails.includes(config?.tail) ? config.tail : 300,
      // The last build folder and tag. Build arguments are never saved: they can hold secrets.
      ...(dockerBuildText(config?.buildDir, 4096) ? { buildDir: dockerBuildText(config.buildDir, 4096) } : {}),
      ...(dockerBuildText(config?.buildTag, 255) ? { buildTag: dockerBuildText(config.buildTag, 255) } : {}),
    }),
    create: initializeDocker,
    launch: () => openDockerWidget(active),
  });
}

const dockerBuildText = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\0-\x1f]/.test(value) ? value.trim() : '';

function dockerRecord(config) {
  const validated = widgetRegistry.get('docker').validate(config);
  return widgetRecord('docker', validated, fileContext(validated));
}

function openDockerWidget(tab, view, remote, context) {
  return addWidget(tab, dockerRecord({ ...(view ? { view } : {}), ...(remote ? { remote } : {}), ...(context ? { context } : {}) }));
}

// The engine a block talks to. On this PC calls go straight to main; on an SSH host each call first opens
// this block's lease on the host (once), and the lease ends with the block. `key` names the engine in
// change events: 'local' or the host's key.
function dockerService(remote, signal, context) {
  if (!remote) {
    // This PC's default engine, or one of its CLI's Docker contexts.
    const target = context ? { context } : null;
    return {
      key: context ? 'context:' + context : 'local', remote: null, context, connect: async () => null,
      containers: () => window.jov.dockerContainers(target), images: () => window.jov.dockerImages(target),
      volumes: () => window.jov.dockerVolumes(target), networks: () => window.jov.dockerNetworks(target), volumeSizes: () => window.jov.dockerVolumeSizes(target),
      create: (kind, name, options) => window.jov.dockerCreate(target, kind, name, options), prune: kind => window.jov.dockerPrune(target, kind),
      action: (action, id) => window.jov.dockerAction(target, action, id), logs: (id, tail) => window.jov.dockerLogs(target, id, tail),
      compose: (action, project) => window.jov.dockerCompose(target, action, project), pull: (lease, ref) => window.jov.dockerPull(target, lease, ref),
      build: (lease, request) => window.jov.dockerBuild(target, lease, request),
      subscribe: lease => window.jov.dockerSubscribe(lease, target), usage: lease => window.jov.dockerStatsSubscribe(lease, target),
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
    volumes: async () => { await service.connect(); return window.jov.dockerVolumes(lease); },
    networks: async () => { await service.connect(); return window.jov.dockerNetworks(lease); },
    volumeSizes: async () => { await service.connect(); return window.jov.dockerVolumeSizes(lease); },
    create: async (kind, name, options) => { await service.connect(); return window.jov.dockerCreate(lease, kind, name, options); },
    prune: async kind => { await service.connect(); return window.jov.dockerPrune(lease, kind); },
    action: async (action, id) => { await service.connect(); return window.jov.dockerAction(lease, action, id); },
    logs: async (id, tail) => { await service.connect(); return window.jov.dockerLogs(lease, id, tail); },
    compose: async (action, project) => { await service.connect(); return window.jov.dockerCompose(lease, action, project); },
    pull: async (pullLease, ref) => { await service.connect(); return window.jov.dockerPull(lease, pullLease, ref); },
    build: async (buildLease, request) => { await service.connect(); return window.jov.dockerBuild(lease, buildLease, request); },
    subscribe: async subscription => { await service.connect(); return window.jov.dockerSubscribe(subscription, lease); },
    usage: async subscription => { await service.connect(); return window.jov.dockerStatsSubscribe(subscription, lease); },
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

// Docker reports errors as text; main prefixes the ones it can name.
function dockerProblem(error) {
  const text = errorText(error);
  const code = /^(NODOCKER|NODAEMON|NOCOMPOSE|NOCONTEXT|STOPPED|NOCONTAINER|NOSHELL): /.exec(text)?.[1];
  return { code, text: code ? text.slice(code.length + 2) : text };
}

function initializeDocker({ tab, pane, record, signal }) {
  const config = record.config;
  const remote = config.remote;
  const context = config.context;
  const service = dockerService(remote, signal, context);
  pane.classList.add('docker-block');
  const host = uiElement('div', 'docker-widget');
  const panel = widgetPanel(pane, 'Docker settings');
  const status = widgetStatus();
  const summary = pane.querySelector('.pane-meta');

  const switcher = uiSegmented('Docker view', dockerViews, config.view, value => setView(value));
  // In a narrow block the views show as icons; the label stays as the accessible name.
  const viewIcons = { containers: 'docker', images: 'stack', volumes: 'volume', networks: 'network' };
  for (const node of switcher.querySelectorAll('button')) {
    const label = uiElement('span', 'docker-view-label', node.textContent);
    node.replaceChildren(icon(viewIcons[node.dataset.value]), label);
  }
  const searchField = uiSearch({ name: 'docker-search' });
  const search = searchField.input;
  // Over SSH or on a Docker context a chip names the engine; on This PC the connection choice is a plain header tool.
  const connection = remote ? connectionChip(remote, chip => connectionMenu(chip)) : context ? contextChip() : toolButton('laptop', 'Connection: This PC', () => connectionMenu());
  if (remote || context) pane.querySelector('.pane-title').after(connection, switcher, searchField);
  else pane.querySelector('.pane-title').after(switcher, searchField);
  const refresh = toolButton('refresh', 'Refresh', () => load(true));
  const pullTool = toolButton('fetch', 'Pull Image…', () => showPull());
  const createTool = toolButton('plus', 'New Volume…', () => showCreate());
  const buildTool = toolButton('build', 'Build Image…', () => showBuild());
  paneTools(pane).append(pullTool, buildTool, createTool, ...(remote || context ? [] : [connection]), refresh, panel.button);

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
  const usageSwitch = uiSwitch('Show resource usage', config.stats, value => {
    config.stats = value;
    layoutChanged();
    syncUsage();
    rebuild(false);
  }, 'CPU and memory of running containers, read while this block is in view.');
  panel.element.append(stoppedSwitch, composeSwitch, usageSwitch,
    uiActions(button('Connection…', () => connectionMenu(panel.button), 'This PC, an SSH profile or a Docker context')),
    uiSetting('Clean up', uiActions(
      Object.assign(button('Prune Volumes…', () => prune('volumes'), 'Remove every volume no container uses'), { className: 'danger' }),
      Object.assign(button('Prune Networks…', () => prune('networks'), 'Remove every network no container is attached to'), { className: 'danger' }),
      Object.assign(button('Prune Images…', () => prune('images'), 'Remove untagged images no container uses'), { className: 'danger' }))),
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
  const usageFacts = uiElement('dl', 'docker-facts docker-usage');
  usageFacts.setAttribute('aria-label', 'Resource usage');
  const actions = uiElement('div', 'docker-actions');
  const shellRow = uiElement('div', 'docker-actions docker-shell');
  const shellSelect = uiSelect('Shell', containerShells.map(shell => [shell, shell]), config.shell, value => { config.shell = value; layoutChanged(); });
  const openShell = button('Open Shell', () => openContainerShell(), 'Open a shell in this container beside the block');
  // A saved command that runs in this container, with the shell chosen here.
  const newCommand = button('New Command…', () => {
    const item = selectedItem();
    if (item?.kind !== 'container') return;
    openCommands({ name: item.row.name, container: { id: item.row.name || item.row.id, shell: config.shell, ...(context ? { context } : {}) }, ...(remote ? { remote } : {}) });
  }, 'Save a command that runs in this container');
  const browseFiles = button('Browse Files', () => openContainerFiles(), 'Show the files in this container beside the block');
  shellRow.append(shellSelect, openShell, browseFiles, newCommand);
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
  details.append(detailHead, facts, usageFacts, actions, shellRow, logs);
  details.hidden = true;
  body.append(table, details);

  // Pull Image: a bar over the images list. One pull at a time per block; Cancel stops the CLI.
  const pullBar = uiElement('form', 'docker-pull');
  pullBar.setAttribute('aria-label', 'Pull image');
  const pullInput = uiElement('input');
  pullInput.name = 'docker-pull';
  pullInput.autocomplete = 'off';
  pullInput.spellcheck = false;
  pullInput.placeholder = 'Image, such as nginx:latest';
  pullInput.setAttribute('aria-label', 'Image to pull');
  const pullButton = button('Pull', () => {}, 'Pull this image' + (remote ? ' on ' + remote.name : ''));
  pullButton.type = 'submit';
  pullButton.className = 'primary';
  const pullCancel = Object.assign(button('Cancel', () => cancelPull(), 'Stop pulling'), { className: 'quiet' });
  const pullClose = iconButton('close', 'Close', () => hidePull());
  const pullNote = uiElement('span', 'docker-pull-note');
  pullNote.setAttribute('role', 'status');
  pullBar.append(icon('fetch'), pullInput, pullButton, pullCancel, pullNote, pullClose);
  pullBar.hidden = true;
  pullCancel.hidden = true;
  pullBar.addEventListener('submit', event => { event.preventDefault(); startPull(pullInput.value.trim()); });
  pullBar.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (pulling) cancelPull();
    else hidePull();
  });
  // New Volume / New Network: a bar over those lists, shaped like the pull bar.
  const createBar = uiElement('form', 'docker-pull docker-create');
  const createInput = uiElement('input');
  createInput.name = 'docker-create';
  createInput.autocomplete = 'off';
  createInput.spellcheck = false;
  const driverSelect = uiSelect('Driver', dockerNetworkDrivers.map(driver => [driver, driver]), 'bridge', () => {});
  const subnetInput = uiElement('input');
  subnetInput.name = 'docker-subnet';
  subnetInput.autocomplete = 'off';
  subnetInput.spellcheck = false;
  subnetInput.placeholder = 'Subnet (optional)';
  subnetInput.setAttribute('aria-label', 'Subnet');
  const createButton = button('Create', () => {}, 'Create');
  createButton.type = 'submit';
  createButton.className = 'primary';
  const createNote = uiElement('span', 'docker-pull-note');
  createNote.setAttribute('role', 'status');
  let createIcon = icon('volume');
  createBar.append(createIcon, createInput, driverSelect, subnetInput, createButton, createNote, iconButton('close', 'Close', () => hideCreate()));
  createBar.hidden = true;
  createBar.addEventListener('submit', event => { event.preventDefault(); create(); });
  createBar.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    hideCreate();
  });
  // Build Image: folder (a granted folder here, a path on an SSH host), tag, optional Dockerfile and
  // build arguments; progress in the note, the end of the log under the bar.
  const buildBar = uiElement('form', 'docker-pull docker-build');
  buildBar.setAttribute('aria-label', 'Build image');
  const buildRow = uiElement('div', 'docker-build-row');
  const buildDir = uiElement('input');
  buildDir.name = 'docker-build-dir';
  buildDir.autocomplete = 'off';
  buildDir.spellcheck = false;
  buildDir.placeholder = remote ? 'Folder on ' + remote.name + ', such as /srv/app' : 'Folder with a Dockerfile';
  buildDir.setAttribute('aria-label', 'Build folder');
  buildDir.readOnly = !remote;
  buildDir.value = config.buildDir || '';
  if (config.buildDir) buildDir.dataset.tooltip = config.buildDir;
  const browse = button('Browse…', () => chooseBuildFolder(), 'Choose the folder to build');
  browse.hidden = Boolean(remote);
  const buildTag = uiElement('input');
  buildTag.name = 'docker-build-tag';
  buildTag.autocomplete = 'off';
  buildTag.spellcheck = false;
  buildTag.placeholder = 'Tag, such as myapp:dev';
  buildTag.setAttribute('aria-label', 'Image tag');
  buildTag.value = config.buildTag || '';
  const buildFile = uiElement('input');
  buildFile.name = 'docker-build-file';
  buildFile.autocomplete = 'off';
  buildFile.spellcheck = false;
  buildFile.placeholder = 'Dockerfile';
  buildFile.setAttribute('aria-label', 'Dockerfile, relative to the folder (optional)');
  const buildButton = button('Build', () => {}, 'Build this image' + (remote ? ' on ' + remote.name : ''));
  buildButton.type = 'submit';
  buildButton.className = 'primary';
  const buildCancel = Object.assign(button('Cancel', () => cancelBuild(), 'Stop the build'), { className: 'quiet' });
  buildCancel.hidden = true;
  const argsToggle = toolButton('options', 'Build arguments', () => {
    buildArgs.hidden = !buildArgs.hidden;
    argsToggle.setAttribute('aria-pressed', String(!buildArgs.hidden));
    if (!buildArgs.hidden) buildArgs.focus();
  }, false);
  const logToggle = toolButton('console', 'Build log', () => {
    buildLog.hidden = !buildLog.hidden;
    logToggle.setAttribute('aria-pressed', String(!buildLog.hidden));
  }, false);
  logToggle.hidden = true;
  const buildClose = iconButton('close', 'Close', () => hideBuild());
  buildRow.append(icon('build'), buildDir, browse, buildTag, buildFile, argsToggle, buildButton, buildCancel, logToggle, buildClose);
  const buildArgs = uiElement('textarea', 'docker-build-args');
  buildArgs.name = 'docker-build-args';
  buildArgs.rows = 3;
  buildArgs.spellcheck = false;
  buildArgs.placeholder = 'NAME=value, one per line. Not saved.';
  buildArgs.setAttribute('aria-label', 'Build arguments');
  buildArgs.hidden = true;
  const buildNote = uiElement('span', 'docker-pull-note docker-build-note');
  buildNote.setAttribute('role', 'status');
  const buildLog = uiElement('pre', 'docker-build-log');
  buildLog.tabIndex = 0;
  buildLog.setAttribute('aria-label', 'Build log');
  buildLog.hidden = true;
  buildBar.append(buildRow, buildArgs, buildNote, buildLog);
  buildBar.hidden = true;
  buildBar.addEventListener('submit', event => { event.preventDefault(); startBuild(); });
  buildBar.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (building) cancelBuild();
    else hideBuild();
  });
  host.append(panel.element, pullBar, buildBar, createBar, body, status.element);
  pane.append(host);

  let visible = false;
  let lease;
  let notedSecret = false;
  let removeListener;
  let loadToken = 0;
  let logToken = 0;
  const emptyData = () => ({ containers: [], images: [], volumes: [], networks: [] });
  const notLoaded = () => ({ containers: false, images: false, volumes: false, networks: false });
  let loaded = notLoaded();
  let problem;
  let data = emptyData();
  let items = [];
  let selected = { containers: undefined, images: undefined, volumes: undefined, networks: undefined };
  const collapsed = new Set();
  const busy = new Set();
  let viewportHeight = 0;
  const hover = glideHover(viewport, spacer, dockerRowHeight, () => items.length);
  let focusIndex = -1;
  let frame;
  const pool = [];
  // Resource usage by container id, from the engine's shared stats stream while this block shows it.
  let usageLease;
  let usage = new Map();
  let usageUnavailable = false;
  let removeUsageListener;
  let composeMissing = false;
  let pullOpen = false;
  let pulling;
  let buildOpen = false;
  let building;
  let createOpen = false;
  let creating = false;
  // Volume sizes, measured on request only.
  let volumeSizes;
  let measuring = false;
  const removeJobListener = window.jov.onDockerJobProgress((id, line) => {
    if (signal.aborted) return;
    if (id === pulling?.lease) pullNote.textContent = line;
    if (id === building?.lease) buildNote.textContent = line;
  });

  const live = () => visible && !signal.aborted;
  const keyOf = item => item.kind === 'group' ? 'group:' + item.name : item.kind === 'image' ? item.row.ref
    : item.kind === 'volume' || item.kind === 'network' ? item.row.name : item.row.id;
  const nouns = { containers: 'container', images: 'image', volumes: 'volume', networks: 'network' };
  const selectedItem = () => items.find(item => keyOf(item) === selected[config.view]);
  const usageShown = () => config.stats && !usageUnavailable && config.view === 'containers';

  function setView(view) {
    if (config.view === view) return;
    config.view = view;
    switcher.set(view);
    search.value = '';
    if (createOpen && view !== 'volumes' && view !== 'networks') hideCreate(false);
    else if (createOpen) prepareCreate();
    layoutChanged();
    syncUsage();
    rebuild(true);
    load(false);
  }

  function columns() {
    const labels = config.view === 'images' ? ['Image', 'ID', 'Size', 'Created']
      : config.view === 'volumes' ? ['Name', 'Driver', 'Used by', 'Mount point']
      : config.view === 'networks' ? ['Name', 'Driver', 'Subnet', 'Containers']
      : usageShown() ? ['', 'Name', 'Image', 'Status', 'CPU', 'Memory', 'Ports'] : ['', 'Name', 'Image', 'Status', 'Ports'];
    header.dataset.view = config.view;
    header.dataset.usage = String(usageShown());
    header.replaceChildren(...labels.map(label => {
      const cell = uiElement('span', '', label);
      cell.setAttribute('role', 'columnheader');
      return cell;
    }));
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    const view = config.view;
    search.placeholder = { images: 'Repository, tag or ID…', volumes: 'Name, driver or container…', networks: 'Name, driver or subnet…' }[view] || 'Name, image or port…';
    search.setAttribute('aria-label', 'Search ' + view);
    table.setAttribute('aria-label', 'Docker ' + view);
    columns();
    pullBar.hidden = !pullOpen || view !== 'images';
    buildBar.hidden = !buildOpen || view !== 'images';
    createTool.hidden = view !== 'volumes' && view !== 'networks';
    const createLabel = view === 'networks' ? 'New Network…' : 'New Volume…';
    createTool.setAttribute('aria-label', createLabel);
    createTool.dataset.tooltip = createLabel;
    const matches = values => !query || values.some(value => String(value || '').toLowerCase().includes(query));
    if (view === 'volumes') {
      items = data.volumes.filter(row => matches([row.name, row.driver, row.mountpoint, ...row.users]))
        .sort((a, b) => Number(!a.users.length) - Number(!b.users.length) || a.name.localeCompare(b.name))
        .map(row => ({ kind: 'volume', row }));
    } else if (view === 'networks') {
      items = data.networks.filter(row => matches([row.name, row.driver, row.subnet, row.id, ...row.containers.map(entry => entry.name)]))
        .sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.name.localeCompare(b.name))
        .map(row => ({ kind: 'network', row }));
    } else if (view === 'images') {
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
          items.push({ kind: 'group', name, count: members.length, running, members, row: members.find(row => row.composeFiles?.length) || members[0] });
          if (!collapsed.has(name)) items.push(...members.map(row => ({ kind: 'container', row, depth: 1 })));
        }
        items.push(...rows.filter(row => !row.compose).map(row => ({ kind: 'container', row, depth: 0 })));
      } else items = rows.map(row => ({ kind: 'container', row, depth: 0 }));
    }
    if (resetScroll) viewport.scrollTop = 0;
    focusIndex = items.findIndex(item => keyOf(item) === selected[config.view]);
    spacer.style.height = items.length * dockerRowHeight + 'px';
    hover.refresh();
    table.setAttribute('aria-rowcount', items.length + 1);
    describe(query);
    updateDetails();
    schedule();
  }

  function describe(query) {
    const view = config.view;
    const containers = data.containers;
    const running = containers.filter(row => row.state === 'running').length;
    const count = data[view].length;
    const text = !loaded[view] || problem ? '' : view === 'containers' ? running + ' running · ' + containers.length + ' total'
      : count + ' ' + nouns[view] + (count === 1 ? '' : 's');
    if (summary.textContent !== text) summary.textContent = text;
    if (problem) {
      const retry = button('Retry', () => load(true));
      retry.className = 'primary';
      if (problem.code === 'NODOCKER' && remote) {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker CLI not found on ' + remote.name, detail: 'Install Docker on the host, or put docker on the login shell’s PATH, then choose Retry.', actions: [retry] });
      } else if (problem.code === 'NODOCKER') {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker CLI not found', detail: 'Install Docker Desktop or put ' + (platform === 'win32' ? 'docker.exe' : 'docker') + ' on PATH, then restart JovTerm.' });
      } else if (problem.code === 'NOCONTEXT') {
        const local = button('Use This PC', () => connectionMenuChoice());
        local.className = 'primary';
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker context ' + context + ' not found', detail: 'Create it with docker context create, or switch this block to This PC.',
          actions: [local, button('Retry', () => load(true))] });
      } else if (problem.code === 'NODAEMON' && context) {
        state.show({ symbol: 'docker', tone: 'error', title: 'Engine of context ' + context + ' unreachable', detail: problem.text.replace(/^The Docker engine on context \S+ is not running, or this user cannot reach it\. /, ''), actions: [retry] });
      } else if (problem.code === 'NODAEMON' && remote) {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker engine unavailable on ' + remote.name, detail: 'Start the engine there, or add this user to the docker group, then choose Retry.', actions: [retry] });
      } else if (problem.code === 'NODAEMON' && /^This user may not/.test(problem.text)) {
        state.show({ symbol: 'docker', tone: 'error', title: 'No access to the Docker engine', detail: problem.text, actions: [retry] });
      } else if (problem.code === 'NODAEMON') {
        state.show({ symbol: 'docker', tone: 'error', title: 'Docker engine is not running', detail: 'Start Docker Desktop, then choose Retry.', actions: [retry] });
      } else if (remote && !service.info) {
        state.show({ symbol: 'warning', tone: 'error', title: 'Could not connect to ' + remote.name, detail: problem.text, actions: [retry] });
      } else {
        state.show({ symbol: 'warning', tone: 'error', title: 'Docker could not list ' + view, detail: problem.text, actions: [retry] });
      }
    } else if (!loaded[view]) {
      state.show({ symbol: 'docker', tone: 'loading', title: remote && !service.info ? 'Connecting to ' + remote.name + '…' : 'Reading ' + view + '…' });
    } else if (items.length) {
      state.hide();
    } else if (query) {
      state.show({ symbol: 'search', title: 'No matching ' + view, detail: 'Nothing matches “' + query + '”.', actions: [button('Clear Search', () => { search.value = ''; rebuild(true); search.focus(); })] });
    } else if (view === 'containers' && containers.length && !config.showStopped) {
      state.show({ symbol: 'docker', title: 'No running containers', detail: containers.length + ' stopped ' + (containers.length === 1 ? 'container is' : 'containers are') + ' hidden.',
        actions: [button('Show Stopped', () => { stoppedSwitch.input.checked = config.showStopped = true; layoutChanged(); rebuild(false); })] });
    } else {
      const empty = {
        containers: 'Containers started with docker run or Compose appear here.', images: 'Images you pull or build appear here.',
        volumes: 'Named volumes that containers keep data in appear here.', networks: 'Networks that containers connect through appear here.',
      };
      const actions = view === 'volumes' ? [button('New Volume…', () => showCreate())] : view === 'networks' ? [button('New Network…', () => showCreate())] : [];
      state.show({ symbol: view === 'volumes' ? 'volume' : view === 'networks' ? 'network' : 'docker', title: 'No ' + view, detail: empty[view], actions });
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
    if (item.kind === 'group') return projectDetails(item, key, pending);
    if (item.kind === 'volume' || item.kind === 'network') return resourceDetails(item, key, pending);
    if (item.kind === 'image') {
      detailDot.dataset.state = 'image';
      detailName.textContent = row.ref;
      detailState.textContent = '';
      fact('Repository', row.repository);
      fact('Tag', row.tag);
      fact('Size', row.size);
      fact('Created', row.created);
      idFact(row.id.replace(/^sha256:/, '').slice(0, 12), row.id, 'image ID');
      const list = [];
      if (row.ref !== row.id) list.push(actionButton('Pull Again', () => startPull(row.ref), 'Pull the latest ' + row.ref));
      list.push(actionButton('Remove…', () => act('remove-image', row.ref, row.ref), 'Remove image (Delete)', 'danger'));
      list.at(-1).disabled = pending;
      if (list.length > 1) list[0].disabled = Boolean(pulling);
      actions.replaceChildren(...list);
      usageFacts.hidden = shellRow.hidden = logs.hidden = true;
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
    openShell.disabled = browseFiles.disabled = newCommand.disabled = pending;
    logs.hidden = false;
    updateUsage();
    if (shownKey !== key) {
      shownKey = key;
      loadLogs();
    }
  }

  // A volume or network: what it is, who uses it, and removal.
  function resourceDetails(item, key, pending) {
    const { row } = item;
    detailDot.dataset.state = item.kind;
    detailName.textContent = row.name;
    const list = [];
    if (item.kind === 'volume') {
      detailState.textContent = row.users.length ? 'In use' : 'Unused';
      fact('Driver', row.driver);
      fact('Scope', row.scope);
      fact('Mount point', row.mountpoint, true);
      fact('Used by', row.users.join(', '));
      const project = row.labels['com.docker.compose.project'];
      fact('Compose', project);
      const size = volumeSizes?.[row.name];
      if (size) fact('Size', size, true);
      else {
        const measure = button(measuring ? 'Measuring…' : 'Measure', () => measureVolumes(), 'Measure every volume. Docker walks each one, so this can take a while.');
        measure.className = 'docker-copy';
        measure.disabled = measuring;
        const dd = uiElement('dd');
        dd.append(measure);
        facts.append(uiElement('dt', '', 'Size'), dd);
      }
      list.push(actionButton('Remove…', () => act('remove-volume', row.name, 'volume ' + row.name), 'Remove ' + row.name + ' and its data (Delete)', 'danger'));
    } else {
      detailState.textContent = row.builtin ? 'Built in' : row.internal ? 'Internal' : '';
      fact('Driver', row.driver);
      fact('Scope', row.scope);
      fact('Subnet', row.subnet, true);
      fact('Gateway', row.gateway, true);
      fact('Containers', row.containers.map(entry => entry.name + (entry.address ? ' (' + entry.address + ')' : '')).join(', '));
      idFact(row.id.slice(0, 12), row.id, 'network ID');
      if (!row.builtin) list.push(actionButton('Remove…', () => act('remove-network', row.name, 'network ' + row.name), 'Remove ' + row.name + ' (Delete)', 'danger'));
      else list.push(uiElement('span', 'docker-note', 'Docker’s own network; it cannot be removed.'));
    }
    for (const node of list) node.disabled = pending;
    actions.replaceChildren(...list);
    usageFacts.hidden = shellRow.hidden = logs.hidden = true;
    shownKey = key;
  }

  async function measureVolumes() {
    if (measuring || !live()) return;
    measuring = true;
    updateDetails();
    status.set('Measuring volumes…');
    try {
      volumeSizes = await service.volumeSizes();
      if (!signal.aborted) status.set('');
    } catch (error) {
      if (!signal.aborted) status.set(dockerProblem(error).text, 'error');
    } finally {
      measuring = false;
      if (!signal.aborted) updateDetails();
    }
  }

  // A Compose project: its folder and files from the labels, and actions on the whole project.
  function projectDetails(item, key, pending) {
    const { row, members, running, count } = item;
    detailDot.dataset.state = running ? 'running' : 'exited';
    detailName.textContent = item.name;
    detailState.textContent = running + ' of ' + count + ' running';
    fact('Folder', row.composeDir, true);
    const files = row.composeFiles || [];
    if (files.length) fact(files.length === 1 ? 'File' : 'Files', files.map(file => file.split(/[\\/]/).pop()).join(', '), true);
    if (files.length) facts.lastChild.title = files.join('\n');
    fact('Containers', members.map(member => member.name).join(', '));
    const label = 'project ' + item.name;
    const list = [];
    if (composeMissing) {
      actions.replaceChildren(uiElement('span', 'docker-note', 'Install the Docker Compose plugin' + (remote ? ' on ' + remote.name : '') + ' to act on the project.'));
    } else {
      if (files.length && running < count) list.push(actionButton('Up', () => act('up', key, label, () => service.compose('up', item.name)), 'Create and start ' + item.name + ' from ' + files.join(', '), 'primary'));
      if (running < count) list.push(actionButton('Start', () => act('start', key, label, () => service.compose('start', item.name)), 'Start the stopped containers of ' + item.name, files.length ? '' : 'primary'));
      if (running) list.push(actionButton('Stop', () => act('stop', key, label, () => service.compose('stop', item.name)), 'Stop ' + item.name));
      if (running) list.push(actionButton('Restart', () => act('restart', key, label, () => service.compose('restart', item.name)), 'Restart ' + item.name));
      if (files.length && running === count) list.push(actionButton('Up', () => act('up', key, label, () => service.compose('up', item.name)), 'Apply changes to the compose files of ' + item.name));
      list.push(actionButton('Down…', () => act('down', key, label, () => service.compose('down', item.name)), 'Stop and remove the containers and networks of ' + item.name, 'danger'));
      for (const node of list) node.disabled = pending;
      actions.replaceChildren(...list);
    }
    shellRow.hidden = logs.hidden = true;
    shownKey = key;
    updateUsage();
  }

  // Usage facts for the selected running container, or the sum over a project's containers.
  function updateUsage() {
    const item = selectedItem();
    const rows = !usageShown() || !item ? [] : item.kind === 'group' ? item.members.map(row => usage.get(row.id)).filter(Boolean)
      : item.kind === 'container' && usage.has(item.row.id) ? [usage.get(item.row.id)] : [];
    usageFacts.hidden = !rows.length;
    if (!rows.length) return;
    const meter = (value, text) => {
      const dd = uiElement('dd', 'docker-meter');
      const bar = uiElement('span', 'docker-meter-bar');
      bar.style.setProperty('--fill', Math.max(0, Math.min(100, value || 0)) + '%');
      dd.append(bar, uiElement('span', 'mono', text));
      return dd;
    };
    const entries = [];
    const add = (term, dd) => entries.push(uiElement('dt', '', term), dd);
    const cpu = rows.reduce((sum, row) => sum + (row.cpu || 0), 0);
    if (rows.length === 1) {
      const [row] = rows;
      add('CPU', meter(row.cpu, dockerPercent(row.cpu)));
      add('Memory', meter(row.memPct, row.mem + (row.memLimit ? ' / ' + row.memLimit : '') + (Number.isFinite(row.memPct) ? ' · ' + dockerPercent(row.memPct) : '')));
      for (const [term, value] of [['Network', row.net], ['Disk I/O', row.block], ['Processes', row.pids]]) if (value) add(term, uiElement('dd', 'mono', value));
    } else {
      const memory = rows.reduce((sum, row) => sum + (dockerBytes(row.mem) || 0), 0);
      add('CPU', uiElement('dd', 'mono', dockerPercent(cpu)));
      add('Memory', uiElement('dd', 'mono', dockerSize(memory)));
    }
    usageFacts.replaceChildren(...entries);
  }

  function copyValue(value, label) {
    window.jov.writeClipboard(value).then(() => { if (live()) status.set('Copied the ' + label + '.'); }).catch(error => status.set(errorText(error), 'error'));
  }

  // A pull, build or Compose Up in the run light, the tab and the activity island. Closing the block ends it.
  const blockRuns = new Set();
  function blockRun(label) {
    const end = startRun(tab, pane, label);
    blockRuns.add(end);
    return state => { blockRuns.delete(end); end(state); };
  }

  // Runs one container, image or Compose project action. `id` keys the busy state; a removal or Down
  // asks in main first and reports false when cancelled.
  async function act(action, id, name, call = () => service.action(action, id)) {
    if (busy.has(id) || !live()) return;
    const verbs = { start: 'Starting', stop: 'Stopping', restart: 'Restarting', pause: 'Pausing', unpause: 'Resuming', up: 'Starting', down: 'Taking down' };
    const done = { start: 'Started', stop: 'Stopped', restart: 'Restarted', pause: 'Paused', unpause: 'Resumed', up: 'Brought up', remove: 'Removed', 'remove-image': 'Removed', 'remove-volume': 'Removed', 'remove-network': 'Removed', down: 'Took down' };
    busy.add(id);
    updateDetails();
    // Up can pull and build, so it shows as a run; the other actions take a moment.
    const endRun = action === 'up' ? blockRun('Starting ' + name) : undefined;
    let ended;
    if (!action.startsWith('remove') && action !== 'down') status.set(verbs[action] + ' ' + name + '…');
    try {
      const applied = await call();
      if (applied) ended = 'ok';
      if (signal.aborted) return;
      if (applied) {
        status.set(done[action] + ' ' + name + '.');
        await load(false);
      } else status.set('');
    } catch (error) {
      ended ||= 'fail';
      const problem = dockerProblem(error);
      if (problem.code === 'NOCOMPOSE') composeMissing = true;
      if (!signal.aborted) status.set(problem.text, 'error');
    } finally {
      endRun?.(ended);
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
    addTerminal(tab, 'horizontal', { profile: 'powershell', ...(remote ? { remote } : {}),
      container: { id: item.row.id, name: item.row.name || item.row.id.slice(0, 12), shell: config.shell, ...(context ? { context } : {}) } });
  }

  // By name, so the Explorer finds the container again after Compose creates it anew.
  function openContainerFiles() {
    const item = selectedItem();
    if (item?.kind !== 'container' || item.row.state !== 'running') return;
    layoutChanged();
    addWidget(tab, explorerRecord({ showHidden: true, ...(remote ? { remote } : {}),
      container: { id: item.row.name || item.row.id, name: item.row.name || item.row.id.slice(0, 12), ...(context ? { context } : {}) } }), 'horizontal', undefined, { connect: true });
  }

  // Moves this block back to This PC's default engine.
  function connectionMenuChoice() {
    const { remote: _, context: __, ...rest } = config;
    replaceWidget(tab, pane, dockerRecord(rest));
  }

  // The chip of a block on a Docker context.
  function contextChip() {
    const chip = uiElement('button', 'connection-chip');
    chip.type = 'button';
    chip.dataset.tooltip = 'On the Docker context ' + context + '. Choose another connection.';
    chip.setAttribute('aria-label', 'Connection: Docker context ' + context);
    chip.append(icon('docker'), uiElement('span', '', context));
    chip.onclick = () => connectionMenu(chip);
    return chip;
  }

  // This PC, an SSH profile or a Docker context: switching puts a new Docker block in this one's place.
  // Contexts are read from the CLI each time the menu opens, for at most a few seconds.
  let contextsRead;
  async function connectionMenu(anchor) {
    const target = anchor?.isConnected ? anchor : panel.button;
    let contexts;
    try {
      contextsRead ||= Promise.race([window.jov.dockerContexts(), new Promise(done => setTimeout(() => done([]), 3000))]);
      contexts = await contextsRead;
    } catch {}
    contextsRead = undefined;
    if (signal.aborted || !target.isConnected) return;
    const replace = settings => {
      const { remote: _, context: __, ...rest } = config;
      replaceWidget(tab, pane, dockerRecord({ ...rest, ...settings }));
    };
    // The default context and the CLI's current one are This PC.
    const extra = (contexts || []).filter(row => row.name !== 'default' && !row.current).map(row => {
      const node = actionRow('docker', row.name, () => { if (row.name !== context) replace({ context: row.name }); }, row.endpoint || row.description);
      if (row.name === context) node.setAttribute('aria-current', 'true');
      return node;
    });
    // Without a Docker CLI there is nothing to add a context to.
    if (contexts) {
      extra.push(actionRow('plus', 'New Docker Context…', async () => {
        const name = await dockerContextDialog(signal);
        if (name && !signal.aborted) replace({ context: name });
      }));
    }
    showConnectionMenu(target, remote, choice => {
      if (!context && (choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
      replace(choice ? { remote: choice } : {});
    }, { extra, away: Boolean(context) });
  }

  // Reads the list for the current view. Replies for an older request or a hidden block are dropped.
  async function load(manual) {
    if (!live()) return;
    const view = config.view;
    const token = ++loadToken;
    const recovering = Boolean(problem);
    refresh.disabled = true;
    try {
      const rows = await service[view]();
      if (token !== loadToken || !live()) return;
      data[view] = rows;
      loaded[view] = true;
      problem = undefined;
      if (manual) status.set('');
      // main starts no events reader on a host that asks for a password, so it would ask again.
      if (remote && service.info?.askedSecret && !notedSecret) {
        notedSecret = true;
        status.set(remote.name + ' asks for a password, so changes made elsewhere show on Refresh' + (config.stats ? ' and usage is not shown.' : '.'));
      }
      // The events and stats readers stop with the engine; take the leases again once Docker answers.
      if (recovering && lease) service.subscribe(lease).catch(() => {});
      if (recovering) syncUsage(true);
    } catch (error) {
      if (token !== loadToken || !live()) return;
      problem = dockerProblem(error);
      status.set('');
      data = emptyData();
      loaded = notLoaded();
    } finally {
      if (token === loadToken) refresh.disabled = false;
    }
    rebuild(false);
    if (manual && config.view === 'containers' && selectedItem()) loadLogs();
  }

  function choose(index, scroll) {
    const item = items[index];
    if (!item) return;
    selected[config.view] = keyOf(item);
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
        // A project row selects the project; its chevron, or a double click, folds it.
        node.addEventListener('click', event => {
          const index = Number(node.dataset.index);
          const item = items[index];
          if (item?.kind === 'group' && event.target.closest?.('.docker-chevron')) toggleGroup(item.name);
          choose(Math.min(index, items.length - 1));
          table.focus({ preventScroll: true });
        });
        node.addEventListener('dblclick', event => {
          const item = items[Number(node.dataset.index)];
          if (item?.kind === 'group' && !event.target.closest?.('.docker-chevron')) toggleGroup(item.name);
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
      const isSelected = keyOf(item) === current;
      const isFocused = index === focusIndex;
      node.setAttribute('aria-selected', String(isSelected));
      node.dataset.usage = String(usageShown());
      node.classList.toggle('focused', isFocused && !isSelected);
      if (isSelected || isFocused) table.setAttribute('aria-activedescendant', node.id);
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
      let note = item.running + ' of ' + item.count + ' running';
      const rows = usageShown() ? item.members.map(row => usage.get(row.id)).filter(Boolean) : [];
      if (rows.length) note += ' · ' + dockerPercent(rows.reduce((sum, row) => sum + (row.cpu || 0), 0)) + ' · ' + dockerSize(rows.reduce((sum, row) => sum + (dockerBytes(row.mem) || 0), 0));
      label.append(chevron, icon('stack'), uiElement('span', '', item.name), uiElement('small', '', note));
      label.setAttribute('aria-expanded', String(!collapsed.has(item.name)));
      return [label];
    }
    if (item.kind === 'volume') {
      const { row } = item;
      return [cell(row.name, 'docker-name'), cell(row.driver), cell(row.users.join(', ') || 'Unused', row.users.length ? '' : 'docker-muted'), cell(row.mountpoint, 'mono')];
    }
    if (item.kind === 'network') {
      const { row } = item;
      return [cell(row.name, 'docker-name'), cell(row.driver), cell(row.subnet, 'mono'), cell(row.containers.length ? String(row.containers.length) : '', 'docker-number')];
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
    if (!usageShown()) return [dot, name, cell(row.image, 'mono'), cell(row.status), cell(row.ports, 'mono')];
    const value = usage.get(row.id);
    return [dot, name, cell(row.image, 'mono'), cell(row.status), cell(value ? dockerPercent(value.cpu) : '', 'mono docker-number'),
      cell(value?.mem || '', 'mono docker-number'), cell(row.ports, 'mono')];
  }

  function schedule() {
    if (visible && frame == null) frame = requestAnimationFrame(draw);
  }

  const observer = new ResizeObserver(([entry]) => { viewportHeight = entry.contentRect.height; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  table.addEventListener('keydown', event => {
    if (event.target !== table || blockShortcut(event, 'docker')) return;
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
      if (item.kind === 'image') return act('remove-image', item.row.ref, item.row.ref);
      if (item.kind === 'volume') return act('remove-volume', item.row.name, 'volume ' + item.row.name);
      if (item.kind === 'network') return item.row.builtin ? undefined : act('remove-network', item.row.name, 'network ' + item.row.name);
      return act('remove', item.row.id, item.row.name || item.row.id.slice(0, 12));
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
    const view = blockShortcut(event, 'docker')?.slice('docker.'.length);
    if (!dockerViewNames.includes(view)) return;
    event.preventDefault();
    setView(view);
  });
  pane.addEventListener('docker-command', event => {
    if (dockerViewNames.includes(event.detail)) setView(event.detail);
    if (event.detail === 'pull') return showPull();
    if (event.detail === 'build') return showBuild();
    if (event.detail === 'new-volume' || event.detail === 'new-network') return showCreate(event.detail.slice(4) + 's');
    table.focus({ preventScroll: true });
  });

  // New Volume / New Network for the current view, or the one named.
  function showCreate(view) {
    if (view) setView(view);
    if (config.view !== 'volumes' && config.view !== 'networks') setView('volumes');
    createOpen = true;
    createBar.hidden = false;
    prepareCreate();
    createInput.focus();
    createInput.select();
  }

  function prepareCreate() {
    const networks = config.view === 'networks';
    createIcon.replaceWith(createIcon = icon(networks ? 'network' : 'volume'));
    createBar.setAttribute('aria-label', networks ? 'New network' : 'New volume');
    createInput.placeholder = networks ? 'Network name' : 'Volume name';
    createInput.setAttribute('aria-label', networks ? 'Network name' : 'Volume name');
    createButton.dataset.tooltip = 'Create this ' + (networks ? 'network' : 'volume') + (remote ? ' on ' + remote.name : '');
    driverSelect.hidden = subnetInput.hidden = !networks;
    createNote.textContent = '';
  }

  function hideCreate(focus = true) {
    if (creating) return;
    createOpen = false;
    createBar.hidden = true;
    createNote.textContent = '';
    if (focus) table.focus({ preventScroll: true });
  }

  async function create() {
    const name = createInput.value.trim();
    if (creating || signal.aborted) return;
    if (!name) return createInput.focus();
    const kind = config.view === 'networks' ? 'network' : 'volume';
    const options = kind === 'network' ? { driver: driverSelect.value, ...(subnetInput.value.trim() ? { subnet: subnetInput.value.trim() } : {}) } : {};
    creating = true;
    createButton.disabled = true;
    createNote.textContent = 'Creating ' + name + '…';
    try {
      await service.create(kind, name, options);
      if (signal.aborted) return;
      creating = false;
      createInput.value = subnetInput.value = '';
      status.set('Created the ' + kind + ' ' + name + '.');
      selected[kind + 's'] = name;
      hideCreate();
      if (live()) await load(false);
    } catch (error) {
      if (!signal.aborted) createNote.textContent = dockerProblem(error).text;
    } finally {
      creating = false;
      createButton.disabled = false;
    }
  }

  // Prune asks in main first and reports false when cancelled.
  async function prune(kind) {
    if (!live()) return;
    panel.close();
    status.set('');
    try {
      const result = await service.prune(kind);
      if (signal.aborted || result === false) return;
      status.set('Pruned ' + kind + '. ' + result);
      if (kind === 'volumes') volumeSizes = undefined;
      if (live()) await load(false);
    } catch (error) {
      if (!signal.aborted) status.set(dockerProblem(error).text, 'error');
    }
  }

  // One main button: with the Pull and Build bars both open, the one opened last keeps it.
  let mainBar = '';
  function markMain(opened) {
    if (opened) mainBar = opened;
    pullButton.classList.toggle('primary', !(buildOpen && mainBar === 'build'));
    buildButton.classList.toggle('primary', !(pullOpen && mainBar === 'pull'));
  }

  function showBuild() {
    setView('images');
    buildOpen = true;
    buildBar.hidden = false;
    markMain('build');
    (remote || buildDir.value ? buildTag : browse).focus();
  }

  function hideBuild() {
    if (building) return;
    buildOpen = false;
    buildBar.hidden = true;
    markMain();
    table.focus({ preventScroll: true });
  }

  async function chooseBuildFolder() {
    try {
      const listing = await window.jov.fsChooseFolder(buildDir.value || localTerminalDirectory(tab));
      if (!listing || signal.aborted) return;
      setBuildDir(listing.directory);
      buildNote.textContent = '';
      buildTag.focus();
    } catch (error) {
      if (!signal.aborted) buildNote.textContent = errorText(error);
    }
  }

  async function startBuild() {
    if (building || signal.aborted) return;
    const dir = buildDir.value.trim();
    const tag = buildTag.value.trim();
    if (!dir) return remote ? buildDir.focus() : chooseBuildFolder();
    if (!tag) return buildTag.focus();
    const args = buildArgs.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const current = { lease: crypto.randomUUID(), tag };
    building = current;
    config.buildDir = dir;
    config.buildTag = tag;
    layoutChanged();
    for (const node of [buildDir, buildTag, buildFile, buildArgs, browse]) node.disabled = true;
    buildButton.hidden = true;
    buildCancel.hidden = false;
    buildClose.disabled = buildTool.disabled = true;
    buildNote.textContent = 'Building ' + tag + (remote ? ' on ' + remote.name : '') + '…';
    status.set('');
    const endRun = blockRun('Building ' + tag);
    let ended;
    try {
      const result = await service.build(current.lease, { dir, tag, file: buildFile.value.trim(), args });
      ended = result.built ? 'ok' : result.failed ? 'fail' : undefined;
      if (signal.aborted) return;
      showBuildLog(result.log);
      buildNote.textContent = result.built ? 'Built ' + tag + '.' : result.failed ? 'The build failed: ' + result.message : 'Cancelled.';
      if (result.failed) {
        buildLog.hidden = false;
        logToggle.setAttribute('aria-pressed', 'true');
      }
      if (result.built) {
        status.set('Built ' + tag + '.');
        if (live()) await load(false);
        if (!signal.aborted) {
          const ref = tag.includes(':') ? tag : tag + ':latest';
          if (data.images.some(row => row.ref === ref)) selected.images = ref;
          rebuild(false);
        }
      }
    } catch (error) {
      ended ||= 'fail';
      if (!signal.aborted) buildNote.textContent = dockerProblem(error).text;
    } finally {
      endRun(ended);
      if (building === current) building = undefined;
      if (!signal.aborted) {
        for (const node of [buildDir, buildTag, buildFile, buildArgs, browse]) node.disabled = false;
        buildDir.readOnly = !remote;
        buildButton.hidden = false;
        buildCancel.hidden = true;
        buildClose.disabled = buildTool.disabled = false;
      }
    }
  }

  // The folder field shows the end of the path, where the folder's own name is.
  function setBuildDir(value) {
    buildDir.value = value;
    buildDir.dataset.tooltip = value;
    requestAnimationFrame(() => { buildDir.scrollLeft = buildDir.scrollWidth; });
  }

  function showBuildLog(text) {
    buildLog.textContent = text || '';
    logToggle.hidden = !text;
    buildLog.scrollTop = buildLog.scrollHeight;
  }

  function cancelBuild() {
    if (building) window.jov.dockerJobCancel(building.lease).catch(() => {});
  }

  function showPull(ref) {
    setView('images');
    pullOpen = true;
    pullBar.hidden = false;
    markMain('pull');
    if (ref) pullInput.value = ref;
    pullInput.focus();
    pullInput.select();
  }

  function hidePull() {
    if (pulling) return;
    pullOpen = false;
    pullBar.hidden = true;
    markMain();
    pullNote.textContent = '';
    table.focus({ preventScroll: true });
  }

  function setPulling(value) {
    pulling = value;
    pullInput.disabled = Boolean(value);
    pullButton.hidden = Boolean(value);
    pullCancel.hidden = !value;
    pullClose.disabled = Boolean(value);
    pullTool.disabled = Boolean(value);
    updateDetails();
  }

  async function startPull(ref) {
    if (pulling || signal.aborted) return;
    if (!pullOpen) showPull(ref);
    if (!ref) return pullInput.focus();
    const current = { lease: crypto.randomUUID(), ref };
    setPulling(current);
    pullNote.textContent = 'Pulling ' + ref + (remote ? ' on ' + remote.name : '') + '…';
    status.set('');
    const endRun = blockRun('Pulling ' + ref);
    let ended;
    try {
      const pulled = await service.pull(current.lease, ref);
      if (pulled) ended = 'ok';
      if (signal.aborted) return;
      pullNote.textContent = pulled ? 'Pulled ' + ref + '.' : 'Cancelled.';
      if (pulled) {
        status.set('Pulled ' + ref + '.');
        if (live()) await load(false);
        if (!signal.aborted) {
          selected.images = data.images.some(row => row.ref === ref) ? ref : selected.images;
          rebuild(false);
        }
      }
    } catch (error) {
      ended ||= 'fail';
      if (!signal.aborted) pullNote.textContent = dockerProblem(error).text;
    } finally {
      endRun(ended);
      if (!signal.aborted) {
        setPulling(undefined);
        if (pullOpen && document.activeElement === document.body) pullInput.focus();
      }
    }
  }

  function cancelPull() {
    if (pulling) window.jov.dockerJobCancel(pulling.lease).catch(() => {});
  }

  function subscribe() {
    lease = crypto.randomUUID();
    removeListener = window.jov.onDockerChanged(key => { if (key === service.key) load(false); });
    service.subscribe(lease).catch(() => {});
    syncUsage();
  }

  function unsubscribe() {
    removeListener?.();
    removeListener = undefined;
    if (lease) window.jov.dockerUnsubscribe(lease).catch(() => {});
    lease = undefined;
    syncUsage();
  }

  // Holds a usage lease while the block is visible on the containers view with usage turned on.
  function syncUsage(restart) {
    const wanted = live() && config.stats && config.view === 'containers';
    if (usageLease && (!wanted || restart)) {
      removeUsageListener?.();
      removeUsageListener = undefined;
      window.jov.dockerStatsUnsubscribe(usageLease).catch(() => {});
      usageLease = undefined;
      usage = new Map();
      schedule();
    }
    if (!wanted || usageLease) return;
    const current = usageLease = crypto.randomUUID();
    removeUsageListener = window.jov.onDockerStats(value => {
      if (value.key !== service.key || usageLease !== current) return;
      usage = new Map(value.rows.filter(row => row && typeof row.id === 'string').map(row => [row.id, row]));
      schedule();
      updateUsage();
    });
    service.usage(current).then(started => {
      if (usageLease !== current || started || !remote || !service.info?.askedSecret) return;
      // main starts no stats stream on a host that asks for a password.
      usageUnavailable = true;
      rebuild(false);
    }).catch(() => {});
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
      hover.clear();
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
      cancelPull();
      cancelBuild();
      for (const end of blockRuns) end();
      removeJobListener();
    },
  };
}
