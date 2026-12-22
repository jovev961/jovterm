'use strict';

// The Network block: listening ports, connections and adapters on this PC or a Linux SSH host, plus ping
// and TCP port checks. Sockets and adapters come from the shared monitoring collector (one sampler per
// context, polled only while a visible block reads it); checks go through network:probe in main.
const networkViews = [['ports', 'Ports', 'Listening ports', 'network.ports'], ['connections', 'Connections', 'Connections', 'network.connections'], ['interfaces', 'Interfaces', 'Network adapters', 'network.interfaces']];
const networkRowHeight = 28;
const networkStates = {
  listen: 'Listening', established: 'Established', 'syn-sent': 'SYN sent', 'syn-received': 'SYN received',
  'fin-wait-1': 'FIN wait 1', 'fin-wait-2': 'FIN wait 2', 'close-wait': 'Close wait', closing: 'Closing',
  'last-ack': 'Last ACK', 'time-wait': 'Time wait', closed: 'Closed', delete: 'Deleting', bound: 'Bound', connected: 'Connected', unknown: 'Unknown',
};
const networkColumns = {
  ports: [['protocol', 'Proto'], ['localPort', 'Address'], ['name', 'Process'], ['pid', 'PID']],
  connections: [['protocol', 'Proto'], ['local', 'Local'], ['remote', 'Remote'], ['state', 'State'], ['name', 'Process']],
};
const probeConsumers = new Map();
let removeProbeListener;

function registerNetworkWidget() {
  registerWidget('network', {
    label: 'Network', short: 'network', icon: 'network', contexts: ['local', 'ssh'], settings: true,
    contextFor: fileContext,
    heading: config => [config.remote ? 'Network · ' + config.remote.name : 'Network', 'network'],
    validate(value) {
      const remote = sshRemote(value?.remote) ? { remote: sshRemote(value.remote) } : {};
      return {
        ...remote,
        interval: intervalOptions.includes(value?.interval) ? value.interval : 3000,
        view: networkViews.some(([view]) => view === value?.view) ? value.view : 'ports',
        protocol: ['all', 'tcp', 'udp'].includes(value?.protocol) ? value.protocol : 'all',
        loopback: value?.loopback !== false,
      };
    },
    create: initializeNetwork,
    launch: () => addWidget(active, monitoringRecord('network')),
  });
}

// Palette entries reuse the block in view, or open one.
function networkCommand(action) {
  const panes = [...active.page.querySelectorAll('.pane.network-block')];
  const pane = panes.includes(active.current) ? active.current : panes[0] ||
    addWidget(active, monitoringRecord('network', networkViews.some(([view]) => view === action) ? { view: action } : {}));
  focusPane(active, pane);
  requestAnimationFrame(() => pane.dispatchEvent(new CustomEvent('network-command', { detail: action })));
}

const networkEndpoint = (address, port) => (address == null ? '—' : (address.includes(':') ? '[' + address + ']' : address) + (port == null ? '' : ':' + port));
const networkIdentity = row => [row.protocol, row.local, row.localPort, row.remote, row.remotePort, row.pid].join('|');
const networkLoopback = address => /^(127\.|::1$|::ffff:127\.)/.test(address || '');
const networkWildcard = address => address === '0.0.0.0' || address === '::';

function networkSpeed(bits) {
  if (!Number.isFinite(bits) || bits <= 0) return '';
  return bits >= 1e9 ? metricNumber.format(bits / 1e9) + ' Gb/s' : metricNumber.format(bits / 1e6) + ' Mb/s';
}

function initializeNetwork(environment) {
  const { pane, record, signal } = environment;
  const config = record.config;
  const frame = monitorFrame(environment, () => lease.update(), 'Network');
  frame.host.classList.add('network-widget');
  pane.classList.add('network-block');

  const search = uiElement('input');
  search.type = 'search';
  search.name = 'network-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = 'Port, address or process…';
  search.setAttribute('aria-label', 'Search ports, addresses and processes');
  const searchField = uiElement('label', 'pane-search');
  searchField.append(icon('search'), search);
  (pane.querySelector('.connection-chip') || pane.querySelector('.pane-title')).after(searchField);

  const probeToggle = toolButton('pulse', 'Test reachability', () => toggleProbe(), false);
  paneTools(pane).prepend(probeToggle);
  frame.panel.element.append(
    uiSetting('Protocol', uiSelect('Protocol', [['all', 'TCP and UDP'], ['tcp', 'TCP only'], ['udp', 'UDP only']], config.protocol, value => {
      config.protocol = value;
      layoutChanged();
      rebuild(true);
    })),
    uiSwitch('Loopback', config.loopback, on => { config.loopback = on; layoutChanged(); rebuild(true); }, 'Show 127.0.0.1 and ::1'),
  );

  const toolbar = uiElement('div', 'network-toolbar');
  const views = uiSegmented('Network view', networkViews, config.view, view => setView(view));
  toolbar.append(views);

  // Reachability: a host and an optional port. Ping sends four echo requests; Test Port opens one TCP connection.
  const probe = uiElement('form', 'network-probe');
  probe.hidden = true;
  const host = uiElement('input');
  host.name = 'network-probe-host';
  host.placeholder = 'Host or IP address';
  host.autocomplete = 'off';
  host.spellcheck = false;
  host.setAttribute('aria-label', 'Host to test');
  const port = uiElement('input');
  port.name = 'network-probe-port';
  port.inputMode = 'numeric';
  port.placeholder = 'Port';
  port.autocomplete = 'off';
  port.setAttribute('aria-label', 'Port to test');
  const pingButton = button('Ping', () => runProbe('ping'), 'Send four echo requests');
  const portButton = button('Test Port', () => runProbe('tcp'), 'Open one TCP connection to the port');
  const cancelButton = button('Cancel', () => cancelProbe(), 'Stop this check');
  cancelButton.hidden = true;
  const results = uiElement('div', 'network-probe-results');
  results.setAttribute('role', 'status');
  results.hidden = true;
  probe.append(host, port, pingButton, portButton, cancelButton, results);
  probe.addEventListener('submit', event => { event.preventDefault(); runProbe(port.value.trim() ? 'tcp' : 'ping'); });
  probe.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (probeId) cancelProbe();
    else toggleProbe(false);
  });

  const table = uiElement('div', 'process-table network-table');
  table.setAttribute('role', 'grid');
  table.tabIndex = 0;
  const header = uiElement('div', 'network-columns process-header');
  header.setAttribute('role', 'row');
  const viewport = uiElement('div', 'process-viewport');
  viewport.setAttribute('role', 'rowgroup');
  const canvas = uiElement('div', 'process-spacer');
  canvas.setAttribute('role', 'presentation');
  const windowRows = uiElement('div', 'process-window');
  windowRows.setAttribute('role', 'presentation');
  const empty = widgetState();
  viewport.append(canvas, windowRows, empty.element);
  table.append(header, viewport);

  const details = uiElement('div', 'process-details network-details');
  const description = uiElement('div', 'monitor-detail');
  const copyButton = button('Copy Address', () => copySelection(), 'Copy the address and port');
  const testButton = button('Test', () => testSelection(), 'Test reachability of this address');
  const endButton = button('End Process…', () => endSelection());
  endButton.className = 'danger';
  const detailActions = uiElement('div', 'network-detail-actions');
  detailActions.append(copyButton, testButton, endButton);
  details.append(description, detailActions);
  details.hidden = true;

  const adapters = uiElement('div', 'network-interfaces');
  adapters.tabIndex = 0;
  adapters.setAttribute('aria-label', 'Network adapters');
  const adapterState = widgetState();
  frame.host.append(toolbar, probe, table, adapters, adapterState.element, details, frame.status);

  let visible = false;
  let pending;
  let viewportHeight = 0;
  const hover = glideHover(viewport, canvas, networkRowHeight, () => ordered.length);
  let sockets = [];
  let interfaces = [];
  let ordered = [];
  let loaded = { sockets: false, interfaces: false };
  let sort = { ports: ['localPort', 1], connections: ['state', 1] };
  let selected;
  let busy = false;
  let probeId;
  const pool = [];
  const headers = new Map();

  function setView(view) {
    if (!networkViews.some(([value]) => value === view)) return;
    views.set(view);
    if (config.view === view && header.childElementCount) return;
    config.view = view;
    layoutChanged();
    selected = undefined;
    buildHeader();
    table.hidden = view === 'interfaces';
    adapters.hidden = view !== 'interfaces';
    if (view !== 'interfaces') adapterState.hide();
    lease.update();
    rebuild(true);
  }

  function buildHeader() {
    headers.clear();
    header.replaceChildren();
    if (config.view === 'interfaces') return;
    table.dataset.view = config.view;
    table.setAttribute('aria-label', config.view === 'ports' ? 'Listening ports' : 'Connections');
    for (const [field, label] of networkColumns[config.view]) {
      const cell = uiElement('div');
      cell.setAttribute('role', 'columnheader');
      const control = button(label, () => {
        const [current, direction] = sort[config.view];
        sort[config.view] = [field, current === field ? -direction : 1];
        rebuild(true);
      }, 'Sort by ' + label);
      cell.append(control);
      headers.set(field, { cell, button: control, label });
      header.append(cell);
    }
  }

  function matches(row, query) {
    if (config.protocol !== 'all' && !row.protocol.startsWith(config.protocol)) return false;
    if (!config.loopback && networkLoopback(row.local) && (row.remote == null || networkLoopback(row.remote))) return false;
    if (!query) return true;
    return [row.protocol, networkEndpoint(row.local, row.localPort), networkEndpoint(row.remote, row.remotePort), row.name, row.pid, networkStates[row.state]]
      .some(value => value != null && String(value).toLowerCase().includes(query));
  }

  const listening = row => row.state === 'listen' || row.state === 'bound';

  function compare(field) {
    if (field === 'local') return (a, b) => a.local.localeCompare(b.local) || a.localPort - b.localPort;
    if (field === 'remote') return (a, b) => (a.remote || '').localeCompare(b.remote || '') || (a.remotePort ?? 0) - (b.remotePort ?? 0);
    if (field === 'state') return (a, b) => (networkStates[a.state] || '').localeCompare(networkStates[b.state] || '');
    if (field === 'name') return (a, b) => (a.name == null) - (b.name == null) || (a.name || '').localeCompare(b.name || '');
    if (field === 'pid') return (a, b) => (a.pid ?? -1) - (b.pid ?? -1);
    if (field === 'localPort') return (a, b) => a.localPort - b.localPort || a.local.localeCompare(b.local);
    return (a, b) => a.protocol.localeCompare(b.protocol);
  }

  function rebuild(resetScroll) {
    if (config.view === 'interfaces') {
      renderInterfaces();
      details.hidden = true;
      return;
    }
    const query = search.value.trim().toLowerCase();
    const ports = config.view === 'ports';
    const rows = sockets.filter(row => listening(row) === ports && matches(row, query));
    const [field, direction] = sort[config.view];
    const order = compare(field);
    const fallback = compare('localPort');
    rows.sort((a, b) => direction * order(a, b) || fallback(a, b) || a.protocol.localeCompare(b.protocol));
    ordered = rows;
    if (resetScroll) viewport.scrollTop = 0;
    canvas.style.height = ordered.length * networkRowHeight + 'px';
    hover.refresh();
    table.setAttribute('aria-rowcount', ordered.length + 1);
    for (const [name, { cell, button: control, label }] of headers) {
      const on = name === field;
      cell.setAttribute('aria-sort', on ? (direction > 0 ? 'ascending' : 'descending') : 'none');
      control.textContent = label + (on ? (direction > 0 ? ' ↑' : ' ↓') : '');
    }
    const total = sockets.filter(row => listening(row) === ports).length;
    if (!loaded.sockets) frame.setSummary('');
    else if (ports) frame.setSummary(ordered.length === total ? total + ' listening' : ordered.length + ' of ' + total + ' listening');
    else {
      const established = sockets.filter(row => row.state === 'established').length;
      frame.setSummary((ordered.length === total ? total : ordered.length + ' of ' + total) + ' connections · ' + established + ' established');
    }
    if (ordered.length) empty.hide();
    else if (!loaded.sockets) empty.show({ symbol: 'network', tone: 'loading', title: 'Reading sockets…' });
    else if (total) empty.show({ symbol: 'search', title: 'Nothing matches', detail: 'Change the search, or the Protocol and Loopback settings.' });
    else empty.show({ symbol: 'network', title: ports ? 'No listening ports' : 'No connections', detail: ports ? 'No program is waiting for connections.' : 'No TCP connection is open right now.' });
    updateDetails();
    schedule();
  }

  function selectedRow() {
    return selected ? ordered.find(row => networkIdentity(row) === selected) : undefined;
  }

  function updateDetails() {
    const row = config.view === 'interfaces' ? undefined : selectedRow();
    details.hidden = !row;
    if (!row) return;
    const owner = row.pid == null ? (config.remote ? 'Owner hidden (another user’s process)' : 'No process')
      : (row.name || 'Process') + ' · PID ' + row.pid;
    const where = row.remote == null ? networkEndpoint(row.local, row.localPort) + (networkWildcard(row.local) ? ' (all addresses)' : '')
      : networkEndpoint(row.local, row.localPort) + ' → ' + networkEndpoint(row.remote, row.remotePort);
    description.textContent = row.protocol.toUpperCase() + ' · ' + where + ' · ' + (networkStates[row.state] || row.state) + ' · ' + owner +
      (row.pid != null && !row.canEnd ? ' · End unavailable' : '');
    endButton.disabled = !row.canEnd || busy;
    testButton.disabled = !row.protocol.startsWith('tcp');
  }

  function choose(index, scroll) {
    const row = ordered[index];
    if (!row) return;
    selected = networkIdentity(row);
    frame.setStatus('');
    if (scroll) {
      const top = index * networkRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + networkRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + networkRowHeight - viewportHeight;
    }
    updateDetails();
    schedule();
  }

  function cellsFor(row) {
    const process = row.pid == null ? '—' : row.name || '—';
    if (config.view === 'ports') return [row.protocol.toUpperCase(), networkEndpoint(row.local, row.localPort), process, row.pid ?? '—'];
    return [row.protocol.toUpperCase(), networkEndpoint(row.local, row.localPort), networkEndpoint(row.remote, row.remotePort),
      networkStates[row.state] || row.state, row.pid == null ? process : process + ' (' + row.pid + ')'];
  }

  function draw() {
    pending = undefined;
    if (!visible || config.view === 'interfaces') return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / networkRowHeight) - 3);
    const count = Math.max(0, Math.min(ordered.length - first, Math.ceil(viewportHeight / networkRowHeight) + 7));
    windowRows.style.transform = 'translateY(' + first * networkRowHeight + 'px)';
    table.removeAttribute('aria-activedescendant');
    const columns = networkColumns[config.view].length;
    for (let i = 0; i < count; i++) {
      if (!pool[i]) {
        const node = uiElement('div', 'network-columns process-row');
        node.setAttribute('role', 'row');
        const cells = Array.from({ length: 5 }, () => uiElement('span'));
        for (const cell of cells) cell.setAttribute('role', 'gridcell');
        node.append(...cells);
        node.addEventListener('click', () => { choose(Number(node.dataset.index)); table.focus({ preventScroll: true }); });
        node.addEventListener('contextmenu', event => {
          event.preventDefault();
          choose(Number(node.dataset.index));
          rowMenu(event.clientX, event.clientY);
        });
        windowRows.append(node);
        pool.push({ node, cells });
      }
      const row = ordered[first + i];
      const { node, cells } = pool[i];
      node.hidden = false;
      node.dataset.index = first + i;
      node.dataset.state = row.state;
      node.id = pane.dataset.id + '-network-row-' + (first + i);
      node.setAttribute('aria-rowindex', first + i + 2);
      const isSelected = networkIdentity(row) === selected;
      node.setAttribute('aria-selected', String(isSelected));
      if (isSelected) table.setAttribute('aria-activedescendant', node.id);
      const values = cellsFor(row);
      cells.forEach((cell, index) => {
        cell.hidden = index >= columns;
        if (index < columns) {
          cell.textContent = values[index];
          cell.title = String(values[index]);
        }
      });
    }
    for (let i = count; i < pool.length; i++) pool[i].node.hidden = true;
  }

  function schedule() {
    if (visible && pending == null) pending = requestAnimationFrame(draw);
  }

  function rowMenu(x, y) {
    const row = selectedRow();
    if (!row) return;
    const rows = [actionRow('source', 'Copy Address', () => copySelection())];
    if (row.protocol.startsWith('tcp')) rows.push(actionRow('pulse', 'Test Reachability', () => testSelection()));
    if (row.canEnd) rows.push(actionRow('close', 'End Process…', () => endSelection()));
    showMenu($('widget-menu'), rows, x, y);
  }

  // The address a check should use: the remote end of a connection, or this listener on loopback.
  function targetOf(row) {
    if (row.remote != null) return [row.remote, row.remotePort];
    if (networkWildcard(row.local)) return [row.local === '::' ? '::1' : '127.0.0.1', row.localPort];
    return [row.local.split('%')[0], row.localPort];
  }

  function copySelection() {
    const row = selectedRow();
    if (!row) return;
    const [address, number] = targetOf(row);
    window.jov.writeClipboard(row.remote != null ? networkEndpoint(address, number) : networkEndpoint(row.local, row.localPort))
      .then(() => frame.setNotice('Copied ' + networkEndpoint(address, number) + '.'), error => frame.setStatus(errorText(error)));
  }

  function testSelection() {
    const row = selectedRow();
    if (!row) return;
    const [address, number] = targetOf(row);
    host.value = address;
    port.value = number ? String(number) : '';
    toggleProbe(true);
    runProbe('tcp');
  }

  async function endSelection() {
    const row = selectedRow();
    if (!row?.canEnd || busy) return;
    busy = true;
    updateDetails();
    try {
      if (await lease.end(row) && !signal.aborted && visible) {
        sockets = sockets.filter(candidate => candidate.pid !== row.pid);
        frame.setNotice('Ended ' + (row.name || 'the process') + ' (PID ' + row.pid + ').');
        rebuild(false);
        table.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!signal.aborted && visible) frame.setStatus(errorText(error));
    } finally {
      busy = false;
      if (!signal.aborted && visible) updateDetails();
    }
  }

  function adapterLine(label, value) {
    const line = uiElement('div', 'network-adapter-line');
    line.append(uiElement('span', '', label), uiElement('span', '', value));
    return line;
  }

  function adapterCard(adapter) {
    const card = uiElement('section', 'network-adapter');
    card.dataset.status = adapter.status;
    const heading = uiElement('div', 'network-adapter-heading');
    const title = uiElement('h3', '', adapter.name);
    title.title = adapter.description || adapter.name;
    const meta = uiElement('span', 'network-adapter-meta', [adapter.type, networkSpeed(adapter.speed), adapter.status === 'up' ? '' : adapter.status].filter(Boolean).join(' · '));
    heading.append(uiElement('span', 'network-dot'), title, meta);
    card.append(heading);
    if (adapter.description && adapter.description !== adapter.name) card.append(uiElement('div', 'monitor-detail', adapter.description));
    // The first sample after the view opens has no rates yet; the line appears with the second.
    if (adapter.status === 'up' && adapter.rates?.some(Number.isFinite)) {
      const [down, up] = adapter.rates;
      const rates = uiElement('div', 'monitor-values');
      const received = uiElement('span');
      received.append('Down ', uiElement('strong', '', formatMetric(down, 'rate')));
      const sent = uiElement('span');
      sent.append('Up ', uiElement('strong', '', formatMetric(up, 'rate')));
      rates.append(received, sent);
      card.append(rates);
    }
    const lines = uiElement('div', 'network-adapter-lines');
    if (adapter.addresses == null) lines.append(adapterLine('Addresses', 'Unavailable (the ip command is missing)'));
    else if (adapter.addresses.length) lines.append(adapterLine(adapter.addresses.length > 1 ? 'Addresses' : 'Address', adapter.addresses.join('  ')));
    if (adapter.gateways.length) lines.append(adapterLine('Gateway', adapter.gateways.join('  ')));
    if (adapter.dns.length) lines.append(adapterLine('DNS', adapter.dns.join('  ')));
    if (adapter.mac) lines.append(adapterLine('MAC', adapter.mac));
    if (lines.childElementCount) card.append(lines);
    return card;
  }

  function renderInterfaces() {
    const query = search.value.trim().toLowerCase();
    const shown = interfaces.filter(adapter => (config.loopback || adapter.type !== 'Loopback') && (!query ||
      [adapter.name, adapter.description, adapter.type, adapter.mac, ...(adapter.addresses || []), ...adapter.gateways, ...adapter.dns]
        .some(value => value && String(value).toLowerCase().includes(query))));
    const up = shown.filter(adapter => adapter.status === 'up');
    const down = shown.filter(adapter => adapter.status !== 'up');
    frame.setSummary(loaded.interfaces ? up.length + ' up · ' + down.length + ' inactive' : '');
    const open = adapters.querySelector('details')?.open;
    const scroll = adapters.scrollTop;
    adapters.replaceChildren(...up.map(adapterCard));
    if (down.length) {
      const group = uiElement('details', 'network-inactive');
      group.open = Boolean(open || (!up.length && query));
      group.append(uiElement('summary', '', 'Inactive (' + down.length + ')'), ...down.map(adapterCard));
      adapters.append(group);
    }
    adapters.scrollTop = scroll;
    if (shown.length) adapterState.hide();
    else if (!loaded.interfaces) adapterState.show({ symbol: 'network', tone: 'loading', title: 'Reading adapters…' });
    else if (interfaces.length) adapterState.show({ symbol: 'search', title: 'Nothing matches', detail: 'Change the search or the Loopback setting.' });
    else adapterState.show({ symbol: 'network', title: 'No network adapters' });
    adapters.hidden = !shown.length;
  }

  // Probes: one at a time for this block. Replies stream in as they arrive.
  function toggleProbe(force) {
    const show = force ?? probe.hidden;
    probe.hidden = !show;
    probeToggle.setAttribute('aria-pressed', String(show));
    if (show) host.focus();
    else if (probeId) cancelProbe();
  }

  function probeLabel(reply) {
    if (reply.status === 'reply') return Number.isFinite(reply.ms) ? (reply.ms < 1 ? '<1 ms' : metricNumber.format(reply.ms) + ' ms') : 'reply';
    return { timeout: 'timed out', unreachable: 'unreachable', unresolved: 'unknown host' }[reply.status] || 'failed';
  }

  function showReplies(replies, done) {
    const chips = replies.map(reply => {
      const chip = uiElement('span', 'network-probe-reply', probeLabel(reply));
      chip.dataset.status = reply.status;
      return chip;
    });
    const parts = [...chips];
    if (done) {
      const ok = replies.filter(reply => reply.status === 'reply');
      const times = ok.map(reply => reply.ms).filter(Number.isFinite);
      const summary = replies.some(reply => reply.status === 'unresolved') ? 'Host not found.'
        : ok.length + ' of ' + replies.length + ' replied' + (times.length ? ' · average ' + probeLabel({ status: 'reply', ms: times.reduce((a, b) => a + b, 0) / times.length }) : '') +
          (ok[0]?.address && ok[0].address !== host.value ? ' · ' + ok[0].address : '');
      parts.push(uiElement('span', 'network-probe-summary', summary));
    }
    results.replaceChildren(...parts);
    results.hidden = false;
  }

  function probeBusy(on) {
    pingButton.disabled = on;
    portButton.disabled = on;
    cancelButton.hidden = !on;
    host.readOnly = on;
    port.readOnly = on;
  }

  async function runProbe(kind) {
    if (probeId) return;
    const target = host.value.trim().replace(/^\[(.*)\]$/, '$1');
    const number = Number(port.value.trim());
    if (!target) { host.focus(); return; }
    if (kind === 'tcp' && !(Number.isInteger(number) && number >= 1 && number <= 65535)) {
      results.replaceChildren(uiElement('span', 'network-probe-summary', 'Enter a port from 1 to 65535.'));
      results.hidden = false;
      port.focus();
      return;
    }
    const id = crypto.randomUUID();
    probeId = id;
    probeBusy(true);
    const replies = [];
    results.replaceChildren(uiElement('span', 'network-probe-summary', kind === 'ping' ? 'Pinging ' + target + '…' : 'Connecting to ' + networkEndpoint(target, number) + '…'));
    results.hidden = false;
    removeProbeListener ??= window.jov.onNetworkProbeReply((owner, reply) => probeConsumers.get(owner)?.(reply));
    probeConsumers.set(id, reply => {
      if (probeId !== id || !reply || typeof reply.status !== 'string') return;
      replies.push(reply);
      showReplies(replies, false);
    });
    try {
      await lease.connection.connect();
      if (probeId !== id) return;
      const result = await window.jov.networkProbe(id, lease.connection.target, kind, target, kind === 'tcp' ? number : null);
      if (probeId !== id || signal.aborted) return;
      if (result.cancelled) results.replaceChildren(uiElement('span', 'network-probe-summary', 'Cancelled.'));
      else if (kind === 'ping') showReplies(result.replies, true);
      else {
        const text = result.open
          ? 'Port ' + number + ' is open' + (Number.isFinite(result.ms) ? ' · connected in ' + result.ms + ' ms' : '') + (result.address && result.address !== target ? ' · ' + result.address : '')
          : 'Port ' + number + ' is not reachable' + ({ refused: ' · connection refused', timeout: ' · no answer in 3 s', unresolved: ' · host not found', unreachable: ' · network unreachable' }[result.reason] || '');
        const chip = uiElement('span', 'network-probe-reply', result.open ? 'open' : 'closed');
        chip.dataset.status = result.open ? 'reply' : 'timeout';
        results.replaceChildren(chip, uiElement('span', 'network-probe-summary', text));
      }
    } catch (error) {
      if (probeId === id && !signal.aborted) results.replaceChildren(uiElement('span', 'network-probe-summary error', errorText(error)));
    } finally {
      probeConsumers.delete(id);
      if (!probeConsumers.size) { removeProbeListener?.(); removeProbeListener = undefined; }
      if (probeId === id) {
        probeId = undefined;
        if (!signal.aborted) probeBusy(false);
      }
    }
  }

  function cancelProbe() {
    if (probeId) window.jov.networkCancel(probeId).catch(() => {});
  }

  signal.addEventListener('abort', () => cancelProbe(), { once: true });

  const observer = new ResizeObserver(([entry]) => { viewportHeight = entry.contentRect.height; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  table.addEventListener('keydown', event => {
    if (event.target !== table || blockShortcut(event, 'network')) return;
    if ((event.key === 'Delete' || (event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu')) {
      if (event.key === 'Delete') { event.preventDefault(); endSelection(); return; }
      event.preventDefault();
      const index = ordered.findIndex(row => networkIdentity(row) === selected);
      const node = pool.find(item => Number(item.node.dataset.index) === index && !item.node.hidden)?.node;
      const box = (node || table).getBoundingClientRect();
      rowMenu(box.left + 24, box.top + (node ? box.height : 24));
      return;
    }
    const current = ordered.findIndex(row => networkIdentity(row) === selected);
    const page = Math.max(1, Math.floor(viewportHeight / networkRowHeight));
    const indices = { ArrowDown: current + 1, ArrowUp: current < 0 ? 0 : current - 1, Home: 0, End: ordered.length - 1, PageUp: current - page, PageDown: current + page };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    choose(Math.min(ordered.length - 1, Math.max(0, indices[event.key])), true);
  });
  search.addEventListener('input', () => rebuild(true));
  search.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' || config.view === 'interfaces') return;
    event.preventDefault();
    table.focus();
    if (!selected) choose(0, true);
  });
  pane.addEventListener('keydown', event => {
    const view = blockShortcut(event, 'network')?.slice('network.'.length);
    if (!networkViews.some(([name]) => name === view)) return;
    event.preventDefault();
    setView(view);
  });
  pane.addEventListener('network-command', event => {
    if (event.detail === 'probe') { toggleProbe(true); return; }
    setView(event.detail);
    (config.view === 'interfaces' ? adapters : table).focus({ preventScroll: true });
  });

  const lease = monitoringLease(environment, () => [config.view === 'interfaces' ? 'interfaces' : 'sockets'], values => {
    for (const field of ['sockets', 'interfaces']) {
      const next = values[field];
      if (!next) continue;
      if (next.error) {
        frame.setStatus(field === 'sockets' ? 'Socket data unavailable. Retrying…' : 'Adapter data unavailable. Retrying…');
        continue;
      }
      if (!loaded[field]) frame.setStatus('');
      loaded[field] = true;
      if (field === 'sockets') sockets = next.value;
      else interfaces = next.value;
    }
    rebuild(false);
  }, frame.setStatus);

  buildHeader();
  table.hidden = config.view === 'interfaces';
  adapters.hidden = config.view !== 'interfaces';
  rebuild(false);
  return {
    resume() { visible = true; observer.observe(viewport); lease.resume(); schedule(); },
    suspend() {
      visible = false;
      frame.panel.close();
      observer.disconnect();
      hover.clear();
      cancelAnimationFrame(pending);
      pending = undefined;
      lease.suspend();
    },
    focus: () => search.focus(),
    settings: () => frame.panel.show(),
    serialize: () => config,
  };
}
