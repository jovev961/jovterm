'use strict';

const os = require('node:os');
const { isId } = require('./util');
const { netRequest } = require('./helper');
const { parseSockets, parseInterfaces, interfaceRates } = require('./network-data');

const minimum = { cpu: 1000, hardware: 5000, memory: 1000, disk: 2000, network: 1000, gpu: 2000, processes: 2000, sockets: 2000, interfaces: 2000 };
const nativeFields = new Set(Object.keys(minimum).filter(field => field !== 'cpu'));
const percent = value => Math.max(0, Math.min(100, value));
const numeric = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

function cpuTimes() {
  return os.cpus().map(({ times }) => ({ idle: times.idle, total: times.user + times.nice + times.sys + times.idle + times.irq }));
}

function cpuUsage(previous, current) {
  const cores = current.map((core, index) => {
    const before = previous?.[index];
    const total = core.total - before?.total;
    return total > 0 ? percent(100 * (1 - (core.idle - before.idle) / total)) : null;
  });
  const valid = cores.filter(value => value != null);
  return { total: valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null, cores };
}

function parseProcesses(text) {
  const rows = [];
  for (const record of text.split('\x1e')) {
    const parts = record.split('\t');
    if (parts.length !== 8 || !/^\d+$/.test(parts[0])) continue;
    rows.push({
      pid: Number(parts[0]), name: parts[1].slice(0, 260), cpuMs: numeric(parts[2]),
      workingSet: numeric(parts[3]), privateBytes: numeric(parts[4]),
      started: /^\d{1,20}$/.test(parts[5]) ? parts[5] : null,
      session: numeric(parts[6]), parent: numeric(parts[7]),
    });
  }
  return rows;
}

// Processes with an unverified creation time cannot be matched across snapshots.
function processRates(previous, rows, elapsedMs, cores) {
  const before = new Map(previous?.filter(row => row.started).map(row => [row.pid + ':' + row.started, row.cpuMs]));
  return rows.map(row => {
    const prior = before.get(row.pid + ':' + row.started);
    const cpu = row.cpuMs == null || prior == null || row.cpuMs < prior || elapsedMs <= 0 ? null
      : percent(100 * (row.cpuMs - prior) / (elapsedMs * cores));
    return { ...row, cpu };
  });
}

function counterRates(previous, current, elapsed) {
  return current.map((value, index) => {
    const prior = previous?.[index];
    return value != null && prior != null && value >= prior && elapsed > 0 ? 1000 * (value - prior) / elapsed : null;
  });
}

// Provider samples are context-scoped. A remote provider can implement this same
// field contract with its own transport, capability detection and authorization.
function localProvider(helper, getAppPids) {
  return {
    requiresLease: field => nativeFields.has(field),
    acquire: () => helper.acquire(),
    release: () => helper.release(),
    async collect(field, previous, signal) {
      if (field === 'cpu') {
        const raw = cpuTimes();
        return { raw, value: cpuUsage(previous?.raw, raw) };
      }
      if (field === 'memory') {
        const total = os.totalmem();
        const free = os.freemem();
        const [swapTotal, swapUsed] = (await helper.request('swap').catch(() => '')).split('\t').map(numeric);
        return { value: { total, used: total - free, swapTotal, swapUsed } };
      }
      if (field === 'disk' || field === 'network') {
        const raw = (await helper.request(field === 'network' ? 'net' : 'disk')).split(' ').map(numeric);
        if (raw.length !== 2 || raw.some(value => value == null)) throw new Error('Counters unavailable.');
        const time = performance.now();
        const rates = counterRates(previous?.raw, raw, time - previous?.time);
        let value = { rates };
        let capacityTime = previous?.capacityTime;
        if (field === 'disk') {
          let volumes = previous?.value.volumes;
          if (!volumes || time - capacityTime >= 15000) {
            signal.throwIfAborted();
            const records = await helper.request('volumes').catch(() => '');
            volumes = records.split('\x1e').filter(Boolean).map(record => {
              const [mount, total, free] = record.split('\t');
              return { mount, total: numeric(total), free: numeric(free) };
            }).filter(volume => volume.total > 0 && volume.free != null);
            capacityTime = time;
          }
          value = { rates, volumes };
        }
        return { raw, time, value, capacityTime };
      }
      if (field === 'hardware') {
        const [frequency, temperature] = (await helper.request('hardware')).split('\t').map(numeric);
        return { value: { frequency, temperature } };
      }
      if (field === 'gpu') {
        const utilization = numeric(await helper.request('gpu'));
        return { value: utilization == null ? null : percent(utilization) };
      }
      if (field === 'sockets') {
        const rows = parseSockets(await netRequest(helper, 'sockets'));
        const protectedPids = new Set(getAppPids());
        return { value: rows.map(row => ({ ...row, canEnd: Boolean(row.started && row.pid > 4 && !protectedPids.has(row.pid)) })) };
      }
      if (field === 'interfaces') {
        const raw = parseInterfaces(await netRequest(helper, 'ifaces'));
        if (!raw.length) throw new Error('Network adapters unavailable.');
        const time = performance.now();
        return { raw, time, value: interfaceRates(previous?.raw, raw, time - previous?.time) };
      }
      const raw = parseProcesses(await helper.request('procs'));
      if (!raw.length) throw new Error('Process list unavailable.');
      const time = performance.now();
      const protectedPids = new Set(getAppPids());
      return {
        raw, time,
        value: processRates(previous?.raw, raw, time - previous?.time, os.availableParallelism())
          .map(row => ({ ...row, canEnd: Boolean(row.started && row.pid > 4 && !protectedPids.has(row.pid)) })),
      };
    },
  };
}

function createCollector({ provider, send }) {
  const leases = new Map();
  const fields = new Map();
  let timer;
  let running = false;
  let native = false;
  const queries = {};

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    const wanted = new Map();
    for (const lease of leases.values()) {
      for (const field of lease.fields) wanted.set(field, Math.min(wanted.get(field) ?? Infinity, Math.max(lease.interval, minimum[field])));
    }
    const needsNative = [...wanted.keys()].some(field => provider.requiresLease(field));
    if (native !== needsNative) {
      native = needsNative;
      if (native) provider.acquire();
      else provider.release();
    }
    for (const [field, state] of fields) {
      if (wanted.has(field)) continue;
      state.controller.abort();
      fields.delete(field);
    }
    for (const [field, interval] of wanted) {
      if (!fields.has(field)) fields.set(field, { due: 0, controller: new AbortController() });
      const state = fields.get(field);
      state.interval = interval;
      if (state.last != null) state.due = Math.max(state.last + interval, (state.completed ?? 0) + 100);
    }
    if (!running && fields.size) {
      timer = setTimeout(tick, Math.max(0, Math.min(...[...fields.values()].map(state => state.due)) - performance.now()));
    }
  }

  function deliveries() {
    const targets = new Map();
    const values = {};
    for (const [id, lease] of leases) {
      for (const field of lease.fields) {
        const sample = fields.get(field)?.sample;
        if (!sample) continue;
        const last = lease.last.get(field);
        if (last != null && (sample.at <= last || sample.at - last < Math.max(minimum[field], lease.interval) - 20)) continue;
        lease.last.set(field, sample.at);
        if (!targets.has(id)) targets.set(id, []);
        targets.get(id).push(field);
        values[field] = sample.payload;
      }
    }
    if (targets.size) send('metrics:sample', values, [...targets]);
  }

  async function tick() {
    timer = undefined;
    running = true;
    const now = performance.now();
    try {
      await Promise.all([...fields].filter(([, state]) => state.due <= now + 1).map(async ([field, state]) => {
        state.last = now;
        queries[field] = (queries[field] ?? 0) + 1;
        let payload;
        try {
          state.result = await provider.collect(field, state.result, state.controller.signal);
          payload = { value: state.result.value };
        } catch {
          payload = { error: 'Unavailable' };
        }
        state.completed = performance.now();
        state.sample = { at: now, payload: { time: Date.now(), ...payload } };
      }));
      deliveries();
    } finally {
      running = false;
      schedule();
    }
  }

  return {
    subscribe(id, requested, interval) {
      if (!isId(id) || !Array.isArray(requested) || requested.length > Object.keys(minimum).length ||
          !requested.length || !requested.every(field => typeof field === 'string' && Object.hasOwn(minimum, field)) ||
          !Number.isInteger(interval) || interval < 1000 || interval > 10000) throw new Error('Invalid monitor configuration.');
      if (!leases.has(id) && leases.size >= 32) throw new Error('Too many visible monitoring widgets.');
      const previous = leases.get(id);
      const last = new Map([...(previous?.last ?? [])].filter(([field]) => requested.includes(field)));
      leases.set(id, { fields: new Set(requested), interval, last });
      schedule();
      deliveries();
    },
    unsubscribe(id) {
      if (isId(id) && leases.delete(id)) schedule();
    },
    hasProcesses: id => leases.get(id)?.fields.has('processes'),
    // A Network block may end a socket's process: its lease reads `sockets` and the row must be in the latest snapshot.
    hasSockets: id => leases.get(id)?.fields.has('sockets'),
    canEnd: id => Boolean(leases.get(id)?.fields.has('processes') || leases.get(id)?.fields.has('sockets')),
    // The latest row for this pid and start time among the fields this lease reads.
    findProcess(id, pid, started) {
      const lease = leases.get(id);
      for (const field of ['processes', 'sockets']) {
        if (!lease?.fields.has(field)) continue;
        const row = fields.get(field)?.result?.value?.find(item => item.pid === pid && item.started === started);
        if (row) return row;
      }
      return undefined;
    },
    latest: field => fields.get(field)?.result?.value,
    stopAll() { leases.clear(); schedule(); },
    stats: () => ({ leases: leases.size, timer: Boolean(timer), running, queries: { ...queries } }),
  };
}

// One collector per context: this PC, and each SSH host with a Monitoring block open on it. A subscription
// names its context; one on an SSH host also names the block's connection lease from metrics:ssh-connect.
// `sshExec` may be a function returning it, since main creates it after monitoring.
module.exports = function registerMetrics({ handle, send, helper, getAppPids, confirmEnd, sshExec: sshSource, platform = process.platform }) {
  const { remoteProvider, metricsProbe } = require('./remote-metrics');
  const ssh = () => (typeof sshSource === 'function' ? sshSource() : sshSource);
  // This PC: Windows counters through the PowerShell helper, macOS through short-lived system tools.
  const mac = platform === 'darwin' ? require('./mac-metrics') : null;
  const collector = createCollector({ provider: mac ? mac.macProvider(getAppPids) : localProvider(helper, getAppPids), send });
  // SSH host key → { collector, provider, name }.
  const remotes = new Map();
  // A block's connection lease → { key, info }.
  const remoteBlocks = new Map();
  // Subscription id → the SSH host key it reads (local subscriptions are not listed).
  const subscriptions = new Map();
  let confirming = false;

  function remoteFor(target, context) {
    const block = isId(target) ? remoteBlocks.get(target) : undefined;
    if (!block || !ssh()?.hasHost(block.key) || context.reference !== block.key) throw new Error('Not connected to this SSH host. Reopen the block to connect again.');
    let remote = remotes.get(block.key);
    if (!remote) {
      const provider = remoteProvider({ sshExec: ssh(), key: block.key, info: block.info });
      remote = { collector: createCollector({ provider, send }), provider, name: ssh().nameOf(block.key) || block.key, info: block.info };
      remotes.set(block.key, remote);
    }
    return { key: block.key, ...remote };
  }

  function unsubscribe(id) {
    const key = subscriptions.get(id);
    subscriptions.delete(id);
    if (key) remotes.get(key)?.collector.unsubscribe(id);
    else collector.unsubscribe(id);
  }

  // A host's collector goes with the last monitoring block on it (other blocks may keep the host open).
  function forgetClosedHosts() {
    const open = new Set([...remoteBlocks.values()].map(block => block.key));
    for (const [key, remote] of remotes) {
      if (open.has(key) && ssh()?.hasHost(key)) continue;
      remote.collector.stopAll();
      remotes.delete(key);
      for (const [id, owner] of subscriptions) if (owner === key) subscriptions.delete(id);
    }
  }

  handle('metrics:subscribe', (id, context, fields, interval, target) => {
    if (context?.kind === 'ssh' && typeof context.reference === 'string') {
      const remote = remoteFor(target, context);
      if (subscriptions.has(id) && subscriptions.get(id) !== remote.key) unsubscribe(id);
      else if (!subscriptions.has(id)) collector.unsubscribe(id);
      remote.collector.subscribe(id, fields, interval);
      subscriptions.set(id, remote.key);
      return;
    }
    if (context?.kind !== 'local' || context.reference != null) throw new Error('Monitoring is available for this PC and SSH hosts.');
    if (subscriptions.has(id)) unsubscribe(id);
    // Windows and macOS have local collectors; other systems show this instead of invented values.
    if (platform !== 'win32' && !mac) throw new Error('System monitoring is not available on this system yet.');
    collector.subscribe(id, fields, interval);
  });
  handle('metrics:unsubscribe', unsubscribe);
  // Leases an SSH host for one monitoring block and checks it is a Linux host with /proc.
  handle('metrics:ssh-connect', async (lease, profile) => {
    if (!ssh()) throw new Error('Monitoring over SSH is not available.');
    const info = await ssh().connect(lease, profile, metricsProbe);
    remoteBlocks.set(lease, { key: info.key, info });
    return { key: info.key, askedSecret: info.askedSecret };
  });
  handle('metrics:ssh-release', lease => {
    if (!isId(lease)) return;
    remoteBlocks.delete(lease);
    ssh()?.release(lease);
    forgetClosedHosts();
  });

  // On an SSH host: the row must be in the latest snapshot and the user's own; the reader checks the start
  // time again just before kill -TERM.
  async function endRemote(remote, lease, pid, started) {
    const allowed = () => remotes.get(remote.key)?.collector === remote.collector && remote.collector.canEnd(lease);
    const row = remote.collector.findProcess(lease, pid, started);
    if (!row) throw new Error('The process has already exited or its PID was reused.');
    if (!row.canEnd) throw new Error('Only your own processes on ' + remote.name + ' can be ended.');
    if (!await confirmEnd(row.name + ' on ' + remote.name, pid) || !allowed()) return false;
    const outcome = (await remote.provider.request('end', [pid, started])).trim();
    if (outcome === 'ok') return true;
    if (outcome === 'denied') throw new Error(remote.name + ' denied ending this process.');
    throw new Error('The process has already exited or its PID was reused.');
  }

  handle('process:kill', async (lease, pid, started) => {
    const key = subscriptions.get(lease);
    const remote = key ? { key, ...remotes.get(key) } : undefined;
    const owner = remote?.collector || collector;
    if (!owner.canEnd(lease) || !Number.isInteger(pid) || pid <= (remote ? 1 : 4) || pid > 0x7fffffff ||
        typeof started !== 'string' || !/^\d{1,20}$/.test(started)) throw new Error('Choose an available process to end.');
    if (confirming) return false;
    if (remote) {
      confirming = true;
      try { return await endRemote(remote, lease, pid, started); } finally { confirming = false; }
    }
    function allowed() {
      return collector.canEnd(lease) && !getAppPids().includes(pid);
    }
    if (!allowed()) throw new Error('JovTerm protects its own processes and terminals.');
    // A Network block ends only a process that owns a socket in its latest snapshot.
    if (!collector.hasProcesses(lease) && !collector.findProcess(lease, pid, started)) throw new Error('The process has already exited or its PID was reused.');
    confirming = true;
    if (mac) {
      try { return await mac.endProcess(pid, started, confirmEnd, allowed); } finally { confirming = false; }
    }
    try {
      const [name, creation] = (await helper.request('proc ' + pid)).split('\t');
      if (!creation) throw new Error('Windows could not verify this process. It may have exited or access may be restricted.');
      if (creation !== started) throw new Error('The process has already exited or its PID was reused.');
      if (!await confirmEnd(name, pid) || !allowed()) return false;
      const outcome = await helper.request('end ' + pid + ' ' + started);
      if (outcome === 'ok') return true;
      if (outcome === 'denied') throw new Error('Windows denied access to end this process.');
      if (outcome === 'stale') throw new Error('The process has already exited or its PID was reused.');
      throw new Error('Windows process termination is unavailable.');
    } finally {
      confirming = false;
    }
  });
  return {
    ...collector,
    stopAll() {
      collector.stopAll();
      for (const remote of remotes.values()) remote.collector.stopAll();
      remotes.clear();
      subscriptions.clear();
      for (const lease of remoteBlocks.keys()) ssh()?.release(lease);
      remoteBlocks.clear();
    },
    // The SSH host key of a monitoring block's connection lease, for the Network block's probes.
    sshKeyFor: lease => (isId(lease) && remoteBlocks.get(lease)?.key) || null,
    remoteStats: () => ({
      hosts: remotes.size, blocks: remoteBlocks.size, subscriptions: subscriptions.size,
      readers: [...remotes.values()].filter(remote => remote.provider.stats().open).length,
    }),
  };
};

module.exports.createCollector = createCollector;
module.exports.parseProcesses = parseProcesses;
module.exports.processRates = processRates;
module.exports.cpuUsage = cpuUsage;
module.exports.counterRates = counterRates;
