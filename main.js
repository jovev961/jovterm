const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { isIP } = require('node:net');
const pty = require('node-pty');
const { createHelper } = require('./src/main/helper');
const Grants = require('./src/main/grants');
const registerFiles = require('./src/main/files');
const registerMetrics = require('./src/main/metrics');

const sessions = new Map();
const outputIntervalMs = 4;
const outputBatchLimit = 16 * 1024;
let explorerDirectory;
let explorerRoot;
let explorerEpoch = 0;
let explorerLease;
function watchExplorer() {
  if (!explorerLease || !explorerDirectory) return;
  filesystem.unwatchPath(explorerLease);
  filesystem.watchPath(explorerLease, explorerDirectory).catch(error => console.error(error.message));
}

function resetExplorer() {
  explorerEpoch++;
  if (explorerLease) filesystem.unwatchPath(explorerLease);
  explorerLease = explorerRoot = explorerDirectory = undefined;
}
const system = process.env.SystemRoot || 'C:\\Windows';
const profiles = {
  powershell: [path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoLogo', '-NoExit', '-Command',
    '$global:JovTermOriginalPrompt = $function:prompt; function global:prompt { ' +
    '$text = & $global:JovTermOriginalPrompt; ' +
    'if ($PWD.Provider.Name -eq "FileSystem") { ' +
    '[Console]::Write(([string][char]27 + "]9;9;" + $PWD.ProviderPath + [char]7)) }; $text }',
  ]],
  cmd: [path.join(system, 'System32/cmd.exe'), []],
  wsl: [path.join(system, 'System32/wsl.exe'), []],
};
let win;

function sshArgs(profile) {
  const { host, user, port } = profile;
  if (typeof host !== 'string' || (!/^[a-z0-9_][a-z0-9_.-]{0,252}$/i.test(host) && isIP(host) !== 6) ||
      typeof user !== 'string' || (user && !/^[a-z0-9_.\\-]{1,128}$/i.test(user)) ||
      (port != null && (!Number.isInteger(port) || port < 1 || port > 65535))) {
    throw new Error('Enter a valid SSH host, username, and port.');
  }
  return [...(port ? ['-p', String(port)] : []), ...(user ? ['-l', user] : []), '--', host];
}

function stop(id) {
  const entry = sessions.get(id);
  if (!entry) return;
  sessions.delete(id);
  entry.output.dispose();
  entry.session.kill();
}

function terminalOutput(send) {
  let chunks = [];
  let length = 0;
  let timer;
  let lastSend = -Infinity;

  function deliver(text) {
    lastSend = performance.now();
    send(text);
  }

  function dispose() {
    clearTimeout(timer);
    timer = undefined;
    chunks = [];
    length = 0;
  }

  function flush() {
    const text = chunks.join('');
    dispose();
    if (text) deliver(text);
  }

  function write(data) {
    if (!data.length) return;
    const remaining = outputIntervalMs - (performance.now() - lastSend);
    if (remaining <= 0 || length + data.length >= outputBatchLimit) {
      flush();
      deliver(data);
      return;
    }
    chunks.push(data);
    length += data.length;
    timer ??= setTimeout(flush, Math.ceil(remaining));
  }

  return { write, flush, dispose };
}

function stopAll() {
  for (const id of sessions.keys()) {
    try {
      stop(id);
    } catch (error) {
      console.error('Could not stop a terminal session', error);
    }
  }
}

function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const id = args[0];
    if (channel.startsWith('term:') && !/^[0-9a-f-]{36}$/.test(id)) return;
    return action(...args);
  });
}

const monitoringHelper = createHelper();
const monitoring = registerMetrics({
  handle, helper: monitoringHelper,
  send: (...args) => {
    const contents = win?.webContents;
    if (contents && !contents.isDestroyed()) contents.send(...args);
  },
  getAppPids: () => [
    process.pid, monitoringHelper.pid(), ...app.getAppMetrics().map(entry => entry.pid),
    ...[...sessions.values()].map(entry => entry.session.pid),
  ],
  confirmEnd: async (name, pid) => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', title: 'End process', message: 'End ' + name + ' (PID ' + pid + ')?',
      detail: 'The process will stop immediately. Unsaved work may be lost.',
      buttons: ['Cancel', 'End Process'], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  },
});

handle('term:start', (id, profile, cols, rows, directory, remote) => {
  if (sessions.has(id)) return;
  const definition = remote
    ? [path.join(system, 'System32/OpenSSH/ssh.exe'), sshArgs(remote)]
    : profiles[profile];
  if (!remote && !Object.hasOwn(profiles, profile)) throw new Error('Unknown shell profile.');
  const [exe, args] = definition;
  const linuxDirectory = !remote && profile === 'wsl' && typeof directory === 'string' && directory.startsWith('/');
  const cwd = !linuxDirectory && typeof directory === 'string' && path.isAbsolute(directory) ? directory : os.homedir();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  if (profile === 'cmd' && !remote) env.PROMPT = '$e]9;9;$P$e\\' + (env.PROMPT || '$P$G');
  const session = pty.spawn(exe, linuxDirectory ? [...args, '--cd', directory] : args, {
    name: 'xterm-256color', cols, rows, cwd, env,
  });
  const entry = { session, output: terminalOutput(data => {
    if (win && !win.isDestroyed() && sessions.get(id) === entry) win.webContents.send('term:data', id, data);
  }) };
  sessions.set(id, entry);
  session.onData(data => {
    if (sessions.get(id) === entry) entry.output.write(data);
  });
  session.onExit(({ exitCode }) => {
    if (sessions.get(id) !== entry) return;
    entry.output.flush();
    sessions.delete(id);
    if (win && !win.isDestroyed()) win.webContents.send('term:exit', id, exitCode);
  });
  return linuxDirectory ? directory : cwd;
});
handle('term:input', (id, value) => sessions.get(id)?.session.write(value));
handle('term:resize', (id, cols, rows) => sessions.get(id)?.session.resize(cols, rows));
handle('term:close', stop);
handle('clipboard:read', () => clipboard.readText());
handle('clipboard:write', value => {
  if (typeof value === 'string') clipboard.writeText(value);
});
handle('link:open', async value => {
  if (typeof value !== 'string' || value.length > 8192) return;
  const url = new URL(value);
  if (url.protocol === 'http:' || url.protocol === 'https:') await shell.openExternal(url.href);
});
handle('folder:open', async defaultPath => {
  const result = await dialog.showOpenDialog(win, { defaultPath, properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
handle('folder:branch', async directory => {
  if (typeof directory !== 'string' || !/^[a-z]:[\\/][^\x00-\x1f]*$/i.test(directory)) return null;
  let current = path.resolve(directory);
  while (true) {
    try {
      const metadata = path.join(current, '.git');
      const info = await fs.lstat(metadata);
      if (!info.isDirectory()) return null;
      const filename = path.join(metadata, 'HEAD');
      if (!(await fs.lstat(filename)).isFile()) return null;
      const file = await fs.open(filename);
      try {
        const buffer = Buffer.alloc(512);
        const { bytesRead } = await file.read(buffer);
        const head = buffer.subarray(0, bytesRead).toString('utf8');
        return /^ref: refs\/heads\/([^\x00-\x20\x7f]+)\r?\n$/.exec(head)?.[1] || null;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
});
handle('window:theme', (color, symbolColor) => {
  if (/^#[0-9a-f]{6}$/i.test(color) && /^#[0-9a-f]{6}$/i.test(symbolColor)) {
    win.setTitleBarOverlay({ color, symbolColor, height: 40 });
    win.setBackgroundColor(color);
  }
});
async function explorerEntries(directory, root = explorerRoot, epoch = explorerEpoch) {
  const resolved = await fs.realpath(directory);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Choose a folder inside the explorer root.');
  }
  const entries = [];
  const directoryHandle = await fs.opendir(resolved);
  let scanned = 0;
  for await (const entry of directoryHandle) {
    if (entry.isDirectory() || entry.isFile()) entries.push(entry);
    if (++scanned >= 10000) break;
  }
  if (epoch !== explorerEpoch) return null;
  const changed = explorerDirectory !== resolved;
  explorerRoot = root;
  explorerDirectory = resolved;
  if (changed) watchExplorer();
  return {
    directory: resolved,
    canGoUp: Boolean(relative),
    truncated: scanned >= 10000,
    entries: entries.filter(entry => entry.isDirectory() || entry.isFile())
      .map(entry => ({ name: entry.name, directory: entry.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)),
  };
}

handle('explorer:watch', id => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return;
  if (explorerLease && explorerLease !== id) filesystem.unwatchPath(explorerLease);
  explorerLease = id;
  watchExplorer();
});
handle('explorer:unwatch', id => {
  if (!explorerLease || explorerLease !== id) return;
  filesystem.unwatchPath(id);
  explorerLease = undefined;
});
handle('explorer:refresh', id => {
  if (explorerLease !== id || typeof id !== 'string' || !explorerDirectory) return null;
  return explorerEntries(explorerDirectory);
});

handle('explorer:choose', async () => {
  const epoch = explorerEpoch;
  const result = await dialog.showOpenDialog(win, { defaultPath: explorerDirectory, properties: ['openDirectory'] });
  if (result.canceled) return null;
  const root = await fs.realpath(result.filePaths[0]);
  filesystemGrants.addRoot(root);
  return explorerEntries(root, root, epoch);
});

handle('explorer:open', async name => {
  if (!explorerDirectory || typeof name !== 'string' || !name || name.length > 255 || /[\\/:]/.test(name) || name === '.' || name === '..') return null;
  const epoch = explorerEpoch;
  const filename = path.join(explorerDirectory, name);
  const stat = await fs.lstat(filename);
  if (epoch !== explorerEpoch) return null;
  if (stat.isDirectory()) return explorerEntries(filename);
  if (stat.isFile()) return registerFiles.readFile(await filesystemGrants.check(filename));
  return null;
});

handle('explorer:parent', async () => {
  if (!explorerDirectory || explorerDirectory === explorerRoot) return null;
  return explorerEntries(path.dirname(explorerDirectory));
});

handle('preview:open', async defaultPath => {
  const result = await dialog.showOpenDialog(win, { defaultPath, properties: ['openFile'] });
  return result.canceled ? null : readPreview(result.filePaths[0]);
});

async function readPreview(filename) {
  const real = await fs.realpath(filename);
  filesystemGrants.addFile(real);
  return registerFiles.readFile(real);
}

const filesystemGrants = new Grants(path.join(app.getPath('userData'), 'filesystem-grants.json'));
const filesystem = registerFiles({
  handle, grants: filesystemGrants, getWindow: () => win,
  send: (channel, directory, names) => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send(channel, directory, names);
    if (explorerLease && explorerDirectory?.toLowerCase() === directory.toLowerCase()) {
      win.webContents.send('explorer:changed');
    }
  },
});

app.whenReady().then(async () => {
  await filesystemGrants.load();
  win = new BrowserWindow({
    title: 'JovTerm', width: 1200, height: 800, minWidth: 650, minHeight: 420,
    icon: path.join(__dirname, 'assets', 'jovterm.png'),
    backgroundColor: '#191b27', autoHideMenuBar: true, titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#191b27', symbolColor: '#e9ebf6', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      resetExplorer(); filesystem.stopAll();
      monitoring.stopAll();
      stopAll();
    }
  });
  win.webContents.on('render-process-gone', () => { resetExplorer(); filesystem.stopAll(); monitoring.stopAll(); stopAll(); });
  win.webContents.on('will-prevent-unload', event => {
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'Unsaved changes', message: 'Discard unsaved file changes and exit?',
      buttons: ['Cancel', 'Discard and Exit'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (answer === 1) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => {
    win = undefined;
    resetExplorer(); filesystem.stopAll();
    monitoring.stopAll();
    stopAll();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
