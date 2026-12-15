'use strict';
// Updates for the unsigned macOS app. electron-updater's macOS path (Squirrel.Mac) accepts only an update
// signed with the same Developer ID as the running app, which an ad-hoc signed build cannot have. This
// updater reads latest-mac.yml from the GitHub release, downloads the zip, checks its SHA-512, bundle id
// and version, and replaces the app bundle after JovTerm quits. It emits the same events as
// electron-updater, so src/main/updates.js drives both the same way.
const { EventEmitter } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const bundleId = 'dev.jovterm.app';
const downloadLimit = 1024 * 1024 * 1024;

// The few fields of electron-builder's latest-mac.yml that matter here.
function parseFeed(text) {
  if (typeof text !== 'string' || text.length > 64 * 1024) throw new Error('The update feed is not valid.');
  const value = line => line.replace(/^['"]|['"]$/g, '').trim();
  let version;
  const files = [];
  for (const line of text.split(/\r?\n/)) {
    let match;
    if ((match = /^version:\s*(.+)$/.exec(line))) version = value(match[1]);
    else if ((match = /^\s*-\s+url:\s*(.+)$/.exec(line))) files.push({ url: value(match[1]) });
    else if ((match = /^\s+(sha512|size):\s*(.+)$/.exec(line)) && files.length) files.at(-1)[match[1]] = value(match[2]);
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i.test(version || '')) throw new Error('The update feed has no valid version.');
  return { version, files };
}

// The zip for this architecture. File names come from the feed, so only plain names are accepted.
function pickZip(files, arch = process.arch) {
  const zips = files.filter(file => /^[\w.-]+\.zip$/.test(file.url) && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512 || ''));
  return zips.find(file => file.url.includes('-' + arch + '.')) || zips.find(file => !/-(?:arm64|x64)\./.test(file.url)) || null;
}

// True when `next` is a newer release than `current`. Prereleases are never offered.
function newer(next, current) {
  if (/-/.test(next)) return false;
  const parts = value => String(value).split('-')[0].split('.').map(Number);
  const [a, b] = [parts(next), parts(current)];
  for (let index = 0; index < 3; index++) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0);
  }
  return false;
}

// HTTPS GET that follows redirects (GitHub release assets redirect to their storage host) and stays on HTTPS.
function request(url, onResponse, redirects = 5) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') return reject(new Error('Updates download only over HTTPS.'));
    const req = https.get(target, { headers: { 'User-Agent': 'JovTerm-Updater', Accept: '*/*' }, timeout: 30000 }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        if (!redirects) return reject(new Error('Too many redirects.'));
        return request(new URL(response.headers.location, target).href, onResponse, redirects - 1).then(resolve, reject);
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(response.statusCode === 404 ? 'No macOS update is published yet.' : 'The update server answered ' + response.statusCode + '.'));
      }
      onResponse(response).then(resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('The update server did not answer.')));
    req.on('error', reject);
  });
}

function readText(response) {
  return new Promise((resolve, reject) => {
    let text = '';
    response.setEncoding('utf8');
    response.on('data', chunk => {
      text += chunk;
      if (text.length > 64 * 1024) response.destroy(new Error('The update feed is too large.'));
    });
    response.on('end', () => resolve(text));
    response.on('error', reject);
  });
}

// Streams a download to `file`, hashing it on the way. Rejects when the hash or size differs.
function saveVerified(response, file, { sha512, size, onProgress }) {
  return new Promise((resolve, reject) => {
    const total = Number(size) || Number(response.headers['content-length']) || 0;
    if (total > downloadLimit) return reject(new Error('The update is too large.'));
    const hash = crypto.createHash('sha512');
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let received = 0;
    response.on('data', chunk => {
      received += chunk.length;
      if (received > downloadLimit) response.destroy(new Error('The update is too large.'));
      hash.update(chunk);
      if (total) onProgress?.(Math.min(100, 100 * received / total));
    });
    response.on('error', reject);
    out.on('error', reject);
    out.on('finish', () => {
      if (hash.digest('base64') !== sha512) return reject(new Error('The downloaded update does not match its checksum.'));
      if (size && Number(size) !== received) return reject(new Error('The downloaded update has the wrong size.'));
      resolve(file);
    });
    response.pipe(out);
  });
}

function verifyFile(file, sha512) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject)
      .on('end', () => (hash.digest('base64') === sha512 ? resolve(true) : reject(new Error('The downloaded update does not match its checksum.'))));
  });
}

function tool(file, args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolve(stdout.trim());
    });
  });
}

// Reads the bundle id and version of an extracted app.
async function readBundle(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const field = name => tool('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', plist], 10000);
  return { id: await field('CFBundleIdentifier'), version: await field('CFBundleShortVersionString') };
}

// Checks an extracted app before it may replace the running one.
async function checkStaged(appPath, version) {
  const bundle = await readBundle(appPath);
  if (bundle.id !== bundleId) throw new Error('The downloaded update is not JovTerm.');
  if (bundle.version !== version) throw new Error('The downloaded update has version ' + bundle.version + ', not ' + version + '.');
  await tool('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]).catch(() => {
    throw new Error('The downloaded update is damaged (its code signature does not verify).');
  });
  // A download made here carries no quarantine flag, but clear any so the new app opens without a prompt.
  await tool('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', appPath]).catch(() => {});
}

// The running app bundle, and whether JovTerm can replace it.
function currentBundle(execPath = process.execPath) {
  const bundle = path.resolve(execPath, '..', '..', '..');
  if (!bundle.endsWith('.app')) return { bundle: null, problem: 'Updates work in the installed app.' };
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) {
    return { bundle, problem: 'Move JovTerm to the Applications folder to receive updates.' };
  }
  try {
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    fs.accessSync(bundle, fs.constants.W_OK);
  } catch {
    return { bundle, problem: 'JovTerm cannot replace itself in ' + path.dirname(bundle) + '. Move it to a folder you can write to, such as Applications.' };
  }
  return { bundle, problem: null };
}

// Waits for JovTerm to exit, swaps the bundles (keeping the old one until the new one is in place) and
// optionally opens the new version. Arguments are passed separately; nothing is interpolated.
const swapScript = `
pid="$1"; target="$2"; staged="$3"; relaunch="$4"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1)); if [ "$i" -gt 600 ]; then exit 1; fi; sleep 0.1
done
backup="$target.jovterm-old"
rm -rf "$backup"
mv "$target" "$backup" || exit 1
if mv "$staged" "$target"; then rm -rf "$backup"; else rm -rf "$target"; mv "$backup" "$target"; fi
if [ "$relaunch" = "1" ]; then open "$target"; fi
`;

function createMacUpdater({ app, owner, repo }) {
  const updater = new EventEmitter();
  const feed = 'https://github.com/' + owner + '/' + repo + '/releases/latest/download/';
  const workRoot = path.join(os.tmpdir(), 'jovterm-update');
  let staged;
  let busy = false;
  updater.autoInstallOnAppQuit = true;

  const fail = error => {
    updater.emit('error', error instanceof Error ? error : new Error(String(error)));
  };

  updater.checkForUpdates = async () => {
    if (busy) return;
    busy = true;
    try {
      updater.emit('checking-for-update');
      const { problem } = currentBundle();
      const info = parseFeed(await request(feed + 'latest-mac.yml', readText));
      if (!newer(info.version, app.getVersion())) {
        updater.emit('update-not-available', info);
        return;
      }
      if (problem) throw new Error(problem);
      if (staged?.version === info.version) {
        updater.emit('update-downloaded', info);
        return;
      }
      const zip = pickZip(info.files);
      if (!zip) throw new Error('The release has no macOS download for this Mac.');
      updater.emit('update-available', info);
      fs.rmSync(workRoot, { recursive: true, force: true });
      const folder = path.join(workRoot, info.version);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = path.join(folder, 'update.zip');
      await request(feed + encodeURIComponent(zip.url), response => saveVerified(response, file, {
        sha512: zip.sha512, size: zip.size, onProgress: percent => updater.emit('download-progress', { percent }),
      }));
      const extracted = path.join(folder, 'app');
      await tool('/usr/bin/ditto', ['-x', '-k', file, extracted]);
      const name = fs.readdirSync(extracted).find(entry => entry.endsWith('.app'));
      if (!name) throw new Error('The downloaded update holds no app.');
      const appPath = path.join(extracted, name);
      await checkStaged(appPath, info.version);
      fs.rmSync(file, { force: true });
      staged = { version: info.version, appPath };
      updater.emit('update-downloaded', info);
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
    }
  };

  function swap(relaunch) {
    const { bundle, problem } = currentBundle();
    if (!staged || problem || !fs.existsSync(staged.appPath)) return false;
    const child = spawn('/bin/sh', ['-c', swapScript, 'jovterm-update', String(process.pid), bundle, staged.appPath, relaunch ? '1' : '0'], {
      detached: true, stdio: 'ignore',
    });
    child.unref();
    staged = undefined;
    return true;
  }

  // Same signature as electron-updater; the arguments are ignored.
  updater.quitAndInstall = () => {
    if (swap(true)) app.quit();
  };
  app.on('will-quit', () => {
    if (updater.autoInstallOnAppQuit && staged) swap(false);
  });
  return updater;
}

module.exports = { createMacUpdater, parseFeed, pickZip, newer, verifyFile, readBundle, checkStaged, currentBundle, saveVerified };
