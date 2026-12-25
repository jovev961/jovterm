'use strict';
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const util = require('./util');
const { dockerProbe, dockerCommand } = require('./ssh-exec');

// The Docker block talks to an engine through the Docker CLI with argument arrays, never a shell: the local
// CLI, or the CLI on an SSH host through `ssh-exec` (one ssh process per command, every word quoted there).
// Nothing runs until a block subscribes: the first lease on an engine starts one `docker events` reader
// shared by every block on that engine, and the last release stops it.
const idPattern = /^[a-z0-9][a-z0-9_.:/@-]{0,254}$/i;
const logLimit = 512 * 1024;
const leaseLimit = 32;
const jobLimit = 4;
const buildTimeout = 30 * 60 * 1000;
// The end of a build log that goes back to the block.
const buildTail = 64 * 1024;
// A stats row unseen this long belongs to a container that stopped.
const usageStale = 4000;
const local = 'local';
const actions = {
  start: ['start'], stop: ['stop'], restart: ['restart'], pause: ['pause'], unpause: ['unpause'],
  remove: ['rm', '-f'], 'remove-image': ['rmi'], 'remove-volume': ['volume', 'rm'], 'remove-network': ['network', 'rm'],
};
// Which listing an action's target must come from, and the confirmation each removal asks.
const actionList = { 'remove-image': 'images', 'remove-volume': 'volumes', 'remove-network': 'networks' };
const removals = { remove: 'docker-remove', 'remove-image': 'docker-remove-image', 'remove-volume': 'docker-remove-volume', 'remove-network': 'docker-remove-network' };
// Docker's own networks cannot be removed.
const builtinNetworks = new Set(['bridge', 'host', 'none']);
const networkDrivers = ['bridge', 'overlay', 'macvlan', 'ipvlan'];
const pruneKinds = { volumes: ['volume', 'prune', '-f'], networks: ['network', 'prune', '-f'], images: ['image', 'prune', '-f'] };
const listLimit = 2000;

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

// `docker ps` joins labels with commas, and a label value may hold commas too (Compose's config_files):
// a piece that does not start like `key=` continues the previous value.
function parseLabels(text) {
  const labels = {};
  let last;
  for (const piece of String(text || '').split(',')) {
    const match = /^([a-z0-9][a-z0-9._-]*)=(.*)$/i.exec(piece);
    if (match) labels[last = match[1]] = match[2];
    else if (last) labels[last] += ',' + piece;
  }
  return labels;
}

// A path Docker reported, passed on as one argument value: bounded, one line.
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\0\r\n]/.test(value);

function container(row) {
  const labels = parseLabels(row.Labels);
  const files = String(labels['com.docker.compose.project.config_files'] || '').split(',').filter(validPath);
  const dir = labels['com.docker.compose.project.working_dir'];
  return {
    id: String(row.ID || ''), name: String(row.Names || '').split(',')[0], image: String(row.Image || ''),
    state: String(row.State || '').toLowerCase(), status: String(row.Status || ''), ports: String(row.Ports || ''),
    created: String(row.RunningFor || row.CreatedAt || ''), command: String(row.Command || '').replace(/^"|"$/g, ''),
    compose: labels['com.docker.compose.project'] || null,
    composeDir: validPath(dir) ? dir : null, composeFiles: files.slice(0, 16),
  };
}

// Compose projects named by the listed containers, with the folder and files their labels give.
function composeProjects(rows) {
  const projects = new Map();
  for (const row of rows) {
    if (!row.compose || !validTarget(row.compose)) continue;
    const project = projects.get(row.compose) || { dir: null, files: [] };
    project.dir ||= row.composeDir;
    if (!project.files.length) project.files = row.composeFiles;
    projects.set(row.compose, project);
  }
  return projects;
}

// The Compose CLI words for one project action. Up needs the compose files; the others find the
// project's containers by label.
const composeVerbs = { up: ['up', '-d'], start: ['start'], stop: ['stop'], restart: ['restart'], down: ['down'] };
function composeArgs(action, name, project) {
  if (!Object.hasOwn(composeVerbs, action)) throw new Error('Choose a supported Compose action.');
  const args = ['compose', '-p', name];
  if (action === 'up') {
    if (!project?.files?.length) throw new Error('Docker did not record the compose files of ' + name + ', so it cannot be started from here.');
    if (project.dir) args.push('--project-directory', project.dir);
    for (const file of project.files) args.push('-f', file);
  }
  return [...args, ...composeVerbs[action]];
}

// An image reference for `docker pull`: [registry[:port]/]path[:tag][@sha256:digest]. It starts with a
// letter or digit, so it cannot be read as an option.
const imagePattern = /^(?:[a-z0-9][a-z0-9.-]*(?::\d{1,5})?\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*(?::[a-z0-9_][a-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/i;
const validImage = value => typeof value === 'string' && value.length <= 255 && imagePattern.test(value);

// One row of `docker stats --format "{{json .}}"`. The stream redraws with terminal escapes between frames.
const stripEscapes = text => String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function statsRow(row) {
  const [mem, memLimit] = String(row.MemUsage || '').split('/').map(value => value.trim());
  const percent = value => {
    const number = Number.parseFloat(String(value || '').replace('%', ''));
    return Number.isFinite(number) ? number : null;
  };
  return {
    id: String(row.ID || row.Container || ''), cpu: percent(row.CPUPerc), memPct: percent(row.MemPerc),
    mem: mem || '', memLimit: memLimit || '', net: String(row.NetIO || ''), block: String(row.BlockIO || ''), pids: String(row.PIDs || ''),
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

// One row of `docker volume ls`. `users` names the containers that mount it, from `docker ps` Mounts.
function volume(row, users = []) {
  return {
    name: String(row.Name || ''), driver: String(row.Driver || ''), scope: String(row.Scope || ''),
    mountpoint: String(row.Mountpoint || ''), labels: parseLabels(row.Labels), users,
  };
}

// One row of `docker network ls`, with subnet, gateway and attached containers from `network inspect`.
function network(row, detail) {
  const ipam = Array.isArray(detail?.IPAM?.Config) ? detail.IPAM.Config : [];
  const attached = detail?.Containers && typeof detail.Containers === 'object' ? Object.values(detail.Containers) : [];
  const internal = typeof row.Internal === 'boolean' ? row.Internal : String(row.Internal) === 'true' || detail?.Internal === true;
  return {
    id: String(row.ID || detail?.Id || ''), name: String(row.Name || detail?.Name || ''), driver: String(row.Driver || detail?.Driver || ''),
    scope: String(row.Scope || detail?.Scope || ''), internal,
    subnet: ipam.map(entry => String(entry?.Subnet || '')).filter(Boolean).join(', '),
    gateway: ipam.map(entry => String(entry?.Gateway || '')).filter(Boolean).join(', '),
    containers: attached.slice(0, 256).map(entry => ({ name: String(entry?.Name || ''), address: String(entry?.IPv4Address || '') })).filter(entry => entry.name),
    builtin: builtinNetworks.has(String(row.Name || '')),
  };
}

// Container name → the volume names it mounts, from `docker ps` Mounts (names for volumes, paths for binds).
function volumeUsers(rows) {
  const users = new Map();
  for (const row of rows) {
    const name = String(row.Names || '').split(',')[0];
    for (const mount of String(row.Mounts || '').split(',')) {
      const key = mount.trim();
      if (!key || !name) continue;
      users.set(key, [...(users.get(key) || []), name]);
    }
  }
  return users;
}

// `--subnet` for a new network: an IPv4 or IPv6 CIDR.
const validSubnet = value => typeof value === 'string' && value.length <= 64 &&
  (/^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(value) || /^[0-9a-f:]+\/\d{1,3}$/i.test(value));

// Creation arguments for a volume or network. Names follow the listing's target pattern.
function createArgs(kind, name, options = {}) {
  if (!validTarget(name) || /[:/@]/.test(name)) throw new Error('Enter a name of letters, digits, dots, dashes or underscores.');
  if (kind === 'volume') return ['volume', 'create', name];
  if (kind !== 'network') throw new Error('Choose a volume or a network.');
  const driver = options.driver || 'bridge';
  if (!networkDrivers.includes(driver)) throw new Error('Choose a supported network driver.');
  const args = ['network', 'create', '--driver', driver];
  if (options.subnet) {
    if (!validSubnet(options.subnet)) throw new Error('Enter a subnet such as 172.30.0.0/16.');
    args.push('--subnet', options.subnet);
  }
  if (options.internal === true) args.push('--internal');
  return [...args, name];
}

// `docker system df -v` JSON → volume name → size text.
function volumeSizes(text) {
  const sizes = new Map();
  for (const value of parseLines(text)) {
    const list = Array.isArray(value.Volumes) ? value.Volumes : value.Name ? [value] : [];
    for (const row of list) if (row?.Name) sizes.set(String(row.Name), String(row.Size || ''));
  }
  return sizes;
}

// Build arguments as KEY=VALUE lines: at most 16, a plain key, a one-line value.
function parseBuildArgs(value) {
  const list = value == null ? [] : Array.isArray(value) ? value : null;
  if (!list || list.length > 16) throw new Error('Enter at most 16 build arguments.');
  return list.map(entry => {
    const text = String(entry ?? '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}=[^\0\r\n]{0,4096}$/.test(text)) throw new Error('Enter build arguments as NAME=value, one per line.');
    return text;
  });
}

// A Docker context name as the CLI allows it; it cannot start with a dash.
const validContext = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,127}$/.test(value);

// The certificate files a TCP context may name, with the titles of their pickers.
const contextFileTitles = { ca: 'Choose the CA Certificate', cert: 'Choose the Client Certificate', key: 'Choose the Client Key' };
const contextFiles = Object.keys(contextFileTitles);

// One row of `docker context ls`. Endpoints are shown, never used: the CLI resolves them itself.
function contextRow(row) {
  return {
    name: String(row.Name || ''), description: String(row.Description || '').slice(0, 200),
    endpoint: String(row.DockerEndpoint || '').slice(0, 300), current: row.Current === true || String(row.Current) === 'true',
  };
}

// The address of a new context: a TCP, SSH, Unix socket or named pipe endpoint. The Docker CLI saves it as plain
// text, so an address with a password is refused; so is anything ssh could read as an option.
function contextAddress(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const fail = message => { throw new Error('ADDRESS: ' + message); };
  if (!text || text.length > 300 || /[\x00-\x1f\x7f"]/.test(text)) fail('Enter an address such as tcp://build-box:2376.');
  const [, scheme, rest] = /^([a-z]+):\/\/(.*)$/i.exec(text) || [];
  const kind = scheme?.toLowerCase();
  if (kind === 'unix') {
    if (!/^\/[^/]/.test(rest)) fail('Enter the full path of the socket, such as unix:///var/run/docker.sock.');
    return 'unix://' + rest;
  }
  if (kind === 'npipe') {
    if (!/^\/\/[a-z0-9._-]+\/pipe\/[^/\\]+$/i.test(rest)) fail('Enter a named pipe such as npipe:////./pipe/docker_engine.');
    return 'npipe://' + rest;
  }
  if (kind !== 'tcp' && kind !== 'ssh') fail('Start the address with tcp://, ssh://, unix:// or npipe://.');
  const [, login, host, port, end] = /^(?:([^/]*)@)?(\[[0-9a-f:.]+(?:%25[a-z0-9_.-]+)?\]|[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_.])?)(?=[:/?#,]|$)(?::(\d{1,5}))?(.*)$/i.exec(rest) || [];
  if (login?.includes(':')) fail('Leave the password out of the address. Docker saves it as plain text.');
  if (!host || (port !== undefined && (Number(port) < 1 || Number(port) > 65535))) fail('Enter a host name or IP address, and a port from 1 to 65535.');
  // Over SSH a path names the engine's socket on the host.
  const socket = kind === 'ssh' && /^\/[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/i.test(end) ? end : '';
  if (end && end !== '/' && !socket) fail('Enter only the host and port.');
  if (kind === 'tcp') {
    if (login !== undefined) fail('A TCP address has no user name.');
    if (!port) fail('Add the port, such as tcp://' + host + ':2376.');
  } else if (login !== undefined && !/^[a-z0-9_][a-z0-9_.+-]*\$?$/i.test(login)) fail('Enter a valid user name before the @.');
  return kind + '://' + (login ? login + '@' : '') + host + (port ? ':' + port : '') + socket;
}

// The value of `--docker`: key=value pairs. The CLI reads a value with one `=` as it stands and any other as a CSV
// line, so only the second kind is quoted.
function endpointOption(pairs) {
  const fields = Object.entries(pairs).filter(([, value]) => value).map(([key, value]) => key + '=' + value);
  if (fields.join('').split('=').length === 2) return fields[0];
  return fields.map(field => (/[",]/.test(field) ? '"' + field.replaceAll('"', '""') + '"' : field)).join(',');
}

// Arguments for `docker context create`. `chosen` holds the certificate files picked in the native dialog.
function contextArgs(request, chosen) {
  const { name, description, address, ...files } = request && typeof request === 'object' ? request : {};
  // The CLI wants two characters or more, and keeps the name `default` for itself.
  if (!validContext(name) || name.length < 2 || name === 'default') throw new Error('NAME: Enter a name of at least two letters, digits, dots, dashes, plus signs or underscores. It cannot be “default”.');
  const host = contextAddress(address);
  const text = typeof description === 'string' ? description.trim() : '';
  if (text.length > 200 || /[\x00-\x1f\x7f]/.test(text)) throw new Error('Enter a description of one line, up to 200 characters.');
  const pairs = { host };
  if (host.startsWith('tcp:')) {
    for (const kind of contextFiles) {
      if (!files[kind]) continue;
      if (!chosen.has(files[kind])) throw new Error('Choose the certificate files with Browse.');
      pairs[kind] = files[kind];
    }
    if (Boolean(pairs.cert) !== Boolean(pairs.key)) throw new Error('Choose the client certificate together with its key.');
  }
  return ['context', 'create', ...(text ? ['--description=' + text] : []), '--docker', endpointOption(pairs), name];
}

function validTarget(value) {
  return typeof value === 'string' && idPattern.test(value);
}

// Maps CLI failures to codes the block shows as states. `host` names an SSH host's engine.
function dockerError(error, fallback, host) {
  const text = util.errorText(error, fallback);
  const refused = /permission denied while trying to connect to the docker (?:daemon|api)/i.test(text);
  if (refused && !host) return new Error('NODAEMON: This user may not use the Docker engine on this computer. ' + text);
  if (refused || /error during connect|cannot connect to the docker daemon|failed to connect to the docker api|docker daemon is not running|the system cannot find the file specified|open \/\/\.\/pipe\/docker/i.test(text)) {
    return new Error(host
      ? 'NODAEMON: The Docker engine on ' + host + ' is not running, or this user cannot reach it. ' + text
      : 'NODAEMON: The Docker engine is not running. Start Docker Desktop, then retry.');
  }
  if (/context "?[^"\s]*"?\s*(?:does not exist|not found)/i.test(text)) {
    return new Error('NOCONTEXT: ' + text);
  }
  if (/'compose' is not a docker command|unknown command:? "?(docker )?compose|unknown shorthand flag: 'p' in -p/i.test(text)) {
    return new Error('NOCOMPOSE: The Docker Compose plugin is not installed' + (host ? ' on ' + host : '') + '.');
  }
  return new Error(text);
}

module.exports = function registerDocker({ handle, send, confirm, sshExec, grants, chooseFile, tools = {} }) {
  const which = tools.which || util.which;
  const run = tools.run || util.run;
  const spawn = tools.spawn || childProcess.spawn;
  // One engine per context: `local`, or an SSH host's `user@host:port` key.
  const engines = new Map();
  // Event subscriptions (one per visible block) → engine key.
  const subscriptions = new Map();
  // A remote block's connection lease → host key. Calls name the block's lease to reach its host.
  const remoteBlocks = new Map();
  // Usage subscriptions → engine key, and running pulls and builds by block lease.
  const usageLeases = new Map();
  const jobs = new Map();
  let confirming = false;

  function engine(key) {
    let value = engines.get(key);
    if (!value) {
      // Names from the latest listings: actions accept only listed items, and confirmations name them.
      value = {
        key, known: { containers: new Map(), images: new Map(), volumes: new Map(), networks: new Map(), projects: new Map(), short: new Map() },
        leases: new Set(), events: undefined, starting: undefined, exitedAt: -Infinity, timer: undefined,
        // The `docker stats` stream, read only while a visible block shows usage.
        usage: { leases: new Set(), reader: undefined, starting: undefined, exitedAt: -Infinity, rows: new Map(), buffer: '', timer: undefined, sent: 0 },
      };
      engines.set(key, value);
    }
    return value;
  }

  // `target` is null for this PC, { context } for a Docker context of this PC's CLI, otherwise the
  // connection lease of a block on an SSH host.
  function resolve(target) {
    if (target == null) return engine(local);
    if (typeof target === 'object') {
      if (!validContext(target.context)) throw new Error('Choose a valid Docker context.');
      if (!engines.has('context:' + target.context) && engines.size >= leaseLimit * 2) throw new Error('Close some Docker blocks, then try again.');
      const item = engine('context:' + target.context);
      item.context = target.context;
      return item;
    }
    const key = util.isId(target) ? remoteBlocks.get(target) : undefined;
    if (!key || !sshExec?.hasHost(key)) throw new Error('Not connected to this SSH host. Choose Retry to connect again.');
    return engine(key);
  }

  // Engines reached through this PC's CLI: the default one and Docker contexts. A context's name goes in
  // front of every call; the name pattern keeps it from being read as an option.
  const onThisPC = item => item.key === local || Boolean(item.context);
  const cliPrefix = item => (item.context ? ['--context', item.context] : []);

  // Names the engine in messages: nothing for this PC, the context, or the SSH host.
  const hostName = item => (item.key === local ? undefined : item.context ? 'context ' + item.context : sshExec.nameOf(item.key) || item.key);
  const onName = item => (item.key === local ? '' : ' on ' + hostName(item));

  async function executable() {
    const file = await which('docker');
    if (!file) throw new Error('NODOCKER: The Docker CLI was not found on PATH.');
    return file;
  }

  async function docker(item, args, options = {}) {
    const limits = { timeout: options.timeout ?? 20000, maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024, encoding: options.encoding, input: options.input };
    try {
      if (!onThisPC(item)) return await sshExec.docker(item.key, args, limits);
      return await run(await executable(), [...cliPrefix(item), ...args], limits);
    } catch (error) {
      if (/^NODOCKER: /.test(error.message)) throw error;
      // A caller that reads the output itself (container files) also gets what a failed command printed.
      throw Object.assign(dockerError(error, options.fallback || 'Docker could not complete the operation.', hostName(item)), { stdout: error.stdout, killed: error.killed });
    }
  }

  // The standard output of one long CLI command as a Readable that holds the command back while nobody reads. It
  // ends only when the command succeeded; a failure or destroy() ends it with an error, and destroy() stops the command.
  const outputs = new Set();
  async function open(item, args, fallback) {
    const file = onThisPC(item) ? await executable() : undefined;
    let reader;
    const output = new Readable({
      read() { reader?.resume(); },
      destroy(error, done) { outputs.delete(output); reader?.stop(); done(error); },
    });
    const receive = chunk => { if (!output.destroyed && !output.push(chunk)) reader?.pause(); };
    const finish = (code, stderr) => {
      if (output.destroyed) return;
      if (code === 0) output.push(null);
      else output.destroy(dockerError({ stderr }, fallback, hostName(item)));
    };
    if (file) {
      const child = spawn(file, [...cliPrefix(item), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      reader = { pause: () => child.stdout.pause(), resume: () => child.stdout.resume(), stop: () => { child.kill(); child.stdout.resume(); } };
      child.stdout.on('data', receive);
      child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
      child.on('error', error => finish(-1, error.message));
      // Not exit: output can still be on its way then.
      child.on('close', code => finish(code, stderr));
    } else reader = sshExec.stream(item.key, dockerCommand(args), { onData: receive, onExit: finish });
    outputs.add(output);
    return output;
  }

  // The CLI's contexts on this PC: other engines (remote TCP or TLS, SSH, Colima…) a block can target.
  handle('docker:contexts', async () => {
    const { stdout } = await docker(engine(local), ['context', 'ls', '--format', '{{json .}}'], { timeout: 10000 });
    return parseLines(stdout).map(contextRow).filter(row => validContext(row.name)).slice(0, 64);
  });
  // Certificate files for a new context, picked in the native dialog. Only these may be named in a request; the paths
  // are kept in memory alone, and the CLI copies the files into its own store.
  const certificates = new Set();
  handle('docker:context-file', async kind => {
    if (!Object.hasOwn(contextFileTitles, kind)) throw new Error('Choose a certificate or a key.');
    const file = await chooseFile(contextFileTitles[kind]);
    if (!file) return null;
    if (/[\x00-\x1f\x7f]/.test(file)) throw new Error('Choose a file whose path has no line breaks or other control characters.');
    // Choosing a file again keeps it among the latest ones.
    certificates.delete(file);
    if (certificates.size >= 32) certificates.delete(certificates.values().next().value);
    certificates.add(file);
    return file;
  });
  // Creates a context in this PC's CLI, which reaches no engine. Returns its name.
  handle('docker:context-create', async request => {
    const args = contextArgs(request, certificates);
    try {
      await run(await executable(), args, { timeout: 20000 });
    } catch (error) {
      if (/^NODOCKER: /.test(error.message)) throw error;
      const text = util.errorText(error, 'Docker could not create the context.');
      throw new Error((/already exists/i.test(text) ? 'NAME: ' : '') + text);
    }
    return request.name;
  });
  handle('docker:info', async target => {
    const { stdout } = await docker(resolve(target), ['version', '--format', '{{json .}}'], { timeout: 10000 });
    const value = JSON.parse(stdout);
    return { client: value.Client?.Version || null, server: value.Server?.Version || null, os: value.Server?.Os || null };
  });
  handle('docker:containers', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])).stdout).map(container).filter(row => validTarget(row.id));
    item.known.containers = new Map(rows.map(row => [row.id, row.name || row.id.slice(0, 12)]));
    item.known.short = new Map(rows.map(row => [row.id.slice(0, 12), row.id]));
    item.known.projects = composeProjects(rows);
    return rows;
  });
  handle('docker:images', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['images', '--format', '{{json .}}'])).stdout).map(image).filter(row => validTarget(row.ref));
    item.known.images = new Map(rows.map(row => [row.ref, row.ref]));
    return rows;
  });
  handle('docker:volumes', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['volume', 'ls', '--format', '{{json .}}'])).stdout).slice(0, listLimit);
    // Which containers mount each volume, from the same `docker ps` the containers view reads.
    const users = volumeUsers(parseLines((await docker(item, ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])).stdout));
    const list = rows.map(row => volume(row, users.get(String(row.Name || '')) || [])).filter(row => validTarget(row.name));
    item.known.volumes = new Map(list.map(row => [row.name, row.name]));
    return list;
  });
  handle('docker:networks', async target => {
    const item = resolve(target);
    const rows = parseLines((await docker(item, ['network', 'ls', '--no-trunc', '--format', '{{json .}}'])).stdout)
      .filter(row => validTarget(String(row.ID || ''))).slice(0, 256);
    // One `network inspect` for every listed network gives subnets and attached containers.
    const details = new Map();
    if (rows.length) {
      try {
        const { stdout } = await docker(item, ['network', 'inspect', '--format', '{{json .}}', ...rows.map(row => String(row.ID))]);
        for (const detail of parseLines(stdout)) details.set(String(detail.Id || ''), detail);
      } catch {}
    }
    const list = rows.map(row => network(row, details.get(String(row.ID)))).filter(row => validTarget(row.name));
    item.known.networks = new Map(list.filter(row => !row.builtin).map(row => [row.name, row.name]));
    return list;
  });
  // Sizes of every volume, measured on request: `system df -v` walks each volume, so it can be slow.
  handle('docker:volume-sizes', async target => {
    const item = resolve(target);
    const { stdout } = await docker(item, ['system', 'df', '-v', '--format', '{{json .}}'], { timeout: 120000, fallback: 'Docker could not measure the volumes.' });
    return Object.fromEntries([...volumeSizes(stdout)].filter(([name]) => item.known.volumes.has(name)));
  });
  // Creates a volume or network. Returns its name.
  handle('docker:create', async (target, kind, name, options) => {
    const item = resolve(target);
    const args = createArgs(kind, name, options && typeof options === 'object' ? options : {});
    await docker(item, args, { timeout: 60000, fallback: 'Docker could not create the ' + kind + '.' });
    return name;
  });
  // Removes unused volumes, networks or dangling images after a native confirmation. Returns Docker's
  // summary line, or false when the user cancels.
  handle('docker:prune', async (target, kind) => {
    const item = resolve(target);
    if (!Object.hasOwn(pruneKinds, kind)) throw new Error('Choose what to prune.');
    if (!(await ask(item, target, 'docker-prune-' + kind, item.key === local ? 'this PC' : hostName(item)))) return false;
    const { stdout } = await docker(item, pruneKinds[kind], { timeout: 300000, fallback: 'Docker could not prune ' + kind + '.' });
    return /total reclaimed space:.*$/im.exec(stdout)?.[0] || 'Nothing to remove.';
  });
  // Returns false when the user cancels a removal.
  handle('docker:action', async (target, action, id) => {
    const item = resolve(target);
    if (!Object.hasOwn(actions, action)) throw new Error('Choose a supported Docker action.');
    if (action === 'remove-network' && builtinNetworks.has(id)) throw new Error('Docker’s own networks cannot be removed.');
    const list = item.known[actionList[action] || 'containers'];
    if (!validTarget(id) || !list.has(id)) throw new Error('Refresh the list, then choose the item again.');
    if (Object.hasOwn(removals, action) && !(await ask(item, target, removals[action], list.get(id) + onName(item)))) return false;
    await docker(item, [...actions[action], id], { timeout: 60000 });
    return true;
  });

  // One native confirmation at a time. The connection may close while the dialog is open.
  async function ask(item, target, kind, name) {
    if (confirming) return false;
    confirming = true;
    try {
      if (!(await confirm(kind, name))) return false;
    } finally {
      confirming = false;
    }
    resolve(target);
    return true;
  }
  handle('docker:logs', async (target, id, tail) => {
    const item = resolve(target);
    if (!validTarget(id) || !item.known.containers.has(id)) throw new Error('Refresh the list, then choose the container again.');
    const lines = Math.max(10, Math.min(5000, Number(tail) || 300));
    const { stdout, stderr } = await docker(item, ['logs', '--tail', String(lines), '--timestamps', id], { maxBuffer: 16 * 1024 * 1024, fallback: 'Docker could not read the logs.' });
    const text = stdout + (stderr ? (stdout ? '\n' : '') + stderr : '');
    return { text: text.slice(-logLimit), truncated: text.length > logLimit };
  });
  // Up, Start, Stop, Restart or Down for a Compose project from the latest listing. Down asks first;
  // returns false when the user cancels.
  handle('docker:compose', async (target, action, name) => {
    const item = resolve(target);
    if (!Object.hasOwn(composeVerbs, action)) throw new Error('Choose a supported Compose action.');
    if (!validTarget(name) || !item.known.projects.has(name)) throw new Error('Refresh the list, then choose the project again.');
    const args = composeArgs(action, name, item.known.projects.get(name));
    if (action === 'down' && !(await ask(item, target, 'docker-compose-down', name + onName(item)))) return false;
    await docker(item, args, { timeout: 180000, fallback: 'Docker Compose could not complete the operation.' });
    return true;
  });

  // A long CLI run for one block (pull or build): the latest output line goes to the block as
  // `docker:job-progress` at most every 100 ms, the end of the output is kept, and Cancel stops the CLI.
  // `merge` reads stderr as output too (BuildKit writes its progress there). Resolves { ok, cancelled, log }.
  async function runJob(item, lease, args, { merge = false, timeout = 0 } = {}) {
    if (!util.isId(lease) || jobs.has(lease)) throw new Error('Another pull or build is running in this block.');
    if (jobs.size >= jobLimit) throw new Error('Wait for another pull or build to finish, then try again.');
    const file = onThisPC(item) ? await executable() : undefined;
    if (jobs.has(lease) || jobs.size >= jobLimit) throw new Error('Wait for another pull or build to finish, then try again.');
    return new Promise(done => {
      let log = '';
      let stderr = '';
      let latest = '';
      let timer;
      let limit;
      let cancelled = false;
      let expired = false;
      const output = chunk => {
        const text = stripEscapes(chunk);
        log = (log + text).slice(-logLimit);
        const lines = text.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
        if (!lines.length) return;
        latest = lines.at(-1).slice(0, 240);
        timer ??= setTimeout(() => { timer = undefined; if (jobs.has(lease)) send('docker:job-progress', { lease, line: latest }); }, 100);
      };
      const finish = code => {
        if (!jobs.has(lease)) return;
        jobs.delete(lease);
        clearTimeout(timer);
        clearTimeout(limit);
        done({ ok: code === 0 && !cancelled, cancelled: cancelled && !expired, expired, log, error: stderr || latest });
      };
      let reader;
      if (onThisPC(item)) {
        const child = spawn(file, [...cliPrefix(item), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        reader = { stop: () => child.kill() };
        child.stdout?.on('data', output);
        child.stderr?.on('data', chunk => {
          if (merge) output(chunk);
          stderr = (stderr + String(chunk)).slice(-4096);
        });
        child.on('error', error => { stderr ||= error.message; });
        child.on('exit', code => finish(code));
      } else {
        reader = sshExec.stream(item.key, dockerCommand(args) + (merge ? ' 2>&1' : ''), {
          onData: output,
          onExit: (code, text) => { stderr = String(text || '') || (merge ? log.slice(-4096) : ''); finish(code); },
        });
      }
      jobs.set(lease, { stop() { cancelled = true; reader.stop(); } });
      if (timeout) limit = setTimeout(() => { expired = true; jobs.get(lease)?.stop(); }, timeout);
    });
  }

  // Pulls one image. Resolves true when pulled, false when cancelled.
  handle('docker:pull', async (target, lease, ref) => {
    const item = resolve(target);
    if (!validImage(ref)) throw new Error('Enter an image name such as nginx:latest.');
    const result = await runJob(item, lease, ['pull', ref]);
    if (result.ok) return true;
    if (result.cancelled) return false;
    throw dockerError({ stderr: result.error }, 'Docker could not pull ' + ref + '.', hostName(item));
  });

  // Builds an image from a folder: a granted folder on this PC, or an absolute path on an SSH host.
  // Resolves { built, log }; a failed build also carries `failed` and Docker's last error line, with the
  // end of the log for the block to show.
  handle('docker:build', async (target, lease, request) => {
    const item = resolve(target);
    const args = await buildArgs(item, request);
    const result = await runJob(item, lease, args, { merge: true, timeout: buildTimeout });
    const log = result.log.slice(-buildTail);
    if (result.ok || result.cancelled) return { built: result.ok, log };
    if (result.expired) throw new Error('The build ran longer than 30 minutes and was stopped.');
    const problem = dockerError({ stderr: result.error }, 'Docker could not build the image.', hostName(item));
    // An engine that is off or a missing CLI is a state of the block, not a failed build. Once a step ran, the
    // engine was there, and the message comes from the build itself (a step that uses Docker, say).
    if (/^NO[A-Z]+: /.test(problem.message) && !/^(?:#\d+ |Step \d+\/)/m.test(result.log)) throw problem;
    const lines = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const message = lines.findLast(line => /\berror\b/i.test(line)) || lines.at(-1) || problem.message;
    return { built: false, failed: true, message: message.slice(0, 400), log };
  });

  // Checks a build request and returns the CLI words: build --progress=plain -t tag [-f file] [--build-arg]… dir.
  async function buildArgs(item, request) {
    if (!request || typeof request !== 'object') throw new Error('Choose a folder and a tag to build.');
    const { tag } = request;
    if (!validImage(tag) || tag.includes('@')) throw new Error('Enter a tag such as myapp:dev.');
    const pairs = parseBuildArgs(request.args);
    let dir;
    let file = typeof request.file === 'string' ? request.file.trim() : '';
    if (onThisPC(item)) {
      if (!grants || typeof request.dir !== 'string' || !path.isAbsolute(request.dir)) throw new Error('Choose the folder to build with Browse.');
      dir = await grants.check(request.dir);
      if (file) {
        const resolved = path.resolve(dir, file);
        const relative = path.relative(dir, resolved);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Choose a Dockerfile inside the build folder.');
        if (!(await fs.stat(resolved).catch(() => null))?.isFile()) throw new Error('There is no file ' + file + ' in the build folder.');
        file = resolved;
      } else {
        const names = new Set(await fs.readdir(dir).catch(() => []));
        const found = ['Dockerfile', 'dockerfile', 'Containerfile'].find(name => names.has(name));
        if (!found) throw new Error('There is no Dockerfile in ' + dir + '. Name one under Dockerfile.');
        if (found !== 'Dockerfile') file = path.join(dir, found);
      }
    } else {
      dir = String(request.dir || '').trim().replace(/(.)\/+$/, '$1');
      if (!/^\/[^\0\r\n]{0,4095}$/.test(dir)) throw new Error('Enter the folder on the host as an absolute path, such as /srv/app.');
      if (file) {
        if (!/^[^\0\r\n/-][^\0\r\n]{0,1023}$/.test(file) || file.split('/').includes('..')) throw new Error('Enter the Dockerfile as a path inside the build folder.');
        file = (dir === '/' ? '' : dir) + '/' + file;
      }
    }
    return ['build', '--progress=plain', '-t', tag, ...(file ? ['-f', file] : []), ...pairs.flatMap(pair => ['--build-arg', pair]), dir];
  }

  handle('docker:job-cancel', lease => { jobs.get(lease)?.stop(); });

  // Resource usage: one `docker stats` stream per engine, shared by the visible blocks that show it.
  handle('docker:stats-subscribe', async (lease, target) => {
    if (!util.isId(lease) || (!usageLeases.has(lease) && usageLeases.size >= leaseLimit)) return false;
    const item = resolve(target);
    const previous = usageLeases.get(lease);
    if (previous && previous !== item.key) unsubscribeUsage(lease);
    usageLeases.set(lease, item.key);
    item.usage.leases.add(lease);
    // A host that asks for a password would ask again for the stream.
    if (!onThisPC(item) && sshExec.askedSecret(item.key)) return false;
    await startUsage(item);
    return true;
  });
  handle('docker:stats-unsubscribe', lease => unsubscribeUsage(lease));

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
      if (onThisPC(item) || (open.has(item.key) && sshExec?.hasHost(item.key))) continue;
      stopEvents(item);
      stopUsage(item);
      for (const lease of item.leases) subscriptions.delete(lease);
      for (const lease of item.usage.leases) usageLeases.delete(lease);
      engines.delete(item.key);
    }
  }

  async function startEvents(item) {
    if (item.events || item.starting) return item.starting;
    item.starting = (async () => {
      // A reader that exited by itself is started again after a few seconds at the earliest, so a
      // failing engine cannot cause a respawn loop; Refresh still reads.
      if (Date.now() - item.exitedAt < 3000) return;
      if (onThisPC(item)) {
        const file = await which('docker');
        // Every lease may have been released while the CLI was being located.
        if (!file || !item.leases.size || item.events) return;
        const child = spawn(file, [...cliPrefix(item), 'events', '--format', '{{.Type}}'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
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

  function unsubscribeUsage(lease) {
    const key = usageLeases.get(lease);
    usageLeases.delete(lease);
    const item = key && engines.get(key);
    if (!item) return;
    item.usage.leases.delete(lease);
    if (!item.usage.leases.size) stopUsage(item);
  }

  // `docker stats` without --no-stream prints every running container about once a second. Rows are kept
  // by container and sent at most once a second, for listed containers only.
  async function startUsage(item) {
    const usage = item.usage;
    if (usage.reader || usage.starting) return usage.starting;
    usage.starting = (async () => {
      if (Date.now() - usage.exitedAt < 3000) return;
      const args = ['stats', '--format', '{{json .}}'];
      if (onThisPC(item)) {
        const file = await which('docker');
        if (!file || !usage.leases.size || usage.reader) return;
        const child = spawn(file, [...cliPrefix(item), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        const reader = { stop: () => child.kill() };
        usage.reader = reader;
        child.stdout?.on('data', chunk => readUsage(item, chunk));
        child.on('error', () => {});
        child.on('exit', () => usageEnded(item, reader));
        return;
      }
      if (!sshExec.hasHost(item.key) || sshExec.askedSecret(item.key) || !usage.leases.size) return;
      let reader;
      reader = sshExec.stream(item.key, dockerCommand(args), {
        onData: chunk => readUsage(item, chunk),
        onExit: () => usageEnded(item, reader),
      });
      usage.reader = reader;
    })().finally(() => { usage.starting = undefined; });
    return usage.starting;
  }

  function readUsage(item, chunk) {
    const usage = item.usage;
    const text = usage.buffer + stripEscapes(chunk);
    const end = text.lastIndexOf('\n');
    // A line longer than any stats row is noise; drop it rather than grow.
    usage.buffer = (end < 0 ? text : text.slice(end + 1)).slice(-65536);
    if (end < 0) return;
    const now = Date.now();
    for (const row of parseLines(text.slice(0, end))) {
      const value = statsRow(row);
      const id = item.known.containers.has(value.id) ? value.id : item.known.short.get(value.id.slice(0, 12));
      if (id) usage.rows.set(id, { ...value, id, seen: now });
    }
    if (usage.timer) return;
    usage.timer = setTimeout(() => {
      usage.timer = undefined;
      if (!usage.reader) return;
      const fresh = Date.now() - usageStale;
      for (const [id, row] of usage.rows) if (row.seen < fresh) usage.rows.delete(id);
      usage.sent++;
      send('docker:stats', { key: item.key, rows: [...usage.rows.values()].map(({ seen, ...row }) => row) });
    }, usage.sent ? 1000 : 100);
  }

  function usageEnded(item, reader) {
    const usage = item.usage;
    if (usage.reader !== reader) return;
    usage.reader = undefined;
    usage.exitedAt = Date.now();
    clearTimeout(usage.timer);
    usage.timer = undefined;
    usage.rows.clear();
    // Blocks clear their usage columns; the engine's own state shows through the listing.
    if (usage.leases.size) send('docker:stats', { key: item.key, rows: [], ended: true });
  }

  function stopUsage(item) {
    const usage = item.usage;
    clearTimeout(usage.timer);
    usage.timer = undefined;
    usage.buffer = '';
    usage.rows.clear();
    usage.sent = 0;
    if (usage.reader) {
      const reader = usage.reader;
      usage.reader = undefined;
      reader.stop();
    }
  }

  return {
    // For container files: the CLI on the engine `target` names (see resolve).
    exec: async (target, args, options) => docker(resolve(target), args, options),
    open: async (target, args, fallback) => open(resolve(target), args, fallback),
    stopAll() {
      for (const output of [...outputs]) output.destroy(new Error('The window closed.'));
      for (const item of engines.values()) { stopEvents(item); stopUsage(item); }
      for (const job of jobs.values()) job.stop();
      jobs.clear();
      engines.clear();
      subscriptions.clear();
      usageLeases.clear();
      for (const lease of remoteBlocks.keys()) sshExec?.release(lease);
      remoteBlocks.clear();
    },
    stats: () => ({
      leases: subscriptions.size, eventsProcess: Boolean(engines.get(local)?.events),
      engines: engines.size, remoteBlocks: remoteBlocks.size, readers: [...engines.values()].filter(item => item.events).length,
      usageLeases: usageLeases.size, usageReaders: [...engines.values()].filter(item => item.usage.reader).length, jobs: jobs.size,
    }),
  };
};
module.exports.parseLines = parseLines;
module.exports.container = container;
module.exports.image = image;
module.exports.validTarget = validTarget;
module.exports.dockerError = dockerError;
module.exports.parseLabels = parseLabels;
module.exports.composeArgs = composeArgs;
module.exports.validImage = validImage;
module.exports.statsRow = statsRow;
module.exports.volume = volume;
module.exports.network = network;
module.exports.volumeUsers = volumeUsers;
module.exports.createArgs = createArgs;
module.exports.volumeSizes = volumeSizes;
module.exports.parseBuildArgs = parseBuildArgs;
module.exports.validContext = validContext;
module.exports.contextRow = contextRow;
module.exports.contextArgs = contextArgs;
module.exports.stripEscapes = stripEscapes;
