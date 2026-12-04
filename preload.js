const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jov', {
  start: (id, options) => ipcRenderer.invoke('term:start', id, options),
  input: (...args) => ipcRenderer.invoke('term:input', ...args),
  resize: (...args) => ipcRenderer.invoke('term:resize', ...args),
  close: id => ipcRenderer.invoke('term:close', id),
  preview: directory => ipcRenderer.invoke('preview:open', directory),
  pickFolder: directory => ipcRenderer.invoke('folder:open', directory),
  gitBranch: directory => ipcRenderer.invoke('folder:branch', directory),
  themeWindow: (color, symbolColor) => ipcRenderer.invoke('window:theme', color, symbolColor),
  fsChooseFolder: (...args) => ipcRenderer.invoke('fs:choose-folder', ...args),
  fsList: (...args) => ipcRenderer.invoke('fs:list', ...args),
  fsRead: (...args) => ipcRenderer.invoke('fs:read', ...args),
  fsWrite: (...args) => ipcRenderer.invoke('fs:write', ...args),
  fsCreate: (...args) => ipcRenderer.invoke('fs:create', ...args),
  fsRename: (...args) => ipcRenderer.invoke('fs:rename', ...args),
  fsTrash: (...args) => ipcRenderer.invoke('fs:trash', ...args),
  fsTransfer: (...args) => ipcRenderer.invoke('fs:transfer', ...args),
  fsWatch: (...args) => ipcRenderer.invoke('fs:watch', ...args),
  fsUnwatch: (...args) => ipcRenderer.invoke('fs:unwatch', ...args),
  fsConfirmDiscard: (...args) => ipcRenderer.invoke('fs:confirm-discard', ...args),
  onFileChange: callback => {
    const listener = (_, directory, names) => callback(directory, names);
    ipcRenderer.on('fs:changed', listener);
    return () => ipcRenderer.removeListener('fs:changed', listener);
  },
  subscribeMetrics: (id, context, fields, interval) => ipcRenderer.invoke('metrics:subscribe', id, context, fields, interval),
  unsubscribeMetrics: id => ipcRenderer.invoke('metrics:unsubscribe', id),
  endProcess: (id, pid, creation) => ipcRenderer.invoke('process:kill', id, pid, creation),
  onMetrics: callback => {
    const listener = (_, values, targets) => callback(values, targets);
    ipcRenderer.on('metrics:sample', listener);
    return () => ipcRenderer.removeListener('metrics:sample', listener);
  },
  chooseBackground: () => ipcRenderer.invoke('background:choose'),
  pruneBackgrounds: keep => ipcRenderer.invoke('background:prune', keep),
  backgroundFromLink: url => ipcRenderer.invoke('background:fetch', url),
  cancelBackgroundLink: () => ipcRenderer.invoke('background:cancel'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  configureUpdates: enabled => ipcRenderer.invoke('update:configure', enabled),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: callback => {
    const listener = (_, status) => callback(status);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  openLink: url => ipcRenderer.invoke('link:open', url),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: value => ipcRenderer.invoke('clipboard:write', value),
  onData: callback => ipcRenderer.on('term:data', (_, ...args) => callback(...args)),
  onExit: callback => ipcRenderer.on('term:exit', (_, ...args) => callback(...args)),
});
