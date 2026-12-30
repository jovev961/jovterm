const glyphs = {
  detach: '<path d="M8 4H5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 5 16h9a1.5 1.5 0 0 0 1.5-1.5V12M11.5 3.5h5v5m0-5-7 7"/>',
  java: '<g transform="scale(1.25)"><path d="M3 7h8v3.5A2.5 2.5 0 0 1 8.5 13h-3A2.5 2.5 0 0 1 3 10.5V7Zm8 1h1a1.5 1.5 0 0 1 0 3h-1M5.5 5c-1-1 1-1.5 0-3m3 3c-1-1 1-1.5 0-3"/></g>',
  node: '<g transform="scale(1.25)"><path d="m8 1.8 5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9L8 1.8Z"/><path d="M6 10V6l4 4V6"/></g>',
  maven: '<g transform="scale(1.25)"><path d="M3 13.5C4 7 7 3 13 2c0 5-3 9-8.5 9M5 9.5h3.5M7 7h3.5"/></g>',
  gradle: '<g transform="scale(1.25)"><path d="m2.5 6 5.5-3 5.5 3L8 9 2.5 6Zm0 3.2L8 12.2l5.5-3"/></g>',
  loadout: '<path d="M3 5.5h14M3 10h14M3 14.5h14"/><circle cx="7" cy="5.5" r="1.8"/><circle cx="13" cy="10" r="1.8"/><circle cx="8.5" cy="14.5" r="1.8"/>',
  terminal: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 8 2 2-2 2m4 0h4"/>',
  powershell: '<path d="M5 4h12l-2 12H3L5 4Z"/><path d="m7 7 3 3-3 3m4 0h2"/>',
  pwsh: '<path d="M5 4h12l-2 12H3L5 4Z"/><path d="m7 7 3 3-3 3m4 0h2"/>',
  shell: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 8 2 2-2 2m4 0h4"/>',
  zsh: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M6 8h3l-3 4h3m2 0h3"/>',
  bash: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M6.5 7.5v5m0-2.5h1.5a1.2 1.2 0 0 0 0-2.5H6.5m0 2.5H8a1.3 1.3 0 0 1 0 2.5H6.5m4.5 0h3"/>',
  fish: '<path d="M3 10c2-3 5-4 8-4 2 0 4 1.5 5 4-1 2.5-3 4-5 4-3 0-6-1-8-4Zm0 0-1-3m1 3-1 3m11.5-3h.1"/>',
  nu: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M6 12.5v-5l3 5v-5m2.5 2v1.8c0 .7.6 1.2 1.2 1.2s1.3-.5 1.3-1.2V9.5"/>',
  cmd: '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><path d="M3 7h14m-11 4h2m2 2h4"/>',
  wsl: '<path d="M3 13c2-1 3-4 3-6a4 4 0 0 1 8 0c0 2 1 5 3 6l-2 3H5l-2-3Zm5-5h.1m3.9 0h.1M9 11l1 1 1-1"/>',
  stack: '<path d="m10 3 7 4-7 4-7-4 7-4Zm-7 7 7 4 7-4m-14 3 7 4 7-4"/>',
  monitor: '<path d="M3 4h14v11H3zM5 10h2l1-3 2 6 2-4h3"/>',
  processes: '<path d="M4 4h3v3H4zM10 9h5v3h-5zM10 14h5v3h-5zM5.5 7v8.5H10m-4.5-5H10"/>',
  remote: '<rect x="3" y="3" width="14" height="10" rx="2"/><path d="M7 17h6m-3-4v4M7 8h6m-2-2 2 2-2 2"/>',
  folder: '<path d="M3 5h5l2 2h7v9H3V5Z"/>',
  branch: '<circle cx="6" cy="4" r="2"/><circle cx="6" cy="16" r="2"/><circle cx="14" cy="6" r="2"/><path d="M6 6v8m8-6c0 3-3 4-8 4"/>',
  file: '<path d="M5 3h7l3 3v11H5V3Zm7 0v4h3M8 11h4m-4 3h4"/>',
  image: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><circle cx="7.5" cy="8" r="1.2"/><path d="m4 14 4-3 3 2 3-4 3 4"/>',
  back: '<path d="m12 5-5 5 5 5"/>',
  laptop: '<rect x="4" y="5" width="12" height="8" rx="1"/><path d="M2 15.5h16"/>',
  palette: '<path d="M10 3a7 7 0 1 0 0 14c1.3 0 1.7-.9 1.3-1.8-.5-1.2.2-2.2 1.5-2.2H15a2 2 0 0 0 2-2c0-4.5-3-8-7-8Z"/><path d="M6.5 10h.1m1.9-3.5h.1m3.9 0h.1"/>',
  keyboard: '<rect x="2.5" y="5" width="15" height="10" rx="2"/><path d="M5.5 8h.1m2.9 0h.1m2.9 0h.1m2.9 0h.1M7 12h6"/>',
  shield: '<path d="m10 3 6 2v5c0 3.5-2.5 6-6 7-3.5-1-6-3.5-6-7V5l6-2Z"/><path d="m7.5 10 1.8 1.8 3.2-3.5"/>',
  info: '<circle cx="10" cy="10" r="7"/><path d="M10 9.5V13m0-6h.1"/>',
  phone: '<rect x="6" y="2.5" width="8" height="15" rx="2"/><path d="M9 15h2"/>',
  eye: '<path d="M2.5 10S5.5 5 10 5s7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5Z"/><circle cx="10" cy="10" r="2.2"/>',
  eyeOff: '<path d="M2.5 10S5.5 5 10 5s7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5ZM4 16 16 4"/>',
  refresh: '<path d="M16 8a6.3 6.3 0 0 0-11.5-1.5M4 3.5v3.3h3.3M4 12a6.3 6.3 0 0 0 11.5 1.5m.5 3v-3.3h-3.3"/>',
  folderSolid: '<path fill="currentColor" stroke="none" d="M2.5 5.2c0-.9.7-1.6 1.6-1.6h3.5c.4 0 .8.2 1.1.5l1 1.1h6.2c.9 0 1.6.7 1.6 1.6v7.9c0 .9-.7 1.6-1.6 1.6H4.1c-.9 0-1.6-.7-1.6-1.6Z"/>',
  fileSolid: '<path fill="currentColor" stroke="none" d="M5.5 2.5h5.2v3.8c0 .6.4 1 1 1h3.8v8.6c0 .9-.7 1.6-1.6 1.6H5.5c-.9 0-1.6-.7-1.6-1.6V4.1c0-.9.7-1.6 1.6-1.6Zm6.6.2 3.2 3.2h-3.2Z"/>',
  fileBadge: '<rect fill="currentColor" stroke="none" x="2.5" y="3" width="15" height="14" rx="1.6"/><text x="10" y="13.4" text-anchor="middle"></text>',
  markdown: '<rect fill="currentColor" stroke="none" x="1" y="4.5" width="18" height="11" rx="1.6"/><path class="glyph-ink" d="M4 12.5v-5l2.2 2.6 2.2-2.6v5m5-5v4.6m-2-1.9 2 2.1 2-2.1"/>',
  search: '<circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4"/>',
  'zoom-in': '<circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4M8.5 6.5v4m-2-2h4"/>',
  'zoom-out': '<circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4m-9.5-7.5h4"/>',
  command: '<path d="M7 7V5a2 2 0 1 0-2 2h10a2 2 0 1 0-2-2v10a2 2 0 1 0 2-2H5a2 2 0 1 0 2 2V7Z"/>',
  settings: '<path d="m8 3-1 2-2 .5L3 8l1 2-1 2 2 2.5 2 .5 1 2h4l1-2 2-.5 2-2.5-1-2 1-2-2-2.5L13 5l-1-2H8Z"/><circle cx="10" cy="10" r="2.4"/>',
  collapse: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M8 4v12"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  close: '<path d="m6 6 8 8m0-8-8 8"/>',
  chevron: '<path d="m6 8 4 4 4-4"/>',
  up: '<path d="m6 11 4-4 4 4"/>',
  down: '<path d="m6 9 4 4 4-4"/>',
  left: '<path d="M15 10H5m4-4-4 4 4 4"/>',
  right: '<path d="M5 10h10m-4-4 4 4-4 4"/>',
  split: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M10 4v12"/>',
  below: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 10h14"/>',
  edit: '<path d="m5 12-1 4 4-1 8-8-3-3-8 8Z"/>',
  magnify: '<path d="M12 4h4v4M8 16H4v-4m12-8-5 5m-7 7 5-5"/>',
  restore: '<path d="M16 8h-4V4M4 12h4v4m4-8 4-4M8 12l-4 4"/>',
  fullscreen: '<path d="M4 8V4h4m4 0h4v4m0 4v4h-4m-4 0H4v-4"/>',
  grid: '<path d="M4 4h5v5H4zm7 0h5v5h-5zM4 11h5v5H4zm9.5 0v5M11 13.5h5"/>',
  overview: '<rect x="2.5" y="3.5" width="6.5" height="5.5" rx="1.2"/><rect x="11" y="3.5" width="6.5" height="5.5" rx="1.2"/><rect x="2.5" y="11" width="15" height="5.5" rx="1.2"/><path d="M10.75 11v5.5"/>',
  run: '<path d="M6.5 4.5v11l9-5.5Z"/>',
  claude: '<path d="M10 3v14M3 10h14M5 5l10 10M15 5 5 15"/>',
  snippet: '<path d="m7 6-4 4 4 4m6-8 4 4-4 4"/>',
  project: '<path d="M3 5h5l2 2h7v9H3V5Z"/><path d="m8 10.5 1.6 1.5L8 13.5m3.4 0h1.6"/>',
  options: '<circle cx="5" cy="10" r=".6"/><circle cx="10" cy="10" r=".6"/><circle cx="15" cy="10" r=".6"/>',
  open: '<path d="M3 15V5h5l2 2h6v2"/><path d="M3 15l2.5-6H18l-2.5 6H3Z"/>',
  save: '<path d="M4 4h9.5L16 6.5V16H4V4Z"/><path d="M7 4v3.5h5V4M7 16v-4.5h6V16"/>',
  source: '<path d="m7 6-4 4 4 4m6-8 4 4-4 4"/>',
  markdownLine: '<rect x="2" y="5" width="16" height="10" rx="1.6"/><path d="M5 12.5v-5l2 2.4 2-2.4v5m4.2-5v4.6m-1.8-1.8 1.8 1.8 1.8-1.8"/>',
  star: '<path d="m10 3 2.1 4.4 4.8.6-3.5 3.3.9 4.7L10 13.7 5.7 16l.9-4.7L3.1 8l4.8-.6L10 3Z"/>',
  warning: '<path d="M10 3.5 17.5 16h-15L10 3.5Z"/><path d="M10 8.5v3.2m0 2.3h.01"/>',
  fold: '<path d="M4 4h12M4 16h12M7 7.5l3 2.5 3-2.5M7 12.5l3-2.5 3 2.5"/>',
  undo: '<path d="M7.5 5 4 8.5 7.5 12"/><path d="M4 8.5h7.5a4.5 4.5 0 0 1 0 9H9"/>',
  update: '<path d="M15 5 5.5 14.5"/><path d="M5 8v7h7"/>',
  push: '<path d="M5 15 14.5 5.5"/><path d="M8 5h7v7"/>',
  fetch: '<path d="M10 3.5v9m-3.5-3.5L10 12.5 13.5 9"/><path d="M4 13.5V16h12v-2.5"/>',
  console: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M5.5 8h4m-4 3h8m-8 3h6"/>',
  tag: '<path d="M3.5 3.5h6l7 7-6 6-7-7z"/><circle cx="7" cy="7" r="1.1"/>',
  merge: '<circle cx="6" cy="4" r="2"/><circle cx="6" cy="16" r="2"/><circle cx="14" cy="12" r="2"/><path d="M6 6v8m0-8c0 4 3 6 6 6"/>',
  compare: '<path d="M4 7h11m-3-3 3 3-3 3M16 13H5m3-3-3 3 3 3"/>',
  history: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.5 1.5"/>',
  annotate: '<path d="M3 5.5h3M3 10h3M3 14.5h3M9 5.5h8M9 10h6M9 14.5h7"/>',
  docker: '<path d="M2.5 10.5h15c0 3.3-2.9 5.5-7 5.5s-8-2.2-8-5.5Z"/><path d="M5 10.5V8h3v2.5M8 8h3v2.5M8 8V5.5h3V8m0 0h3v2.5"/>',
  // A hammer: build an image.
  build: '<path d="m11.5 4.5 4 4-2 2-4-4ZM9.5 6.5l-6.5 6.5 2 2 6.5-6.5M11.5 4.5l1-1.5 3 1"/>',
  // A storage cylinder: a Docker volume.
  volume: '<ellipse cx="10" cy="5" rx="6" ry="2.2"/><path d="M4 5v10c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2V5M4 10c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2"/>',
  // A DE-9 serial connector: the trapezoid shell with its pins.
  serial: '<path d="M2.5 6h15l-1.6 8H4.1Z"/><path d="M6 9h.01M8.7 9h.01M11.3 9h.01M14 9h.01M7.3 11.5h.01M10 11.5h.01M12.7 11.5h.01"/>',
  unplug: '<path d="M7 3.5v3M13 3.5v3M5 6.5h10v2.5a5 5 0 0 1-10 0Z"/><path d="M10 14v2.5M3.5 3.5l13 13"/>',
  clear: '<path d="M4 5.5h12M8 5.5V4h4v1.5M5.5 5.5l.8 10.5h7.4l.8-10.5"/>',
  network: '<path d="M7.5 3h5v4h-5zM2.5 13h5v4h-5zM12.5 13h5v4h-5zM10 7v3M5 13v-3h10v3"/>',
  pulse: '<path d="M2.5 10h3l2-5 4 10 2-5h4"/>',
  globe: '<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c2 2 2.8 4.4 2.8 7s-.8 5-2.8 7c-2-2-2.8-4.4-2.8-7s.8-5 2.8-7Z"/>',
  forward: '<path d="m8 5 5 5-5 5"/>',
  external: '<path d="M11 4h5v5m0-5-7 7"/><path d="M14 12v4H4V6h4"/>',
  // GitHub block: a branch merging back (pull request), an open ring with a dot (issue), and a run of
  // linked steps (workflow). Original outlines, not the GitHub mark.
  pullRequest: '<circle cx="5.5" cy="4.5" r="1.8"/><circle cx="5.5" cy="15.5" r="1.8"/><circle cx="14.5" cy="15.5" r="1.8"/><path d="M5.5 6.3v7.4M14.5 13.7V8.5a2.5 2.5 0 0 0-2.5-2.5H9m1.8-2L9 6l1.8 2"/>',
  issue: '<circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="1.2"/>',
  ticket: '<path d="M2.5 5.5h15v3a1.5 1.5 0 0 0 0 3v3h-15v-3a1.5 1.5 0 0 0 0-3Z"/><path d="M12.5 6.5v1.3M12.5 9.35v1.3M12.5 12.2v1.3"/>',
  workflow: '<rect x="2.5" y="3" width="5" height="4.5" rx="1"/><rect x="12.5" y="7.75" width="5" height="4.5" rx="1"/><rect x="2.5" y="12.5" width="5" height="4.5" rx="1"/><path d="M7.5 5.25h2.5a1.5 1.5 0 0 1 1.5 1.5V10h1M7.5 14.75h2.5a1.5 1.5 0 0 0 1.5-1.5V10"/>',
  check: '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
  bell: '<path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 2h-13l1.5-2Z"/><path d="M8.3 17.5a1.9 1.9 0 0 0 3.4 0"/>',
  cross: '<path d="m5.5 5.5 9 9m0-9-9 9"/>',
  // Jira work types, priorities and the block's own symbols.
  workBug: '<rect x="5.5" y="6" width="9" height="11" rx="4.5"/><path d="M10 9v8M5.5 11.5H3m14 0h-2.5M6 8 4 6m10 2 2-2M6 15l-2 2m10-2 2 2M8 6.3a2 2 0 0 1 4 0"/>',
  workStory: '<path d="M6 3h8v14l-4-3.2L6 17V3Z"/>',
  workEpic: '<path d="M11.2 2.5 5 11h4.2l-1.4 6.5L15 9h-4.3l.5-6.5Z"/>',
  workTask: '<rect x="3.5" y="3.5" width="13" height="13" rx="3"/><path d="m7 10.2 2.1 2.1L13.2 8"/>',
  workSubtask: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="9" y="9" width="8" height="8" rx="2"/>',
  priority1: '<path d="m5 9.5 5-4 5 4M5 14l5-4 5 4"/>',
  priority2: '<path d="m5 12.5 5-4.5 5 4.5"/>',
  priority3: '<path d="M5 8h10M5 12h10"/>',
  priority4: '<path d="m5 7.5 5 4.5 5-4.5"/>',
  priority5: '<path d="m5 6 5 4 5-4M5 10.5l5 4 5-4"/>',
  paperclip: '<path d="m15.6 9.6-5.9 5.9a3.6 3.6 0 0 1-5.1-5.1l6.3-6.3a2.4 2.4 0 0 1 3.4 3.4l-6.2 6.2a1.2 1.2 0 0 1-1.7-1.7l5.6-5.6"/>',
  board: '<rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M7.5 3.5v13m5-13v13M4.6 6.6h1.1m3.9 0h1.1m3.9 0h1.1M4.6 9h1.1m3.9 0h1.1"/>',
  sprint: '<path d="M16.2 10a6.2 6.2 0 1 1-1.9-4.5"/><path d="M16.3 3.8v3.5h-3.5M10 6.8V10l2.2 1.6"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.6"/><path d="M13 4.6V4.4A1.4 1.4 0 0 0 11.6 3H4.4A1.4 1.4 0 0 0 3 4.4v7.2A1.4 1.4 0 0 0 4.4 13h.2"/>',
  quickOpen: '<path d="M9 17H5V3h7l3 3v2.5M12 3v4h3"/><circle cx="12.5" cy="12.8" r="2.8"/><path d="m14.6 14.9 2.4 2.4"/>',
  select: '<path d="M4 5h12M4 10h12M4 15h7"/><path d="M2 3v14" stroke-dasharray="2 2"/>',
  link: '<path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.7-2.7a3 3 0 0 0-4.2-4.2l-1 1m-.9 3.1a3 3 0 0 0-4.2 0l-2.7 2.7a3 3 0 0 0 4.2 4.2l1-1"/>',
  person: '<circle cx="10" cy="7" r="3.2"/><path d="M3.8 17a6.2 6.2 0 0 1 12.4 0"/>',
  comment: '<path d="M3.5 4.5h13v9H9l-4 3v-3H3.5z"/>',
  move: '<path d="M3 10h13m-4-4 4 4-4 4"/>',
  broadcast: '<circle cx="10" cy="10" r="1.6"/><path d="M7 7a4.2 4.2 0 0 0 0 6m6-6a4.2 4.2 0 0 1 0 6M4.5 4.5a7.8 7.8 0 0 0 0 11m11-11a7.8 7.8 0 0 1 0 11"/>',
};
// Platform conventions. macOS uses Cmd for app shortcuts and POSIX shells and paths; Windows uses Ctrl,
// its own shells and drive paths. Linux follows the POSIX shells and paths with Ctrl shortcuts.
const platform = window.jov?.platform || 'win32';
const mac = platform === 'darwin';
// The same ids and labels as src/main/shells.js, so saved profiles validate before the main process answers.
const profileCatalogs = {
  win32: { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' },
  posix: { shell: 'Login Shell', zsh: 'zsh', bash: 'bash', fish: 'fish', nu: 'Nushell', pwsh: 'PowerShell' },
};
const profileNames = { ...(platform === 'win32' ? profileCatalogs.win32 : profileCatalogs.posix) };
const defaultShellProfile = platform === 'win32' ? 'powershell' : 'shell';
// The system file manager, for "Show in …" actions.
const fileManagerName = platform === 'win32' ? 'File Explorer' : mac ? 'Finder' : 'File Manager';
// The title bar and fonts follow the platform (see style.css).
document.documentElement.dataset.platform = platform;
// Profiles whose shell is installed. All of them until the main process reports what it found.
const installedProfiles = new Set(Object.keys(profileNames));
function shownProfiles() {
  return Object.entries(profileNames).filter(([profile]) => installedProfiles.has(profile));
}
function loadShellProfiles() {
  return window.jov.shellProfiles().then(result => {
    if (!Array.isArray(result?.profiles)) return;
    installedProfiles.clear();
    for (const { id, label } of result.profiles) {
      if (!Object.hasOwn(profileNames, id)) continue;
      installedProfiles.add(id);
      if (typeof label === 'string' && label) profileNames[id] = label.slice(0, 60);
    }
    for (const select of [$('profile'), $('saved-command-profile')]) fillProfileSelect(select);
  }).catch(report);
}
// Keeps the current value selectable even when its shell is missing, so a saved choice is never rewritten.
function fillProfileSelect(select) {
  if (!select) return;
  const value = select.value;
  select.replaceChildren(...shownProfiles().map(([profile, name]) => new Option(name, profile)));
  if (value && Object.hasOwn(profileNames, value)) {
    if (!installedProfiles.has(value)) select.add(new Option(profileNames[value] + ' (not installed)', value));
    select.value = value;
  }
}
// The modifier for app shortcuts and for "open" or "run" clicks: Cmd on macOS, Ctrl elsewhere.
function primaryKey(event) {
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
// Shortcut text is written with Ctrl; macOS shows the Cmd symbols. Ctrl+Tab stays Ctrl on every platform.
function shortcutLabel(text) {
  if (!mac || typeof text !== 'string') return text;
  return text.replace(/Ctrl\+Shift\+Tab/g, '⌃⇧Tab').replace(/Ctrl\+Tab/g, '⌃Tab')
    .replace(/Ctrl\+Shift\+Alt\+/g, '⌥⇧⌘').replace(/Ctrl\+Alt\+/g, '⌥⌘').replace(/Ctrl\+Shift\+/g, '⇧⌘')
    .replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧');
}
// Paths join with the platform separator and compare case-insensitively on Windows only.
const pathSeparator = platform === 'win32' ? '\\' : '/';
function pathKeyText(value) {
  return platform === 'win32' ? value?.toLowerCase() : value;
}
// Characters a file or folder name cannot hold, and the message that lists them.
const invalidNameText = platform === 'win32'
  ? [/[<>:"/\\|?*\x00-\x1f]/, 'Names cannot contain < > : " / \\ | ? * or be . or ..']
  : [/[/\x00-\x1f\x7f]/, 'Names cannot contain / or be . or ..'];
// Dragging a file copies it with Option held on macOS and Ctrl elsewhere, as each file manager does.
function copyModifier(event) {
  return mac ? event.altKey : event.ctrlKey;
}
// A local absolute path for this platform, as text: a drive or network path on Windows, a rooted path elsewhere.
function isLocalPathText(value) {
  if (typeof value !== 'string' || value.length > 4096) return false;
  return platform === 'win32' ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)[^\x00-\x1f]*$/i.test(value) : /^\/[^\x00-\x1f\x7f]*$/.test(value);
}
// Shells a container terminal may start; src/main/terminal.js accepts the same list.
const containerShells = ['sh', 'bash', 'ash', 'zsh'];
// The name of a Docker context as the CLI allows it; src/main/terminal.js and docker.js check it again.
const dockerContextName = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,127}$/.test(value);
const tabBackgrounds = { '': 'None', slate: 'Slate', tide: 'Tide', moss: 'Moss', ember: 'Ember', plum: 'Plum' };
// Terminal color schemes chosen apart from the app theme, from their published palettes. `ansi` lists black,
// red, green, yellow, blue, magenta, cyan and white, then their bright forms.
const terminalSchemes = {
  campbell: { name: 'Campbell', background: '#0c0c0c', foreground: '#cccccc', cursor: '#ffffff', selection: '#3a3d41',
    ansi: ['#0c0c0c', '#c50f1f', '#13a10e', '#c19c00', '#0037da', '#881798', '#3a96dd', '#cccccc', '#767676', '#e74856', '#16c60c', '#f9f1a5', '#3b78ff', '#b4009e', '#61d6d6', '#f2f2f2'] },
  'one-half-dark': { name: 'One Half Dark', background: '#282c34', foreground: '#dcdfe4', cursor: '#a3b3cc', selection: '#474e5d',
    ansi: ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4', '#5a6374', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4'] },
  'one-half-light': { name: 'One Half Light', background: '#fafafa', foreground: '#383a42', cursor: '#4f525e', selection: '#bfceff',
    ansi: ['#383a42', '#e45649', '#50a14f', '#c18401', '#0184bc', '#a626a4', '#0997b3', '#fafafa', '#4f525e', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'] },
  'solarized-dark': { name: 'Solarized Dark', background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selection: '#073642',
    ansi: ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'] },
  'solarized-light': { name: 'Solarized Light', background: '#fdf6e3', foreground: '#657b83', cursor: '#586e75', selection: '#eee8d5',
    ansi: ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'] },
  nord: { name: 'Nord', background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selection: '#434c5e',
    ansi: ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'] },
  'gruvbox-dark': { name: 'Gruvbox Dark', background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selection: '#504945',
    ansi: ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984', '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'] },
  dracula: { name: 'Dracula', background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selection: '#44475a',
    ansi: ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2', '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'] },
  'tokyo-night': { name: 'Tokyo Night', background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', selection: '#33467c',
    ansi: ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'] },
  'catppuccin-mocha': { name: 'Catppuccin Mocha', background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#585b70',
    ansi: ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de', '#585b70', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8'] },
};
const ansiNames = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
// A few lines in the chosen colors, drawn while Settings is open.
function renderTerminalColorsPreview() {
  const box = $('terminal-colors-preview');
  if (!box || !$('preferences').open || !terminalTheme) return;
  const theme = terminalTheme;
  const background = theme.background.slice(0, 7);
  const span = (text, color) => {
    const node = document.createElement('span');
    node.textContent = text;
    if (color) node.style.color = color;
    return node;
  };
  const line = (...parts) => {
    const node = document.createElement('div');
    node.append(...parts);
    return node;
  };
  const cursor = span(' ');
  cursor.className = 'terminal-colors-cursor';
  cursor.style.background = theme.cursor;
  const swatches = document.createElement('div');
  swatches.className = 'terminal-colors-swatches';
  for (const prefix of ['', 'bright']) {
    for (const name of ansiNames) {
      const swatch = document.createElement('span');
      swatch.style.background = theme[prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name];
      swatches.append(swatch);
    }
  }
  box.style.background = background;
  box.style.color = theme.foreground;
  box.replaceChildren(
    line(span('~/jovterm ', theme.blue), span('main ', theme.magenta), span('$ git status')),
    line(span('modified:   ', theme.red), span('src/app.js')),
    line(span('passed ', theme.green), span('312  '), span('skipped ', theme.yellow), span('5  '), span('docs ', theme.cyan), span('ok')),
    line(span('~/jovterm ', theme.blue), span('$ '), cursor),
    swatches,
  );
}

// The title bar and Settings show the icon the taskbar or Dock shows now. The pictures come from main once.
let appIconPreviews;
let appIconShown = ['dark', ''];
function renderAppIconPreview(theme, accent) {
  appIconShown = [theme, accent];
  if (!appIconPreviews) {
    appIconPreviews = window.jov.appIconPreviews().then(previews => {
      appIconPreviews = previews || {};
      renderAppIconPreview(...appIconShown);
    }, () => { appIconPreviews = {}; });
    return;
  }
  if (appIconPreviews instanceof Promise) return;
  const source = appIconPreviews[`${theme}-${accent || 'default'}`];
  for (const image of [$('brand-icon'), $('app-icon-preview')]) {
    if (source && image.getAttribute('src') !== source) image.src = source;
    image.hidden = !source;
  }
}
let commandIndex = 0;
let paletteMode = 'all';
let draggingTab;

function enableTooltip(button) {
  if (!button.title) return;
  button.dataset.tooltip = button.title;
  button.removeAttribute('title');
}

// `view` is the window whose buttons get tooltips: the main one, or a tab's own.
function bindTooltips(view = window) {
  const { document } = view;
  const tip = $('chrome-tooltip');
  let anchor;
  let timer;
  function hide() {
    clearTimeout(timer);
    if (tip.matches(':popover-open')) tip.hidePopover();
    anchor = null;
  }
  function queue(button, delay) {
    if (!button || button.disabled || button === anchor) return;
    hide();
    anchor = button;
    timer = setTimeout(() => {
      if (!button.isConnected || !button.getClientRects().length) return hide();
      tip.textContent = withShortcut(shortcutLabel(button.dataset.tooltip), button.dataset.shortcut);
      if (tip.matches(':popover-open')) tip.hidePopover();
      borrow(tip, view);
      tip.togglePopover(true);
      const bounds = button.getBoundingClientRect();
      const side = button.closest('.widget-bar') ? bounds.left - tip.offsetWidth - 8 : bounds.left + (bounds.width - tip.offsetWidth) / 2;
      const below = button.closest('.widget-bar') ? bounds.top + (bounds.height - tip.offsetHeight) / 2 : bounds.bottom + 6;
      tip.style.left = Math.max(6, Math.min(side, view.innerWidth - tip.offsetWidth - 6)) + 'px';
      tip.style.top = (below + tip.offsetHeight > view.innerHeight - 6 ? bounds.top - tip.offsetHeight - 6 : Math.max(6, below)) + 'px';
    }, delay);
  }
  // The light under a key starts where the pointer came in or pressed; it does not follow every move.
  const light = event => {
    const key = event.target.closest?.('button:not([data-icon], :disabled)');
    if (key && !key.contains(event.type === 'pointerover' ? event.relatedTarget : null)) key.style.setProperty('--px', Math.round(event.clientX - key.getBoundingClientRect().left) + 'px');
  };
  document.addEventListener('pointerover', light, { passive: true });
  document.addEventListener('pointerdown', light, { passive: true });
  document.addEventListener('pointerover', event => queue(event.target.closest('button[data-tooltip]'), 450));
  document.addEventListener('pointerout', event => { if (anchor?.contains(event.target) && !anchor.contains(event.relatedTarget)) hide(); });
  document.addEventListener('focusin', event => { if (event.target.matches('button[data-tooltip]:focus-visible')) queue(event.target, 350); });
  document.addEventListener('focusout', event => { if (event.target === anchor) hide(); });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  view.addEventListener('resize', hide);
  view.addEventListener('blur', hide);
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.45');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  svg.innerHTML = glyphs[name] || glyphs.terminal;
  return svg;
}

function iconButton(name, label, action) {
  const node = button('', action, label);
  node.dataset.icon = name;
  enableTooltip(node);
  node.append(icon(name));
  return node;
}

function actionRow(name, label, action, detail) {
  const node = button('', action, label);
  node.className = 'sidebar-row';
  const text = document.createElement('span');
  text.textContent = label;
  node.append(icon(name), text);
  if (detail) {
    const meta = document.createElement('small');
    meta.textContent = detail;
    node.append(meta);
  }
  return node;
}

// This PC and the SSH profiles, shared by every block that can switch connection (Explorer, Git,
// Terminal). `remote` is the block's current profile copy; `choose` gets a validated copy or undefined.
// `options.extra` adds rows after the SSH profiles (the Docker block's contexts); `options.away` says the block
// is on none of the listed choices, so This PC is not marked and choosing it switches.
function showConnectionMenu(anchor, remote, choose, options = {}) {
  const current = options.away ? null : remote ? sshFileKey(remote) : '';
  const rows = [];
  const add = (symbol, label, key, action, detail) => {
    const row = actionRow(symbol, label, action, detail);
    if (key === current) row.setAttribute('aria-current', 'true');
    rows.push(row);
  };
  add('laptop', 'This PC', '', () => { if (current !== '') choose(undefined); });
  for (const profile of sshProfiles) {
    const choice = sshRemote(profile);
    if (choice) add('remote', choice.name, sshFileKey(choice), () => { if (sshFileKey(choice) !== current) choose(choice); }, (choice.user ? choice.user + '@' : '') + choice.host);
  }
  if (options.extra?.length) rows.push(...options.extra);
  rows.push(actionRow('settings', 'Manage SSH Profiles…', () => openSsh()));
  const box = anchor.getBoundingClientRect();
  showMenu($('widget-menu'), rows, box.left, box.bottom + 2);
}

// The header chip naming where a block runs. Without a remote it shows only the This PC icon.
function connectionChip(remote, action) {
  const chip = uiElement('button', 'connection-chip');
  chip.type = 'button';
  chip.title = (remote ? 'On ' + (remote.user ? remote.user + '@' : '') + remote.host + (remote.port ? ':' + remote.port : '') : 'On This PC') + '. Choose another connection.';
  chip.setAttribute('aria-label', 'Connection: ' + (remote ? remote.name : 'This PC'));
  chip.append(icon(remote ? 'remote' : 'laptop'));
  if (remote) chip.append(uiElement('span', '', remote.name));
  chip.onclick = () => action(chip);
  return chip;
}

// Widget kit. Every widget builds its header tools, settings panel, empty/loading/error state and status
// line from these, so widgets look and behave alike. See docs/DESIGN.md, Workspace widgets.
function uiElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function uiSelect(label, options, selected, onChange) {
  const select = uiElement('select');
  select.name = label.toLowerCase().replace(/\W+/g, '-');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) select.add(new Option(text, value));
  if (selected !== undefined) select.value = selected;
  if (onChange) select.addEventListener('change', () => onChange(select.value));
  return select;
}

// A block's search field for its header, with the block's filter in the same field when it has one. Returns the
// element; `element.input` is the search box. Clearing it fires `input`, like typing does.
function uiSearch({ name, label, placeholder, filter }) {
  const element = uiElement('div', 'pane-search');
  const input = uiElement('input');
  Object.assign(input, { type: 'search', name, autocomplete: 'off', spellcheck: false, placeholder: placeholder || label || 'Search' });
  if (label) input.setAttribute('aria-label', label);
  const field = uiElement('label');
  field.append(icon('search'), input);
  const clear = iconButton('close', 'Clear Search', () => {
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  if (filter) element.append(filter);
  element.append(field, clear);
  element.input = input;
  return element;
}

// One labeled row of a widget settings panel: text on the left, the control on the right.
function uiSetting(label, control, hint) {
  const row = uiElement(control.matches('input, select') ? 'label' : 'div', 'widget-setting');
  const text = uiElement('span', '', label);
  if (hint) text.append(uiElement('small', '', hint));
  row.append(text, control);
  return row;
}

function uiSwitch(label, checked, onChange, hint) {
  const input = uiElement('input');
  input.type = 'checkbox';
  input.name = label.toLowerCase().replace(/\W+/g, '-');
  input.setAttribute('role', 'switch');
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const row = uiSetting(label, input, hint);
  row.input = input;
  return row;
}

// A segmented control: one pressed button per choice. Arrow keys move between choices, Home and End
// jump; choosing calls onChange with the value. `set(value)` changes it without calling onChange.
// A narrow header shows only a switcher's chosen view; choosing it lists the others.
function showSegmentedMenu(element, anchor) {
  const rows = [...element.children].map(node => {
    const on = node.getAttribute('aria-pressed') === 'true';
    const row = actionRow('check', node.textContent.trim() || node.getAttribute('aria-label') || node.dataset.tooltip || '', () => node.click());
    row.querySelector('.icon').remove();
    if (on) row.setAttribute('aria-current', 'true');
    return row;
  });
  const bounds = anchor.getBoundingClientRect();
  showMenu($('header-menu'), rows, bounds.left, bounds.bottom + 4);
}

function uiSegmented(label, options, selected, onChange) {
  const element = uiElement('div', 'ui-segmented');
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', label);
  // An option is [value, text, title, shortcut id]; the last two are optional.
  const buttons = options.map(([value, text, title, shortcut]) => {
    const node = button(text, () => {
      if (element.value !== value) { set(value); onChange(value); }
      else if (element.hasAttribute('data-compact')) showSegmentedMenu(element, node);
    }, title || text);
    if (shortcut) keyed(node, shortcut).dataset.tooltip = title || text;
    node.dataset.value = value;
    node.append(icon('down'));
    return node;
  });
  function set(value) {
    element.value = value;
    for (const node of buttons) {
      const on = node.dataset.value === value;
      node.setAttribute('aria-pressed', String(on));
      node.tabIndex = on ? 0 : -1;
    }
  }
  element.addEventListener('keydown', event => {
    const index = buttons.indexOf(focusedElement());
    if (index < 0 || event.ctrlKey || event.altKey || event.metaKey) return;
    const keys = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 };
    if (!(event.key in keys)) return;
    event.preventDefault();
    const target = buttons[(keys[event.key] + buttons.length) % buttons.length];
    target.focus();
    target.click();
  });
  element.append(...buttons);
  element.set = set;
  set(selected);
  return element;
}

function uiActions(...buttons) {
  const row = uiElement('div', 'widget-setting-actions');
  row.append(...buttons);
  return row;
}

function errorText(error) {
  return error?.message?.replace(/^Error invoking remote method '[^']+': Error: /, '') || String(error);
}

// Widget controls sit in the block header, before split, magnify and close.
function paneTools(pane) {
  let tools = pane.querySelector('.pane-tools');
  if (!tools) {
    tools = uiElement('div', 'pane-tools');
    pane.querySelector('.pane-actions').prepend(tools);
  }
  return tools;
}

// A header that runs out of room moves buttons into a More menu: split right and below first, then the
// block's tools from the left. A tool can ask to go sooner or later with data-overflow-order (default 5;
// splits are 1). When that is not enough, the view switcher shows only the chosen view, with the others
// in a dropdown. Magnify and close always stay. One resize observer serves every header; a mutation
// observer per header refits when a button is shown or hidden. Widths are read once per fit, so dragging a
// divider does not lay the header out repeatedly.
const headerWatchers = new Map();
const headerSizes = new ResizeObserver(entries => {
  for (const entry of entries) layoutHeader(entry.target);
});

function fitHeader(pane) {
  const bar = pane.querySelector('.pane-bar');
  const magnify = bar?.querySelector('.pane-magnify');
  if (!magnify || headerWatchers.has(bar)) return;
  const more = toolButton('options', 'More actions', () => showHeaderMenu(bar, more));
  more.classList.add('pane-more');
  more.setAttribute('aria-haspopup', 'menu');
  magnify.before(more);
  const watcher = new MutationObserver(() => layoutHeader(bar));
  watcher.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  headerWatchers.set(bar, watcher);
  headerSizes.observe(bar);
}

function releaseHeader(pane) {
  const bar = pane.querySelector('.pane-bar');
  headerWatchers.get(bar)?.disconnect();
  headerWatchers.delete(bar);
  if (bar) headerSizes.unobserve(bar);
}

function headerButtons(bar) {
  const tools = bar.querySelector('.pane-tools');
  const splits = [...bar.querySelectorAll('.pane-actions > :is([data-icon="split"], [data-icon="below"])')];
  const own = tools ? [...tools.children].filter(node => node.matches('button')) : [];
  return [...splits, ...own];
}

function layoutHeader(bar) {
  const more = bar.querySelector('.pane-more');
  if (!more) return;
  const tools = bar.querySelector('.pane-tools');
  const buttons = headerButtons(bar);
  const switcher = bar.querySelector(':scope > .ui-segmented');
  for (const node of buttons) node.removeAttribute('data-overflow');
  tools?.removeAttribute('data-collapsed');
  switcher?.removeAttribute('data-compact');
  // Measured once with the More button showing. Only data attributes change here; the watcher looks at
  // `hidden`, so a fit never triggers another.
  more.setAttribute('data-needed', '');
  const moreWidth = more.offsetWidth + 1;
  let excess = bar.scrollWidth - bar.clientWidth;
  // Run, Restart or Connect needs room too. The title gives way without the bar overflowing, so its name and
  // state would end up under the buttons.
  const title = bar.querySelector('.pane-restart:not([hidden])') && bar.querySelector('.pane-title');
  if (title) excess = Math.max(excess, 0) + Math.max(0, title.scrollWidth - title.clientWidth);
  if (!bar.clientWidth || excess - moreWidth <= 0) {
    more.removeAttribute('data-needed');
    return;
  }
  const order = node => Number(node.dataset.overflowOrder) || 5;
  const shown = buttons.filter(node => !node.hidden && node.offsetWidth)
    .map((node, index) => ({ node, index, width: node.offsetWidth + 1 }))
    .sort((a, b) => order(a.node) - order(b.node) || a.index - b.index);
  const others = switcher ? [...switcher.children].filter(node => node.getAttribute('aria-pressed') !== 'true') : [];
  const spare = others.reduce((sum, node) => sum + node.offsetWidth, 0) - 16;
  // When moving every button would not be enough, the switcher folds first, so the buttons that still fit stay.
  if (switcher && spare > 0 && excess > shown.reduce((sum, item) => sum + item.width, 0)) {
    switcher.setAttribute('data-compact', '');
    excess -= spare;
    if (excess - moreWidth <= 0) {
      more.removeAttribute('data-needed');
      return;
    }
  }
  for (const { node, width } of shown) {
    if (excess <= 0) break;
    if (node.contains(focusedElement())) more.focus({ preventScroll: true });
    node.setAttribute('data-overflow', '');
    excess -= width;
  }
  if (tools && ![...tools.children].some(node => !node.hidden && !node.hasAttribute('data-overflow') && node.offsetWidth)) tools.setAttribute('data-collapsed', '');
}

function showHeaderMenu(bar, more) {
  const rows = headerButtons(bar).filter(node => node.hasAttribute('data-overflow') && !node.hidden).map(node => {
    const label = node.getAttribute('aria-label') || node.dataset.tooltip || node.textContent.trim();
    const pressed = node.getAttribute('aria-pressed') === 'true' || node.getAttribute('aria-expanded') === 'true';
    const row = actionRow(node.dataset.icon || 'options', label, () => node.click(), pressed ? 'On' : undefined);
    row.disabled = node.disabled;
    return row;
  });
  if (!rows.length) return;
  const bounds = more.getBoundingClientRect();
  showMenu($('header-menu'), rows, bounds.left, bounds.bottom + 4);
}

// Shows an action's current keys in a control's tooltip.
function keyed(node, id) {
  node.dataset.shortcut = id;
  return node;
}

function toolButton(name, label, action, pressed) {
  const node = iconButton(name, label, action);
  if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed));
  return node;
}

// The settings panel opens under the header from the gear button. Escape and a click outside close it.
function widgetPanel(pane, label) {
  const element = uiElement('div', 'widget-panel');
  element.id = pane.dataset.id + '-settings';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', label);
  element.hidden = true;
  const toggle = toolButton('settings', label, () => panel.toggle(true));
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', element.id);
  const outside = event => {
    if (!element.contains(event.target) && !toggle.contains(event.target)) panel.close(false);
  };
  element.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    panel.close(true);
  });
  const panel = {
    element, button: toggle,
    get open() { return !element.hidden; },
    show(focus = true) {
      if (element.hidden) {
        element.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        document.addEventListener('pointerdown', outside, true);
      }
      if (focus) element.querySelector('select, input, button:not(:disabled)')?.focus();
    },
    close(focus = false) {
      if (element.hidden) return;
      element.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      if (focus) toggle.focus();
    },
    toggle(focus) { if (element.hidden) panel.show(focus); else panel.close(focus); },
  };
  return panel;
}

// Empty, loading and error states share one centered layout with an icon, a title, a line and actions.
function widgetState() {
  const element = uiElement('div', 'widget-state');
  element.setAttribute('role', 'status');
  element.tabIndex = -1;
  element.hidden = true;
  return {
    element,
    show({ symbol = 'stack', tone = 'empty', title, detail = '', actions = [] }) {
      const heading = uiElement('strong', '', title);
      const text = uiElement('p', '', detail);
      text.hidden = !detail;
      const row = uiElement('div', 'widget-state-actions');
      row.append(...actions);
      row.hidden = !actions.length;
      element.dataset.tone = tone;
      element.replaceChildren(icon(symbol), heading, text, row);
      element.hidden = false;
    },
    hide() { element.hidden = true; },
    focus() { (element.querySelector('button') || element).focus(); },
  };
}

// One line at the bottom of a widget. Info stays visible, notices and errors stand out, and quiet text
// is kept only for assistive technology.
function widgetStatus() {
  const element = uiElement('div', 'widget-status');
  element.setAttribute('role', 'status');
  element.hidden = true;
  return {
    element,
    // `action` is an optional [label, handler] button after the text, such as Cancel for a running copy.
    // Progress updates that keep the same action change the text in place, so the button stays under the pointer.
    set(text, tone = 'notice', action) {
      element.hidden = !text;
      element.dataset.tone = tone;
      const [label, current] = element.children;
      if (action && element.childElementCount === 2 && current.classList.contains('widget-status-action') && current.textContent === action[0]) {
        label.textContent = text;
        current.onclick = action[1];
      } else if (action) {
        const control = button(action[0], action[1]);
        // A key like any other; Cancel is quiet.
        control.className = action[0] === 'Cancel' ? 'widget-status-action quiet' : 'widget-status-action';
        element.replaceChildren(uiElement('span', '', text), control);
      } else if (element.textContent !== text || element.childElementCount) element.textContent = text;
      element.title = text;
    },
  };
}

function empty(container, text) {
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = text;
  container.append(p);
}

function group(container, title, rows, fallback) {
  const heading = document.createElement('h2');
  heading.className = 'sidebar-section';
  heading.textContent = title;
  container.append(heading);
  if (!rows.length) return empty(container, fallback);
  const list = document.createElement('ul');
  list.className = 'sidebar-group';
  for (const row of rows) {
    const item = document.createElement('li');
    item.append(row);
    list.append(item);
  }
  container.append(list);
}

// The widget bar lists every registered widget, projects, and saved commands. Preferences store only its
// order and hidden entries, so widgets added in later versions appear without a migration.
function widgetBarItems() {
  const items = new Map([...widgetRegistry].filter(([, definition]) => definition.bar !== false && definition.available?.() !== false).map(([type, { label, short, icon: symbol }]) =>
    [type, { title: 'Open ' + label, label, short: short || label, symbol, launch: () => launchWidget(type) }]));
  items.set('projects', { title: 'Open Projects', label: 'Projects', short: 'projects', symbol: 'project', launch: openProjectMenu, menu: 'project-menu' });
  for (const entry of savedCommands) {
    items.set('command:' + entry.id, { title: 'Run ' + entry.name, label: entry.name, short: entry.name, symbol: entry.icon, launch: () => launchCommand(entry), entry });
  }
  return items;
}

function widgetBarTypes(includeHidden = false) {
  const items = widgetBarItems();
  const order = settings.widgetOrder.filter(type => items.has(type));
  const types = [...order, ...[...items.keys()].filter(type => !order.includes(type))];
  if (includeHidden) return types;
  const linked = linkedEntries(savedCommands);
  return types.filter(type => !settings.widgetHidden.includes(type) && (!items.get(type).entry || linked.includes(items.get(type).entry)));
}

function moveWidgetType(type, target) {
  const order = widgetBarTypes(true).filter(item => item !== type);
  order.splice(target === undefined ? order.length : order.indexOf(target), 0, type);
  settings.widgetOrder = order;
  saveSettings();
  renderWidgetBar();
}

function hideWidgetType(type, hidden) {
  settings.widgetHidden = settings.widgetHidden.filter(item => item !== type);
  if (hidden) settings.widgetHidden.push(type);
  saveSettings();
  renderWidgetBar();
}

let draggedWidgetType;
function renderWidgetBar() {
  const list = $('widget-items');
  const entry = (symbol, label, title, action) => {
    const item = document.createElement('li');
    const control = button('', action, title);
    const text = document.createElement('span');
    text.textContent = label;
    control.append(icon(symbol), text);
    enableTooltip(control);
    item.append(control);
    list.append(item);
    return control;
  };
  list.replaceChildren();
  const items = widgetBarItems();
  for (const type of widgetBarTypes()) {
    const item = items.get(type);
    const control = entry(item.symbol, item.short, item.title, item.menu ? null : item.launch);
    if (item.menu) control.popoverTargetElement = $(item.menu);
    control.dataset.widgetType = type;
    control.draggable = true;
    control.ondragstart = event => {
      draggedWidgetType = type;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-jovterm-widget-type', type);
    };
    control.ondragend = () => { draggedWidgetType = undefined; };
    control.ondragover = event => {
      if (!draggedWidgetType || draggedWidgetType === type) return;
      event.preventDefault();
      control.setAttribute('data-drag-over', '');
    };
    control.ondragleave = () => control.removeAttribute('data-drag-over');
    control.ondrop = event => {
      event.preventDefault();
      control.removeAttribute('data-drag-over');
      if (draggedWidgetType) moveWidgetType(draggedWidgetType, type);
    };
    control.oncontextmenu = event => { event.preventDefault(); widgetBarMenu(type, event.clientX, event.clientY); };
    control.onkeydown = event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const bounds = control.getBoundingClientRect();
      widgetBarMenu(type, bounds.left, bounds.bottom);
    };
  }
  // The block launcher stays last; an item dropped on it goes to the end of the bar, just before it.
  const launcher = entry('grid', 'more', 'Open block launcher', () => openPalette('blocks'));
  launcher.dataset.shortcut = 'block.launcher';
  launcher.ondragover = event => {
    if (!draggedWidgetType) return;
    event.preventDefault();
    launcher.setAttribute('data-drag-over', '');
  };
  launcher.ondragleave = () => launcher.removeAttribute('data-drag-over');
  launcher.ondrop = event => {
    event.preventDefault();
    launcher.removeAttribute('data-drag-over');
    if (draggedWidgetType) moveWidgetType(draggedWidgetType);
  };
  markDockOpen();
  if ($('preferences').open) renderWidgetBarSettings();
}

function widgetBarMenu(type, x, y) {
  const types = widgetBarTypes();
  const index = types.indexOf(type);
  const item = widgetBarItems().get(type);
  const rows = [
    actionRow(item.entry ? 'run' : 'plus', item.title, item.launch),
    actionRow('up', 'Move Up', () => moveWidgetType(type, types[index - 1])),
    actionRow('down', 'Move Down', () => moveWidgetType(type, types[index + 2])),
    actionRow('close', 'Remove from Bar', () => hideWidgetType(type, true)),
  ];
  rows[1].disabled = index === 0;
  rows[2].disabled = index === types.length - 1;
  if (item.entry) rows.push(actionRow('edit', 'Edit Command…', () => openCommands(item.entry)));
  rows.push(actionRow('settings', 'Customize Widget Bar…', () => openSettings('widgetbar')));
  showMenu($('widget-bar-menu'), rows, x, y);
}

function openSettings(page) {
  if (!$('preferences').open) $('preferences').showModal();
  if (page) document.querySelector('[data-settings="' + page + '"]')?.click();
}

// Settings → Widget bar lists every item: the ones in the bar in their order, and the removed ones to add
// back. It changes the same order and hidden lists as dragging and the item menu, so both stay in step.
function renderWidgetBarSettings() {
  const shownList = $('widget-bar-shown');
  const hiddenList = $('widget-bar-hidden');
  const focus = focusedElement();
  const focusRow = shownList.contains(focus) || hiddenList.contains(focus) ? focus.closest('[data-widget-row]') : null;
  const focusType = focusRow?.dataset.widgetRow;
  const focusAction = focus?.dataset?.rowAction;
  const items = widgetBarItems();
  const types = widgetBarTypes(true);
  const shown = types.filter(type => !settings.widgetHidden.includes(type));
  const hidden = types.filter(type => settings.widgetHidden.includes(type));
  const detail = item => {
    if (!item.entry) return item.menu ? 'Menu' : 'Block';
    const project = item.entry.project && projects.find(entry => entry.id === item.entry.project);
    return 'Saved command' + (project ? ' · only in ' + project.name : '');
  };
  const row = (type, controls) => {
    const item = items.get(type);
    const node = document.createElement('li');
    node.className = 'setting-row';
    node.dataset.widgetRow = type;
    const text = document.createElement('span');
    const name = document.createElement('span');
    const small = document.createElement('small');
    name.textContent = item.label;
    small.textContent = detail(item);
    text.append(name, small);
    const tools = document.createElement('span');
    tools.className = 'setting-controls';
    for (const [action, control] of controls) {
      control.dataset.rowAction = action;
      tools.append(control);
    }
    node.append(icon(item.symbol), text, tools);
    return node;
  };
  const labelled = (control, label) => { control.setAttribute('aria-label', label); return control; };
  const fill = (list, rows, message) => {
    if (!rows.length) {
      const note = document.createElement('p');
      note.className = 'library-empty';
      note.textContent = message;
      rows = [note];
    }
    list.replaceChildren(...rows);
  };
  fill(shownList, shown.map((type, index) => {
    const name = items.get(type).label;
    const up = toolButton('up', 'Move ' + name + ' up', () => moveWidgetType(type, shown[index - 1]));
    const down = toolButton('down', 'Move ' + name + ' down', () => moveWidgetType(type, shown[index + 2]));
    up.disabled = index === 0;
    down.disabled = index === shown.length - 1;
    const node = row(type, [['up', up], ['down', down], ['toggle', labelled(button('Remove', () => hideWidgetType(type, true)), 'Remove ' + name + ' from the bar')]]);
    node.draggable = true;
    node.ondragstart = event => {
      draggedWidgetType = type;
      node.setAttribute('data-dragging', '');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-jovterm-widget-type', type);
    };
    node.ondragend = () => { draggedWidgetType = undefined; node.removeAttribute('data-dragging'); };
    node.ondragover = event => {
      if (!draggedWidgetType || draggedWidgetType === type) return;
      event.preventDefault();
      node.setAttribute('data-drag-over', '');
    };
    node.ondragleave = () => node.removeAttribute('data-drag-over');
    node.ondrop = event => {
      event.preventDefault();
      node.removeAttribute('data-drag-over');
      if (draggedWidgetType) moveWidgetType(draggedWidgetType, type);
    };
    return node;
  }), 'Nothing is in the bar. Add items from the list below.');
  fill(hiddenList, hidden.map(type => {
    const name = items.get(type).label;
    return row(type, [['toggle', labelled(button('Add', () => {
      settings.widgetOrder = [...widgetBarTypes(true).filter(item => item !== type), type];
      hideWidgetType(type, false);
    }), 'Add ' + name + ' to the bar')]]);
  }), 'Everything is in the bar.');
  if (!focusType) return;
  const next = [...shownList.children, ...hiddenList.children].find(node => node.dataset.widgetRow === focusType);
  const target = next?.querySelector('[data-row-action="' + focusAction + '"]:not(:disabled)') || next?.querySelector('button:not(:disabled)');
  target?.focus();
}

function resetWidgetBar() {
  settings.widgetOrder = [...defaults.widgetOrder];
  settings.widgetHidden = [];
  saveSettings();
  renderWidgetBar();
}

// The Library page counts what each library dialog holds.
function renderLibrarySettings() {
  const counts = { projects, commands: savedCommands, snippets, bookmarks, workspaces, ssh: sshProfiles, backgrounds: backgroundLibrary };
  for (const [key, values] of Object.entries(counts)) $('library-count-' + key).textContent = values.length ? values.length + ' saved' : 'None yet';
}

// A menu opened from a row of another menu passes that row as its source, so the parent stays open
// until a choice is made. Choosing closes the whole chain.
function showMenu(menu, rows, x, y, source) {
  const root = source?.closest('.popup') || menu;
  for (const row of rows) {
    const run = row.onclick;
    row.setAttribute('role', 'menuitem');
    row.onclick = () => { root.hidePopover(); if (root !== menu && menu.matches(':popover-open')) menu.hidePopover(); run(); };
  }
  menu.replaceChildren(...rows);
  if (!menu.matches(':popover-open')) menu.showPopover(source ? { source } : undefined);
  positionPopup(menu, x, y);
  menu.querySelector('button:not(:disabled)')?.focus();
}

// Actions with a shortcut take their title and keys from the table in shortcuts.js; the sixth value is their id.
function command(id, symbol, run) {
  return [shortcutById.get(id).title, symbol, '', run, undefined, id];
}

const commands = [
  command('tab.new', 'plus', () => newTab()),
  command('tab.new-terminal', 'terminal', () => addTab()),
  command('tab.launchpad', 'plus', () => addTab({}, launchpadRecord())),
  command('tab.claude', 'claude', () => openClaudeDialog()),
  command('block.actions', 'stack', () => {
    const bounds = active.current.getBoundingClientRect();
    openWidgetMenu(active, active.current, bounds.left + 8, bounds.top + 8);
  }),
  command('block.magnify', 'magnify', () => setMaximized(active, active.maximized ? undefined : active.current)),
  command('block.split-right', 'split', () => splitActive('horizontal')),
  command('block.split-below', 'below', () => splitActive('vertical')),
  command('tab.window', 'detach', () => (active.window ? attachTab(active) : detachTab(active))),
  command('tab.rename', 'edit', () => renameTab()),
  command('block.close', 'close', () => closePane(active, active.current)),
  command('terminal.find', 'search', () => showFind()),
  command('terminal.previous-command', 'up', () => jumpCommand(-1)),
  command('terminal.next-command', 'down', () => jumpCommand(1)),
  command('terminal.clear', 'clear', () => clearTerminal()),
  command('terminal.copy-output', 'copy', () => copyLastOutput()),
  command('terminal.hints', 'tag', () => startHints((activeSession() || widgetTerminals.get(active.current?.dataset.id))?.term, activeSession())),
  command('terminal.zoom-in', 'zoom-in', () => zoomTerminal(active.current, 1)),
  command('terminal.zoom-out', 'zoom-out', () => zoomTerminal(active.current, -1)),
  command('terminal.zoom-reset', 'search', () => zoomTerminal(active.current, 0)),
  command('terminal.broadcast', 'broadcast', () => openBroadcastSheet()),
  ['Terminal: Stop Typing in Several Blocks', 'broadcast', '', () => stopBroadcast()],
  command('terminal.open-folder', 'folder', () => openFolder()),
  command('file.open', 'file', () => pickPreview()),
  ['Git: Commit…', 'branch', '', () => launchWidget('git')],
  command('git.log', 'branch', () => gitCommand('log')),
  ['Git: Branches…', 'branch', '', () => gitCommand('branches')],
  command('git.new-branch', 'plus', () => gitCommand('new-branch')),
  command('git.update', 'update', () => gitCommand('update')),
  command('git.push', 'push', () => gitCommand('push')),
  ['Git: Fetch', 'fetch', '', () => gitCommand('fetch')],
  ['Git: Show Console', 'console', '', () => gitCommand('console')],
  ['Git: Resolve Conflicts…', 'merge', '', () => gitCommand('resolve')],
  ['Git: Stash Changes…', 'stack', '', () => gitCommand('stash')],
  command('git.stashes', 'stack', () => gitCommand('stashes')),
  ['Git: New Changelist…', 'plus', '', () => gitCommand('new-changelist')],
  command('git.move-changelist', 'stack', () => gitCommand('move-changelist')),
  ['Git: Set Active Changelist…', 'stack', '', () => gitCommand('active-changelist')],
  ['Git: Choose Repository…', 'project', '', () => gitCommand('repositories')],
  ['Git: Interactive Rebase…', 'edit', '', () => gitCommand('rebase')],
  ['Git: Undo Last Commit', 'undo', '', () => gitCommand('undo-commit')],
  ['Git: Manage Remotes…', 'remote', '', () => gitCommand('remotes')],
  ['Git: Push All Tags', 'push', '', () => gitCommand('push-tags')],
  ['Git: Clone…', 'fetch', '', () => gitCommand('clone')],
  ['Git: Create Repository', 'plus', '', () => gitCommand('init')],
  command('docker.containers', 'docker', () => dockerCommand('containers')),
  command('docker.images', 'docker', () => dockerCommand('images')),
  command('docker.volumes', 'volume', () => dockerCommand('volumes')),
  command('docker.networks', 'network', () => dockerCommand('networks')),
  ['Docker: Pull Image', 'fetch', 'Docker', () => dockerCommand('pull')],
  ['Docker: Build Image', 'build', 'Docker', () => dockerCommand('build')],
  ['Docker: New Volume', 'volume', 'Docker', () => dockerCommand('new-volume')],
  ['Docker: New Network', 'network', 'Docker', () => dockerCommand('new-network')],
  command('github.pulls', 'pullRequest', () => githubCommand('pulls')),
  command('github.issues', 'issue', () => githubCommand('issues')),
  command('github.actions', 'workflow', () => githubCommand('actions')),
  command('github.inbox', 'bell', () => githubCommand('inbox')),
  command('github.new-pull', 'plus', () => githubCommand('new-pull')),
  command('github.files', 'compare', () => githubCommand('files')),
  ['GitHub: Open Repository in Browser', 'external', '', () => githubCommand('open-repository')],
  command('jira.board', 'board', () => jiraCommand('board')),
  command('jira.assigned', 'ticket', () => jiraCommand('assigned')),
  command('jira.reported', 'ticket', () => jiraCommand('reported')),
  command('jira.project', 'ticket', () => jiraCommand('project')),
  command('jira.jql', 'search', () => jiraCommand('jql')),
  command('jira.new', 'plus', () => jiraCommand('new')),
  ['Jira: Open Site in Browser', 'external', '', () => jiraCommand('open-site')],
  command('network.ports', 'network', () => networkCommand('ports')),
  command('network.connections', 'network', () => networkCommand('connections')),
  command('network.interfaces', 'network', () => networkCommand('interfaces')),
  ['Network: Test Reachability…', 'pulse', 'Ping a host or test a port', () => networkCommand('probe')],
  command('browser.address', 'globe', () => browserCommand('address')),
  command('browser.reload', 'refresh', () => browserCommand('reload')),
  command('browser.find', 'search', () => browserCommand('find')),
  command('browser.fullscreen', 'fullscreen', () => browserCommand('fullscreen')),
  command('block.launcher', 'grid', () => openPalette('blocks')),
  command('overview.open', 'overview', () => openOverview()),
  command('workspace.switch', 'stack', () => openSpaceMenu()),
  command('workspace.new', 'plus', () => newSpace()),
  command('workspace.close', 'close', () => closeSpace()),
  command('workspace.edit', 'stack', () => openWorkspaces()),
  command('ssh.manage', 'remote', () => openSsh()),
  ['SSH: Show Hosts', 'remote', '', () => sshHostsCommand()],
  ['SSH: Import Hosts from SSH Config…', 'remote', '', () => sshHostsCommand('import')],
  command('projects.open', 'project', () => openProjectMenu()),
  command('projects.manage', 'project', () => openProjects()),
  command('snippets.insert', 'snippet', () => openPalette('snippets')),
  command('snippets.manage', 'snippet', () => openSnippets()),
  command('bookmarks.manage', 'link', () => openBookmarks()),
  command('app.start', 'run', () => startCurrentApp()),
  command('block.run', 'run', () => runBlock()),
  command('terminal.connection', 'remote', () => changeTerminalConnection()),
  command('commands.manage', 'run', () => openCommands()),
  command('widget-bar.toggle', 'collapse', () => toggleWidgetBar()),
  ['Customize widget bar', 'grid', '', () => openSettings('widgetbar')],
  command('status-bar.toggle', 'collapse', () => updateChromeSetting('showStatus', !settings.showStatus)),
  command('zen.toggle', 'terminal', () => updateChromeSetting('zen', !settings.zen)),
  command('settings.open', 'settings', () => openSettings()),
  ['Saved backgrounds', 'image', '', () => openBackgroundLibrary()],
  ['Check for updates', 'refresh', '', () => window.jov.checkForUpdates().then(showUpdate).catch(report)],
];

// Rows are [title, icon, shortcut, action, detail, shortcut id]. The detail is searched too. An action
// receives true when Ctrl was held, which only snippets use.
function commandResults() {
  const words = $('command-query').value.toLowerCase().trim().split(/\s+/);
  const blocks = paletteMode === 'blocks';
  const matching = rows => rows.filter(([title, , , , detail = '']) => {
    const text = (title + ' ' + detail).toLowerCase();
    return words.every(word => text.includes(word));
  });
  if (paletteMode === 'snippets') {
    const rows = linkedEntries(snippets).map(entry => [entry.name, 'snippet', '', run => useSnippet(entry, run), entry.text]);
    return [...matching(rows), ['Manage Snippets…', 'edit', '', () => openSnippets()]];
  }
  if (paletteMode === 'tabs') return matching(openTabRows(''));
  const saved = linkedEntries(savedCommands).map(entry => [(blocks ? '' : 'Run: ') + entry.name, entry.icon, '', () => launchCommand(entry), entry.command]);
  const widgets = [...widgetRegistry].filter(([type, definition]) => (!blocks || type !== 'terminal') && definition.available?.() !== false).map(([type, definition]) =>
    [(blocks ? '' : 'Add Widget: ') + definition.label, definition.icon, '', () => launchWidget(type)]);
  const connections = sshProfiles.map(entry => {
    const options = { remote: entry, profile: defaultShellProfile };
    return ['Connect: ' + entry.name, 'remote', '', () => blocks ? addTerminal(active, undefined, options) : addTab(options)];
  });
  if (blocks) {
    const shells = shownProfiles().map(([profile, name]) =>
      [name, profile, '', () => addTerminal(active, undefined, { profile, directory: currentDirectory(active, profile) })]);
    return matching([...shells, ...widgets, ...saved, ...connections]);
  }
  const transfers = sshProfiles.map(entry => ['Transfer files: ' + entry.name, 'compare', '', () => openTransfer(entry)]);
  const folders = projects.map(entry => ['Open project: ' + entry.name, entry.icon, '', () => openProject(entry), entry.directory]);
  const apps = projects.map(entry => ['Start app: ' + entry.name, 'run', '', () => startCurrentApp(entry), entry.directory]);
  const loadouts = projects.map(entry => ['Loadout: ' + entry.name, 'loadout', '', () => openLoadout(entry), 'Java, Node, Maven, Gradle and variables']);
  const links = bookmarkRows(linkedEntries(bookmarks), 'Open bookmark: ');
  const layouts = workspaces.map(entry => ['Open workspace: ' + entry.name, 'stack', '', () => openSavedSpace(entry)]);
  // Quick Open and the Git actions for the file in the focused File Viewer.
  const viewer = workspaceWidgets.get(active.current)?.record;
  const quickOpen = viewer?.type === 'preview' && !viewer.config.remote && !viewer.config.container;
  const viewed = viewer?.type === 'preview' && viewer.config.path;
  const pane = active.current;
  const viewedRemote = viewer?.config.remote ? { remote: viewer.config.remote } : {};
  const fileRows = quickOpen ? [['File Viewer: Quick Open…', 'quickOpen', '', () => pane.dispatchEvent(new CustomEvent('file-quick-open')), undefined, 'viewer.quick-open']] : [];
  if (viewed) fileRows.push(['File Viewer: Close File', 'close', '', () => pane.dispatchEvent(new CustomEvent('file-close')), viewer.config.name, 'viewer.close-file']);
  if (viewed && viewer.config.files) fileRows.push(
    ['File Viewer: Next File', 'right', '', () => pane.dispatchEvent(new CustomEvent('file-step', { detail: 1 })), undefined, 'viewer.next-file'],
    ['File Viewer: Previous File', 'back', '', () => pane.dispatchEvent(new CustomEvent('file-step', { detail: -1 })), undefined, 'viewer.previous-file'],
  );
  if (viewed && !viewer.config.container) fileRows.push(
    ['Git: Show History for File', 'history', '', () => dispatchWidgetCommand('preview', active, 'git.file', { path: viewed, action: 'history', ...viewedRemote }), viewer.config.name],
    ...(viewer.config.remote ? [] : [['Git: Annotate', 'annotate', '', () => pane.dispatchEvent(new CustomEvent('file-annotate')), viewer.config.name]]),
    ['Git: Show Diff with Branch…', 'compare', '', () => dispatchWidgetCommand('preview', active, 'git.file', { path: viewed, action: 'choose-ref', ...viewedRemote }), viewer.config.name],
  );
  const available = commands.filter(([title]) => settings.browserBlock || !title.startsWith('Browser:'));
  const shells = shownProfiles().map(([profile, name]) => ['New ' + name, profile, '', () => addTab({ profile })]);
  return matching([available[0], ...shells, ...available.slice(1), ...fileRows, ...folders, ...apps, ...loadouts, ...links, ...saved, ...widgets, ...connections, ...transfers, ...layouts, ...openTabRows('Go to ')]);
}

// The open tabs of every live workspace, then the workspaces themselves, to jump to. A workspace that has
// not been entered since the session was restored has no tabs yet, so only its own row reaches it.
function openTabRows(prefix) {
  const rows = [];
  for (const item of spaces) {
    for (const tab of item === space ? tabs : item.tabs) {
      rows.push([(prefix ? prefix + 'Tab: ' : '') + tab.title, tab.symbol, '', () => {
        enterSpace(item, undefined, false);
        activate(tab);
      }, item.name]);
    }
  }
  for (const item of spaces) rows.push([prefix + 'Workspace: ' + item.name, item.icon, '', () => enterSpace(item)]);
  return rows;
}

function executeCommand(command, alternate = false) {
  if (!command) return;
  $('palette').close();
  command[3](alternate);
}

function highlightCommand() {
  const results = [...$('command-list').querySelectorAll('button')];
  results.forEach((item, index) => item.setAttribute('aria-selected', String(index === commandIndex)));
  const selected = results[commandIndex];
  if (selected) {
    $('command-query').setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  } else {
    $('command-query').removeAttribute('aria-activedescendant');
  }
  placePaletteGlide(selected);
}

function renderCommands() {
  const list = $('command-list');
  list.replaceChildren();
  commandIndex = 0;
  const words = $('command-query').value.toLowerCase().trim().split(/\s+/);
  for (const command of commandResults()) {
    const [title, symbol, shortcut, , detail, id] = command;
    const row = actionRow(symbol, title, event => executeCommand(command, primaryKey(event)), detail?.slice(0, 200).replaceAll('\n', ' ⏎ '));
    markMatches(row.querySelector('span'), title, words);
    row.className = 'command-row';
    row.id = 'command-' + list.childElementCount;
    row.setAttribute('role', 'option');
    row.tabIndex = -1;
    row.onmousedown = event => event.preventDefault();
    const keys = id ? paletteKeys(id) : shortcutLabel(shortcut);
    if (keys) row.append(uiElement('kbd', '', keys));
    list.append(row);
  }
  $('command-empty').hidden = Boolean(list.childElementCount);
  $('command-count').textContent = list.childElementCount === 1 ? '1 result' : list.childElementCount + ' results';
  highlightCommand();
}

// The scopes (palette.js) narrow one palette: everything, blocks to add, open tabs and workspaces, snippets.
function setPaletteScope(mode) {
  paletteMode = paletteScopes.some(([scope]) => scope === mode) ? mode : 'all';
  const label = { blocks: 'Add a block…', tabs: 'Go to a tab or workspace…', snippets: 'Search snippets…' }[paletteMode] || 'Search commands, blocks and tabs…';
  $('command-query').placeholder = label;
  $('command-query').setAttribute('aria-label', label.slice(0, -1));
  $('command-hint').hidden = paletteMode !== 'snippets';
  $('command-enter').textContent = { blocks: 'Add', tabs: 'Go', snippets: 'Insert' }[paletteMode] || 'Run';
  renderPaletteScopes(paletteMode, setPaletteScope);
  renderCommands();
}

function openPalette(mode = 'all') {
  $('command-query').value = '';
  $('command-list').removeAttribute('data-glide');
  $('palette').showModal();
  setPaletteScope(mode);
  $('command-query').focus();
}

function positionPopup(popup, left, top) {
  const { innerWidth, innerHeight } = windowOf(popup);
  popup.style.left = Math.max(4, Math.min(left, innerWidth - popup.offsetWidth - 4)) + 'px';
  popup.style.top = Math.max(4, Math.min(top, innerHeight - popup.offsetHeight - 4)) + 'px';
}

function moveTab(tab, index) {
  if (index < 0 || index >= tabs.length || tabs[index] === tab) return;
  const previous = tabs.indexOf(tab);
  const target = tabs[index].label.parentElement;
  if (previous < index) target.after(tab.label.parentElement);
  else target.before(tab.label.parentElement);
  tabs.splice(previous, 1);
  tabs.splice(index, 0, tab);
  layoutChanged();
  tab.label.focus();
}

function tabMenu(tab, x, y) {
  const actions = [
    actionRow('edit', 'Rename Tab', () => renameTab(tab)),
    actionRow('left', 'Move Tab Left', () => moveTab(tab, tabs.indexOf(tab) - 1)),
    actionRow('right', 'Move Tab Right', () => moveTab(tab, tabs.indexOf(tab) + 1)),
    actionRow('close', 'Close Tab', () => closeTab(tab)),
    tab.window ? actionRow('restore', 'Return to Main Window', () => attachTab(tab)) : actionRow('detach', 'Move to New Window', () => detachTab(tab)),
  ];
  actions[1].disabled = tabs[0] === tab;
  actions[2].disabled = tabs.at(-1) === tab;
  // Typing in several blocks works within this tab's terminals.
  if (broadcastGroup(tab)) actions.splice(3, 0, actionRow('broadcast', 'Stop Typing in Several Blocks', () => stopBroadcast(tab)));
  else {
    const broadcast = actionRow('broadcast', 'Type in Several Blocks…', () => { activate(tab); openBroadcastSheet(tab); });
    broadcast.disabled = broadcastCandidates(tab).length < 2;
    actions.splice(3, 0, broadcast);
  }
  for (const [name, label] of Object.entries(tabBackgrounds)) {
    const row = actionRow('stack', 'Background: ' + label, () => setTabBackground(tab, name));
    row.dataset.background = name;
    if (name === (tab.background || '')) row.setAttribute('aria-current', 'true');
    actions.push(row);
  }
  actions.push(actionRow('image', 'Background…', () => openBackgroundLibrary(tab)));
  if (tab.media && tab.media !== 'none') {
    actions.push(actionRow('close', 'Remove Tab Image', () => setTabMedia(tab, settings.backgroundMedia ? 'none' : undefined)));
  }
  if (tab.media && settings.backgroundMedia) actions.push(actionRow('restore', 'Use Default Image', () => setTabMedia(tab, undefined)));
  else if (!tab.media && settings.backgroundMedia) actions.push(actionRow('eyeOff', 'Hide Default Image', () => setTabMedia(tab, 'none')));
  if (tab === active && backdropMedia) {
    actions.push(actionRow('refresh', 'Rotate Background 90°', () => rotateBackdrop(((settings.mediaRotation[backdropMedia] || 0) + 90) % 360)));
  }
  showMenu($('tab-menu'), actions, x, y);
}

function setTabMedia(tab, media) {
  tab.media = backgroundMediaId(media);
  if (tab === active) updateBackdrop();
  layoutChanged();
}

// Turns the background showing now. The turn is saved for that file wherever it is used.
function rotateBackdrop(turn) {
  if (!backdropMedia) return;
  if ([90, 180, 270].includes(turn)) settings.mediaRotation[backdropMedia] = turn;
  else delete settings.mediaRotation[backdropMedia];
  saveSettings();
  updateBackdrop();
  showBackgroundSettings();
}

// Downloads a background from a pasted link, for every tab or for the tab whose menu opened the dialog.
// After applying, the dialog closes and a notice shows the resolution. Only a pin that links to its
// creator's page keeps it open, to offer that page's version when it is sharper.
let linkTab;
let linkResult;
function openBackgroundLink(tab) {
  linkTab = tab;
  linkResult = undefined;
  $('link-target').value = tab ? 'tab' : 'all';
  $('link-status').textContent = '';
  $('link-original').hidden = true;
  $('link-dialog').showModal();
  $('link-url').select();
}

// Pixel size of a background file, read once per file from the file itself.
const mediaSizes = new Map();
function mediaSize(id) {
  if (!mediaSizes.has(id)) {
    mediaSizes.set(id, new Promise(resolve => {
      const source = 'jov-media://media/' + id;
      if (/\.(mp4|m4v|webm)$/.test(id)) {
        const video = Object.assign(document.createElement('video'), { preload: 'metadata', muted: true });
        video.onloadedmetadata = () => {
          resolve(video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : null);
          video.removeAttribute('src');
          video.load();
        };
        video.onerror = () => resolve(null);
        video.src = source;
      } else {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => resolve(null);
        image.src = source;
      }
    }));
  }
  return mediaSizes.get(id);
}

// "720 × 1280 · stretched 1.5× here" for the current window, fit, rotation and display scale.
function mediaQuality(id, size) {
  if (!size) return '';
  const turned = [90, 270].includes(settings.mediaRotation[id]);
  const [width, height] = turned ? [size.height, size.width] : [size.width, size.height];
  const windowWidth = innerWidth * devicePixelRatio;
  const windowHeight = Math.max(1, innerHeight - 40) * devicePixelRatio;
  const scale = { cover: Math.max(windowWidth / width, windowHeight / height), contain: Math.min(windowWidth / width, windowHeight / height) }[settings.backgroundFit] ?? 1;
  const text = size.width + ' × ' + size.height;
  return scale > 1.05 ? text + ' · stretched ' + scale.toFixed(1) + '× here' : text + ' · sharp at this size';
}

function initBackgroundLink() {
  const status = $('link-status');
  const original = $('link-original');
  const say = (text, error) => {
    status.textContent = text;
    status.toggleAttribute('data-error', Boolean(error));
  };
  // After a download the main button reads Done for that link, so a second press closes the dialog
  // instead of downloading the same file again. Editing the link brings Download back.
  let downloaded = '';
  const busy = value => {
    $('link-submit').disabled = original.disabled = $('link-url').readOnly = value;
    $('link-submit').textContent = value ? 'Downloading…' : downloaded ? 'Done' : 'Download';
    $('link-cancel').textContent = value ? 'Cancel' : 'Close';
  };
  const finish = text => {
    $('link-dialog').close();
    report(text, true);
  };
  $('link-url').addEventListener('input', () => {
    if (!downloaded) return;
    downloaded = '';
    linkResult = undefined;
    original.hidden = true;
    say('');
    busy(false);
  });
  const failure = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const apply = result => {
    rememberBackground(result);
    if ($('link-target').value === 'tab') setTabMedia(workspaceOf(linkTab) ? linkTab : active, result.id);
    else setBackground({ backgroundMedia: result.id, backgroundName: result.name });
  };
  const download = async value => {
    busy(true);
    say('Looking for the full-size file…');
    try { return await window.jov.backgroundFromLink(value); } finally { busy(false); }
  };
  $('link-form').onsubmit = async event => {
    event.preventDefault();
    const value = $('link-url').value.trim();
    if (downloaded && value === downloaded) return $('link-dialog').close();
    if (!/^https:\/\/\S+$/i.test(value)) return invalidField($('link-url'), 'Paste an https:// link.');
    original.hidden = true;
    try {
      linkResult = await download(value);
      apply(linkResult);
      const applied = 'Background applied · ' + (mediaQuality(linkResult.id, await mediaSize(linkResult.id)) || 'size unknown');
      // Only a pin with a creator's page keeps the dialog open, to offer that page's sharper version.
      if (!linkResult.source) return finish(applied);
      downloaded = value;
      busy(false);
      say(applied);
      original.textContent = 'Try Original from ' + linkResult.source.domain;
      original.dataset.tooltip = linkResult.source.url;
      original.hidden = false;
    } catch (error) { say(failure(error), true); }
  };
  // The creator's version replaces the pin's only when it has clearly more pixels.
  original.onclick = async () => {
    const pinned = linkResult;
    if (!pinned?.source) return;
    try {
      const found = await download(pinned.source.url);
      const [before, after] = await Promise.all([mediaSize(pinned.id), mediaSize(found.id)]);
      original.hidden = true;
      if (after && (!before || after.width * after.height > before.width * before.height * 1.2)) {
        linkResult = { ...found, name: pinned.source.domain };
        apply(linkResult);
        finish('Background applied · using the original · ' + mediaQuality(found.id, after));
      } else say('The version on ' + pinned.source.domain + ' is not sharper. Keeping the pin’s version.');
    } catch (error) { say(failure(error), true); }
  };
  $('link-cancel').onclick = () => $('link-dialog').close();
  $('link-dialog').addEventListener('close', () => {
    window.jov.cancelBackgroundLink().catch(() => {});
    downloaded = '';
    busy(false);
  });
}

// Background library: every image or video added from a file or a link stays on this PC until it is
// deleted here. Entries hold only the generated file name, a display name and when it was added.
const backgroundLimit = 200;
function backgroundEntry(value) {
  const id = backgroundMediaId(value?.id, false);
  if (!id) return null;
  const name = typeof value.name === 'string' ? value.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120) : '';
  const added = Number.isSafeInteger(value.added) && value.added > 0 ? value.added : Date.now();
  return { id, name: name || 'Saved background', added };
}

function saveBackgroundLibrary() {
  try { localStorage.setItem('backgroundLibrary', JSON.stringify(backgroundLibrary)); } catch (error) { report(error); }
}

// Newest first. Past the limit the oldest entries leave the list; their files go at the next launch
// unless something still uses them.
function rememberBackground(result, save = true) {
  const entry = backgroundEntry(result);
  if (!entry || backgroundLibrary.some(item => item.id === entry.id)) return;
  backgroundLibrary.unshift(entry);
  backgroundLibrary.length = Math.min(backgroundLibrary.length, backgroundLimit);
  if (save) saveBackgroundLibrary();
  if ($('backgrounds-dialog').open) renderBackgroundLibrary();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}

let libraryTab;
let librarySizes = new Map();
let libraryRequest = 0;
async function openBackgroundLibrary(tab) {
  libraryTab = tab;
  $('backgrounds-dialog').showModal();
  renderBackgroundLibrary();
  const request = ++libraryRequest;
  try {
    const files = await window.jov.listBackgrounds();
    if (request !== libraryRequest || !$('backgrounds-dialog').open) return;
    librarySizes = new Map(files.map(file => [file.id, file.size]));
    renderBackgroundLibrary();
  } catch (error) { report(error); }
}

function libraryTarget() {
  return tabs.includes(libraryTab) ? libraryTab : active;
}

function renderBackgroundLibrary() {
  const list = $('backgrounds-list');
  const tab = libraryTarget();
  const known = librarySizes.size > 0;
  // A file that is gone from disk leaves the list once the folder has been read.
  const entries = known ? backgroundLibrary.filter(entry => librarySizes.has(entry.id)) : backgroundLibrary;
  const total = entries.reduce((sum, entry) => sum + (librarySizes.get(entry.id) || 0), 0);
  $('backgrounds-summary').textContent = entries.length
    ? entries.length + (entries.length === 1 ? ' background' : ' backgrounds') + (known ? ' · ' + formatBytes(total) : '')
    : '';
  $('backgrounds-empty').hidden = entries.length > 0;
  list.hidden = !entries.length;
  list.replaceChildren(...entries.map(entry => backgroundRow(entry, tab)));
}

function backgroundRow(entry, tab) {
  const row = document.createElement('li');
  row.className = 'background-item';
  const video = /\.(mp4|m4v|webm)$/.test(entry.id);
  const thumb = document.createElement('span');
  thumb.className = 'background-thumb';
  const media = document.createElement(video ? 'video' : 'img');
  if (video) Object.assign(media, { muted: true, preload: 'metadata', src: 'jov-media://media/' + entry.id + '#t=0.1' });
  else Object.assign(media, { loading: 'lazy', decoding: 'async', alt: '', src: 'jov-media://media/' + entry.id });
  media.style.rotate = (settings.mediaRotation[entry.id] || 0) + 'deg';
  thumb.append(media);

  const text = document.createElement('span');
  text.className = 'background-text';
  const name = document.createElement('span');
  name.textContent = entry.name;
  name.title = entry.name;
  const meta = document.createElement('small');
  const used = [settings.backgroundMedia === entry.id && 'Default', tab?.media === entry.id && 'This tab'].filter(Boolean);
  const describe = size => [video ? 'Video' : 'Image', size && size.width + ' × ' + size.height, formatBytes(librarySizes.get(entry.id))]
    .filter(Boolean).join(' · ');
  meta.textContent = describe();
  mediaSize(entry.id).then(size => { if (size) meta.textContent = describe(size); });
  text.append(name, meta);
  if (used.length) {
    const badge = document.createElement('em');
    badge.textContent = 'In use: ' + used.join(', ');
    text.append(badge);
    row.setAttribute('aria-current', 'true');
  }

  const actions = document.createElement('span');
  actions.className = 'background-actions';
  const all = button('All Tabs', () => {
    setBackground({ backgroundMedia: entry.id, backgroundName: entry.name });
    renderBackgroundLibrary();
  }, 'Use ' + entry.name + ' for every tab without its own background');
  all.disabled = settings.backgroundMedia === entry.id;
  const own = button('This Tab', () => {
    const target = libraryTarget();
    if (target) setTabMedia(target, entry.id);
    renderBackgroundLibrary();
  }, 'Use ' + entry.name + ' for this tab only');
  own.disabled = !tab || tab.media === entry.id;
  const remove = button('Delete', () => deleteBackground(entry), 'Delete ' + entry.name + ' from this PC');
  remove.className = 'danger';
  actions.append(all, own, remove);
  row.append(thumb, text, actions);
  return row;
}

// Removes the file and every reference to it: the default, open tabs, open and saved workspaces.
async function deleteBackground(entry) {
  if (!await window.jov.confirm('delete-background', entry.name).catch(report) || !backgroundLibrary.includes(entry)) return;
  const id = entry.id;
  const clear = tab => { if (tab?.media === id) tab.media = undefined; };
  for (const tab of new Set([...tabs, ...spaces.flatMap(item => item.tabs)])) clear(tab);
  for (const item of spaces) for (const tab of Array.isArray(item.pending?.layout) ? item.pending.layout : []) clear(tab);
  let savedChanged = false;
  for (const saved of workspaces) {
    for (const tab of Array.isArray(saved?.layout) ? saved.layout : []) {
      if (tab?.media === id) { delete tab.media; savedChanged = true; }
    }
  }
  if (savedChanged) localStorage.setItem('workspaces', JSON.stringify(workspaces));
  delete settings.mediaRotation[id];
  backgroundLibrary.splice(backgroundLibrary.indexOf(entry), 1);
  saveBackgroundLibrary();
  if (settings.backgroundMedia === id) setBackground({ backgroundMedia: '', backgroundName: '' });
  else saveSettings();
  mediaSizes.delete(id);
  updateBackdrop();
  layoutChanged();
  librarySizes.delete(id);
  renderBackgroundLibrary();
  // The backdrop and the thumbnail let go of the file before it is removed.
  await new Promise(requestAnimationFrame);
  try { await window.jov.removeBackground(id); } catch (error) { report(error); }
}

function initBackgroundLibrary() {
  const dialog = $('backgrounds-dialog');
  $('backgrounds-link').onclick = () => { dialog.close(); openBackgroundLink(libraryTab); };
  $('backgrounds-choose').onclick = async () => {
    try {
      const chosen = await window.jov.chooseBackground();
      if (!chosen) return;
      rememberBackground(chosen);
      // Opened from a tab's menu, the file goes on that tab; from Settings, on every tab.
      if (libraryTab) { if (tabs.includes(libraryTab)) setTabMedia(libraryTab, chosen.id); }
      else setBackground({ backgroundMedia: chosen.id, backgroundName: chosen.name });
      librarySizes = new Map((await window.jov.listBackgrounds()).map(file => [file.id, file.size]));
      renderBackgroundLibrary();
    } catch (error) { report(error); }
  };
  // Thumbnails let go of their decoded frames when the dialog closes.
  dialog.addEventListener('close', () => {
    libraryRequest++;
    $('backgrounds-list').replaceChildren();
  });
}

// Text over a background image. Block text keeps its theme colors, so a light theme over a dark image
// (or a dark one over a light image) needs more of the block's fill behind it than the chosen Block
// background gives. The fill is raised only as far as the text needs.
// contrast:start
function hexColor(value) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value || '').trim());
  return match ? [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16)) : null;
}

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// `amount` of `a` over `b`, as the window composites in sRGB.
function mixColor(a, b, amount) {
  return a.map((value, index) => value * amount + b[index] * (1 - amount));
}

// The caption strip's colours with `depth` modal dialogs open: Windows paints the strip above the page, so each
// dialog's scrim (#rrggbbaa) is mixed in here. Returns #rrggbb, the only form the strip takes.
function captionColors({ chrome, fg, scrim, depth }) {
  const veil = /^(#[0-9a-f]{6})([0-9a-f]{2})$/i.exec(String(scrim || '').trim());
  return [chrome, fg].map(value => {
    let color = hexColor(value);
    if (!color || !veil) return value;
    for (let layer = 0; layer < depth; layer++) color = mixColor(hexColor(veil[1]), color, parseInt(veil[2], 16) / 255);
    return '#' + color.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
  });
}

// The smallest fill (0–100) that keeps every [color, ratio] text pair readable. `samples` are average
// colors of cells over the image, under the Dim layer (`chrome` at `dim` percent). A ratio the solid
// fill cannot reach itself asks only for what the solid fill gives. `share` of the cells must pass,
// so a small bright spot does not make every block opaque.
function backdropFloor({ samples, dim = 0, chrome, fill, texts, share = 0.9 }) {
  if (!samples?.length || !chrome || !fill) return 0;
  // Each goal is the text's luminance and the ratio it needs.
  const goals = texts.filter(([color]) => color).map(([color, ratio]) => [relativeLuminance(color), Math.min(ratio, contrastRatio(color, fill))]);
  const passes = shown => {
    const luminance = relativeLuminance(shown);
    return goals.every(([text, ratio]) => (Math.max(text, luminance) + 0.05) / (Math.min(text, luminance) + 0.05) >= ratio);
  };
  const needs = samples.map(sample => {
    const behind = mixColor(chrome, sample, dim / 100);
    // Steps of 5, then back to the first whole percent that passes.
    let alpha = 0;
    while (alpha < 100 && !passes(mixColor(fill, behind, alpha / 100))) alpha += 5;
    alpha = Math.min(alpha, 100);
    while (alpha > 0 && passes(mixColor(fill, behind, (alpha - 1) / 100))) alpha--;
    return alpha;
  }).sort((a, b) => a - b);
  return needs[Math.max(0, Math.ceil(needs.length * share) - 1)];
}
// contrast:end

// Average colors of a 12 × 12 grid over the image or the video's first frame. The media scheme allows
// the app window to read its own backgrounds (CORS), so the canvas is not tainted.
const backdropGrid = 12;
function sampleBackdrop(node) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = backdropGrid;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(node, 0, 0, backdropGrid, backdropGrid);
  const data = context.getImageData(0, 0, backdropGrid, backdropGrid).data;
  const samples = [];
  for (let index = 0; index < data.length; index += 4) samples.push([data[index], data[index + 1], data[index + 2]]);
  return samples;
}

let backdropSamples = null;
async function measureBackdrop(media, source, video) {
  backdropSamples = null;
  try {
    let node = video;
    if (video) {
      if (video.readyState < 2) await new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', resolve, { once: true });
        video.addEventListener('error', reject, { once: true });
      });
    } else {
      node = new Image();
      node.crossOrigin = 'anonymous';
      node.src = source;
      await node.decode();
    }
    if (media !== backdropMedia) return;
    backdropSamples = sampleBackdrop(node);
    backdropFloors.key = '';
  } catch {
    // Unreadable media: the fill stays as chosen.
    return;
  }
  applyBackdropFill();
}

// Sets the fills behind block text (`--pane-alpha`) and terminal text (`--terminal-alpha`): the chosen
// Block background, raised for this image when the theme's or the terminal scheme's text needs it.
// The floors are kept until the image, Dim, theme or scheme changes, so dragging Block background is cheap.
let backdropRaised = 0;
let backdropFloors = { key: '', blocks: 0, terminal: 0 };
function applyBackdropFill() {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const token = name => hexColor(styles.getPropertyValue('--' + name));
  const scheme = terminalSchemes[settings.terminalColors];
  const samples = backdropMedia ? backdropSamples : null;
  const colors = { chrome: token('chrome'), bg: token('bg'), fg: token('fg'), muted: token('muted') };
  const key = samples ? JSON.stringify([backdropMedia, settings.backgroundDim, colors, scheme?.background, scheme?.foreground]) : '';
  if (key !== backdropFloors.key) {
    const base = { samples, dim: settings.backgroundDim, chrome: colors.chrome };
    backdropFloors = {
      key,
      blocks: backdropFloor({ ...base, fill: colors.bg, texts: [[colors.fg, 4.5], [colors.muted, 4.5]] }),
      terminal: backdropFloor({
        ...base, fill: hexColor(scheme?.background) || colors.bg,
        texts: [[hexColor(scheme?.foreground) || colors.fg, 4.5]],
      }),
    };
  }
  const { blocks, terminal } = backdropFloors;
  const chosen = settings.backgroundOpacity;
  root.style.setProperty('--pane-alpha', Math.max(chosen, blocks) + '%');
  root.style.setProperty('--terminal-alpha', Math.max(chosen, terminal) + '%');
  backdropRaised = Math.max(blocks, terminal) > chosen ? Math.max(blocks, terminal) : 0;
  const note = $('background-opacity-note');
  if (note) {
    note.hidden = !backdropRaised;
    note.textContent = backdropRaised ? 'Raised to ' + backdropRaised + '% where text needs it for this image.' : '';
  }
}

// One media element at most, for the active tab: its own image or video, else the default one.
let backdropMedia = '';
function updateBackdrop() {
  queuePhoneLook();
  const root = document.documentElement;
  const own = active?.media;
  const media = own === 'none' ? '' : own || settings.backgroundMedia;
  const backdrop = $('backdrop');
  backdrop.dataset.fit = settings.backgroundFit;
  backdrop.dataset.rotate = settings.mediaRotation[media] || 0;
  if (media !== backdropMedia) queueMicrotask(showBackgroundSettings);
  root.style.setProperty('--backdrop-dim', settings.backgroundDim + '%');
  applyBackdropFill();
  root.toggleAttribute('data-blur', settings.backgroundBlur);
  if (media === backdropMedia) return;
  const shown = Boolean(backdropMedia);
  backdropMedia = media;
  backdropSamples = null;
  applyBackdropFill();
  root.toggleAttribute('data-backdrop', Boolean(media));
  if (shown !== Boolean(media)) applySettings();
  if (!media) return backdrop.replaceChildren();
  const source = 'jov-media://media/' + media;
  let node;
  if (/\.(mp4|m4v|webm)$/.test(media)) {
    node = document.createElement('video');
    Object.assign(node, { muted: true, loop: true, playsInline: true, disablePictureInPicture: true, preload: 'auto' });
    node.setAttribute('disableremoteplayback', '');
    node.crossOrigin = 'anonymous';
    node.src = source;
    node.onerror = () => report('The background video could not be played. Choose an MP4 (H.264) or WebM file.');
    syncBackdropPlayback(node);
  } else {
    node = document.createElement('div');
    node.style.backgroundImage = 'url("' + source + '")';
  }
  backdrop.replaceChildren(node);
  measureBackdrop(media, source, node instanceof HTMLVideoElement ? node : null);
}

// Video plays only while the window is visible and reduced motion is not requested.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function syncBackdropPlayback(node = $('backdrop').querySelector('video')) {
  if (!node) return;
  if (document.visibilityState === 'visible' && !reducedMotion.matches) node.play().catch(() => {});
  else node.pause();
}
document.addEventListener('visibilitychange', () => syncBackdropPlayback());
reducedMotion.addEventListener('change', () => syncBackdropPlayback());

function setTabBackground(tab, name) {
  tab.background = Object.hasOwn(tabBackgrounds, name) ? name : '';
  tab.page.dataset.background = tab.label.parentElement.dataset.background = tab.background;
  layoutChanged();
}

// Middle-click closes a tab or workspace through its usual close path (with its confirmations).
// Pressing the middle button is cancelled so Chromium does not start autoscroll.
function bindMiddleClose(node, close) {
  node.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
  node.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    event.preventDefault();
    close();
  });
}

function bindTab(tab, group) {
  group.draggable = true;
  group.ondragstart = event => {
    draggingTab = tab;
    event.dataTransfer.effectAllowed = 'move';
    // No plain text: another program would take the drop, and the tab could not leave the window.
    event.dataTransfer.setData('application/x-jovterm-tab', '');
  };
  group.ondragover = event => {
    if (!draggingTab || draggingTab === tab) return;
    event.preventDefault();
    group.dataset.dragOver = tabs.indexOf(draggingTab) < tabs.indexOf(tab) ? 'after' : 'before';
  };
  group.ondragleave = () => group.removeAttribute('data-drag-over');
  group.ondragend = event => {
    draggingTab = undefined;
    if (droppedOutside(event)) detachTab(tab, { x: event.screenX, y: event.screenY });
  };
  group.ondrop = event => {
    event.preventDefault();
    group.removeAttribute('data-drag-over');
    if (draggingTab) moveTab(draggingTab, tabs.indexOf(tab));
  };
  bindMiddleClose(group, () => closeTab(tab));
  group.oncontextmenu = event => {
    event.preventDefault();
    tabMenu(tab, event.clientX, event.clientY);
  };
  tab.label.onkeydown = event => {
    const index = tabs.indexOf(tab);
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      event.preventDefault();
      const bounds = group.getBoundingClientRect();
      tabMenu(tab, bounds.left, bounds.bottom);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const offset = event.key === 'ArrowLeft' ? -1 : 1;
      if (event.altKey) moveTab(tab, index + offset);
      else {
        const next = tabs[(index + offset + tabs.length) % tabs.length];
        activate(next, false);
        next.label.focus();
      }
    }
  };
}

// Block headers show where a terminal runs. Long paths keep their last two folders.
function paneMetadata(pane, session) {
  const meta = pane.querySelector('.pane-meta');
  meta.replaceChildren();
  const part = (text, className, symbol) => {
    if (!text) return;
    const node = document.createElement('span');
    node.className = className;
    // With an icon the text has its own span, so it can end in an ellipsis inside the flex row.
    if (symbol) {
      const label = document.createElement('span');
      label.textContent = text;
      node.append(icon(symbol), label);
    } else node.append(text);
    meta.append(node);
  };
  if (session.state !== 'running') {
    part(session.state, 'pane-state');
    meta.firstElementChild.dataset.state = session.state;
  }
  if (session.remote) part((session.remote.user ? session.remote.user + '@' : '') + session.remote.host, 'pane-path');
  else if (session.container) part(session.container.shell + ' · ' + session.container.id.slice(0, 12), 'pane-path');
  else if (session.directory) {
    const parts = session.directory.split(/[\\/]/).filter(Boolean);
    part(parts.length > 3 ? '…' + pathSeparator + parts.slice(-2).join(pathSeparator) : session.directory, 'pane-path');
  }
  part(session.branch, 'pane-branch', 'branch');
  const branch = meta.querySelector('.pane-branch');
  if (branch && !session.remote) branch.title = 'Open Git for ' + session.branch;
}

function statusMetadata() {
  const session = activeSession();
  const pane = active?.current;
  const widget = workspaceWidgets.get(pane);
  const definition = widgetRegistry.get(widget?.record.type);
  const title = session ? session.name || session.remote?.name || session.container?.name || profileNames[session.profile] : definition?.label || widget?.record.type || '';
  const label = $('session-status');
  label.replaceChildren();
  if (title) {
    const name = document.createElement('span');
    name.className = 'status-name';
    name.title = name.textContent = title;
    label.append(icon(session ? session.icon || (session.remote ? 'remote' : session.container ? 'docker' : session.profile) : definition?.icon || 'stack'), name);
    if (session) {
      const scope = document.createElement('span');
      scope.className = 'status-scope';
      scope.textContent = session.remote ? 'SSH' : session.container ? 'Container' : 'Local';
      label.append(scope);
      if (session.state !== 'running') {
        const state = document.createElement('span');
        state.className = 'status-state';
        state.dataset.state = session.state;
        state.textContent = session.state;
        label.append(state);
      }
    }
  }
  const directory = $('cwd-status');
  directory.title = directory.textContent = session?.directory || '';
  directory.hidden = !settings.showCwd || !session?.directory;
  const branch = $('branch-status');
  branch.hidden = !session?.branch;
  branch.title = session?.branch || '';
  branch.replaceChildren();
  if (session?.branch) branch.append(icon('branch'), session.branch);
  const versions = $('loadout-status-line');
  versions.hidden = !session?.loadout;
  versions.textContent = session?.loadout ? loadoutWords(session) : '';
  $('grid-status').textContent = session ? session.term.cols + ' × ' + session.term.rows : '';
  $('grid-status').hidden = !settings.showGrid || !session;
  renderBroadcastStatus();
}

function updateChromeSetting(key, value) {
  settings[key] = value;
  saveSettings();
  applyChromeSettings();
}

function applyChromeSettings() {
  $('widget-bar').hidden = !settings.showRail || settings.zen;
  $('widget-bar').dataset.labels = settings.widgetLabels ? 'on' : 'off';
  $('status-bar').hidden = !settings.showStatus || settings.zen;
  $('show-rail').checked = settings.showRail;
  $('widget-labels').checked = settings.widgetLabels;
  $('show-status').checked = settings.showStatus;
  $('show-cwd').checked = settings.showCwd;
  $('show-grid').checked = settings.showGrid;
  statusMetadata();
}

function toggleWidgetBar() {
  if (settings.zen) updateChromeSetting('zen', false);
  updateChromeSetting('showRail', !settings.showRail);
}

// Shells and saved connections share one picker beside the tabs.
function renderLauncher(launcher) {
  launcher.replaceChildren();
  const row = (symbol, title, action) => actionRow(symbol, title, () => { launcher.hidePopover(); action(); });
  group(launcher, 'Local', shownProfiles().map(([profile, name]) => row(profile, name, () => addTab({ profile }))));
  group(launcher, 'SSH', [
    ...sshProfiles.map(entry => row('remote', entry.name, () => addTab({ remote: entry, profile: defaultShellProfile }))),
    row('plus', 'Manage SSH Profiles…', openSsh),
  ]);
}

function initChrome() {
  // macOS hides the traffic lights in fullscreen, and the title bar then needs no room for them.
  window.jov.onFullscreen?.(value => document.documentElement.toggleAttribute('data-fullscreen', value));
  if (mac) {
    const walker = document.createTreeWalker($('command-hint'), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) walker.currentNode.nodeValue = shortcutLabel(walker.currentNode.nodeValue.replace('Ctrl+click', '⌘-click'));
  }
  loadShellProfiles();
  for (const node of document.querySelectorAll('[data-icon]:not(:has(> .icon))')) node.prepend(icon(node.dataset.icon));
  for (const node of document.querySelectorAll('button[data-icon][title]')) enableTooltip(node);
  bindTooltips();
  $('commands').onclick = () => openPalette();
  $('command-center').onclick = () => openPalette();
  $('island').onclick = revealIsland;
  $('space-add').onclick = () => newSpace();
  renderWidgetBar();
  $('command-query').oninput = renderCommands;
  $('palette').onkeydown = event => {
    // Tab in the search field moves between the scopes instead of leaving the field.
    if (event.key === 'Tab' && event.target === $('command-query') && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      setPaletteScope(nextPaletteScope(paletteMode, event.shiftKey));
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const results = commandResults();
    if (event.key === 'Enter' && event.target !== $('command-query')) return;
    event.preventDefault();
    if (event.key === 'Enter') executeCommand(results[commandIndex], primaryKey(event));
    else if (results.length) {
      commandIndex = (commandIndex + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      $('command-query').focus({ preventScroll: true });
      highlightCommand();
    }
  };
  const launcher = $('launcher');
  launcher.addEventListener('beforetoggle', event => { if (event.newState === 'open') renderLauncher(launcher); });
  launcher.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    const anchor = $('profile-menu').getBoundingClientRect();
    positionPopup(launcher, anchor.left, anchor.bottom + 4);
    launcher.querySelector('button').focus();
  });
  const spaceMenu = $('space-menu');
  spaceMenu.addEventListener('beforetoggle', event => { if (event.newState === 'open') renderSpaceMenu(); });
  spaceMenu.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    const anchor = $('space-switch').getBoundingClientRect();
    positionPopup(spaceMenu, anchor.left, anchor.bottom + 4);
    (spaceMenu.querySelector('[aria-current]') || spaceMenu.querySelector('button')).focus();
  });
  const projectMenu = $('project-menu');
  projectMenu.addEventListener('beforetoggle', event => { if (event.newState === 'open') renderProjectMenu(); });
  projectMenu.addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    const item = document.querySelector('[data-widget-type="projects"]');
    const anchor = item?.getClientRects()[0];
    if (anchor) positionPopup(projectMenu, anchor.left - projectMenu.offsetWidth - 6, anchor.top);
    else positionPopup(projectMenu, $('space-switch').getBoundingClientRect().left, $('space-switch').getBoundingClientRect().bottom + 4);
    (projectMenu.querySelector('[aria-current]') || projectMenu.querySelector('button')).focus();
  });
  // Menus share keyboard movement: arrows wrap, Home and End jump, and a letter moves to the next row
  // that starts with it. Closing a menu returns focus to where it was opened from.
  for (const menu of [launcher, $('tab-menu'), $('widget-menu'), spaceMenu, $('widget-bar-menu'), projectMenu, $('project-options'), $('space-tab-menu'), $('header-menu')]) {
    menu.onkeydown = event => {
      const rows = [...menu.querySelectorAll('button:not(:disabled)')];
      const index = rows.indexOf(focusedElement());
      let next;
      if (event.key === 'ArrowDown') next = (index + 1) % rows.length;
      else if (event.key === 'ArrowUp') next = (index - 1 + rows.length) % rows.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = rows.length - 1;
      else if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const letter = event.key.toLowerCase();
        const label = row => (row.querySelector('span')?.textContent || row.getAttribute('aria-label') || '').trim().toLowerCase();
        next = rows.findIndex((row, position) => position > index && label(row).startsWith(letter));
        if (next < 0) next = rows.findIndex(row => label(row).startsWith(letter));
        if (next < 0) return;
      } else return;
      event.preventDefault();
      rows[next]?.focus();
    };
    let opener;
    menu.addEventListener('beforetoggle', event => {
      if (event.newState === 'open') opener = menu.contains(focusedElement()) ? opener : focusedElement();
    });
    menu.addEventListener('toggle', event => {
      if (event.newState !== 'closed') return;
      const focus = focusedElement();
      if ((!focus || focus === document.body || menu.contains(focus)) && opener?.isConnected) opener.focus({ preventScroll: true });
      opener = undefined;
    });
  }
  const categories = [...document.querySelectorAll('[data-settings]')];
  for (const category of categories) category.onclick = () => {
    for (const control of categories) {
      const selected = control === category;
      control.setAttribute('aria-current', String(selected));
      document.querySelector('[data-setting-page="' + control.dataset.settings + '"]').hidden = !selected;
    }
    if (category.dataset.settings === 'connections') renderLibrarySettings();
    if (category.dataset.settings === 'widgetbar') renderWidgetBarSettings();
    if (category.dataset.settings === 'shortcuts') renderShortcuts();
  };
  $('preferences').addEventListener('toggle', event => {
    if (event.newState !== 'open') return;
    renderLibrarySettings();
    renderWidgetBarSettings();
  });
  categories[0].click();
  $('settings-workspaces').onclick = () => { $('preferences').close(); openWorkspaces(); };
  $('settings-ssh').onclick = () => { $('preferences').close(); openSsh(); };
  $('settings-projects').onclick = () => { $('preferences').close(); openProjects(); };
  $('settings-commands').onclick = () => { $('preferences').close(); openCommands(); };
  $('settings-snippets').onclick = () => { $('preferences').close(); openSnippets(); };
  $('settings-bookmarks').onclick = () => { $('preferences').close(); openBookmarks(); };
  $('settings-backgrounds').onclick = () => { $('preferences').close(); openBackgroundLibrary(); };
  $('widget-bar-command').onclick = () => { $('preferences').close(); openCommands(); };
  $('widget-bar-reset').onclick = () => resetWidgetBar();
  // Right-clicking the bar outside an item offers the same way in.
  $('widget-bar').addEventListener('contextmenu', event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    showMenu($('widget-bar-menu'), [actionRow('settings', 'Customize Widget Bar…', () => openSettings('widgetbar'))], event.clientX, event.clientY);
  });
  applyChromeSettings();
}

// The saved-entry list in library dialogs. It keeps the value and change event of a select, so the forms
// treat it like one, and adds a second line of detail and keyboard selection.
class LibraryList extends HTMLElement {
  #value = '';
  #values = [];
  #detail = () => '';
  #bound = false;

  connectedCallback() {
    this.setAttribute('role', 'listbox');
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
    if (this.#bound) return;
    this.#bound = true;
    this.addEventListener('click', event => {
      const row = event.target.closest('[role="option"]');
      if (row) this.#choose(row.dataset.id);
    });
    this.addEventListener('keydown', event => {
      const ids = this.#values.map(entry => entry.id);
      if (!ids.length) return;
      const index = ids.indexOf(this.#value);
      const next = { ArrowDown: index + 1, ArrowUp: index < 0 ? ids.length - 1 : index - 1, Home: 0, End: ids.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      this.#choose(ids[Math.max(0, Math.min(ids.length - 1, next))]);
    });
  }

  get value() { return this.#value; }

  set value(id) {
    this.#value = this.#values.some(entry => entry.id === id) ? id : '';
    for (const row of this.children) {
      const selected = row.dataset.id === this.#value;
      row.setAttribute('aria-selected', String(selected));
      if (selected) {
        this.setAttribute('aria-activedescendant', row.id);
        row.scrollIntoView({ block: 'nearest' });
      }
    }
    if (!this.#value) this.removeAttribute('aria-activedescendant');
  }

  fill(values, detail = this.#detail) {
    this.#values = values;
    this.#detail = detail;
    const rows = values.map(entry => {
      const row = document.createElement('div');
      row.setAttribute('role', 'option');
      row.id = this.id + '-' + entry.id;
      row.dataset.id = entry.id;
      const name = document.createElement('span');
      name.textContent = entry.name;
      row.append(name);
      const text = detail(entry);
      if (text) {
        const small = document.createElement('small');
        small.textContent = text;
        row.append(small);
      }
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'library-empty';
      empty.textContent = this.dataset.empty || 'Nothing saved yet.';
      rows.push(empty);
    }
    this.replaceChildren(...rows);
    this.value = this.#value;
  }

  #choose(id) {
    if (id === this.#value) return;
    this.value = id;
    this.dispatchEvent(new Event('change'));
  }
}
customElements.define('jov-list', LibraryList);
