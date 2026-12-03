# JovTerm architecture

JovTerm is a single-window Windows application using Electron, plain JavaScript and CSS, xterm.js 6, and node-pty. The window uses Electron's title-bar overlay to retain native Windows caption buttons and snap behavior while rendering JovTerm's tabs inside the title region.

## Process boundaries

- `main.js` owns the BrowserWindow, Windows pseudoterminals, OpenSSH launch, native pickers, clipboard, and file reads. It validates the IPC sender and performs PTY cleanup when the window closes or its renderer is replaced. Git status reads a bounded `.git/HEAD` on a local drive without launching Git.
- `preload.js` exposes named IPC operations under `window.jov`. The renderer is sandboxed and context-isolated.
- `renderer.js` maintains the active tab, split tree, terminal sessions, directory tracking, selection, search and terminal/preview adapters. The shell starts only after its terminal has been mounted. PTY output reaches `term.write` in ordered batches. Active-prompt directory changes and terminal resizes update only relevant status fields.
- `widgets.js` owns the trusted registry, workspace version reader, widget lifecycle, and shared lease helper.
- `chrome.js` defines icons, reusable action rows, the command palette and shared action catalog, tab interaction, sidebar, and status bar. It invokes the same renderer actions as the terminal controls.
- `style.css` defines theme, spacing, and typography tokens and loads a local Nerd Font symbols fallback only for private-use glyphs. Renderer settings map semantic tokens to xterm's options and pass the resolved title colors to the Windows overlay.

## Modular workspace

The current tab array and DOM-backed binary split tree are the live layout. Each named workspace uses version 1 of the document format and records tab order, active tab, split orientation and ratio, and focused and maximized widget IDs. Each leaf has a stable document ID, type, configuration version, validated configuration, and execution context. Opening a snapshot appends its tabs and assigns separate runtime IDs. Setups saved before this phase migrate on read, including terminal profiles, folders, OpenSSH definitions, and split ratios. Unknown widget types and configuration versions display an unavailable pane and retain their record for a later save. Unsupported top-level versions and invalid trees are rejected before any tabs open.

Saving remains an explicit named snapshot. File Viewer retains the legacy `preview` widget type and stores its path, name, and wrap setting. Explorer stores its directory, view, dotfile setting, and terminal-follow preference. Old preview records without a path still offer a picker. File contents, drafts, PTY state, and native watcher handles stay out of workspace documents. Main-process grants persist separately from the layout. Restored paths are reauthorized on read. Preferences and SSH profiles keep their existing storage formats.

Pane headers expose actions and act as drag handles. Dropping on a pane edge inserts a split, and dropping in the center swaps panes. Moves within a tab reuse the pane and live adapter. The widget menu also provides keyboard move actions. Split dividers support pointer and keyboard resizing. Maximizing hides sibling panes while preserving their split ratios. The palette derives searchable Add Widget entries from the registry.

### Registry and lifecycle

Each built-in registers a label, context capabilities, config validator and version, and lazy factory. The current adapters cover terminals, preview, file explorer, System Monitor, and Process Manager. The host calls initialize on the first effective visibility or explicit tab activation, then activate/deactivate as focus changes and suspend/resume as tab, maximize, or document visibility changes. Closing aborts the instance and disposes its resources. Terminal suspension disconnects the fit observer while preserving live PTY output and ordered xterm parsing. First opening a restored hidden tab starts its shells. The active tab stays within the same Electron renderer.

Execution context records can describe local, SSH, and container scopes. Terminal uses local and existing OpenSSH launch. Explorer and preview declare local only. Container scope is reserved for a later backend. The trusted explorer can request a preview in its own tab or a new terminal for the selected local folder through two named renderer commands. Explorer change events are internal to the leased service. Application code does not expose a generic IPC dispatcher.

### Shared services

Explorer and Viewer use the local filesystem provider selected from their validated widget execution context. The provider boundary is the named filesystem operations in the preload and `src/main/files.js`. The app exposes no SSH or container filesystem transport. Native folder and file pickers establish main-process grants, with file-picker access limited to the selected file. Reads resolve real paths before applying grants. The Files sidebar keeps its existing independent cursor and uses the same main-process directory watcher pool as the widgets.

Explorer holds a bounded directory snapshot and lazily enumerates expanded folders. It mounts only visible rows and overscan. Each visible pane leases watches for its current scope. Viewer watches the containing directory so atomic file replacement and log rotation can trigger reads. Each canonical directory uses one native watcher with bounded, debounced change notices. Suspension releases watch leases and stops projection work. Pending bounded reads may finish, and stale renderer replies are discarded. The final lease closes the watcher and clears pending notifications.

Writes are serialized within JovTerm and use a unique sibling temporary file, revision checks and atomic replacement. Copy and move refuse existing destinations, and move and recycle use native confirmation with Cancel selected by default. Rename and transfers reject direct symlink targets. Follow CWD uses the selected or last local terminal in the tab and remains subject to folder grants. Named inter-widget commands open a Viewer or start a terminal at an Explorer folder.

System Monitor and Process Manager are local registry adapters. Their saved configs contain display options and cadence. The host acquires leases on effective visibility and releases them on tab change, maximize, minimize, and disposal. Renderer navigation, shutdown, and crashes also clear main-process leases. Each renderer uses one subscription listener. The collector merges demand per field, samples at the fastest requested supported cadence, and delivers one scoped IPC batch with per-lease field lists. Slower consumers receive updates at their configured cadence or the next available sample. History stays in the visible widget's memory, capped at 900 samples per active field and 15 minutes. A suspended widget retains bounded history and depicts elapsed time as a gap.

The collector calls a context-scoped provider for each due field. The Windows provider uses OS CPU and memory snapshots and one leased, on-demand PowerShell helper for Windows counters, paging-file usage, and process enumeration. The last native field release stops the helper and clears outstanding request timers. A future SSH provider can supply the same field values through a separately authorized context and transport. The local IPC currently accepts only local contexts.

Process termination uses a named IPC operation bound to a visible Process Manager lease. The main process rejects protected JovTerm PIDs and opens a native Cancel-default confirmation using an OS-verified name and PID. The helper compares creation time and terminates through one Windows process handle. Windows enforces process access rights. JovTerm opens no elevated sampler.

PTY batching, clipboard, Git branch lookup, and OpenSSH remain in the existing main-process path. Remote filesystem providers and browser isolation remain roadmap items. See [PERFORMANCE.md](PERFORMANCE.md), [ROADMAP.md](ROADMAP.md), and [ADR 0001](docs/adr/0001-runtime.md).
