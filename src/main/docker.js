'use strict';
const childProcess = require('node:child_process');
const util = require('./util');
const { dockerProbe, dockerCommand } = require('./ssh-exec');

// The Docker block talks to an engine through the Docker CLI with argument arrays, never a shell: the local
// CLI, or the CLI on an SSH host through `ssh-exec` (one ssh process per command, every word quoted there).
// Nothing runs until a block subscribes: the first lease on an engine starts one `docker events` reader
// shared by every block on that engine, and the last release stops it.
const idPattern = /^[a-z0-9][a-z0-9_.:/@-]{0,254}$/i;
const logLimit = 512 * 1024;
const leaseLimit = 32;
const local = 'local';
const actions = {
  start: ['start'], stop: ['stop'], restart: ['restart'], pause: ['pause'], unpause: ['unpause'],
  remove: ['rm', '-f'], 'remove-image': ['rmi'],
};

function parseLines(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') rows.push(row);
    } catch {}
  }
  return rows;
}

function container(row) {
  return {
    id: String(row.ID || ''), name: String(row.Names || '').split(',')[0], image: String(row.Image || ''),
    state: String(row.State || '').toLowerCase(), status: String(row.Status || ''), ports: String(row.Ports || ''),
    created: String(row.RunningFor || row.CreatedAt || ''), command: String(row.Command || '').replace(/^"|"$/g, ''),
    compose: String(row.Labels || '').match(/com\.docker\.compose\.project=([^,]+)/)?.[1] || null,
  };
}

function image(row) {
  const repository = String(row.Repository || '');
  const tag = String(row.Tag || '');
  const id = String(row.ID || '');
  const tagged = repository && repository !== '<none>' && tag && tag !== '<none>';
  return {
    id, repository, tag, size: String(row.Size || ''), created: String(row.CreatedSince || row.CreatedAt || ''),
    // Removing by name drops one tag; removing an untagged image needs its id.
    ref: tagged ? repository + ':' + tag : id,
  };
}

function validTarget(value) {
  return typeof value === 'string' && idPattern.test(value);
}

// Maps CLI failures to codes the block shows as states. `host` names an SSH host's engine.
function dockerError(error, fallback, host) {
  const text = util.errorText(error, fallback);
  if (/error during connect|cannot connect to the docker daemon|docker daemon is not running|the system cannot find the file specified|open \/\/\.\/pipe\/docker|permission denied while trying to connect to the docker daemon/i.test(text)) {
    return new Error(host
      ? 'NODAEMON: The Docker engine on ' + host + ' is not running, or this user cannot reach it. ' + text
      : 'NODAEMON: The Docker engine is not running. Start Docker Desktop, then retry.');
  }
  return new Error(text);
}

module.exports = function registerDocker({ handle, send, confirm, sshExec, tools = {} }) {
  const which = tools.which || util.which;
  const run = tools.run || util.run;
  const spawn = tools.spawn || childProcess.spawn;
  // One engine per context: `local`, or an SSH host's `user@host:port` key.
  const engines = new Map();
  // Event subscriptions (one per visible block) → engine key.
  const subscriptions = new Map();
  // A remote block's connection lease → host key. Calls name the block's lease to reach its host.
  const remoteBlocks = new Map();
  let confirming = false;

  function engine(key) {
    let value = engines.get(key);
    if (!value) {
      // Names from the latest listings: actions accept only listed items, and confirmations name them.
      value = { key, known: { containers: new Map(), images: new Map() }, leases: new Set(), events: undefined, starting: undefined, exitedAt: -Infinity, timer: undefined };
      engines.set(key, value);
    }
    return value;
  }

  // `target` is null for this PC, otherwise the connection lease of a block on an SSH host.
  function resolve(target) {
    if (target == null) return engine(local);
    const key = util.isId(target) ? remoteBlocks.get(target) : undefined;
    if (!key || !sshExec?.hasHost(key)) throw new Error('Not connected to this SSH host. Choose Retry to connect again.');
    return engine(key);
  }

  const hostName = item => (item.key === local ? undefined : sshExec.nameOf(item.key) || item.key);

  async function executable() {
    const file = await which('docker');
    if (!file) throw new Error('NODOCKER: The Docker CLI was not found on PATH.');
    return file;
  }

  async function docker(item, args, options = {}) {
    const limits = { timeout: options.timeout ?? 20000, maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024 };
    try {
      if (item.key !== local) return await sshExec.docker(item.key, args, limits);
      return await run(await executable(), args, limits);
    } catch (error) {
      if (/^NODOCKER: /.test(error.message)) throw error;
      throw dockerError(error, options.fallback || 'Docker could not complete the operation.', hostName(item));
    }
  }

  handle('docker:info', async target => {
    const { stdout } = await docker(resolve(target), ['version', '--format', '{{json .}}'], { timeout: 10000 });
    const value = JSON.parse(stdout);
    return { client: value.Client?.Version || null, server: value.Server?.Version || null, os: value.Server?.Os || null };
  });
  handle('docker:containers', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])).stdout).map(container).filter(row => validTarget(row.id));
    item.known.containers = new Map(rows.map(row => [row.id, row.name || row.id.slice(0, 12)]));
    return rows;
  });
  handle('docker:images', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['images', '--format', '{{json .}}'])).stdout).map(image).filter(row => validTarget(row.ref));
    item.known.images = new Map(rows.map(row => [row.ref, row.ref]));
    return rows;
  });
  // Returns false when the user cancels a removal.
  handle('docker:action', async (target, action, id) => {
    const item = resolve(target);
    if (!Object.hasOwn(actions, action)) throw new Error('Choose a supported Docker action.');
    const list = action === 'remove-image' ? item.known.images : item.known.containers;
    if (!validTarget(id) || !list.has(id)) throw new Error('Refresh the list, then choose the item again.');
    if (action === 'remove' || action === 'remove-image') {
      if (confirming) return false;
      confirming = true;
      try {
        const name = list.get(id) + (item.key === local ? '' : ' on ' + hostName(item));
        if (!(await confirm(action === 'remove' ? 'docker-remove' : 'docker-remove-image', name))) return false;
      } finally {
        confirming = false;
      }
      // The connection may have closed while the dialog was open.
      resolve(target);
    }
    await docker(item, [...actions[action], id], { timeout: 60000 });
    return true;
  });
  handle('docker:logs', async (target, id, tail) => {
    const item = resolve(target);
    if (!validTarget(id) || !item.known.containers.has(id)) throw new Error('Refresh the list, then choose the container again.');
    const lines = Math.max(10, Math.min(5000, Number(tail) || 300));
    const { stdout, stderr } = await docker(item, ['logs', '--tail', String(lines), '--timestamps', id], { maxBuffer: 16 * 1024 * 1024, fallback: 'Docker could not read the logs.' });
    const text = stdout + (stderr ? (stdout ? '\n' : '') + stderr : '');
    return { text: text.slice(-logLimit), truncated: text.length > logLimit };
  });
  handle('docker:subscribe', async (lease, target) => {
    if (!util.isId(lease) || (!subscriptions.has(lease) && subscriptions.size >= leaseLimit)) return false;
    const item = resolve(target);
    const previous = subscriptions.get(lease);
    if (previous && previous !== item.key) unsubscribe(lease);
    subscriptions.set(lease, item.key);
    item.leases.add(lease);
    await startEvents(item);
    return true;
  });
  handle('docker:unsubscribe', lease => unsubscribe(lease));

  // Leases an SSH host for one remote Docker block and checks that the Docker CLI is there.
  handle('docker:ssh-connect', async (lease, profile) => {
    if (!sshExec) throw new Error('Docker over SSH is not available.');
    const info = await sshExec.connect(lease, profile, dockerProbe);
    remoteBlocks.set(lease, info.key);
    return { key: info.key, askedSecret: info.askedSecret };
  });
  handle('docker:ssh-release', lease => {
    if (!util.isId(lease)) return;
    remoteBlocks.delete(lease);
    sshExec?.release(lease);
    forgetClosedHosts();
  });

  function unsubscribe(lease) {
    const key = subscriptions.get(lease);
    subscriptions.delete(lease);
    const item = key && engines.get(key);
    if (!item) return;
    item.leases.delete(lease);
    if (!item.leases.size) stopEvents(item);
    forgetClosedHosts();
  }

  // An SSH host's engine goes with the last Docker block on it (other blocks may keep the host open).
  function forgetClosedHosts() {
    const open = new Set(remoteBlocks.values());
    for (const item of engines.values()) {
      if (item.key === local || (open.has(item.key) && sshExec?.hasHost(item.key))) continue;
      stopEvents(item);
      for (const lease of item.leases) subscriptions.delete(lease);
      engines.delete(item.key);
    }
  }

  async function startEvents(item) {
    if (item.events || item.starting) return item.starting;
    item.starting = (async () => {
      // A reader that exited by itself is started again after a few seconds at the earliest, so a
      // failing engine cannot cause a respawn loop; Refresh still reads.
      if (Date.now() - item.exitedAt < 3000) return;
      if (item.key === local) {
        const file = await which('docker');
        // Every lease may have been released while the CLI was being located.
        if (!file || !item.leases.size || item.events) return;
        const child = spawn(file, ['events', '--format', '{{.Type}}'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        const reader = { stop: () => child.kill() };
        item.events = reader;
        child.stdout?.on('data', () => changed(item));
        child.on('error', () => {});
        child.on('exit', () => ended(item, reader));
        return;
      }
      // A host that asks for a password would ask again for the reader: such blocks read when shown,
      // after their own actions and on Refresh instead.
      if (!sshExec.hasHost(item.key) || sshExec.askedSecret(item.key) || !item.leases.size) return;
      let reader;
      reader = sshExec.stream(item.key, dockerCommand(['events', '--format', '{{.Type}}']), {
        onData: () => changed(item),
        onExit: () => ended(item, reader),
      });
      item.events = reader;
    })().finally(() => { item.starting = undefined; });
    return item.starting;
  }

  function ended(item, reader) {
    if (item.events !== reader) return;
    item.events = undefined;
    item.exitedAt = Date.now();
    // The engine stopped or was never running. Blocks read again and show it; Retry subscribes anew.
    if (item.leases.size) changed(item, 0);
  }

  function changed(item, delay = 350) {
    clearTimeout(item.timer);
    item.timer = setTimeout(() => send('docker:changed', item.key), delay);
  }

  function stopEvents(item) {
    clearTimeout(item.timer);
    if (item.events) {
      const reader = item.events;
      item.events = undefined;
      reader.stop();
    }
  }

  return {
    stopAll() {
      for (const item of engines.values()) stopEvents(item);
      engines.clear();
      subscriptions.clear();
      for (const lease of remoteBlocks.keys()) sshExec?.release(lease);
      remoteBlocks.clear();
    },
    stats: () => ({
      leases: subscriptions.size, eventsProcess: Boolean(engines.get(local)?.events),
      engines: engines.size, remoteBlocks: remoteBlocks.size, readers: [...engines.values()].filter(item => item.events).length,
    }),
  };
};
module.exports.parseLines = parseLines;
module.exports.container = container;
module.exports.image = image;
module.exports.validTarget = validTarget;
module.exports.dockerError = dockerError;
