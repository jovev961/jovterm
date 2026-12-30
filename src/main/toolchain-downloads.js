'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { wantedVersion, matchVersion, javaVersion, inspectVersion } = require('./toolchains');

// Downloads a missing Java (Eclipse Temurin) or Node for a project, after a click and a native question. The
// renderer names a tool and the version text a project asks for; addresses, files and folders are chosen here.
// Everything happens in a staging folder beside the finished versions, so a stopped download leaves nothing.
const hosts = {
  java: ['api.adoptium.net', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'],
  node: ['nodejs.org'],
};
const labels = { java: 'Java', node: 'Node' };
const sources = { java: 'Eclipse Temurin, from adoptium.net and github.com', node: 'Node.js, from nodejs.org' };
const archiveLimit = 600 * 1024 * 1024;
const entryLimit = 100000;
const staging = '.staging-';

// What the two sites call this system. `musl` is true on Alpine and other Linux systems without glibc.
function downloadTarget(platform = process.platform, arch = process.arch, musl = platform === 'linux' && !process.report?.getReport().header.glibcVersionRuntime) {
  return {
    java: { os: { win32: 'windows', darwin: 'mac', linux: musl ? 'alpine-linux' : 'linux' }[platform], arch: { x64: 'x64', arm64: 'aarch64', arm: 'arm' }[arch] },
    // `file` is the name in Node's index, `name` and `type` the archive's own.
    node: {
      win32: { file: 'win-' + arch + '-zip', name: 'win-' + arch, type: '.zip' },
      darwin: { file: 'osx-' + arch + '-tar', name: 'darwin-' + arch, type: '.tar.gz' },
      linux: { file: 'linux-' + (arch === 'arm' ? 'armv7l' : arch) + (musl ? '-musl' : ''), name: 'linux-' + (arch === 'arm' ? 'armv7l' : arch) + (musl ? '-musl' : ''), type: '.tar.gz' },
    }[platform],
  };
}

function checkedUrl(tool, value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Error('The download has no valid address.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts[tool].includes(url.hostname)) {
    throw new Error('The download was sent to ' + (url.hostname || 'another address') + ', which JovTerm does not use for ' + labels[tool] + '.');
  }
  return url.href;
}

// `open(url, { method, signal })` makes one request without following redirects: { status, location, length, body }.
async function follow(open, tool, address, options) {
  let url = checkedUrl(tool, address);
  for (let step = 0; step < 6; step++) {
    options.signal.throwIfAborted();
    const response = await open(url, options);
    if ([301, 302, 303, 307, 308].includes(response.status)) { url = checkedUrl(tool, response.location, url); continue; }
    if (response.status !== 200) throw new Error(new URL(url).hostname + ' answered ' + response.status + '.');
    return response;
  }
  throw new Error('The download was redirected too many times.');
}

async function readBody(open, tool, address, limit, signal) {
  const { body } = await follow(open, tool, address, { method: 'GET', signal });
  const parts = [];
  let size = 0;
  for await (const chunk of body) {
    signal.throwIfAborted();
    if ((size += chunk.length) > limit) throw new Error('The answer from ' + new URL(address).hostname + ' is too large.');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}

const noBuild = (tool, short) => new Error('There is no ' + labels[tool] + ' ' + short + ' for this system at ' + (tool === 'java' ? 'adoptium.net' : 'nodejs.org') + '. Install it yourself, then choose Rescan.');
const sizeOf = value => {
  if (!Number.isSafeInteger(value) || value <= 0 || value > archiveLimit) throw new Error('The download has no usable size.');
  return value;
};
const sumOf = value => {
  if (!/^[0-9a-f]{64}$/i.test(value || '')) throw new Error('The download has no checksum.');
  return value.toLowerCase();
};

// The build to download: { version, url, size, sha256 }. Java updates within one release are interchangeable, so
// Java always gets the newest update of the release.
async function findBuild(open, tool, text, target, signal) {
  const wanted = wantedVersion(tool, text);
  if (!wanted) throw new Error('JovTerm cannot tell which ' + labels[tool] + ' ' + String(text).slice(0, 40) + ' is.');
  if (tool === 'java') {
    const { os, arch } = target.java;
    if (!os || !arch) throw noBuild(tool, wanted.short);
    let found;
    try {
      found = JSON.parse(await readBody(open, tool, 'https://api.adoptium.net/v3/assets/latest/' + encodeURIComponent(wanted.short) + '/hotspot?architecture=' + arch + '&image_type=jdk&os=' + os + '&vendor=eclipse', 4 * 1024 * 1024, signal));
    } catch (error) {
      if (/ answered 404\.$/.test(error.message)) throw noBuild(tool, wanted.short);
      throw error;
    }
    const entry = Array.isArray(found) ? found.find(item => item?.binary?.package?.link) : undefined;
    const version = javaVersion(entry?.version?.openjdk_version);
    if (!version) throw noBuild(tool, wanted.short);
    const { link, size, checksum } = entry.binary.package;
    return { version, url: checkedUrl(tool, link), size: sizeOf(size), sha256: sumOf(checksum) };
  }
  if (!target.node) throw noBuild(tool, wanted.short);
  const index = JSON.parse(await readBody(open, tool, 'https://nodejs.org/dist/index.json', 16 * 1024 * 1024, signal));
  const releases = (Array.isArray(index) ? index : []).filter(item => /^v\d+\.\d+\.\d+$/.test(item?.version) && item.files?.includes(target.node.file))
    .map(item => ({ version: item.version.slice(1), lts: Boolean(item.lts) }))
    .sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }));
  const supported = releases.filter(item => item.lts);
  // "22 or newer" and "LTS" get a long-term version when one fits.
  const found = (wanted.lts || wanted.min) && matchVersion(tool, wanted, supported) || (!wanted.lts && matchVersion(tool, wanted, releases));
  if (!found) throw noBuild(tool, wanted.short);
  const base = 'https://nodejs.org/dist/v' + found.version + '/';
  const name = 'node-v' + found.version + '-' + target.node.name + target.node.type;
  const [sums, head] = await Promise.all([
    readBody(open, tool, base + 'SHASUMS256.txt', 256 * 1024, signal),
    follow(open, tool, base + name, { method: 'HEAD', signal }),
  ]);
  const sha256 = sums.split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(([, file]) => file === name)?.[0];
  return { version: found.version, url: base + name, size: sizeOf(head.length), sha256: sumOf(sha256) };
}

async function fetchArchive(open, tool, build, file, signal, progress) {
  const { body } = await follow(open, tool, build.url, { method: 'GET', signal });
  const hash = crypto.createHash('sha256');
  const handle = await fs.open(file, 'wx');
  let received = 0;
  try {
    for await (const chunk of body) {
      signal.throwIfAborted();
      if ((received += chunk.length) > build.size) throw new Error('The download is larger than announced and was stopped.');
      hash.update(chunk);
      await handle.writeFile(chunk);
      progress(received);
    }
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  if (received !== build.size || hash.digest('hex') !== build.sha256) throw new Error('The download is damaged: its checksum does not match. Nothing was installed.');
}

// The system's own tar: Windows 10 and later, macOS and Linux have one, and Windows' reads .zip too.
function tarProgram(platform = process.platform, env = process.env) {
  return platform === 'win32' ? path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

function runTar(args, cwd, signal, limit = 0) {
  return new Promise((resolve, reject) => {
    const child = spawn(tarProgram(), args, { cwd, signal, windowsHide: true, stdio: ['ignore', limit ? 'pipe' : 'ignore', 'pipe'] });
    let out = '';
    let problem = '';
    child.stdout?.setEncoding('utf8').on('data', data => { if ((out += data).length > limit) child.kill(); });
    child.stderr.setEncoding('utf8').on('data', data => { problem = (problem + data).slice(0, 500); });
    child.on('error', error => reject(signal.aborted ? signal.reason : new Error('The archive could not be unpacked. ' + error.message)));
    child.on('close', code => {
      if (signal.aborted) reject(signal.reason);
      else if (code || out.length > limit && limit) reject(new Error('The archive could not be unpacked. ' + problem.trim().split(/\r?\n/)[0]));
      else resolve(out);
    });
  });
}

function unsafeEntry(name) {
  return !name || /^[\\/]|^[a-z]:/i.test(name) || name.split(/[\\/]/).includes('..') || /[\x00-\x1f]/.test(name);
}

const unsafe = () => new Error('The archive holds files that point outside its own folder. Nothing was installed.');

// No link in `root` may lead out of it, and no file may be a second name of one elsewhere.
async function checkTree(root, signal) {
  const inside = target => target === root || target.startsWith(root + path.sep);
  const folders = [root];
  let count = 0;
  while (folders.length) {
    signal.throwIfAborted();
    const folder = folders.pop();
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (++count > entryLimit) throw new Error('The archive holds too many files.');
      const file = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await fs.readlink(file);
        if (path.isAbsolute(target) || !inside(path.resolve(folder, target))) throw unsafe();
      } else if (entry.isDirectory()) folders.push(file);
      else if (!entry.isFile() || (await fs.lstat(file)).nlink > 1) throw unsafe();
    }
  }
}

async function unpack(archive, folder, signal) {
  const names = (await runTar(['-tf', path.basename(archive)], path.dirname(archive), signal, 32 * 1024 * 1024)).split(/\r?\n/).filter(Boolean);
  if (!names.length || names.length > entryLimit || names.some(unsafeEntry)) throw unsafe();
  await fs.mkdir(folder);
  await runTar(['-xf', path.join('..', path.basename(archive))], folder, signal);
  const top = (await fs.readdir(folder)).filter(name => !name.startsWith('._'));
  if (top.length !== 1) throw new Error('The archive does not look like a Java or Node download.');
  // A Java for macOS is a bundle around its home folder.
  const root = path.join(folder, top[0]);
  const home = path.join(root, 'Contents', 'Home');
  const found = await fs.stat(home).then(stat => stat.isDirectory(), () => false) ? home : root;
  await checkTree(found, signal);
  return found;
}

// A virus scanner may hold a new file for a moment on Windows.
async function move(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(from, to); } catch (error) {
      if (attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await wait(250);
    }
  }
}

const discard = folder => fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(error => console.error('Could not remove a download folder', error.code));

function createDownloads({ managed, open, confirm, progress = () => {}, toolchains, inUse = () => false, target = downloadTarget() }) {
  let current;

  // What a stopped JovTerm left behind. Only staging folders, which are never finished versions.
  async function clean() {
    const names = await fs.readdir(managed).catch(() => []);
    await Promise.all(names.filter(name => name.startsWith(staging)).map(name => discard(path.join(managed, name))));
  }

  // Resolves to the new version's { key, version }, or null when the user said no or cancelled.
  async function download(tool, text) {
    if (!Object.hasOwn(labels, tool) || typeof text !== 'string' || !text || text.length > 64) throw new Error('Choose Java or Node to download.');
    if (current) throw new Error('Another version is downloading. Wait for it, or cancel it first.');
    const controller = new AbortController();
    const { signal } = controller;
    current = { controller };
    const folder = path.join(managed, staging + crypto.randomUUID());
    try {
      const build = await findBuild(open, tool, text, target, signal);
      signal.throwIfAborted();
      const place = path.join(managed, tool + '-' + build.version);
      if (!await confirm('toolchain-download', labels[tool] + ' ' + build.version, { source: sources[tool], size: build.size, folder: place })) return null;
      signal.throwIfAborted();
      await clean();
      await fs.mkdir(folder, { recursive: true });
      let shown = -1;
      const tell = (stage, received) => {
        const percent = Math.floor(received / build.size * 100);
        if (stage === 'download' && percent === shown) return;
        shown = percent;
        progress({ tool, text, stage, version: build.version, received, total: build.size });
      };
      tell('download', 0);
      const archive = path.join(folder, 'archive');
      await fetchArchive(open, tool, build, archive, signal, received => tell('download', received));
      tell('unpack', build.size);
      const home = await unpack(archive, path.join(folder, 'files'), signal);
      // The folder's name is how a Node on Windows tells its version.
      const named = path.join(folder, tool + '-' + build.version);
      await move(home, named);
      const item = await inspectVersion(tool, named);
      if (!item || item.version !== build.version) throw new Error('The download is not ' + labels[tool] + ' ' + build.version + '. Nothing was installed.');
      signal.throwIfAborted();
      // A folder that is already there did not count as a version, so it is broken.
      if (await fs.lstat(place).catch(() => null)) await move(place, path.join(folder, 'old'));
      await move(named, place);
      toolchains.forget(tool);
      return { key: item.key, version: item.version };
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    } finally {
      await discard(folder);
      current = undefined;
    }
  }

  function cancel() {
    current?.controller.abort(new Error('Cancelled.'));
  }

  // Removes a version this module downloaded. `key` is looked up among those, never used as a path.
  async function remove(tool, key) {
    if (!Object.hasOwn(labels, tool)) throw new Error('Choose a downloaded version.');
    const item = (await toolchains.list(tool)).find(entry => entry.managed && entry.key === key);
    if (!item) throw new Error('This version was not downloaded by JovTerm.');
    const free = () => { if (inUse(item.home)) throw new Error('A running terminal uses ' + labels[tool] + ' ' + item.version + '. Close or restart it first.'); };
    free();
    if (!await confirm('toolchain-remove', labels[tool] + ' ' + item.version)) return false;
    free();
    const folder = path.join(managed, staging + crypto.randomUUID());
    // Moving first keeps a version whole when a program still uses it.
    try { await fs.rename(item.home, folder); } catch { throw new Error('A program still uses ' + labels[tool] + ' ' + item.version + '. Close it, then try again.'); }
    toolchains.forget(tool);
    await discard(folder);
    return true;
  }

  return { download, cancel, remove };
}

// Requests through Electron, which uses the system's proxy and certificates, without cookies or redirects.
function electronOpen(net) {
  return (url, { method, signal }) => new Promise((resolve, reject) => {
    const request = net.request({ url, method, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    const { hostname } = new URL(url);
    let body;
    let quiet;
    const done = () => { clearTimeout(quiet); signal.removeEventListener('abort', cancel); };
    // Ends the request and whoever reads its answer.
    const stop = error => { done(); reject(error); body?.destroy(error); request.abort(); };
    const cancel = () => stop(signal.reason);
    // A server that stops sending ends the download.
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => stop(new Error(hostname + ' stopped answering.')), 60000); };
    signal.addEventListener('abort', cancel, { once: true });
    alive();
    request.on('redirect', (status, _, location) => { resolve({ status, location }); done(); request.abort(); });
    request.on('response', response => {
      body = response;
      response.on('error', () => {});
      const status = response.statusCode;
      const length = Number([response.headers['content-length']].flat()[0]);
      if (status !== 200 || method === 'HEAD') { resolve({ status, length }); done(); return request.abort(); }
      // Read only through this generator: a listener for its data would start the stream before anyone reads it.
      resolve({ status, length, body: (async function* () {
        try { for await (const chunk of response) { alive(); yield chunk; } } finally { done(); }
      })() });
    });
    request.on('error', error => stop(new Error('Could not reach ' + hostname + '. ' + error.message)));
    request.end();
  });
}

function registerToolchainDownloads({ handle, send, net, ...options }) {
  const downloads = createDownloads({ ...options, open: electronOpen(net), progress: state => send('toolchains:progress', state) });
  handle('toolchains:download', (tool, text) => downloads.download(tool, text));
  handle('toolchains:cancel', () => downloads.cancel());
  handle('toolchains:remove', (tool, key) => downloads.remove(tool, key));
  return downloads;
}

module.exports = registerToolchainDownloads;
Object.assign(module.exports, { createDownloads, downloadTarget, findBuild, unsafeEntry, tarProgram });
