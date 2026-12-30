const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('jov', {
  // The renderer picks shell profiles, paths, shortcuts and window chrome for this platform.
  platform: process.platform,
  appInfo: () => ipcRenderer.invoke('app:info'),
  shellProfiles: () => ipcRenderer.invoke('shell:profiles'),
  onFullscreen: callback => {
    const listener = (_, value) => callback(value === true);
    ipcRenderer.on('window:fullscreen', listener);
    return () => ipcRenderer.removeListener('window:fullscreen', listener);
  },
  // The main window was minimized or restored while a tab has its own window.
  onWindowMinimized: callback => {
    const listener = (_, value) => callback(value === true);
    ipcRenderer.on('window:minimized', listener);
    return () => ipcRenderer.removeListener('window:minimized', listener);
  },
  start: (id, options) => ipcRenderer.invoke('term:start', id, options),
  // The versions a project's files ask for and those installed here (the Loadout sheet), and what a terminal got.
  toolchains: (directory, fresh) => ipcRenderer.invoke('toolchains:inspect', directory, fresh),
  projectStarts: (directory, posix) => ipcRenderer.invoke('projects:starts', directory, posix),
  toolchainDownload: (tool, text) => ipcRenderer.invoke('toolchains:download', tool, text),
  toolchainCancel: () => ipcRenderer.invoke('toolchains:cancel'),
  toolchainRemove: (tool, key) => ipcRenderer.invoke('toolchains:remove', tool, key),
  onToolchainProgress: callback => {
    const listener = (_, state) => callback(state);
    ipcRenderer.on('toolchains:progress', listener);
    return () => ipcRenderer.removeListener('toolchains:progress', listener);
  },
  onTerminalProject: callback => {
    const listener = (_, id, tools) => callback(id, tools);
    ipcRenderer.on('term:project', listener);
    return () => ipcRenderer.removeListener('term:project', listener);
  },
  shareStatus: () => ipcRenderer.invoke('share:status'),
  shareEnable: on => ipcRenderer.invoke('share:enable', on),
  shareRefresh: () => ipcRenderer.invoke('share:refresh'),
  shareOpenServeLink: () => ipcRenderer.invoke('share:open-serve-link'),
  sharePair: () => ipcRenderer.invoke('share:pair'),
  shareRevoke: id => ipcRenderer.invoke('share:revoke', id),
  shareSet: (id, mode, details) => ipcRenderer.invoke('share:set', id, mode, details),
  shareSnapshotReply: (requestId, screen) => ipcRenderer.invoke('share:snapshot-reply', requestId, screen),
  onShareSnapshot: callback => {
    const listener = (_, id, requestId) => callback(id, requestId);
    ipcRenderer.on('share:snapshot', listener);
    return () => ipcRenderer.removeListener('share:snapshot', listener);
  },
  onShareChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('share:changed', listener);
    return () => ipcRenderer.removeListener('share:changed', listener);
  },
  onShareActivity: callback => {
    const listener = (_, id, kind, detail) => callback(id, kind, detail);
    ipcRenderer.on('share:activity', listener);
    return () => ipcRenderer.removeListener('share:activity', listener);
  },
  // Dockly link: Dockly lists terminals and focuses one; with their own switches it reads a terminal's last lines,
  // restarts a finished block or opens a Claude block. Main checks every answer again.
  docklyStatus: () => ipcRenderer.invoke('dockly:status'),
  docklyEnable: on => ipcRenderer.invoke('dockly:enable', on),
  docklyOption: (name, on) => ipcRenderer.invoke('dockly:option', name, on),
  docklyAnswer: (requestId, answer) => ipcRenderer.invoke('dockly:answer', requestId, answer),
  onDocklyAsk: callback => {
    const listener = (_, requestId, kind, payload) => callback(requestId, kind, payload);
    ipcRenderer.on('dockly:ask', listener);
    return () => ipcRenderer.removeListener('dockly:ask', listener);
  },
  onDocklyFocus: callback => {
    const listener = (_, id) => callback(id);
    ipcRenderer.on('dockly:focus', listener);
    return () => ipcRenderer.removeListener('dockly:focus', listener);
  },
  input: (...args) => ipcRenderer.invoke('term:input', ...args),
  resize: (...args) => ipcRenderer.invoke('term:resize', ...args),
  close: id => ipcRenderer.invoke('term:close', id),
  // A file path printed in a local terminal: { path, base } in, { kind: 'file', file } or { kind: 'folder', path } out.
  openTerminalPath: (id, request) => ipcRenderer.invoke('term:open-path', id, request),
  inspectTerminalPath: (id, request) => ipcRenderer.invoke('term:inspect-path', id, request),
  terminalPathAction: (id, request, action) => ipcRenderer.invoke('term:path-action', id, request, action),
  preview: directory => ipcRenderer.invoke('preview:open', directory),
  pickFolder: directory => ipcRenderer.invoke('folder:open', directory),
  gitBranch: directory => ipcRenderer.invoke('folder:branch', directory),
  themeWindow: (color, symbolColor, dimmed) => ipcRenderer.invoke('window:theme', color, symbolColor, dimmed === true),
  appIcon: (theme, accent) => ipcRenderer.invoke('app:icon', theme, accent),
  appIconPreviews: () => ipcRenderer.invoke('app:icon-previews'),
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
  fsFind: (...args) => ipcRenderer.invoke('fs:find', ...args),
  fsFindCancel: lease => ipcRenderer.invoke('fs:find-cancel', lease),
  fsReveal: path => ipcRenderer.invoke('fs:reveal', path),
  fsOpenWith: path => ipcRenderer.invoke('fs:open-with', path),
  sftpConnect: (lease, profile) => ipcRenderer.invoke('sftp:connect', lease, profile),
  sftpRelease: lease => ipcRenderer.invoke('sftp:release', lease),
  sftpList: (lease, directory) => ipcRenderer.invoke('sftp:list', lease, directory),
  sftpRead: (lease, path, tail) => ipcRenderer.invoke('sftp:read', lease, path, tail),
  sftpWrite: (lease, path, text, revision, encoding) => ipcRenderer.invoke('sftp:write', lease, path, text, revision, encoding),
  sftpCreate: (lease, directory, name, folder) => ipcRenderer.invoke('sftp:create', lease, directory, name, folder),
  sftpRename: (lease, path, name) => ipcRenderer.invoke('sftp:rename', lease, path, name),
  sftpTransfer: (lease, path, directory, move) => ipcRenderer.invoke('sftp:transfer', lease, path, directory, move),
  sftpDelete: (lease, path) => ipcRenderer.invoke('sftp:delete', lease, path),
  sftpUpload: (lease, path, directory, move) => ipcRenderer.invoke('sftp:upload', lease, path, directory, move),
  // Takes the dropped File itself, never a path: only a real drop or file choice has one.
  sftpUploadDropped: (lease, file, directory) => ipcRenderer.invoke('sftp:upload-dropped', lease, webUtils.getPathForFile(file), directory),
  sftpDownload: (lease, path, directory, move) => ipcRenderer.invoke('sftp:download', lease, path, directory, move),
  sftpRelay: (lease, sourceLease, path, directory, move) => ipcRenderer.invoke('sftp:relay', lease, sourceLease, path, directory, move),
  sftpCancel: lease =>ipcRenderer.invoke('sftp:cancel', lease),
  sshAnswer: (id, answer) => ipcRenderer.invoke('ssh:answer', id, answer),
  onSshPrompt: callback => {
    const listener = (_, id, request) => callback(id, request);
    ipcRenderer.on('ssh:prompt', listener);
    return () => ipcRenderer.removeListener('ssh:prompt', listener);
  },
  onSshPromptDone: callback => {
    const listener = (_, id) => callback(id);
    ipcRenderer.on('ssh:prompt-done', listener);
    return () => ipcRenderer.removeListener('ssh:prompt-done', listener);
  },
  onSshState: callback => {
    const listener = (_, key, state, message) => callback(key, state, message);
    ipcRenderer.on('ssh:state', listener);
    return () => ipcRenderer.removeListener('ssh:state', listener);
  },
  fsConfirmDiscard: (...args) => ipcRenderer.invoke('fs:confirm-discard', ...args),
  gitAvailable: () => ipcRenderer.invoke('git:available'),
  gitStatus: directory => ipcRenderer.invoke('git:status', directory),
  gitVersions: (directory, file, orig) => ipcRenderer.invoke('git:versions', directory, file, orig),
  gitHeadMessage: directory => ipcRenderer.invoke('git:head-message', directory),
  gitCommit: (directory, request) => ipcRenderer.invoke('git:commit', directory, request),
  gitPush: (directory, operation, hooks) => ipcRenderer.invoke('git:push', directory, operation, hooks),
  gitFetch: (directory, operation) => ipcRenderer.invoke('git:fetch', directory, operation),
  gitUpdate: (directory, operation, options) => ipcRenderer.invoke('git:update', directory, operation, options),
  gitOperation: (directory, action) => ipcRenderer.invoke('git:operation', directory, action),
  gitCancel: operation => ipcRenderer.invoke('git:cancel', operation),
  gitConsole: directory => ipcRenderer.invoke('git:console', directory),
  gitBranches: directory => ipcRenderer.invoke('git:branches', directory),
  gitCheckout: (directory, target) => ipcRenderer.invoke('git:checkout', directory, target),
  gitBranchCreate: (directory, request) => ipcRenderer.invoke('git:branch-create', directory, request),
  gitBranchRename: (directory, from, to) => ipcRenderer.invoke('git:branch-rename', directory, from, to),
  gitBranchDelete: (directory, operation, target) => ipcRenderer.invoke('git:branch-delete', directory, operation, target),
  gitIntegrate: (directory, request) => ipcRenderer.invoke('git:integrate', directory, request),
  gitBranchUpdate: (directory, operation, name) => ipcRenderer.invoke('git:branch-update', directory, operation, name),
  gitBranchPush: (directory, operation, name, hooks) => ipcRenderer.invoke('git:branch-push', directory, operation, name, hooks),
  gitPushPreview: (directory, name) => ipcRenderer.invoke('git:push-preview', directory, name),
  gitCompare: (directory, ref) => ipcRenderer.invoke('git:compare', directory, ref),
  gitWorktreeAdd: (directory, request) => ipcRenderer.invoke('git:worktree-add', directory, request),
  gitLog: (directory, options) => ipcRenderer.invoke('git:log', directory, options),
  gitCommitDetails: (directory, request) => ipcRenderer.invoke('git:commit-details', directory, request),
  gitRevisionVersions: (directory, request) => ipcRenderer.invoke('git:revision-versions', directory, request),
  gitBlame: (directory, request) => ipcRenderer.invoke('git:blame', directory, request),
  gitCherryPick: (directory, request) => ipcRenderer.invoke('git:cherry-pick', directory, request),
  gitRevert: (directory, request) => ipcRenderer.invoke('git:revert', directory, request),
  gitReset: (directory, request) => ipcRenderer.invoke('git:reset', directory, request),
  gitRebasePlan: (directory, request) => ipcRenderer.invoke('git:rebase-plan', directory, request),
  gitRebase: (directory, request) => ipcRenderer.invoke('git:rebase', directory, request),
  gitUndoCommit: (directory, request) => ipcRenderer.invoke('git:undo-commit', directory, request),
  gitTagCreate: (directory, request) => ipcRenderer.invoke('git:tag-create', directory, request),
  gitTags: directory => ipcRenderer.invoke('git:tags', directory),
  gitTagPush: (directory, operation, request) => ipcRenderer.invoke('git:tag-push', directory, operation, request),
  gitTagDelete: (directory, operation, request) => ipcRenderer.invoke('git:tag-delete', directory, operation, request),
  gitRemotes: directory => ipcRenderer.invoke('git:remotes', directory),
  gitRemoteAdd: (directory, request) => ipcRenderer.invoke('git:remote-add', directory, request),
  gitRemoteEdit: (directory, request) => ipcRenderer.invoke('git:remote-edit', directory, request),
  gitRemoteRemove: (directory, name) => ipcRenderer.invoke('git:remote-remove', directory, name),
  gitInit: directory => ipcRenderer.invoke('git:init', directory),
  gitCloneFolder: () => ipcRenderer.invoke('git:clone-folder'),
  gitClone: (operation, request) => ipcRenderer.invoke('git:clone', operation, request),
  gitIgnore: (directory, request) => ipcRenderer.invoke('git:ignore', directory, request),
  gitStashList: directory =>ipcRenderer.invoke('git:stash-list', directory),
  gitStashPush: (directory, request) => ipcRenderer.invoke('git:stash-push', directory, request),
  gitStashApply: (directory, request) => ipcRenderer.invoke('git:stash-apply', directory, request),
  gitStashBranch: (directory, request) => ipcRenderer.invoke('git:stash-branch', directory, request),
  gitStashDrop: (directory, request) => ipcRenderer.invoke('git:stash-drop', directory, request),
  gitStashClear: directory => ipcRenderer.invoke('git:stash-clear', directory),
  gitConflictVersions: (directory, file) => ipcRenderer.invoke('git:conflict-versions', directory, file),
  gitResolve: (directory, files, side) => ipcRenderer.invoke('git:resolve', directory, files, side),
  gitMergeResult: (directory, file, request) => ipcRenderer.invoke('git:merge-result', directory, file, request),
  gitAdd: (directory, files) => ipcRenderer.invoke('git:add', directory, files),
  gitRollback: (directory, files) => ipcRenderer.invoke('git:rollback', directory, files),
  gitDelete: (directory, files) => ipcRenderer.invoke('git:delete', directory, files),
  gitWatch: (lease, directory) => ipcRenderer.invoke('git:watch', lease, directory),
  gitUnwatch: lease => ipcRenderer.invoke('git:unwatch', lease),
  gitSshConnect: (lease, profile) => ipcRenderer.invoke('git:ssh-connect', lease, profile),
  gitSshRelease: lease => ipcRenderer.invoke('git:ssh-release', lease),
  onGitChanged: callback => {
    const listener = (_, root) => callback(root);
    ipcRenderer.on('git:changed', listener);
    return () => ipcRenderer.removeListener('git:changed', listener);
  },
  onGitProgress: callback => {
    const listener = (_, operation, progress) => callback(operation, progress);
    ipcRenderer.on('git:progress', listener);
    return () => ipcRenderer.removeListener('git:progress', listener);
  },
  onGitConsole: callback => {
    const listener = (_, root) => callback(root);
    ipcRenderer.on('git:console', listener);
    return () => ipcRenderer.removeListener('git:console', listener);
  },
  sshConfigHosts: () => ipcRenderer.invoke('ssh:config-hosts'),
  // `target` is null for this PC, { context } for one of its CLI's Docker contexts, or a block's lease from
  // dockerSshConnect for an SSH host.
  dockerInfo: target => ipcRenderer.invoke('docker:info', target ?? null),
  dockerContexts: () => ipcRenderer.invoke('docker:contexts'),
  dockerContextFile: kind => ipcRenderer.invoke('docker:context-file', kind),
  dockerContextCreate: request => ipcRenderer.invoke('docker:context-create', request),
  dockerContainers: target => ipcRenderer.invoke('docker:containers', target ?? null),
  dockerImages: target => ipcRenderer.invoke('docker:images', target ?? null),
  dockerVolumes: target => ipcRenderer.invoke('docker:volumes', target ?? null),
  dockerNetworks: target => ipcRenderer.invoke('docker:networks', target ?? null),
  dockerVolumeSizes: target => ipcRenderer.invoke('docker:volume-sizes', target ?? null),
  dockerCreate: (target, kind, name, options) => ipcRenderer.invoke('docker:create', target ?? null, kind, name, options ?? null),
  dockerPrune: (target, kind) => ipcRenderer.invoke('docker:prune', target ?? null, kind),
  dockerAction: (target, action, id) => ipcRenderer.invoke('docker:action', target ?? null, action, id),
  dockerLogs: (target, id, tail) => ipcRenderer.invoke('docker:logs', target ?? null, id, tail),
  // Files inside a running container; `target` as above.
  containerList: (target, container, directory) => ipcRenderer.invoke('container:list', target ?? null, container, directory ?? null),
  containerRead: (target, container, filename, tail) => ipcRenderer.invoke('container:read', target ?? null, container, filename, tail === true),
  containerWrite: (target, container, filename, text, revision, encoding) => ipcRenderer.invoke('container:write', target ?? null, container, filename, text, revision, encoding),
  containerCreate: (target, container, directory, name, folder) => ipcRenderer.invoke('container:create', target ?? null, container, directory, name, folder === true),
  containerRename: (target, container, filename, name) => ipcRenderer.invoke('container:rename', target ?? null, container, filename, name),
  containerDelete: (target, container, filename) => ipcRenderer.invoke('container:delete', target ?? null, container, filename),
  // `copy` is an id the block chooses, to cancel this copy with.
  containerDownload: (target, copy, container, filename, directory) => ipcRenderer.invoke('container:download', target ?? null, copy, container, filename, directory),
  containerCancel: copy => ipcRenderer.invoke('container:cancel', copy),
  containerInspect: (target, container, filename) => ipcRenderer.invoke('container:inspect', target ?? null, container, filename),
  dockerSubscribe: (lease, target) => ipcRenderer.invoke('docker:subscribe', lease, target ?? null),
  dockerUnsubscribe: lease => ipcRenderer.invoke('docker:unsubscribe', lease),
  dockerSshConnect: (lease, profile) => ipcRenderer.invoke('docker:ssh-connect', lease, profile),
  dockerSshRelease: lease => ipcRenderer.invoke('docker:ssh-release', lease),
  dockerCompose: (target, action, project) => ipcRenderer.invoke('docker:compose', target ?? null, action, project),
  dockerPull: (target, lease, ref) => ipcRenderer.invoke('docker:pull', target ?? null, lease, ref),
  dockerBuild: (target, lease, request) => ipcRenderer.invoke('docker:build', target ?? null, lease, request),
  dockerJobCancel: lease => ipcRenderer.invoke('docker:job-cancel', lease),
  dockerStatsSubscribe: (lease, target) => ipcRenderer.invoke('docker:stats-subscribe', lease, target ?? null),
  dockerStatsUnsubscribe: lease => ipcRenderer.invoke('docker:stats-unsubscribe', lease),
  githubStatus: (directory, options) => ipcRenderer.invoke('github:status', directory, options ?? null),
  githubPullRequests: (directory, filter) => ipcRenderer.invoke('github:pulls', directory, filter),
  githubIssues: (directory, filter) => ipcRenderer.invoke('github:issues', directory, filter),
  githubRuns: (directory, filter) => ipcRenderer.invoke('github:runs', directory, filter),
  githubPullRequest: (directory, number) => ipcRenderer.invoke('github:pull', directory, number),
  githubIssue: (directory, number) => ipcRenderer.invoke('github:issue', directory, number),
  githubRun: (directory, id) => ipcRenderer.invoke('github:run', directory, id),
  githubRunLog: (requestId, directory, id, options) => ipcRenderer.invoke('github:run-log', requestId, directory, id, options ?? null),
  githubCancel: requestId => ipcRenderer.invoke('github:cancel', requestId),
  githubCheckout: (directory, number) => ipcRenderer.invoke('github:checkout', directory, number),
  githubRunAction: (directory, id, action) => ipcRenderer.invoke('github:run-action', directory, id, action),
  githubPrDefaults: directory => ipcRenderer.invoke('github:pr-defaults', directory),
  githubCreatePullRequest: (directory, request) => ipcRenderer.invoke('github:create-pull', directory, request),
  githubComment: (directory, kind, number, body) => ipcRenderer.invoke('github:comment', directory, kind, number, body),
  githubMerge: (directory, number, request) => ipcRenderer.invoke('github:merge', directory, number, request),
  githubSetState: (directory, kind, number, action) => ipcRenderer.invoke('github:set-state', directory, kind, number, action),
  githubPullReview: (directory, number, options) => ipcRenderer.invoke('github:pull-review', directory, number, options ?? null),
  githubReviewComment: (directory, number, request) => ipcRenderer.invoke('github:review-comment', directory, number, request),
  githubReviewReply: (directory, number, commentId, body) => ipcRenderer.invoke('github:review-reply', directory, number, commentId, body),
  githubReviewResolve: (directory, number, threadId, resolved) => ipcRenderer.invoke('github:review-resolve', directory, number, threadId, resolved),
  githubNotifications: (directory, filter) => ipcRenderer.invoke('github:notifications', directory ?? null, filter),
  githubNotificationRead: (directory, id) => ipcRenderer.invoke('github:notification-read', directory ?? null, id),
  githubNotificationsReadAll: directory => ipcRenderer.invoke('github:notifications-read-all', directory ?? null),
  githubSshConnect: (lease, profile) => ipcRenderer.invoke('github:ssh-connect', lease, profile),
  githubSshRelease: lease => ipcRenderer.invoke('github:ssh-release', lease),
  githubReviewSubmit: (directory, number, request) => ipcRenderer.invoke('github:review-submit', directory, number, request),
  jiraStatus: options => ipcRenderer.invoke('jira:status', options ?? null),
  jiraProjects: options => ipcRenderer.invoke('jira:projects', options ?? null),
  jiraSearch: request => ipcRenderer.invoke('jira:search', request),
  jiraItem: key => ipcRenderer.invoke('jira:item', key),
  jiraStatuses: key => ipcRenderer.invoke('jira:statuses', key),
  jiraTypes: project => ipcRenderer.invoke('jira:types', project),
  jiraTransition: (key, status) => ipcRenderer.invoke('jira:transition', key, status),
  jiraAssign: (key, assignee) => ipcRenderer.invoke('jira:assign', key, assignee),
  jiraComment: (key, body) => ipcRenderer.invoke('jira:comment', key, body),
  jiraCreate: request => ipcRenderer.invoke('jira:create', request),
  jiraBoards: () => ipcRenderer.invoke('jira:boards'),
  jiraSprints: board => ipcRenderer.invoke('jira:sprints', board),
  jiraBoardItems: request => ipcRenderer.invoke('jira:board-items', request),
  jiraAttachmentPreview: (key, id, size) => ipcRenderer.invoke('jira:attachment-preview', key, id, size),
  // The callback gets the engine that changed: 'local' or an SSH host's key.
  onDockerChanged: callback => {
    const listener = (_event, key) => callback(typeof key === 'string' ? key : 'local');
    ipcRenderer.on('docker:changed', listener);
    return () => ipcRenderer.removeListener('docker:changed', listener);
  },
  // Usage rows for one engine: { key, rows, ended }.
  onDockerStats: callback => {
    const listener = (_event, value) => { if (value && typeof value.key === 'string' && Array.isArray(value.rows)) callback(value); };
    ipcRenderer.on('docker:stats', listener);
    return () => ipcRenderer.removeListener('docker:stats', listener);
  },
  onDockerJobProgress: callback => {
    const listener = (_event, value) => { if (value && typeof value.lease === 'string') callback(value.lease, String(value.line || '')); };
    ipcRenderer.on('docker:job-progress', listener);
    return () => ipcRenderer.removeListener('docker:job-progress', listener);
  },
  serialList: () => ipcRenderer.invoke('serial:list'),
  serialOpen: (id, options) => ipcRenderer.invoke('serial:open', id, options),
  serialWrite: (id, base64) => ipcRenderer.invoke('serial:write', id, base64),
  serialClose: id => ipcRenderer.invoke('serial:close', id),
  // Data arrives as base64 so binary bytes survive; the block decodes it for the terminal.
  onSerialData: callback => {
    const listener = (_event, id, base64) => callback(id, base64);
    ipcRenderer.on('serial:data', listener);
    return () => ipcRenderer.removeListener('serial:data', listener);
  },
  onSerialClosed: callback => {
    const listener = (_event, id, message) => callback(id, message);
    ipcRenderer.on('serial:closed', listener);
    return () => ipcRenderer.removeListener('serial:closed', listener);
  },
  // Network block reachability checks; `target` is null for this PC or the block's monitoring lease.
  networkProbe: (id, target, kind, host, port) => ipcRenderer.invoke('network:probe', id, target ?? null, kind, host, port ?? null),
  networkCancel: id => ipcRenderer.invoke('network:cancel', id),
  onNetworkProbeReply: callback => {
    const listener = (_event, id, reply) => callback(id, reply);
    ipcRenderer.on('network:probe-reply', listener);
    return () => ipcRenderer.removeListener('network:probe-reply', listener);
  },
  // Browser blocks: main owns each page's web contents; the block sends its area and its controls.
  browserEnable: on => ipcRenderer.invoke('browser:enable', on),
  browserShortcuts: (chords, pageKeys) => ipcRenderer.invoke('browser:shortcuts', chords, pageKeys),
  browserOpen: (id, url, options) => ipcRenderer.invoke('browser:open', id, url, options),
  browserNavigate: (id, url) => ipcRenderer.invoke('browser:navigate', id, url),
  browserBounds: (id, bounds) => ipcRenderer.invoke('browser:bounds', id, bounds),
  browserShow: (id, visible) => ipcRenderer.invoke('browser:show', id, visible),
  browserFullscreen: (id, on) => ipcRenderer.invoke('browser:fullscreen', id, on),
  browserZoom: (id, factor) => ipcRenderer.invoke('browser:zoom', id, factor),
  browserCommand: (id, command) => ipcRenderer.invoke('browser:command', id, command),
  browserSnapshot: id => ipcRenderer.invoke('browser:snapshot', id),
  browserClearData: () => ipcRenderer.invoke('browser:clear-data'),
  browserClose: id => ipcRenderer.invoke('browser:close', id),
  browserFind: (id, text, options) => ipcRenderer.invoke('browser:find', id, text, options),
  browserFindStop: id => ipcRenderer.invoke('browser:find-stop', id),
  browserDownloadCancel: (id, download) => ipcRenderer.invoke('browser:download-cancel', id, download),
  browserDownloadShow: (id, download) => ipcRenderer.invoke('browser:download-show', id, download),
  onBrowserFound: callback => {
    const listener = (_event, id, result) => callback(id, result);
    ipcRenderer.on('browser:found', listener);
    return () => ipcRenderer.removeListener('browser:found', listener);
  },
  onBrowserDownload: callback => {
    const listener = (_event, id, download) => callback(id, download);
    ipcRenderer.on('browser:download', listener);
    return () => ipcRenderer.removeListener('browser:download', listener);
  },
  onBrowserState: callback => {
    const listener = (_event, id, state) => callback(id, state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onBrowserFocus: callback => {
    const listener = (_event, id) => callback(id);
    ipcRenderer.on('browser:focus', listener);
    return () => ipcRenderer.removeListener('browser:focus', listener);
  },
  onBrowserKey: callback => {
    const listener = (_event, id, chord) => callback(id, chord);
    ipcRenderer.on('browser:key', listener);
    return () => ipcRenderer.removeListener('browser:key', listener);
  },
  confirm: (kind, name, count) => ipcRenderer.invoke('dialog:confirm', kind, name, count),
  notify: (id, title, body) => ipcRenderer.invoke('notify:show', id, title, body),
  onNotificationClick: callback => {
    const listener = (_, id) => callback(id);
    ipcRenderer.on('notify:activate', listener);
    return () => ipcRenderer.removeListener('notify:activate', listener);
  },
  onFileChange: callback => {
    const listener = (_, directory, names) => callback(directory, names);
    ipcRenderer.on('fs:changed', listener);
    return () => ipcRenderer.removeListener('fs:changed', listener);
  },
  // `target` is the block's lease from metricsSshConnect when the context is an SSH host.
  subscribeMetrics: (id, context, fields, interval, target) => ipcRenderer.invoke('metrics:subscribe', id, context, fields, interval, target ?? null),
  metricsSshConnect: (lease, profile) => ipcRenderer.invoke('metrics:ssh-connect', lease, profile),
  metricsSshRelease: lease => ipcRenderer.invoke('metrics:ssh-release', lease),
  unsubscribeMetrics: id => ipcRenderer.invoke('metrics:unsubscribe', id),
  endProcess: (id, pid, creation) => ipcRenderer.invoke('process:kill', id, pid, creation),
  onMetrics: callback => {
    const listener = (_, values, targets) => callback(values, targets);
    ipcRenderer.on('metrics:sample', listener);
    return () => ipcRenderer.removeListener('metrics:sample', listener);
  },
  chooseBackground: () => ipcRenderer.invoke('background:choose'),
  pruneBackgrounds: keep => ipcRenderer.invoke('background:prune', keep),
  listBackgrounds: () => ipcRenderer.invoke('background:list'),
  removeBackground: id => ipcRenderer.invoke('background:remove', id),
  backgroundFromLink: url => ipcRenderer.invoke('background:fetch', url),
  cancelBackgroundLink: () => ipcRenderer.invoke('background:cancel'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  permissionStatus: () => ipcRenderer.invoke('permissions:status'),
  permissionOpen: id => ipcRenderer.invoke('permissions:open', id),
  permissionRepair: id => ipcRenderer.invoke('permissions:repair', id),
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
