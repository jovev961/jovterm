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
  openLink: url => ipcRenderer.invoke('link:open', url),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: value => ipcRenderer.invoke('clipboard:write', value),
  onData: callback => ipcRenderer.on('term:data', (_, ...args) => callback(...args)),
  onExit: callback => ipcRenderer.on('term:exit', (_, ...args) => callback(...args)),
});
