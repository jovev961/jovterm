'use strict';
const { spawn } = require('node:child_process');
const { isId, run, which, errorText } = require('./util');

const idPattern = /^[a-z0-9][a-z0-9_.:/@-]{0,254}$/i;
const logLimit = 512 * 1024;

function parseLines(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch {}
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
  return {
    id: String(row.ID || ''), repository: String(row.Repository || ''), tag: String(row.Tag || ''),
    size: String(row.Size || ''), created: String(row.CreatedSince || row.CreatedAt || ''),
  };
}

module.exports = function registerDocker({ handle, send }) {
  const leases = new Set();
  let events;
  let eventTimer;

  async function docker(args, options = {}) {
    const executable = await which('docker');
    if (!executable) throw new Error('NODOCKER: The Docker CLI was not found on PATH.');
    try {
      return await run(executable, args, { timeout: options.timeout ?? 20000, maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024 });
    } catch (error) {
      const text = errorText(error, 'Docker could not complete the operation.');
      if (/error during connect|cannot connect to the docker daemon|docker daemon is not running|the system cannot find the file specified/i.test(text)) {
        throw new Error('NODAEMON: The Docker engine is not running. Start Docker Desktop, then refresh.');
      }
      throw new Error(text);
    }
  }

  function target(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Choose a container or image.');
    return id;
  }

  handle('docker:info', async () => {
    const { stdout } = await docker(['version', '--format', '{{json .}}'], { timeout: 10000 });
    const value = JSON.parse(stdout);
    return { client: value.Client?.Version || null, server: value.Server?.Version || null, os: value.Server?.Os || null };
  });
  handle('docker:containers', async () => parseLines((await docker(['ps', '-a', '--no-trunc', '--format', '{{json .}}'])).stdout).map(container));
  handle('docker:images', async () => parseLines((await docker(['images', '--format', '{{json .}}'])).stdout).map(image));
  handle('docker:action', async (action, id) => {
    const commands = { start: ['start'], stop: ['stop'], restart: ['restart'], pause: ['pause'], unpause: ['unpause'], remove: ['rm', '-f'], 'remove-image': ['rmi'] };
    if (!Object.hasOwn(commands, action)) throw new Error('Choose a supported Docker action.');
    await docker([...commands[action], target(id)], { timeout: 60000 });
  });
  handle('docker:logs', async (id, tail) => {
    const lines = Math.max(10, Math.min(5000, Number(tail) || 300));
    const executable = await which('docker');
    if (!executable) throw new Error('NODOCKER: The Docker CLI was not found on PATH.');
    try {
      const { stdout, stderr } = await run(executable, ['logs', '--tail', String(lines), '--timestamps', target(id)], { timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
      const text = (stdout + (stderr ? (stdout ? '\n' : '') + stderr : ''));
      return { text: text.slice(-logLimit), truncated: text.length > logLimit };
    } catch (error) {
      throw new Error(errorText(error, 'Docker could not read the logs.'));
    }
  });
  handle('docker:subscribe', async lease => {
    if (!isId(lease)) return;
    leases.add(lease);
    if (events) return;
    const executable = await which('docker');
    if (!executable || !leases.size || events) return;
    const child = spawn(executable, ['events', '--format', '{{.Type}}'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    events = child;
    child.stdout.on('data', () => {
      clearTimeout(eventTimer);
      eventTimer = setTimeout(() => send('docker:changed'), 350);
    });
    child.on('error', () => {});
    child.on('exit', () => {
      if (events === child) events = undefined;
    });
  });
  handle('docker:unsubscribe', lease => {
    leases.delete(lease);
    if (!leases.size) stopEvents();
  });

  function stopEvents() {
    clearTimeout(eventTimer);
    if (events) {
      events.kill();
      events = undefined;
    }
  }

  return {
    stopAll() {
      leases.clear();
      stopEvents();
    },
    stats: () => ({ eventsProcess: Boolean(events) }),
  };
};
module.exports.parseLines = parseLines;
module.exports.container = container;
