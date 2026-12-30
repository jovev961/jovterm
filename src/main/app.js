const { app, BrowserWindow, WebContentsView, Menu, Notification, ipcMain, dialog, clipboard, shell, protocol, session, nativeImage, screen, net, systemPreferences, desktopCapturer } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { isLocalPath, refreshWindowsPath, searchEnv } = require('./util');
const { createHelper } = require('./helper');
const Grants = require('./grants');
const registerFiles = require('./files');
const registerMetrics = require('./metrics');
const registerTerminals = require('./terminal');
const { createTabWindows } = require('./tab-windows');
const registerToolchains = require('./toolchains');
const registerAppStarts = require('./app-starts');
const registerToolchainDownloads = require('./toolchain-downloads');
const registerTerminalPaths = require('./terminal-paths');
const registerBackgrounds = require('./backgrounds');
const registerUpdates = require('./updates');
const registerConfirm = require('./confirm');
const registerMacPermissions = require('./mac-permissions');
const registerNotifications = require('./notify');
const registerGit = require('./git');
const registerDocker = require('./docker');
const registerContainerFiles = require('./container-files');
const registerSftp = require('./sftp');
const { copiesSettled } = require('./local-copies');
const { createAskpass } = require('./askpass');
const { createSshPrompts } = require('./ssh-prompt');
const { createSshExec } = require('./ssh-exec');
const registerSshConfig = require('./ssh-config');
const registerSerial = require('./serial');
const registerBrowser = require('./browser');
const registerNetwork = require('./network');
const registerGithub = require('./github');
const registerJira = require('./jira');
const registerShare = require('./share');
const registerDocklyLink = require('./dockly-link');
const { registerAppIcon, iconFile } = require('./app-icon');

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
const mac = process.platform === 'darwin';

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

// Tabs in windows of their own. Native questions open over the window in use.
const tabWindows = createTabWindows({ getWindow: () => win, send, screen, mac, icon: mac ? undefined : iconFile('dark', '') });
const questionWindow = () => tabWindows.focused() || win;

const filesystemGrants = new Grants(path.join(app.getPath('userData'), 'filesystem-grants.json'));
// The Java, Node, Maven and Gradle versions of a project's terminals: found in files when first asked for.
registerAppStarts({ handle });
const managedVersions = path.join(app.getPath('userData'), 'toolchains');
const toolchains = registerToolchains({ handle, managed: managedVersions, environment: searchEnv });
const terminals = registerTerminals({ handle, send, projectFor: toolchains.resolve });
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
  const result = await dialog.showOpenDialog(questionWindow(), { defaultPath, properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
handle('folder:branch', async directory => {
  if (!isLocalPath(directory)) return null;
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
handle('window:theme', (color, symbolColor, dimmed) => {
  if (/^#[0-9a-f]{6}$/i.test(color) && /^#[0-9a-f]{6}$/i.test(symbolColor)) {
    // macOS draws its own traffic lights; only Windows has a caption overlay to colour.
    if (!mac) win.setTitleBarOverlay({ color, symbolColor, height: 40 });
    // Behind a dialog only the caption strip dims; the window keeps its own colour.
    if (dimmed !== true) {
      win.setBackgroundColor(color);
      tabWindows.theme(color, symbolColor);
    }
  }
});
// The taskbar or Dock icon follows the theme unless Settings fixes one.
registerAppIcon({ handle, getWindow: () => win, dock: app.dock, nativeImage });
handle('app:info', () => ({ platform: process.platform, hostname: os.hostname() }));
handle('preview:open', async defaultPath => {
  const result = await dialog.showOpenDialog(questionWindow(), { defaultPath, properties: ['openFile'] });
  return result.canceled ? null : readPreview(result.filePaths[0]);
});

async function readPreview(filename) {
  const real = await fs.realpath(filename);
  filesystemGrants.addFile(real);
  return registerFiles.readFile(real);
}

const updates = registerUpdates({ app, handle, send });
const confirm = registerConfirm({ handle, dialog, getWindow: questionWindow });
// A missing Java or Node, downloaded only after a click and a native question.
const toolchainDownloads = registerToolchainDownloads({ handle, send, net, confirm, managed: managedVersions, toolchains, inUse: terminals.usesFolder });
// Settings → Permissions on macOS: Screen Recording and Accessibility for programs in JovTerm's terminals.
registerMacPermissions({ handle, confirm, systemPreferences, desktopCapturer, openExternal: url => shell.openExternal(url), packaged: app.isPackaged });
// File paths in local terminal output: Ctrl+click opens them, after a confirmation outside granted folders.
registerTerminalPaths({ handle, grants: filesystemGrants, confirm, terminals, readFile: registerFiles.readFile, shell });
const notifications = registerNotifications({ handle, send, getWindow: () => win, Notification });
handle('app:version', () => app.getVersion());
// SSH file connections. OpenSSH asks for passwords, passphrases and new host keys through SSH_ASKPASS;
// the prompt is shown in the window and the answer goes straight back to ssh.
// Each ssh process's askpass owner (an SFTP connection or one Git command) asks through the shared broker.
const sshPrompts = createSshPrompts({ handle, send });
const askpass = createAskpass({ onPrompt: (owner, text) => owner.ask(text) });
const sftp = registerSftp({ handle, send, confirm, askpass, prompts: sshPrompts, grants: filesystemGrants, trash: filename => shell.trashItem(filename) });
const sshExec = createSshExec({ askpass, prompts: sshPrompts });
const filesystem = registerFiles({ handle, send, grants: filesystemGrants, getWindow: questionWindow });
const git = registerGit({
  handle, send, grants: filesystemGrants, confirm, sshExec, trash: filename => shell.trashItem(filename),
  chooseFolder: async title => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(questionWindow(), { title, properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
    return result.canceled ? null : result.filePaths[0];
  },
});

const docker = registerDocker({
  handle, send, confirm, sshExec, grants: filesystemGrants,
  chooseFile: async title => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(questionWindow(), { title, properties: ['openFile', 'showHiddenFiles'] });
    return result.canceled ? null : result.filePaths[0];
  },
});
// Files inside running containers, to look at and to copy to this PC, through the Docker block's engines.
const containerFiles = registerContainerFiles({ handle, exec: docker.exec, open: docker.open, grants: filesystemGrants, confirm });
// GitHub block: the GitHub CLI for repositories in granted local folders; gh keeps the sign-in.
const github = registerGithub({ handle, confirm, git: git.forGithub, sshExec });
// Phone access: off until turned on in Settings; terminals are shared one by one from their header.
// Verification harnesses set JOVTERM_SHARE_PORT and JOVTERM_SHARE_TAILSCALE=off, so a run never takes the port of a
// JovTerm already open or changes the user's Tailscale Serve settings.
const sharePort = Number(process.env.JOVTERM_SHARE_PORT);
const share = registerShare({
  handle, send, confirm, terminals, openExternal: url => shell.openExternal(url),
  mediaDirectory: path.join(app.getPath('userData'), 'backgrounds'),
  ...(Number.isInteger(sharePort) && sharePort >= 1024 && sharePort <= 65535 ? { port: sharePort } : {}),
  ...(process.env.JOVTERM_SHARE_TAILSCALE === 'off' ? { locate: async () => null } : {}),
});
terminals.setTap(share.tap);
// Dockly link: off until turned on in Settings → Phone; lets Dockly on this computer list terminals and focus one,
// and with its own switches read a terminal's last lines, run a finished block again or open a Claude block.
const docklyLink = registerDocklyLink({
  handle, send, confirm, getWindow: () => win, directory: app.getPath('userData'), version: app.getVersion(), pidOf: terminals.pidOf,
});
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
  windowIcon: path.join(__dirname, '..', '..', 'assets', 'jovterm.png'),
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
  // The default menu binds Ctrl+R and Ctrl+W (Cmd on macOS), which would reload or close every running shell.
  // macOS still needs a menu for Cmd+C, Cmd+V, Cmd+Q and Cmd+H, so it gets one without those items.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
  ]) : null);
  await filesystemGrants.load();
  registerBackgrounds({ handle, protocol, dialog, getWindow: () => win, directory: path.join(app.getPath('userData'), 'backgrounds') });
  win = new BrowserWindow({
    title: developer ? 'JovTerm Dev' : 'JovTerm', width: 1200, height: 800, minWidth: 650, minHeight: 420,
    icon: iconFile('dark', ''),
    backgroundColor: '#0d0e12', autoHideMenuBar: true,
    // Windows draws its caption buttons over the title bar; macOS places the traffic lights in the 40 px bar.
    ...(mac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#0d0e12', symbolColor: '#ecedf3', height: 40 } }),
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      share.stop();
      filesystem.stopAll();
      git.stopAll();
      sshExec.stopAll();
      containerFiles.stopAll();
      docker.stopAll();
      github.stopAll();
      jira.stopAll();
      serial.stopAll();
      network.stopAll();
      browser.stopAll();
      sftp.stopAll();
      monitoring.stopAll();
      toolchainDownloads.cancel();
      terminals.stopAll();
    }
  });
  win.webContents.on('render-process-gone', () => { share.stop(); filesystem.stopAll(); git.stopAll(); sshExec.stopAll(); containerFiles.stopAll(); docker.stopAll(); github.stopAll(); jira.stopAll(); serial.stopAll(); network.stopAll(); browser.stopAll(); sftp.stopAll(); monitoring.stopAll(); toolchainDownloads.cancel(); terminals.stopAll(); });
  win.webContents.on('will-prevent-unload', event => {
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'Unsaved changes', message: 'Discard unsaved file changes and exit?',
      buttons: ['Cancel', 'Discard and Exit'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (answer === 1) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(tabWindows.open);
  tabWindows.watch(win);
  if (developer) win.on('page-title-updated', event => event.preventDefault());
  win.on('focus', () => win.flashFrame(false));
  // WM_SETTINGCHANGE: an installer or setx changed the environment, so new shells and tool lookups read the
  // PATH again. Windows sends it for many other settings too, so a burst becomes one read.
  if (process.platform === 'win32') {
    let pathTimer;
    win.hookWindowMessage(0x001A, () => {
      clearTimeout(pathTimer);
      pathTimer = setTimeout(() => refreshWindowsPath().catch(() => {}), 500);
    });
  }
  // Fullscreen hides the traffic lights, so the title bar drops the room kept for them. A Browser block that has
  // the whole monitor follows the window.
  for (const [event, on] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    win.on(event, () => {
      send('window:fullscreen', on);
      browser.windowFullscreen(on);
    });
  }
  win.on('closed', () => {
    win = undefined;
    notifications.stopAll();
    updates.stop();
    filesystem.stopAll();
    git.stopAll();
    sshExec.stopAll();
    containerFiles.stopAll();
    docker.stopAll();
    github.stopAll();
    jira.stopAll();
    serial.stopAll();
    network.stopAll();
    browser.stopAll();
    sftp.stopAll();
    askpass.stop();
    monitoring.stopAll();
    toolchainDownloads.cancel();
    terminals.stopAll();
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Starts again only when the user turned it on in an earlier run.
  docklyLink.restore();
});
app.on('window-all-closed', async () => {
  await share.stop();
  await docklyLink.stop();
  await terminals.settled();
  await copiesSettled();
  app.quit();
});
