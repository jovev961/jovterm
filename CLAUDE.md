# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Read `AGENTS.md` first.** It holds the binding project rules: required skills, design rules, performance requirements, development workflow, and documentation-sync rules. Read `DESIGN.md` before touching any UI. Reconcile conflicting instructions explicitly; do not weaken existing security or performance gates.

## Commands

Use Node.js 22 with npm on Windows. The app runs directly from source; there is no build step. macOS is not supported yet: `MACOS-PLAN.md` lists the Windows-specific code and the planned port.

```powershell
npm install
npm start
npm run check
npm test
npm run verify:shell
npm run benchmark -- --check
npm run benchmark -- --out "$env:TEMP/jovterm-perf.json"
npm run verify:docker
npm run verify:serial
npm run verify:network
npm run verify:github
npm run verify:jira
npm run verify:browser
npm run verify:ssh-hosts
npm run verify:sftp
```

The repo has no linter, formatter, type-checker, or bundler. `npm run check` checks JavaScript syntax only. `npm test` runs the `node:test` unit tests in `tests/`. Verify functional changes by launching the app (see `VERIFICATION.md`). Add targeted regression tests for new logic where practical without introducing unnecessary tooling. The benchmark (`scripts/performance.cjs`) starts the real Electron main process with an isolated temp profile (`jovterm-benchmark-*`), then drives real panes and workspaces. `--check` compares results with the budget table in `PERFORMANCE.md`. Reference reports are `performance/baseline.json` and `performance/batched.json`. Run at least three repetitions on the same machine before comparing numbers; preserve reference reports and record new results separately.

## Architecture

The app is a single-window Electron app written in plain JavaScript and CSS, with no framework or modules. xterm.js 6 and its addons load as UMD `<script defer>` tags from `node_modules` in `index.html`. `chrome.js` loads before `renderer.js`, and the two files share globals.

- `main.js` (privileged): BrowserWindow with the Windows title-bar overlay (native caption buttons, tabs drawn in the title region), service registration, native pickers, clipboard, file and preview reads, and Git branch lookup. Git reads a bounded `.git/HEAD` and never spawns `git` for that lookup. Every IPC channel is registered through a `handle(channel, action)` wrapper. The wrapper rejects any sender other than the main frame of the window and requires a UUID id on `term:*` channels. Keep new channels on that wrapper and validate channel-specific payloads. `src/main/terminal.js` owns node-pty sessions and OpenSSH launch. PTY output is coalesced: the first chunk goes out immediately, later chunks are held for about 4 ms, and each session's queue is capped at 16 Ki code units. Pending output flushes before `term:exit` and is discarded when a pane closes. Keep this ordering intact. Resizes wait for the first output, and a session that exits by itself is released with `releaseExited`; both work around node-pty 1.1.0 defects covered by `tests/terminal.test.cjs`.
- `preload.js`: the only bridge. It exposes named operations on `window.jov` (`start`, `input`, `resize`, `close`, `preview`, `fs*`, `gitBranch`, `sshConfigHosts`, `themeWindow`, clipboard, `onData`/`onExit`). The renderer is sandboxed and context-isolated; any new capability needs a main handler plus a narrow preload entry.
- `renderer.js`: application state, meaning tabs, the binary split tree for each tab, terminal sessions, directory tracking (OSC 7 / OSC 9;9; the cmd profile injects OSC 9;9 into `PROMPT`), search, and preview panes. Each terminal leaf has one UUID shared by its PTY, its xterm instance, and its ResizeObserver. A shell starts only after its terminal is mounted. Closing a leaf disposes the xterm instance and observer, then closes the PTY, and the sibling node takes the parent's place.
- `spaces.js`: live workspaces, the automatic session, and layout capture. `tabs` always holds the current workspace's tabs. Open workspaces render as the top tab row (`refreshSpaceSwitch`); the current workspace's tabs sit in `.tab-strip`.
- `attention.js`: badges and Windows notifications for blocks that need attention (bell, OSC 9/777/99, exit, long commands) while out of sight. Toasts go through the validated `notify:show` channel in `src/main/notify.js`; renderer confirmations go through `dialog:confirm` in `src/main/confirm.js`.
- `commands.js` and `projects.js`: saved commands, the `command` widget type, snippets, projects, and their dialogs (`bindLibrary`). Only a library entry's `autorun` may start a command on restore; never store that permission in a layout.
- `chrome.js`: presentation. Holds icons, the widget kit (`paneTools`, `toolButton`, `widgetPanel`, `widgetState`, `widgetStatus`, `uiSetting`, `uiSwitch`, `uiSelect`; build every widget's header tools, settings panel, states and status line from these), reusable action rows, the command palette and block launcher with the shared action catalog, tab interaction, widget bar, block metadata, and status bar. Controls call the same renderer actions as keyboard shortcuts; add new actions to the shared catalog rather than wiring one-off handlers.
- `style.css`: all design tokens for Graphite (`dark`), Porcelain (`light`), Midnight (`midnight`), and accent overrides. Renderer settings map semantic tokens to xterm theme options and Windows caption overlay colors. Every component must work in all three themes.

## Persistence compatibility

localStorage keys `preferences`, `workspaces`, and `sshProfiles` keep their existing formats. `session` holds the automatically saved open workspaces and never changes `workspaces`. `commandBlocks`, `snippets`, `projects`, and `backgroundLibrary` are plain-text lists validated on load; workspaces may carry an optional `project` id. The installed app stores data in `%APPDATA%\jovterm` and `npm start` in `%APPDATA%\jovterm-dev`, so they run side by side; harnesses use temporary profiles. Settings merge saved values over defaults; legacy theme IDs `dark` and `light` must keep loading. Restored workspaces start fresh shells; terminal history and preview contents are never saved. SSH relies on Windows OpenSSH for authentication; the app stores no secrets. Extend layouts through a validated versioned migration with legacy readers, safe fallback and regression coverage; never persist live handles, credentials, terminal output or preview contents. Do not silently discard existing layouts.

## Planned vs. implemented

The versioned workspace reader, registry, built-in adapters, leased filesystem watcher pool, local File Explorer and File Viewer, local monitoring collector, Git service, Git commit block (`git-widget.js`), its branch popup (`git-branches.js`), its Log with the commit graph (`git-log.js`, `git-graph.js`), its Stashes view (`git-stash.js`), its interactive rebase editor and Undo Commit (`git-rebase.js`), tags, Manage Remotes, Create Repository, Clone and Add to .gitignore (`git-setup.js`), nested repositories, submodules and changelists in the Commit view (`git-widget.js`, with the multi-repository Push Commits sheet in `git-push.js`), file history and Annotate in File Viewer, its diff viewer with per-change include and editing (`git-diff.js`, `git-diff-view.js`) and its conflict resolution with the three-pane merge view (`git-merge-view.js`) are implemented; `GIT-PLAN.md` tracks the remaining Git slices and phases. The Git block over SSH (`src/main/ssh-exec.js`, one ssh process per Git command, with the shared prompt broker `src/main/ssh-prompt.js`; run `npm run verify:git-ssh` against `scripts/fake-ssh-git.cjs`) covers the core of the Git block; the merge view, interactive rebase, annotate and other actions that need local files stay local-only. Remote files over SFTP (`src/main/sftp.js`, askpass in `src/main/askpass.js` and `askpass-helper.js`) for File Explorer and File Viewer, switched from the Explorer's connection button, are implemented; run `npm run verify:sftp` against its scripted ssh (`scripts/fake-sftp-server.cjs`). Copying between this PC and a server (`sftp:upload`, `sftp:download`, `sftp:cancel`, local side limited to granted folders) and between two servers through this PC (`sftp:relay`) is implemented. Terminal shells switch connection from a header chip through the shared `showConnectionMenu` / `connectionChip` in `chrome.js`, also used by Explorer and Git, and command blocks can run on an SSH profile (`remoteCommandLaunch` in `src/main/terminal.js`). The SSH Hosts block (`ssh-widget.js`, with `ssh:config-hosts` in `src/main/ssh-config.js` for importing OpenSSH aliases) lists, edits and imports SSH profiles and opens Terminal, Files and Git on a host; run `npm run verify:ssh-hosts`. The Docker block (`docker-widget.js` over `src/main/docker.js`, Docker CLI only) with containers, images, actions, logs and container shells is implemented, on this PC and on SSH hosts; run `npm run verify:docker` against its scripted Docker CLI. System Monitor and Process Manager also run on Linux SSH hosts (`src/main/remote-metrics.js`, one persistent ssh reader per host). Run `npm run verify:remote` for Docker and monitoring over SSH against an in-process scripted host. The Serial block (`serial-widget.js` over `src/main/serial.js`: COM ports on this PC, one PowerShell `IO.Ports.SerialPort` bridge per open port, opened only on Connect) is implemented; run `npm run verify:serial` against its scripted bridge. The Network block (`network-widget.js`: ports, connections with owning process, adapters, on this PC and Linux SSH hosts through the `sockets` and `interfaces` fields of the metrics collector, parsed in `src/main/network-data.js`; ping and TCP port checks in `src/main/network.js`) is implemented; run `npm run verify:network` (real local sockets, a scripted SSH host). The GitHub block (`github-widget.js` over `src/main/github.js`: pull requests, issues and Actions runs with merge, close, comment, check out, new pull request, rerun and cancel, Files changed with review threads, line comments and reviews in `github-review.js`, and an Inbox of notifications, through the `gh` CLI, which keeps the sign-in; on this PC and on SSH hosts, where gh runs on the host through `ghCommand` in `src/main/ssh-exec.js`; `GITHUB-PLAN.md` tracks it) is implemented; run `npm run verify:github` against its scripted gh. The Jira block (`jira-widget.js` with `jira-board.js`, `jira-rich.js` and `jira-picker.js` over `src/main/jira.js`: a Board view of a Jira board's sprint or project in status columns with drag to change status, assigned, reported, project and JQL views, a work item view with rich text, attachments and comments, Transition, Assign, Comment and New Work Item through the Atlassian CLI `acli`, which keeps the sign-in; image previews read with the Browser block partition's Atlassian session, never acli's token; on this PC only; `JIRA-PLAN.md` tracks it) is implemented; run `npm run verify:jira` against its scripted acli. The Browser block (`browser-widget.js` over `src/main/browser.js`: one isolated `WebContentsView` per open block in the `persist:jov-browser` partition, no preload, off until Settings → Library → Browser blocks; find in page, downloads through the native save dialog with Show in Folder only, and sign-in pop-up windows that close with their block) is implemented; run `npm run verify:browser` against pages served on 127.0.0.1. Run `npm run verify:git` for the Git block against a temporary repository (nested repositories and a submodule, changelists, commit, partial commit, editing, fetch, update and conflict abort against a local bare remote, console, conflict resolution and the merge view, branch popup, Log, stash, file history, annotate, interactive rebase, undo commit, tags, remotes, .gitignore, create repository, clone, and watcher lifecycle). Run `npm run verify:widgets` for the bounded filesystem workloads, workspace restoration, and theme captures. Run `npm run verify:monitoring` for the Windows metrics and process integration suite. See `ARCHITECTURE.md` and `ROADMAP.md` for the current boundaries and remaining integrations. Migrating away from Electron requires explicit approval.

## Product and design direction

JovTerm is a lightweight, modular developer workspace with a high-performance terminal at its core. Use Wave as a reference for flexible panes and integrations, WezTerm/Ghostty for responsiveness, and Warp/Zed/Raycast for polish. Establish an original identity rather than cloning another application.

- Discover relevant skills in repository and Claude skill locations; read their actual instructions and apply them. Use taste/design skills and `web-design-guidelines` when available; consult `awesome-design-md/` as references. Use compatible desktop visual automation or Playwright where supported. Report unavailable skills. Do not introduce React, TypeScript, bundlers or other frameworks merely to use a skill.
- The whole application may be visually redesigned within task scope. Preserve native caption controls, keyboard-first workflows, terminal space, accessibility and existing functionality. Prefer compact typography, consistent icons, subtle pane boundaries and clear focus states.
- Use shared semantic CSS tokens, compact widget headers, menus, tables, charts, and explicit loading/empty/error states. Each integration should have a purpose-built layout, adapt to narrow panes and support all themes. Expensive effects must be optional and measured.
- No fake controls, demo metrics presented as live data, or generic SaaS card grids. Inspect actual running screenshots, refine, and update `DESIGN.md`.

## Modular integrations

Implement the existing architectural roadmap incrementally. Reuse the split tree and terminal implementation through adapters where practical. A registry should own widget metadata, capabilities, configuration validation and lazy factories. Layout persistence must be separate from live resources. Provide a shared widget shell, searchable launcher and command catalog integration.

Widgets must support applicable mount, activate, visibility change, suspend, resume, serialize and dispose operations. Make disposal idempotent; handle close-during-initialization, stale async replies and failed restoration. Hidden terminal/SSH/serial sessions may remain live by policy, with bounded buffering or backpressure and no silent loss of data. Do not equate hidden panes with terminated sessions.

Build in verified slices: terminal and existing previews/files first; system metrics and processes; SSH and remote files; Git; serial; Docker; commands; network; optional isolated browser. Use explicit local/remote/container contexts. Feature-detect missing OS tools, permissions and capabilities. Do not fake unsupported functionality or initialize optional integrations at startup.

Use shared, lease-based services for metrics, processes and other suitable resources. One collector per host/context should serve multiple consumers; acquire on demand, release on close, and stop unnecessary polling when the final active consumer leaves. Prefer asynchronous operations, event subscriptions and debounced refreshes. Use bounded history, virtualized large lists, cancellable requests, and backpressure for logs/output. Avoid one renderer or subprocess per ordinary widget.

## Security boundaries

Preserve sandboxing, context isolation, disabled renderer Node access and validated main-frame IPC. Expose narrowly scoped named operations rather than generic IPC, arbitrary shell execution or unrestricted privileged bridges. Validate IDs, arguments, paths and execution contexts. Treat file contents, process names, terminal output and remote data as untrusted text; avoid unsafe HTML rendering. Use argument arrays for subprocesses and explicit user confirmation for destructive actions. Keep SSH host-key verification and OpenSSH authentication; do not store passwords or private keys. Optional browser content requires isolated unprivileged web contents, restricted navigation/permissions and no JovTerm preload bridge. Keep security isolation even when it costs resources.

## Performance requirements

`PERFORMANCE.md` and the existing benchmark gate are authoritative. Do not replace measured budgets with speculative targets or relax gates to pass a change. Profile before optimizing; preserve PTY batching, ordering, input responsiveness and cleanup.

- No unused service initialization or perpetual polling; no unnecessary global rerender or repeated layout measurement.
- Bound caches, queues, scrollback, graph history and file/log reads. Use efficient data structures, cancellation and virtualized rendering when justified.
- Keep terminal rendering independent of monitoring updates. Batch high-frequency UI and IPC traffic without adding avoidable typing latency.
- Dispose observers, listeners, timers, subscriptions, processes, web contents and other resources at the end of their lifecycle. Check repeated creation/closure and workspace switching.
- Extend benchmarks for optional widgets: idle, one/four terminals, heavy output, mixed workspace, hidden/minimized widgets, repeated open/close, and browser separately. Record workload, sampling method, hardware and software versions. Compare the same process-tree memory metric and CPU normalization across runs. Do not double-count shared memory without disclosure.
- Measure actual results and report regressions, limitations and unavailable checks; do not claim unmeasured FPS, latency or resource improvements. Browser-heavy comparisons must be like-for-like.

## Development and verification

Work in independently verifiable slices. Audit existing implementation, read relevant skills, implement, run `npm run check`, targeted tests if available, launch the app, visually inspect affected states in all themes, and run relevant benchmarks. For significant changes, run at least three comparable benchmark repetitions and the existing smoke gate. Keep the app functional between slices. Document blockers rather than adding placeholders. Avoid unrelated rewrites or new dependencies without justification.

Maintain `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `ARCHITECTURE.md`, `PERFORMANCE.md`, `ROADMAP.md`, `README.md`, and `VERIFICATION.md` as appropriate. Document what is implemented versus planned; preserve existing project-specific instructions. Store screenshots in `screenshots/` and record them in `VERIFICATION.md`.

## Repo notes

- `awesome-design-md/` is a bundle of design references, and `.agents/skills/` holds repository skills (for example `web-design-guidelines`). Neither is app code.
- Closing a session logs a known node-pty `AttachConsole failed` diagnostic. The diagnostic predates current work; do not attribute it to new changes without evidence.
