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

// A value as its number and its unit, so a card can set the number large and the unit small.
function metricParts(value, unit) {
  if (!Number.isFinite(value)) return ['—', ''];
  if (unit === '%' || unit === 'MHz' || unit === '°C') return [metricNumber.format(value), unit];
  const suffixes = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (value >= 1024 && index < suffixes.length - 1) { value /= 1024; index++; }
  return [metricNumber.format(value), suffixes[index] + (unit === 'rate' ? '/s' : '')];
}

function formatMetric(value, unit) {
  const [number, suffix] = metricParts(value, unit);
  return number + (suffix && suffix !== '%' ? ' ' : '') + suffix;
}

function registerMonitoringWidgets() {
  for (const [type, label, icon, create, short] of [
    ['monitor', 'System Monitor', 'monitor', initializeSystemMonitor, 'system'],
    ['processes', 'Process Manager', 'processes', initializeProcessManager, 'processes'],
  ]) {
    registerWidget(type, {
      label, short, icon, create, contexts: ['local', 'ssh'], settings: true,
      contextFor: fileContext,
      heading: config => [config.remote ? label + ' · ' + config.remote.name : label, icon],
      validate(value) {
        const interval = intervalOptions.includes(value?.interval) ? value.interval : 2000;
        const remote = sshRemote(value?.remote) ? { remote: sshRemote(value.remote) } : {};
        if (type === 'processes') return { ...remote, interval, tree: value?.tree === true };
        const groups = Object.keys(monitorGroups).filter(group => Array.isArray(value?.groups) && value.groups.includes(group));
        return {
          ...remote, interval, groups: groups.length ? groups : [...monitorDefaults],
          history: historyOptions.includes(value?.history) ? value.history : 180,
        };
      },
      launch: () => addWidget(active, monitoringRecord(type)),
    });
  }
}

function monitoringRecord(type, config) {
  const validated = widgetRegistry.get(type).validate(config);
  return widgetRecord(type, validated, fileContext(validated));
}

// On an SSH host a block first opens its own lease on the host (once); main checks for /proc there and runs
// one reader per host for every block on it. The lease ends with the block.
function monitoringConnection(remote, signal) {
  if (!remote) return { connect: async () => null, target: null };
  const lease = crypto.randomUUID();
  let pending;
  const connection = {
    target: lease, info: null,
    connect() {
      pending ||= window.jov.metricsSshConnect(lease, remote).then(info => { connection.info = info; return info; }, error => { pending = undefined; throw error; });
      return pending;
    },
  };
  signal.addEventListener('abort', () => { window.jov.metricsSshRelease(lease).catch(() => {}); }, { once: true });
  return connection;
}

// The host chip (or This PC tool) and Connection… in the gear; switching puts a new block in this one's place.
function monitoringConnectionControls({ tab, pane, record }, panel) {
  const remote = record.config.remote;
  const choose = anchor => showConnectionMenu(anchor?.isConnected ? anchor : panel.button, remote, choice => {
    if ((choice ? sshFileKey(choice) : '') === (remote ? sshFileKey(remote) : '')) return;
    const { remote: _, ...settings } = record.config;
    replaceWidget(tab, pane, monitoringRecord(record.type, { ...settings, ...(choice ? { remote: choice } : {}) }));
  });
  if (remote) pane.querySelector('.pane-title').after(connectionChip(remote, chip => choose(chip)));
  else paneTools(pane).prepend(toolButton('laptop', 'Connection: This PC', () => choose()));
  panel.element.append(uiActions(button('Connection…', () => choose(panel.button), 'This PC or an SSH profile')));
}

// One renderer listener dispatches batches already scoped to visible leases.
function monitoringLease({ record, signal }, fields, receive, onError) {
  let id;
  let subscription;
  const connection = monitoringConnection(record.config.remote, signal);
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
    connection.connect().then(() => {
      if (id !== token || subscription !== signature) return;
      return window.jov.subscribeMetrics(id, record.context, keys, record.config.interval, connection.target);
    }).catch(error => {
      if (id !== token || subscription !== signature) return;
      suspend();
      onError(errorText(error));
    });
  }

  return {
    resume, suspend, update, connection,
    end: row => window.jov.endProcess(id, row.pid, row.started),
  };
}

// Monitors follow the header-first pattern: the gear opens the shared settings panel, the header
// metadata carries the summary, and the status line appears only for notices and errors.
function monitorFrame(environment, onConfigure, label) {
  const { pane, record } = environment;
  const config = record.config;
  const host = uiElement('div', 'monitor-widget');
  const panel = widgetPanel(pane, label + ' settings');
  const status = widgetStatus();
  paneTools(pane).append(panel.button);
  monitoringConnectionControls(environment, panel);
  panel.element.append(uiSetting('Refresh', uiSelect('Refresh interval', intervalOptions.map(ms => [ms, 'Every ' + ms / 1000 + ' s']), config.interval, value => {
    config.interval = Number(value);
    onConfigure();
  })));
  host.append(panel.element);
  pane.append(host);
  const summary = pane.querySelector('.pane-meta');
  return {
    host, panel, status: status.element,
    setSummary(text) { if (summary.textContent !== text) summary.textContent = text; },
    setStatus(message) { status.set(message, 'error'); },
    setNotice(message) { status.set(message, 'notice'); },
  };
}

// A smooth curve through one unbroken run of samples. The tangents are limited (monotone cubic), so the
// curve passes through every sample and never rises above or falls below its neighbours.
function monitorCurve(run) {
  const [first] = run;
  let data = 'M' + first.x.toFixed(1) + ',' + first.y.toFixed(2);
  if (run.length === 1) return data + 'h0.1';
  const widths = run.slice(1).map((point, i) => point.x - run[i].x);
  const slopes = widths.map((width, i) => (run[i + 1].y - run[i].y) / width);
  const tangents = run.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === slopes.length) return slopes[i - 1];
    const before = slopes[i - 1];
    const after = slopes[i];
    if (before * after <= 0) return 0;
    const near = 2 * widths[i] + widths[i - 1];
    const far = widths[i] + 2 * widths[i - 1];
    return (near + far) / (near / before + far / after);
  });
  widths.forEach((width, i) => {
    const from = run[i];
    const to = run[i + 1];
    data += 'C' + [
      from.x + width / 3, from.y + tangents[i] * width / 3,
      to.x - width / 3, to.y - tangents[i + 1] * width / 3, to.x, to.y,
    ].map((value, j) => value.toFixed(j % 2 ? 2 : 1)).join(',');
  });
  return data;
}

// One series as SVG path data in a 1000 x 40 box that ends at `end`: the line, the area under it, and the
// height of the newest sample (null when that sample has no value). A missing value or a pause breaks the line.
function monitorTrace(points, series, end, duration, scale) {
  const runs = [];
  let run;
  let previousTime;
  for (const point of points) {
    const value = point.values[series];
    if (!Number.isFinite(value)) { run = undefined; continue; }
    if (!run || point.time <= previousTime || point.time - previousTime > point.maxGap) runs.push(run = []);
    run.push({
      x: 1000 * (1 - (end - point.time) / duration),
      y: 38 - 34 * Math.max(0, Math.min(1, value / scale)),
    });
    previousTime = point.time;
  }
  return {
    line: runs.map(monitorCurve).join(''),
    area: runs.filter(item => item.length > 1).map(item => monitorCurve(item) + 'V40H' + item[0].x.toFixed(1) + 'Z').join(''),
    head: run?.length ? run.at(-1).y : null,
  };
}

function initializeSystemMonitor(environment) {
  const { pane, record } = environment;
  const config = record.config;
  const sectionByGroup = new Map();
  const history = new Map();
  const latest = new Map();
  const frame = monitorFrame(environment, () => lease.update(), 'System Monitor');
  const sections = uiElement('div', 'monitor-sections');
  sections.tabIndex = 0;
  sections.setAttribute('role', 'group');
  sections.setAttribute('aria-label', 'System metrics');
  let selectedCore = 0;
  let selectedVolume = '';
  let visible = false;
  let renderFrame;
  const dirty = new Set();
  const received = new Map();
  // How far each field's chart moved with its newest sample, in milliseconds; the chart glides that far once.
  const moved = new Map();
  const interrupted = new Set();
  frame.host.append(sections, frame.status);
  frame.panel.element.append(uiSetting('History', uiSelect('History length', historyOptions.map(seconds => [seconds, seconds / 60 + ' min']), config.history, value => {
    config.history = Number(value);
    frame.setSummary(config.history / 60 + ' min history');
    scheduleDraw();
  })));
  const toggles = uiElement('fieldset', 'widget-setting-group');
  toggles.append(uiElement('legend', '', 'Metrics'));
  const checkboxes = [];
  for (const [group, [label]] of Object.entries(monitorGroups)) {
    const row = uiSwitch(label, config.groups.includes(group), () => {
      config.groups = checkboxes.filter(([, item]) => item.checked).map(([name]) => name);
      updateSections();
      lease.update();
    });
    toggles.append(row);
    checkboxes.push([group, row.input]);
  }
  frame.panel.element.append(toggles);

  function makeSection(group, label) {
    const section = uiElement('section', 'monitor-section');
    section.dataset.group = group;
    const heading = uiElement('div', 'monitor-heading');
    const select = uiElement('select');
    select.setAttribute('aria-label', group === 'cores' ? 'Core history' : 'Disk history');
    select.addEventListener('change', () => {
      if (group === 'cores') selectedCore = Number(select.value);
      if (group === 'disk') selectedVolume = select.value;
      scheduleDraw();
    });
    const bars = uiElement('span', 'monitor-bars');
    bars.setAttribute('aria-hidden', 'true');
    heading.append(uiElement('h3', '', label));
    if (group === 'cores' || group === 'disk') heading.append(select);
    if (group === 'cpu') heading.append(bars);
    const values = uiElement('div', 'monitor-values');
    const number = uiElement('strong');
    const unit = uiElement('span', 'monitor-unit');
    const name = uiElement('span', 'monitor-name');
    values.append(number, unit, ' ', name);
    const notes = uiElement('div', 'monitor-notes');
    const second = uiElement('span', 'monitor-second');
    const detail = uiElement('div', 'monitor-detail');
    // The share of RAM explains the reading above it, so it comes before swap.
    notes.append(...(group === 'memory' ? [detail, second] : [second, detail]));
    // The plot clips the chart, so a new sample can glide in from the right; the dot stays outside the clip.
    const chart = uiElement('div', 'monitor-chart');
    chart.setAttribute('aria-hidden', 'true');
    const plot = uiElement('div', 'monitor-plot');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 40');
    svg.setAttribute('preserveAspectRatio', 'none');
    const [area, secondLine, line] = ['monitor-area', 'monitor-line-second', 'monitor-line'].map(className => {
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('class', className);
      svg.append(path);
      return path;
    });
    plot.append(svg);
    const head = uiElement('div', 'monitor-head');
    head.append(uiElement('i'));
    chart.append(plot, head);
    section.append(heading, values, notes, chart);
    return { section, select, bars, number, unit, name, second, detail, chart, svg, area, line, secondLine, head, height: null, motion: [] };
  }

  function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  // Only Effects: Full moves the chart, and only for a new sample, so it is still between samples.
  function glide(card, share, from) {
    for (const animation of card.motion) animation.cancel();
    card.motion = [];
    if (!share || settings.effects !== 'full' || !matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches) return;
    const timing = { duration: 600, easing: getComputedStyle(document.documentElement).getPropertyValue('--out').trim() || 'ease-out' };
    card.motion.push(card.svg.animate([{ translate: share * 100 + '% 0' }, { translate: '0 0' }], timing));
    if (from != null && card.height != null) card.motion.push(card.head.animate([{ translate: '0 ' + from + '%' }, { translate: '0 ' + card.height + '%' }], timing));
  }

  function updateSections() {
    for (const [, input] of checkboxes) input.disabled = input.checked && config.groups.length === 1;
    for (const [group, section] of sectionByGroup) {
      if (config.groups.includes(group)) continue;
      glide(section);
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

  // The line under the reading: the second series, whose trace is the dashed one.
  function secondText(series, value) {
    if (!series) return '';
    const [label, number, unit, total] = series;
    return label + ' ' + formatMetric(number, unit) + (label === 'Swap' && value && Number.isFinite(total) ? ' of ' + formatMetric(total, 'bytes') : '');
  }

  function detailText(group, field, value, series) {
    if (group === 'gpu' && latest.has(field) && value == null) return 'No GPU engine counters available';
    if (group === 'memory' && value) return formatMetric(100 * value.used / value.total, '%') + ' of ' + formatMetric(value.total, 'bytes') + ' RAM';
    if (group === 'disk' && value?.volumes.length) {
      return value.volumes.map(volume => volume.mount + '  ' + formatMetric(volume.total - volume.free, 'bytes') + ' / ' + formatMetric(volume.total, 'bytes')).join(' · ');
    }
    // Rates compare two samples, so the first one after opening or resuming has no value yet.
    if (!series.some(([, number]) => Number.isFinite(number))) return (received.get(field) || 0) > 1 ? 'Unavailable' : 'Collecting…';
    return group === 'cpu' ? value.cores.length + (value.cores.length === 1 ? ' core' : ' cores') : '';
  }

  function drawCores(card, cores) {
    if (cores && card.select.length !== cores.length) {
      card.select.replaceChildren(...cores.map((_, i) => new Option('Core ' + (i + 1), i)));
      card.select.value = selectedCore;
    }
    card.select.disabled = !cores?.length;
    card.detail.classList.add('monitor-cores');
    if (!cores) return;
    card.detail.replaceChildren(...cores.map((load, index) => {
      const meter = uiElement('progress');
      meter.max = 100;
      if (load != null) meter.value = load;
      else meter.hidden = true;
      const label = 'Core ' + (index + 1) + ' · ' + formatMetric(load, '%');
      meter.setAttribute('aria-label', label);
      meter.title = label;
      return meter;
    }));
  }

  // A small bar per core beside CPU; past 24 cores they would crowd the label, and CPU Cores shows them all.
  function drawBars(card, cores = []) {
    const loads = cores.length > 24 ? [] : cores;
    while (card.bars.childElementCount > loads.length) card.bars.lastChild.remove();
    while (card.bars.childElementCount < loads.length) card.bars.append(uiElement('i'));
    loads.forEach((load, index) => card.bars.children[index].style.setProperty('--load', Math.max(8, load || 0) / 100));
  }

  function drawDiskChoices(card, volumes) {
    const options = ['', ...volumes.map(volume => volume.mount)];
    if (options.join('|') !== Array.from(card.select.options, option => option.value).join('|')) {
      card.select.replaceChildren(...options.map(mount => new Option(mount ? mount + ' Capacity' : 'Throughput', mount)));
    }
    if (!options.includes(selectedVolume)) selectedVolume = '';
    card.select.value = selectedVolume;
    card.select.hidden = !volumes.length;
  }

  function drawChart(card, group, field, series) {
    const duration = config.history * 1000;
    // The chart ends at the newest sample. After a pause it ends now, until a fresh sample arrives.
    const paused = interrupted.has(field);
    const end = paused ? Date.now() : latest.get(field)?.time ?? Date.now();
    const all = history.get(field) || [];
    const first = all.findIndex(point => point.time >= end - duration);
    // Two samples left of the window keep the left edge filled while the chart glides.
    const points = first < 0 ? [] : all.slice(Math.max(0, first - 2)).map(point => ({
      time: point.time, maxGap: point.maxGap, values: seriesFor(group, point.value).map(entry => entry[1]),
    }));
    const rateMax = Math.max(1, ...points.flatMap(point => point.values.filter(Number.isFinite)));
    const traces = [0, 1].map(index => monitorTrace(points, index, end, duration, series[index]?.[3] || (group === 'hardware' ? Math.max(6000, rateMax) : rateMax)));
    card.line.setAttribute('d', traces[0].line);
    card.area.setAttribute('d', traces[0].area);
    card.secondLine.setAttribute('d', traces[1].line);
    card.svg.toggleAttribute('hidden', !traces[0].line && !traces[1].line);
    const from = card.height;
    card.height = paused || traces[0].head == null ? null : traces[0].head / 40 * 100;
    card.head.hidden = card.height == null;
    if (card.height != null) card.head.style.translate = '0 ' + card.height + '%';
    glide(card, (moved.get(field) || 0) / duration, from);
  }

  function draw() {
    renderFrame = undefined;
    if (!visible) return;
    for (const [group, card] of sectionByGroup) {
      const field = monitorGroups[group][1];
      if (!dirty.has(field)) continue;
      const value = latest.get(field)?.value;
      if (group === 'disk') drawDiskChoices(card, value?.volumes || []);
      if (group === 'cpu') drawBars(card, value?.cores);
      const series = seriesFor(group, value);
      const [label, number, unit] = series[0];
      const [figure, suffix] = metricParts(number, unit);
      setText(card.number, figure);
      setText(card.unit, suffix && suffix !== '%' ? ' ' + suffix : suffix);
      setText(card.name, label);
      setText(card.second, secondText(series[1], value));
      if (group === 'cores') drawCores(card, value?.cores);
      if (group !== 'cores' || !value?.cores) setText(card.detail, detailText(group, field, value, series));
      drawChart(card, group, field, series);
    }
    dirty.clear();
    moved.clear();
  }

  // Redraws the cards that read these fields, or every card.
  function scheduleDraw(fields = Object.values(monitorGroups).map(([, field]) => field)) {
    for (const field of fields) dirty.add(field);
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
      const resumed = interrupted.delete(field);
      if (points.length && !resumed) moved.set(field, Math.max(0, sample.time - points.at(-1).time));
      points.push({ ...sample, maxGap: resumed ? 0 : Math.max(12000, config.interval * 2) });
      while (points.length > 900 || points[0].time < sample.time - 900000) points.shift();
    }
    scheduleDraw(keys);
  }, frame.setStatus);

  frame.setSummary(config.history / 60 + ' min history');
  updateSections();
  return {
    resume() { visible = true; lease.resume(); scheduleDraw(); },
    suspend() {
      visible = false;
      frame.panel.close();
      for (const field of history.keys()) interrupted.add(field);
      received.clear();
      moved.clear();
      for (const card of sectionByGroup.values()) glide(card);
      cancelAnimationFrame(renderFrame);
      renderFrame = undefined;
      lease.suspend();
    },
    focus: () => sections.focus(),
    settings: () => frame.panel.show(),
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
  const frame = monitorFrame(environment, () => lease.update(), 'Process Manager');
  frame.host.classList.add('process-widget');
  pane.classList.add('process-block');
  const search = uiElement('input');
  search.type = 'search';
  search.name = 'process-search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = 'Name or PID…';
  search.setAttribute('aria-label', 'Search process name or PID');
  const searchField = uiElement('label', 'pane-search');
  searchField.append(icon('search'), search);
  (pane.querySelector('.connection-chip') || pane.querySelector('.pane-title')).after(searchField);
  const tree = uiSelect('Process view', [['flat', 'List'], ['tree', 'Process tree']], config.tree ? 'tree' : 'flat', value => {
    config.tree = value === 'tree';
    rebuild(true);
  });
  const filter = uiSelect('Process filter', [['all', 'All processes'], ['endable', 'Can be ended'], ['active', 'Using CPU']], 'all', () => rebuild(true));
  frame.panel.element.append(uiSetting('View', tree), uiSetting('Show', filter));
  const header = uiElement('div', 'process-columns process-header');
  const table = uiElement('div', 'process-table');
  table.setAttribute('role', 'grid');
  table.setAttribute('aria-label', 'Running processes');
  table.tabIndex = 0;
  const viewport = uiElement('div', 'process-viewport');
  const canvas = uiElement('div', 'process-spacer');
  const windowRows = uiElement('div', 'process-window');
  const details = uiElement('div', 'process-details');
  const description = uiElement('div', 'monitor-detail');
  const end = button('End Process…', endSelection);
  end.className = 'danger';
  const empty = widgetState();
  header.setAttribute('role', 'row');
  viewport.setAttribute('role', 'rowgroup');
  canvas.setAttribute('role', 'presentation');
  windowRows.setAttribute('role', 'presentation');
  viewport.append(canvas, windowRows);
  table.append(header, viewport);
  details.append(description, end);
  viewport.append(empty.element);
  frame.host.append(table, details, frame.status);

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
  let pointerY;

  // With Effects on, one highlight sits behind the row under the pointer and glides to the next one
  // (style.css). It is placed from the pointer, not from a row, because rows are reused while scrolling.
  function placeHover(glide) {
    const index = pointerY == null ? -1 : Math.floor((pointerY - viewport.getBoundingClientRect().top + viewport.scrollTop) / processRowHeight);
    const shown = index >= 0 && index < ordered.length;
    viewport.toggleAttribute('data-glide', glide && shown);
    viewport.style.setProperty('--glide-h', shown ? processRowHeight + 'px' : '0px');
    if (shown) viewport.style.setProperty('--glide-y', index * processRowHeight + 'px');
  }

  function clearHover() {
    pointerY = undefined;
    placeHover(false);
  }

  for (const [field, label] of [['name', 'Process'], ['pid', 'PID'], ['cpu', 'CPU'], ['workingSet', 'RAM']]) {
    const cell = uiElement('div');
    cell.setAttribute('role', 'columnheader');
    const control = button(label, () => {
      direction = sort === field ? -direction : Number(field === 'name' || field === 'pid') * 2 - 1;
      sort = field;
      rebuild(true);
    }, 'Sort by ' + label);
    cell.append(control);
    headers.set(field, { cell, button: control, label });
    header.append(cell);
  }

  function rebuild(resetScroll) {
    const query = search.value.trim().toLowerCase();
    const mode = filter.value;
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
    if (pointerY != null) placeHover(false);
    table.setAttribute('aria-rowcount', ordered.length + 1);
    frame.setSummary(loaded ? ordered.length + ' of ' + rows.length : '');
    if (ordered.length) empty.hide();
    else if (loaded) empty.show({ symbol: 'search', title: 'No matching processes', detail: 'Change the search or the Show filter.' });
    else empty.show({ symbol: 'processes', tone: 'loading', title: 'Collecting processes…' });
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
    // Windows rows carry a FILETIME; rows from macOS and SSH hosts carry the start time in milliseconds and an owner.
    const posix = config.remote || 'startedAt' in row;
    const date = posix ? (Number.isFinite(row.startedAt) ? new Date(row.startedAt) : null)
      : row.started ? new Date(Number((BigInt(row.started) - 116444736000000000n) / 10000n)) : null;
    const parent = rows.find(candidate => candidate.pid === row.parent);
    const parentLabel = parent && (!parent.started || !row.started || BigInt(parent.started) <= BigInt(row.started))
      ? parent.name + ' (' + parent.pid + ')' : row.parent ?? '—';
    description.textContent = row.name + ' · PID ' + row.pid + ' · Parent ' + parentLabel +
      (posix ? ' · User ' + (row.user ?? '—') : ' · Private memory ' + formatMetric(row.privateBytes, 'bytes') + ' · Session ' + (row.session ?? '—')) +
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
        frame.setNotice('Ended ' + row.name + ' (PID ' + row.pid + ').');
        table.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!signal.aborted && visible) frame.setStatus(errorText(error));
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
        const button = uiElement('div', 'process-columns process-row');
        button.setAttribute('role', 'row');
        const cells = Array.from({ length: 4 }, () => uiElement('span'));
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
  viewport.addEventListener('scroll', () => {
    if (pointerY != null) placeHover(false);
    schedule();
  }, { passive: true });
  viewport.addEventListener('pointermove', event => {
    const entered = pointerY == null;
    pointerY = event.clientY;
    placeHover(!entered);
  });
  viewport.addEventListener('pointerleave', clearHover);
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
      frame.panel.close();
      observer.disconnect();
      clearHover();
      cancelAnimationFrame(pending);
      pending = undefined;
      lease.suspend();
    },
    focus: () => search.focus(),
    settings: () => frame.panel.show(),
    serialize: () => config,
  };
}

if (typeof module !== 'undefined') module.exports = { metricParts, formatMetric, monitorTrace };
