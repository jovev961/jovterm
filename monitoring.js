'use strict';

const monitorGroups = {
  cpu: ['CPU', 'cpu'],
  cores: ['CPU Cores', 'cpu'],
  hardware: ['CPU Hardware', 'hardware'],
  memory: ['Memory & Swap', 'memory'],
  disk: ['Disk', 'disk'],
  network: ['Network', 'network'],
  gpu: ['GPU', 'gpu'],
};
const monitorDefaults = ['cpu', 'memory', 'disk', 'network'];
const intervalOptions = [1000, 2000, 3000, 5000, 10000];
const historyOptions = [60, 180, 300, 900];
const metricNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const processDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const metricConsumers = new Map();
let removeMetricListener;

function monitorElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function monitorButton(label, action) {
  const button = monitorElement('button', '', label);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

function monitorSelect(label, options, selected, onChange) {
  const wrapper = monitorElement('label', 'monitor-label', label);
  const select = monitorElement('select');
  for (const [value, text] of options) select.add(new Option(text, value));
  select.value = selected;
  select.addEventListener('change', () => onChange(select.value));
  wrapper.append(select);
  return wrapper;
}

function formatMetric(value, unit) {
  if (!Number.isFinite(value)) return '—';
  if (unit === '%' || unit === 'MHz' || unit === '°C') return metricNumber.format(value) + (unit === '%' ? '%' : ' ' + unit);
  const suffixes = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (value >= 1024 && index < suffixes.length - 1) { value /= 1024; index++; }
  return metricNumber.format(value) + ' ' + suffixes[index] + (unit === 'rate' ? '/s' : '');
}

function registerMonitoringWidgets() {
  for (const [type, label, icon, create, short] of [
    ['monitor', 'System Monitor', 'monitor', initializeSystemMonitor, 'system'],
    ['processes', 'Process Manager', 'processes', initializeProcessManager, 'processes'],
  ]) {
    registerWidget(type, {
      label, short, icon, create, contexts: ['local'], settings: true,
      heading: () => [label, icon],
      validate(value) {
        const interval = intervalOptions.includes(value?.interval) ? value.interval : 2000;
        if (type === 'processes') return { interval, tree: value?.tree === true };
        const groups = Object.keys(monitorGroups).filter(group => Array.isArray(value?.groups) && value.groups.includes(group));
        return {
          interval, groups: groups.length ? groups : [...monitorDefaults],
          history: historyOptions.includes(value?.history) ? value.history : 180,
        };
      },
      launch: () => addWidget(active, widgetRecord(type, widgetRegistry.get(type).validate(), executionContext('local'))),
    });
  }
}

// One renderer listener dispatches batches already scoped to visible leases.
function monitoringLease({ record, signal }, fields, receive, onError) {
  let id;
  let subscription;
  function suspend() {
    if (!id) return;
    metricConsumers.delete(id);
    window.jov.unsubscribeMetrics(id).catch(() => {});
    id = undefined;
    subscription = undefined;
    if (!metricConsumers.size) {
      removeMetricListener?.();
      removeMetricListener = undefined;
    }
  }

  function resume() {
    if (id || signal.aborted) return;
    id = crypto.randomUUID();
    removeMetricListener ??= window.jov.onMetrics((values, targets) => {
      for (const [target, keys] of targets) metricConsumers.get(target)?.(values, keys);
    });
    metricConsumers.set(id, receive);
    update();
  }

  function update() {
    if (!id) return;
    const keys = fields();
    const signature = [record.config.interval, ...keys.sort()].join(',');
    if (subscription === signature) return;
    subscription = signature;
    const token = id;
    window.jov.subscribeMetrics(id, record.context, keys, record.config.interval).catch(error => {
      if (id !== token || subscription !== signature) return;
      suspend();
      onError(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    });
  }

  return {
    resume, suspend, update,
    end: row => window.jov.endProcess(id, row.pid, row.started),
  };
}

function monitorFrame(pane, config, onConfigure) {
  const host = monitorElement('div', 'monitor-widget');
  const tools = monitorElement('div', 'monitor-tools');
  const options = monitorElement('div', 'monitor-options');
  const summary = monitorElement('span', 'monitor-summary');
  const settings = monitorButton('Configure', () => toggleSettings(true));
  const status = monitorElement('div', 'monitor-status');
  status.hidden = true;
  status.setAttribute('role', 'status');
  options.hidden = true;

  function toggleSettings(focus) {
    options.hidden = !options.hidden;
    settings.setAttribute('aria-expanded', String(!options.hidden));
    if (focus) (options.hidden ? settings : options.querySelector('select, input'))?.focus();
  }

  function setStatus(message) {
    status.hidden = !message;
    if (status.textContent !== message) status.textContent = message;
  }

  settings.setAttribute('aria-expanded', 'false');
  options.id = 'monitor-options-' + pane.dataset.id;
  settings.setAttribute('aria-controls', options.id);
  options.append(monitorSelect('Refresh', intervalOptions.map(ms => [ms, 'Every ' + ms / 1000 + ' s']), config.interval, value => {
    config.interval = Number(value);
    onConfigure();
  }));
  tools.append(summary, settings);
  host.append(tools, options, status);
  pane.append(host);
  return { host, tools, options, summary, settings, toggleSettings, setStatus };
}

function drawMonitorHistory(path, points, series, end, duration, scale) {
  let data = '';
  let connected = false;
  let previousTime;
  for (const point of points) {
    const value = point.values[series];
    if (!Number.isFinite(value)) { connected = false; continue; }
    const x = Math.max(0, 1000 * (1 - (end - point.time) / duration));
    const y = 38 - 34 * Math.max(0, Math.min(1, value / scale));
    data += (connected && point.time - previousTime <= point.maxGap ? 'L' : 'M') + Math.round(x) + ',' + y.toFixed(1);
    if (!connected) data += 'h0.1';
    connected = true;
    previousTime = point.time;
  }
  path.setAttribute('d', data);
}

function initializeSystemMonitor(environment) {
  const { pane, record } = environment;
  const config = record.config;
  const sectionByGroup = new Map();
  const history = new Map();
  const latest = new Map();
  const frame = monitorFrame(pane, config, () => lease.update());
  const sections = monitorElement('div', 'monitor-sections');
  let selectedCore = 0;
  let selectedVolume = '';
  let visible = false;
  let renderFrame;
  const received = new Map();
  const interrupted = new Set();
  frame.host.append(sections);
  frame.options.append(monitorSelect('History', historyOptions.map(seconds => [seconds, seconds / 60 + ' min']), config.history, value => {
    config.history = Number(value);
    scheduleDraw();
  }));
  const legend = monitorElement('legend', '', 'Metrics');
  const toggles = monitorElement('fieldset', 'monitor-toggles');
  toggles.append(legend);
  const checkboxes = [];
  for (const [group, [label]] of Object.entries(monitorGroups)) {
    const input = monitorElement('input');
    input.type = 'checkbox';
    input.checked = config.groups.includes(group);
    const wrapper = monitorElement('label', 'monitor-label', label);
    wrapper.prepend(input);
    toggles.append(wrapper);
    checkboxes.push([group, input]);
    input.addEventListener('change', () => {
      config.groups = checkboxes.filter(([, item]) => item.checked).map(([name]) => name);
      updateSections();
      lease.update();
    });
  }
  frame.options.append(toggles);

  function makeSection(group, label) {
    const section = monitorElement('section', 'monitor-section');
    const title = monitorElement('h3', '', label);
    const heading = monitorElement('div', 'monitor-heading');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 40');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const x of [250, 500, 750]) {
      const line = document.createElementNS(svg.namespaceURI, 'line');
      line.setAttribute('x1', x);
      line.setAttribute('x2', x);
      line.setAttribute('y2', 40);
      svg.append(line);
    }
    const paths = [0, 1].map(() => document.createElementNS(svg.namespaceURI, 'path'));
    svg.append(...paths);
    const values = monitorElement('div', 'monitor-values');
    const detail = monitorElement('div', 'monitor-detail');
    const select = monitorElement('select');
    select.setAttribute('aria-label', group === 'cores' ? 'Core history' : 'Disk history');
    select.addEventListener('change', () => {
      if (group === 'cores') selectedCore = Number(select.value);
      if (group === 'disk') selectedVolume = select.value;
      scheduleDraw();
    });
    heading.append(title);
    if (group === 'cores' || group === 'disk') heading.append(select);
    section.append(heading, values, svg, detail);
    return { section, svg, paths, values, detail, select };
  }

  function updateSections() {
    for (const [, input] of checkboxes) input.disabled = input.checked && config.groups.length === 1;
    for (const [group, section] of sectionByGroup) {
      if (config.groups.includes(group)) continue;
      section.section.remove();
      sectionByGroup.delete(group);
      const field = monitorGroups[group][1];
      if (!config.groups.some(other => monitorGroups[other][1] === field)) {
        latest.delete(field);
        history.delete(field);
      }
    }
    for (const group of config.groups) {
      if (!sectionByGroup.has(group)) sectionByGroup.set(group, makeSection(group, monitorGroups[group][0]));
      sections.append(sectionByGroup.get(group).section);
    }
    scheduleDraw();
  }

  function seriesFor(group, value) {
    if (group === 'cpu') return [['Utilization', value?.total, '%', 100]];
    if (group === 'cores') return [['Core ' + (selectedCore + 1), value?.cores[selectedCore], '%', 100]];
    if (group === 'hardware') return [['Clock', value?.frequency, 'MHz'], ['Temperature', value?.temperature, '°C', 150]];
    if (group === 'memory') return [
      ['RAM', value?.used, 'bytes', value?.total],
      ['Swap', value?.swapUsed, 'bytes', value?.swapTotal],
    ];
    if (group === 'disk' && selectedVolume) {
      const volume = value?.volumes.find(item => item.mount === selectedVolume);
      return [['Used', volume && volume.total - volume.free, 'bytes', volume?.total]];
    }
    if (group === 'gpu') return [['Busiest engine', value, '%', 100]];
    const names = group === 'disk' ? ['Read', 'Write'] : ['Download', 'Upload'];
    return names.map((name, index) => [name, value?.rates[index], 'rate']);
  }

  function draw() {
    renderFrame = undefined;
    if (!visible) return;
    const duration = config.history * 1000;
    const end = Date.now();
    frame.summary.textContent = config.history / 60 + ' min history';
    for (const [group, card] of sectionByGroup) {
      const field = monitorGroups[group][1];
      const sample = latest.get(field);
      const value = sample?.value;
      if (group === 'disk') {
        const volumes = value?.volumes || [];
        const options = ['', ...volumes.map(volume => volume.mount)];
        if (options.join('|') !== Array.from(card.select.options, option => option.value).join('|')) {
          card.select.replaceChildren(...options.map(mount => new Option(mount ? mount + ' Capacity' : 'Throughput', mount)));
        }
        if (!options.includes(selectedVolume)) selectedVolume = '';
        card.select.value = selectedVolume;
        card.select.hidden = !volumes.length;
      }
      const series = seriesFor(group, value);
      card.values.replaceChildren(...series.map(([label, number, unit]) => {
        const line = monitorElement('span', '', label + ' ');
        line.append(monitorElement('strong', '', formatMetric(number, unit)));
        return line;
      }));
      const cores = group === 'cores' ? value?.cores : null;
      if (group === 'cores') {
        if (cores && card.select.length !== cores.length) {
          card.select.replaceChildren(...cores.map((_, i) => new Option('Core ' + (i + 1), i)));
          card.select.value = selectedCore;
        }
        card.select.disabled = !cores?.length;
      }
      if (group === 'cores') card.detail.classList.add('monitor-cores');
      if (cores) {
        card.detail.replaceChildren(...cores.map((load, index) => {
          const meter = monitorElement('progress');
          meter.max = 100;
          if (load != null) meter.value = load;
          else meter.hidden = true;
          const label = 'Core ' + (index + 1) + ' · ' + formatMetric(load, '%');
          meter.setAttribute('aria-label', label);
          meter.title = label;
          return meter;
        }));
      } else {
        // Rates compare two samples, so the first one after opening or resuming has no value yet.
        let detail = (received.get(field) || 0) > 1 ? 'Unavailable' : 'Collecting…';
        if (series.some(([, number]) => Number.isFinite(number))) detail = '';
        if (group === 'memory' && value) detail = formatMetric(value.total, 'bytes') + ' RAM · ' + formatMetric(value.swapTotal, 'bytes') + ' swap capacity';
        if (group === 'disk' && value?.volumes.length) {
          detail = value.volumes.map(volume => volume.mount + '  ' + formatMetric(volume.total - volume.free, 'bytes') + ' / ' + formatMetric(volume.total, 'bytes')).join(' · ');
        }
        if (group === 'gpu' && sample && value == null) detail = 'No GPU engine counters available';
        card.detail.textContent = detail;
      }
      const points = (history.get(field) || []).filter(point => point.time >= end - duration).map(point => ({
        time: point.time, maxGap: point.maxGap, values: seriesFor(group, point.value).map(entry => entry[1]),
      }));
      const rateMax = Math.max(1, ...points.flatMap(point => point.values.filter(Number.isFinite)));
      card.svg.hidden = !points.some(point => point.values.some(Number.isFinite));
      card.paths.forEach((path, index) => {
        const scale = series[index]?.[3] || (group === 'hardware' ? Math.max(6000, rateMax) : rateMax);
        drawMonitorHistory(path, points, index, end, duration, scale);
      });
    }
  }

  function scheduleDraw() {
    if (visible && renderFrame == null) renderFrame = requestAnimationFrame(draw);
  }

  const lease = monitoringLease(environment, () => [...new Set(config.groups.map(group => monitorGroups[group][1]))], (values, keys) => {
    frame.setStatus('');
    for (const field of keys) {
      const sample = values[field];
      latest.set(field, sample);
      received.set(field, (received.get(field) || 0) + 1);
      if (!history.has(field)) history.set(field, []);
      const points = history.get(field);
      if (points.at(-1)?.time === sample.time) continue;
      points.push({ ...sample, maxGap: interrupted.delete(field) ? 0 : Math.max(12000, config.interval * 2) });
      while (points.length > 900 || points[0].time < sample.time - 900000) points.shift();
    }
    scheduleDraw();
  }, frame.setStatus);

  updateSections();
  return {
    resume() { visible = true; lease.resume(); scheduleDraw(); },
    suspend() {
      visible = false;
      for (const field of history.keys()) interrupted.add(field);
      received.clear();
      cancelAnimationFrame(renderFrame);
      renderFrame = undefined;
      lease.suspend();
    },
    focus: () => frame.settings.focus(),
    settings: () => frame.toggleSettings(true),
    serialize: () => config,
  };
}

const processRowHeight = 28;
const processIdentity = row => row.pid + ':' + row.started;

function processHierarchy(rows) {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const children = new Map();
  const roots = [];
  for (const row of rows) {
    const parent = byPid.get(row.parent);
    if (!parent || parent === row || (parent.started && row.started && BigInt(parent.started) > BigInt(row.started))) {
      roots.push(row);
    } else {
      if (!children.has(parent.pid)) children.set(parent.pid, []);
      children.get(parent.pid).push(row);
    }
  }
  const result = [];
  const visited = new Set();
  function visit(group) {
    const stack = group.map(row => ({ row, depth: 0 })).reverse();
    while (stack.length) {
      const item = stack.pop();
      if (visited.has(item.row.pid)) continue;
      visited.add(item.row.pid);
      result.push(item);
      const childRows = children.get(item.row.pid) || [];
      for (let i = childRows.length - 1; i >= 0; i--) stack.push({ row: childRows[i], depth: item.depth + 1 });
    }
  }
  visit(roots);
  visit(rows.filter(row => !visited.has(row.pid)));
  return result;
}

function initializeProcessManager(environment) {
  const { pane, record, signal } = environment;
  const config = record.config;
  const frame = monitorFrame(pane, config, () => lease.update());
  frame.host.classList.add('process-widget');
  const search = monitorElement('input');
  search.type = 'search';
  search.name = 'process-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = 'Name or PID…';
  search.setAttribute('aria-label', 'Search process name or PID');
  frame.tools.prepend(search);
  const tree = monitorSelect('View', [['flat', 'List'], ['tree', 'Process tree']], config.tree ? 'tree' : 'flat', value => {
    config.tree = value === 'tree';
    rebuild(true);
  });
  const filter = monitorSelect('Filter', [['all', 'All processes'], ['endable', 'Accessible identity'], ['active', 'CPU activity']], 'all', () => rebuild(true));
  frame.options.append(tree, filter);
  const header = monitorElement('div', 'process-columns process-header');
  const table = monitorElement('div', 'process-table');
  table.setAttribute('role', 'grid');
  table.setAttribute('aria-label', 'Running processes');
  table.tabIndex = 0;
  const viewport = monitorElement('div', 'process-viewport');
  const canvas = monitorElement('div', 'process-spacer');
  const windowRows = monitorElement('div', 'process-window');
  const details = monitorElement('div', 'process-details');
  const description = monitorElement('div', 'monitor-detail');
  const end = monitorButton('End Process…', endSelection);
  const empty = monitorElement('div', 'monitor-empty', 'Collecting processes…');
  header.setAttribute('role', 'row');
  viewport.setAttribute('role', 'rowgroup');
  canvas.setAttribute('role', 'presentation');
  windowRows.setAttribute('role', 'presentation');
  viewport.append(canvas, windowRows);
  table.append(header, viewport);
  details.append(description, end);
  viewport.append(empty);
  frame.host.append(table, details);

  let visible = false;
  let pending;
  let viewportHeight = 0;
  let rows = [];
  let ordered = [];
  let sort = 'workingSet';
  let direction = -1;
  let selected;
  let busy = false;
  let loaded = false;
  const pool = [];
  const headers = new Map();

  for (const [field, label] of [['name', 'Process'], ['pid', 'PID'], ['cpu', 'CPU'], ['workingSet', 'RAM']]) {
    const cell = monitorElement('div');
    cell.setAttribute('role', 'columnheader');
    const button = monitorButton(label, () => {
      direction = sort === field ? -direction : Number(field === 'name' || field === 'pid') * 2 - 1;
      sort = field;
      rebuild(true);
    });
    cell.append(button);
    headers.set(field, { cell, button, label });
    header.append(cell);
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    const mode = filter.lastElementChild.value;
    const matching = rows.filter(row => (!query || row.name.toLowerCase().includes(query) || String(row.pid).includes(query)) &&
      (mode === 'all' || (mode === 'active' ? row.cpu > 0 : row.canEnd)));
    matching.sort((a, b) => {
      if (a[sort] == null || b[sort] == null) return Number(a[sort] == null) - Number(b[sort] == null) || a.pid - b.pid;
      const order = sort === 'name' ? a.name.localeCompare(b.name) : a[sort] - b[sort];
      return direction * order || a.pid - b.pid;
    });
    ordered = config.tree && !query && mode === 'all' ? processHierarchy(matching) : matching.map(row => ({ row, depth: 0 }));
    if (resetScroll) viewport.scrollTop = 0;
    canvas.style.height = ordered.length * processRowHeight + 'px';
    table.setAttribute('aria-rowcount', ordered.length + 1);
    frame.summary.textContent = loaded ? ordered.length + ' / ' + rows.length : '';
    empty.hidden = Boolean(ordered.length);
    empty.textContent = loaded ? 'No matching processes' : 'Collecting processes…';
    for (const [field, { cell, button, label }] of headers) {
      cell.setAttribute('aria-sort', field === sort ? (direction > 0 ? 'ascending' : 'descending') : 'none');
      button.textContent = label + (field === sort ? (direction > 0 ? ' ↑' : ' ↓') : '');
    }
    updateDetails();
    schedule();
  }

  function selectedRow() {
    return ordered.find(({ row }) => processIdentity(row) === selected)?.row;
  }

  function updateDetails() {
    const row = selectedRow();
    end.disabled = !row?.canEnd || busy;
    details.hidden = !row;
    if (!row) return;
    const date = row.started ? new Date(Number((BigInt(row.started) - 116444736000000000n) / 10000n)) : null;
    const parent = rows.find(candidate => candidate.pid === row.parent);
    const parentLabel = parent && (!parent.started || !row.started || BigInt(parent.started) <= BigInt(row.started))
      ? parent.name + ' (' + parent.pid + ')' : row.parent ?? '—';
    description.textContent = row.name + ' · PID ' + row.pid + ' · Parent ' + parentLabel +
      ' · Private memory ' + formatMetric(row.privateBytes, 'bytes') + ' · Session ' + (row.session ?? '—') +
      ' · Started ' + (date && Number.isFinite(date.getTime()) ? processDate.format(date) : '—') +
      (row.canEnd ? '' : ' · End unavailable');
  }

  async function endSelection() {
    const row = selectedRow();
    if (!row?.canEnd || busy) return;
    busy = true;
    updateDetails();
    try {
      if (await lease.end(row) && !signal.aborted && visible) {
        rows = rows.filter(candidate => processIdentity(candidate) !== processIdentity(row));
        rebuild(false);
        frame.setStatus('Ended ' + row.name + ' (PID ' + row.pid + ').');
        table.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!signal.aborted && visible) frame.setStatus(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    } finally {
      busy = false;
      if (!signal.aborted && visible) updateDetails();
    }
  }

  function choose(index, scroll) {
    const item = ordered[index];
    if (!item) return;
    selected = processIdentity(item.row);
    frame.setStatus('');
    if (scroll) {
      const top = index * processRowHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      if (top + processRowHeight > viewport.scrollTop + viewportHeight) viewport.scrollTop = top + processRowHeight - viewportHeight;
    }
    updateDetails();
    schedule();
  }

  function draw() {
    pending = undefined;
    if (!visible) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / processRowHeight) - 3);
    const count = Math.min(ordered.length - first, Math.ceil(viewportHeight / processRowHeight) + 7);
    windowRows.style.transform = 'translateY(' + first * processRowHeight + 'px)';
    table.removeAttribute('aria-activedescendant');
    for (let i = 0; i < count; i++) {
      if (!pool[i]) {
        const button = monitorElement('div', 'process-columns process-row');
        button.setAttribute('role', 'row');
        const cells = Array.from({ length: 4 }, () => monitorElement('span'));
        for (const cell of cells) cell.setAttribute('role', 'gridcell');
        button.append(...cells);
        button.addEventListener('click', () => { choose(Number(button.dataset.index)); table.focus({ preventScroll: true }); });
        windowRows.append(button);
        pool.push({ button, cells });
      }
      const { row, depth } = ordered[first + i];
      const { button, cells } = pool[i];
      button.hidden = false;
      button.dataset.index = first + i;
      button.id = pane.dataset.id + '-process-row-' + (first + i);
      button.setAttribute('aria-rowindex', first + i + 2);
      const isSelected = processIdentity(row) === selected;
      button.setAttribute('aria-selected', String(isSelected));
      if (isSelected) table.setAttribute('aria-activedescendant', button.id);
      const titles = [row.name, row.pid, formatMetric(row.cpu, '%'), formatMetric(row.workingSet, 'bytes')];
      cells.forEach((cell, index) => { cell.textContent = titles[index]; });
      cells[0].style.setProperty('--process-depth', Math.min(8, depth));
      cells[0].title = depth ? row.name + ' · Parent PID ' + row.parent : row.name;
    }
    for (let i = Math.max(0, count); i < pool.length; i++) pool[i].button.hidden = true;
  }

  function schedule() {
    if (visible && pending == null) pending = requestAnimationFrame(draw);
  }

  const observer = new ResizeObserver(([entry]) => { viewportHeight = entry.contentRect.height; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  table.addEventListener('keydown', event => {
    if (event.target !== table) return;
    const current = ordered.findIndex(({ row }) => processIdentity(row) === selected);
    const page = Math.max(1, Math.floor(viewportHeight / processRowHeight));
    const indices = { ArrowDown: current + 1, ArrowUp: current < 0 ? 0 : current - 1, Home: 0, End: ordered.length - 1, PageUp: current - page, PageDown: current + page };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    choose(Math.min(ordered.length - 1, Math.max(0, indices[event.key])), true);
  });
  search.addEventListener('input', () => rebuild(true));
  const lease = monitoringLease(environment, () => ['processes'], values => {
    const next = values.processes;
    if (next.error) {
      frame.setStatus('Process data unavailable. Retrying…');
      loaded = false;
      rows = [];
    } else {
      if (!loaded) frame.setStatus('');
      loaded = true;
      rows = next.value;
    }
    rebuild(false);
  }, frame.setStatus);
  rebuild(false);
  return {
    resume() { visible = true; observer.observe(viewport); lease.resume(); schedule(); },
    suspend() {
      visible = false;
      observer.disconnect();
      cancelAnimationFrame(pending);
      pending = undefined;
      lease.suspend();
    },
    focus: () => search.focus(),
    settings: () => frame.toggleSettings(true),
    serialize: () => config,
  };
}
