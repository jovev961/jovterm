'use strict';
const childProcess = require('node:child_process');
const util = require('./util');

// The Docker block talks to the local engine through the Docker CLI with argument arrays, never a shell.
// Nothing runs until a block subscribes: the first lease starts one `docker events` reader shared by every
// block, and the last release stops it.
const idPattern = /^[a-z0-9][a-z0-9_.:/@-]{0,254}$/i;
const logLimit = 512 * 1024;
const leaseLimit = 32;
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

// Maps CLI failures to codes the block shows as states.
function dockerError(error, fallback) {
  const text = util.errorText(error, fallback);
  if (/error during connect|cannot connect to the docker daemon|docker daemon is not running|the system cannot find the file specified|open \/\/\.\/pipe\/docker/i.test(text)) {
    return new Error('NODAEMON: The Docker engine is not running. Start Docker Desktop, then retry.');
  }
  return new Error(text);
}

module.exports = function registerDocker({ handle, send, confirm, tools = {} }) {
  const which = tools.which || util.which;
  const run = tools.run || util.run;
  const spawn = tools.spawn || childProcess.spawn;
  const leases = new Set();
  // Names from the latest listings: actions accept only listed items, and confirmations name them.
  const known = { containers: new Map(), images: new Map() };
  let events;
  let starting;
  let exitedAt = -Infinity;
  let eventTimer;
  let confirming = false;

  async function executable() {
    const file = await which('docker');
    if (!file) throw new Error('NODOCKER: The Docker CLI was not found on PATH.');
    return file;
  }

  async function docker(args, options = {}) {
    const file = await executable();
    try {
      return await run(file, args, { timeout: options.timeout ?? 20000, maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024 });
    } catch (error) {
      throw dockerError(error, 'Docker could not complete the operation.');
    }
  }

  handle('docker:info', async () => {
    const { stdout } = await docker(['version', '--format', '{{json .}}'], { timeout: 10000 });
    const value = JSON.parse(stdout);
    return { client: value.Client?.Version || null, server: value.Server?.Version || null, os: value.Server?.Os || null };
  });
  handle('docker:containers', async () => {
    const rows = parseLines((await docker(['ps', '-a', '--no-trunc', '--format', '{{json .}}'])).stdout).map(container).filter(row => validTarget(row.id));
    known.containers = new Map(rows.map(row => [row.id, row.name || row.id.slice(0, 12)]));
    return rows;
  });
  handle('docker:images', async () => {
    const rows = parseLines((await docker(['images', '--format', '{{json .}}'])).stdout).map(image).filter(row => validTarget(row.ref));
    known.images = new Map(rows.map(row => [row.ref, row.ref]));
    return rows;
  });
  // Returns false when the user cancels a removal.
  handle('docker:action', async (action, id) => {
    if (!Object.hasOwn(actions, action)) throw new Error('Choose a supported Docker action.');
    const list = action === 'remove-image' ? known.images : known.containers;
    if (!validTarget(id) || !list.has(id)) throw new Error('Refresh the list, then choose the item again.');
    if (action === 'remove' || action === 'remove-image') {
      if (confirming) return false;
      confirming = true;
      try {
        if (!(await confirm(action === 'remove' ? 'docker-remove' : 'docker-remove-image', list.get(id)))) return false;
      } finally {
        confirming = false;
      }
    }
    await docker([...actions[action], id], { timeout: 60000 });
    return true;
  });
  handle('docker:logs', async (id, tail) => {
    if (!validTarget(id) || !known.containers.has(id)) throw new Error('Refresh the list, then choose the container again.');
    const lines = Math.max(10, Math.min(5000, Number(tail) || 300));
    const file = await executable();
    try {
      const { stdout, stderr } = await run(file, ['logs', '--tail', String(lines), '--timestamps', id], { timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
      const text = stdout + (stderr ? (stdout ? '\n' : '') + stderr : '');
      return { text: text.slice(-logLimit), truncated: text.length > logLimit };
    } catch (error) {
      throw dockerError(error, 'Docker could not read the logs.');
    }
  });
  handle('docker:subscribe', async lease => {
    if (!util.isId(lease) || (!leases.has(lease) && leases.size >= leaseLimit)) return false;
    leases.add(lease);
    await startEvents();
    return true;
  });
  handle('docker:unsubscribe', lease => {
    leases.delete(lease);
    if (!leases.size) stopEvents();
  });

  async function startEvents() {
    if (events || starting) return starting;
    starting = (async () => {
      const file = await which('docker');
      // Every lease may have been released while the CLI was being located.
      if (!file || !leases.size || events) return;
      // A reader that exited by itself is started again after a few seconds at the earliest, so a
      // failing engine cannot cause a respawn loop; Refresh still reads.
      if (Date.now() - exitedAt < 3000) return;
      const child = spawn(file, ['events', '--format', '{{.Type}}'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      events = child;
      child.stdout?.on('data', () => changed());
      child.on('error', () => {});
      child.on('exit', () => {
        if (events !== child) return;
        events = undefined;
        exitedAt = Date.now();
        // The engine stopped or was never running. Blocks read again and show it; Retry subscribes anew.
        if (leases.size) changed(0);
      });
    })().finally(() => { starting = undefined; });
    return starting;
  }

  function changed(delay = 350) {
    clearTimeout(eventTimer);
    eventTimer = setTimeout(() => send('docker:changed'), delay);
  }

  function stopEvents() {
    clearTimeout(eventTimer);
    if (events) {
      const child = events;
      events = undefined;
      child.kill();
    }
  }

  return {
    stopAll() {
      leases.clear();
      stopEvents();
    },
    stats: () => ({ leases: leases.size, eventsProcess: Boolean(events) }),
  };
};
module.exports.parseLines = parseLines;
module.exports.container = container;
module.exports.image = image;
module.exports.validTarget = validTarget;
module.exports.dockerError = dockerError;
