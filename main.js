const { app, BrowserWindow, WebContentsView, Menu, Notification, ipcMain, dialog, clipboard, shell, protocol, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHelper } = require('./src/main/helper');
const Grants = require('./src/main/grants');
const registerFiles = require('./src/main/files');
const registerMetrics = require('./src/main/metrics');
const registerTerminals = require('./src/main/terminal');
const registerBackgrounds = require('./src/main/backgrounds');
const registerUpdates = require('./src/main/updates');
const registerConfirm = require('./src/main/confirm');
const registerNotifications = require('./src/main/notify');
const registerGit = require('./src/main/git');
const registerDocker = require('./src/main/docker');
const registerSftp = require('./src/main/sftp');
const { createAskpass } = require('./src/main/askpass');
const { createSshPrompts } = require('./src/main/ssh-prompt');
const { createSshExec } = require('./src/main/ssh-exec');
const registerSshConfig = require('./src/main/ssh-config');
const registerSerial = require('./src/main/serial');
const registerBrowser = require('./src/main/browser');
const registerNetwork = require('./src/main/network');
const registerGithub = require('./src/main/github');
const registerJira = require('./src/main/jira');

// Background media is served from the app's own copies over a scheme that supports range requests for video.
// Verification harnesses register it themselves, because they load this file after the app is ready.
if (!app.isReady()) protocol.registerSchemesAsPrivileged([registerBackgrounds.privilegedScheme]);

// The installed app keeps its data in %APPDATA%\jovterm. `npm start` uses %APPDATA%\jovterm-dev, so the two
// run side by side with their own settings, workspaces, session and single-window lock. Verification
// harnesses set a temporary profile before loading this file, which is left alone.
const developer = !app.isPackaged;
if (app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'jovterm'));
else if (app.getPath('userData') === path.join(app.getPath('appData'), app.getName())) {
  app.setPath('userData', path.join(app.getPath('appData'), 'jovterm-dev'));
}
// Windows shows a toast only for an app id with a Start menu shortcut. The installer creates one for
// the app id; a source run uses Electron's own executable.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'dev.jovterm.app' : process.execPath);

let win;

function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const id = args[0];
    if (channel.startsWith('term:') && !/^[0-9a-f-]{36}$/.test(id)) return;
    return action(...args);
  });
}

function send(...args) {
  const contents = win?.webContents;
  if (contents && !contents.isDestroyed()) contents.send(...args);
}

const filesystemGrants = new Grants(path.join(app.getPath('userData'), 'filesystem-grants.json'));
const terminals = registerTerminals({ handle, send });
const monitoringHelper = createHelper();
const monitoring = registerMetrics({
  handle, helper: monitoringHelper, send, sshExec: () => sshExec,
  getAppPids: () => [
    process.pid, monitoringHelper.pid(), ...app.getAppMetrics().map(entry => entry.pid),
    ...terminals.pids(),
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

handle('clipboard:read', () => clipboard.readText());
handle('clipboard:write', value => {
  if (typeof value === 'string') clipboard.writeText(value);
});
handle('link:open', async value => {
  const url = registerBrowser.webUrl(value);
  if (url) await shell.openExternal(url);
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
handle('preview:open', async defaultPath => {
  const result = await dialog.showOpenDialog(win, { defaultPath, properties: ['openFile'] });
  return result.canceled ? null : readPreview(result.filePaths[0]);
});

async function readPreview(filename) {
  const real = await fs.realpath(filename);
  filesystemGrants.addFile(real);
  return registerFiles.readFile(real);
}

const updates = registerUpdates({ app, handle, send });
const confirm = registerConfirm({ handle, dialog, getWindow: () => win });
const notifications = registerNotifications({ handle, send, getWindow: () => win, Notification });
handle('app:version', () => app.getVersion());
// SSH file connections. OpenSSH asks for passwords, passphrases and new host keys through SSH_ASKPASS;
// the prompt is shown in the window and the answer goes straight back to ssh.
// Each ssh process's askpass owner (an SFTP connection or one Git command) asks through the shared broker.
const sshPrompts = createSshPrompts({ handle, send });
const askpass = createAskpass({ onPrompt: (owner, text) => owner.ask(text) });
const sftp = registerSftp({ handle, send, confirm, askpass, prompts: sshPrompts, grants: filesystemGrants, trash: filename => shell.trashItem(filename) });
const sshExec = createSshExec({ askpass, prompts: sshPrompts });
const filesystem = registerFiles({ handle, send, grants: filesystemGrants, getWindow: () => win });
const git = registerGit({
  handle, send, grants: filesystemGrants, confirm, sshExec, trash: filename => shell.trashItem(filename),
  chooseFolder: async title => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
    return result.canceled ? null : result.filePaths[0];
  },
});

const docker = registerDocker({ handle, send, confirm, sshExec });
// GitHub block: the GitHub CLI for repositories in granted local folders; gh keeps the sign-in.
const github = registerGithub({ handle, confirm, git: git.forGithub, sshExec });
registerSshConfig({ handle });
// Serial ports open only on an explicit Connect; each open port has one bridge process.
const serial = registerSerial({ handle, send, helper: monitoringHelper });
// Network block reachability checks; sockets and adapters come from the monitoring collector.
const network = registerNetwork({ handle, send, sshExec, sshKeyFor: lease => monitoring.sshKeyFor(lease) });
// Browser blocks: isolated web contents in their own partition, created only while the setting is on.
const browser = registerBrowser({
  handle, send, confirm, getWindow: () => win,
  createView: options => new WebContentsView(options),
  getSession: name => session.fromPartition(name),
  openExternal: url => shell.openExternal(url),
  downloadsFolder: () => app.getPath('downloads'),
  showItem: file => shell.showItemInFolder(file),
  windowIcon: path.join(__dirname, 'assets', 'jovterm.png'),
});
// Jira block: the Atlassian CLI (acli), which keeps the sign-in. Attachment previews read images with the
// Browser block partition's Atlassian sign-in; the session is opened on the first preview request.
const jira = registerJira({ handle, confirm, previewSession: () => session.fromPartition(registerBrowser.partition) });
// No web contents may attach a <webview>; the app's window has the tag disabled and Browser blocks use views.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});

// A second window would share storage and overwrite the saved session, so focus the first one.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  // The default menu binds Ctrl+R and Ctrl+W, which would reload or close every running shell.
  Menu.setApplicationMenu(null);
  await filesystemGrants.load();
  registerBackgrounds({ handle, protocol, dialog, getWindow: () => win, directory: path.join(app.getPath('userData'), 'backgrounds') });
  win = new BrowserWindow({
    title: developer ? 'JovTerm Dev' : 'JovTerm', width: 1200, height: 800, minWidth: 650, minHeight: 420,
    icon: path.join(__dirname, 'assets', 'jovterm.png'),
    backgroundColor: '#0d0e12', autoHideMenuBar: true, titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d0e12', symbolColor: '#ecedf3', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      filesystem.stopAll();
      git.stopAll();
      sshExec.stopAll();
      docker.stopAll();
      github.stopAll();
      jira.stopAll();
      serial.stopAll();
      network.stopAll();
      browser.stopAll();
      sftp.stopAll();
      monitoring.stopAll();
      terminals.stopAll();
    }
  });
  win.webContents.on('render-process-gone', () => { filesystem.stopAll(); git.stopAll(); sshExec.stopAll(); docker.stopAll(); github.stopAll(); jira.stopAll(); serial.stopAll(); network.stopAll(); browser.stopAll(); sftp.stopAll(); monitoring.stopAll(); terminals.stopAll(); });
  win.webContents.on('will-prevent-unload', event => {
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'Unsaved changes', message: 'Discard unsaved file changes and exit?',
      buttons: ['Cancel', 'Discard and Exit'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (answer === 1) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (developer) win.on('page-title-updated', event => event.preventDefault());
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => {
    win = undefined;
    notifications.stopAll();
    updates.stop();
    filesystem.stopAll();
    git.stopAll();
    sshExec.stopAll();
    docker.stopAll();
    github.stopAll();
    jira.stopAll();
    serial.stopAll();
    network.stopAll();
    browser.stopAll();
    sftp.stopAll();
    askpass.stop();
    monitoring.stopAll();
    terminals.stopAll();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', async () => {
  await terminals.settled();
  app.quit();
});
