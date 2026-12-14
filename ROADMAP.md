# JovTerm roadmap

JovTerm expands in measured increments. [PERFORMANCE.md](PERFORMANCE.md) defines the baseline and gates. [ARCHITECTURE.md](ARCHITECTURE.md) describes the workspace and service contracts. Each milestone keeps existing windows, shell profiles, workspaces, keyboard controls, and launch behavior available.

| Priority | Deliverable | Acceptance |
| --- | --- | --- |
| 0 · Current foundation | Keep Electron, capture comparable measurements, and reduce terminal output IPC. | Run the Windows benchmark and retain baseline and batched reports. Exit, restart, search, directory tracking, and output ordering pass. |
| 1 · Workspace model | Implemented versioned snapshots, stable widget document IDs, validation, focus, split moves and legacy loading. The live tree remains DOM-backed. | Electron verification covers movement, resizing, restoration, migration and disposal. |
| 2 · Registry and services | Implemented the registry and lifecycle for terminals, previews and explorer, with scoped contexts and an explorer watcher lease. | Verify one renderer, preserved attached sessions, and resource release when panes close or are hidden. |
| 3 · Existing workflows as widgets | Independent File Explorer panes and File Viewer implemented. Command blocks, snippets, and projects implemented. The SSH Hosts block (SSH manager) is implemented; richer local Git remains planned. | Files use scoped reads, SSH reuses OpenSSH, and Git lookups and filesystem watchers share subscriptions. Existing palette entry points remain usable. |
| 4 · Shared system tools | Implemented System Monitor and Process Manager with one local metrics collector, and on Linux hosts over SSH with one collector and one reader process per host. | Shared samples with visible leases, bounded history, and guarded process termination. See [VERIFICATION.md](VERIFICATION.md). |
| 5 · Device and external integrations | Docker block implemented on this PC and on SSH hosts (containers, images, actions, logs, container shells). Serial block implemented on this PC (COM ports, explicit Connect, one bridge process per open port). | Acquire serial ports only on connect and release on close. Docker uses an on-demand local service and avoids scanning containers without subscribers. |
| 6 · Optional embedded browser | Prototype an isolated on-demand web surface after workspace and security gates hold. | Disabled by default. Isolate external content from terminal/service credentials and account for additional renderer memory. Releasing the widget destroys its WebContents. |

## Wave-style workspace plan

| Phase | Deliverable | State |
| --- | --- | --- |
| 0 | Git history, pinned Electron, shared terminal module, unit tests, three-run baseline | Implemented |
| 1 | Block layout, widget bar, magnify, live workspaces, session restore, block launcher | Implemented |
| 2 | Custom command blocks, snippets, and projects | Implemented for local shells and SSH profiles (Run on in the saved command). Commands in containers remain planned. |
| 3 | Git and Docker blocks | Git service registered (slice 1 of the Git plan): literal pathspecs, repository-configured programs disabled on reads, native confirmation for rollback and delete, temporary-index commits of chosen files and chunks, Commit and Push, and watcher lifecycle fixes. The Git Commit window (slices 2–6 of `GIT-PLAN.md`) is implemented and verified: changes tree, include checkboxes, commit, amend, commit and push, rollback and delete; side-by-side and unified diff; per-change include with partial commits; editable "Your version" with change revert; and watcher lifecycle checks. Update Project, fetch, push with progress and Cancel, the conflict banner and the Git Console (phase 7) are implemented. The branch popup with checkout, Smart Checkout, new branch and worktree, merge, rebase, compare, update, push, rename and delete (phase 8) is implemented. The Log (phase 9) with its graph, filters, paging, commit details and diff, New Tag, Cherry-pick, Revert, Reset and Compare with Local is implemented. Conflicts (phase 10): Accept Yours / Accept Theirs, Mark as Resolved and the three-pane merge view are implemented. Stash (phase 11): Stash Changes with a message, unversioned files or only the checked changes (including part of a file), and the Stashes view with preview, Apply, Pop, Apply as New Branch, Drop and Clear are implemented. History and annotate (phase 12): Show History following renames, Show Diff with Working Tree or a branch, and Annotate in File Viewer are implemented. Interactive rebase and Undo Commit (phase 13): a reorderable Pick / Reword / Squash / Fixup / Drop plan opened from the Log, with messages written in the block, are implemented. Tags, remotes and setup (phase 14): the Tags section and tag menus (push, delete here or on a remote), Manage Remotes with credentials kept out of view, Create Repository, cancellable Clone and Add to .gitignore are implemented. Multiple repositories and changelists (phase 15) are implemented: nested repositories and submodules grouped by repository in one block, commit, push, fetch and update across them, a current repository for the single-repository views, and named changelists stored by path. The Docker block is implemented: containers grouped by Compose project and images through the Docker CLI, Start, Stop, Restart, Pause, Resume and Remove (native confirmation), bounded logs, Open Shell into a running container, engine-off and missing-CLI states, and one leased `docker events` reader shared by visible blocks. |
| 4 | SSH connection picker in headers and remote files over OpenSSH SFTP | Remote files implemented: File Explorer's connection button switches between This PC and SSH profiles; Explorer and File Viewer browse, view, edit (revision-checked), create, rename, copy and move within a host, and delete over SFTP (`ssh -s <host> sftp`), with OpenSSH prompts answered through SSH_ASKPASS in a JovTerm dialog. The Git block also runs over SSH (status, diff, commit, push, update, branches, Log, stash), one ssh process per Git command. Terminal shells switch connection from a host chip in their header, sharing Explorer's and Git's menu. Saved commands can run on an SSH profile. File Explorer copies and moves between this PC and a server (Paste Here, drag and drop) over SFTP, with Cancel. Docker, System Monitor and Process Manager switch connection from a header chip too: Docker runs the CLI on the host, and monitoring reads `/proc` on Linux hosts through one persistent ssh reader per host. Copying between two servers remains planned. |
| 5 | Isolated browser block | Planned |
| 6 | Developer services, starting with GitHub and Jira | Planned |
| 7 | Phone access to shared terminals through Tailscale Serve | Planned |
| 8 | Serial block, installer, remote desktop launcher | Unsigned per-user NSIS installer implemented (`npm run dist`); code signing and auto-update are planned. The Serial block is implemented (`serial-widget.js` over `src/main/serial.js`); remote desktop is planned. |

## UI tasks

| Task | State |
| --- | --- |
| Tab strip redesign: the workspace and tab rows read as separate boxed pieces (the active tab is a filled box beside plain ones). Rework them into one continuous strip with a lighter active indicator, in all three themes, keeping native caption controls and keyboard use. | Done 2026-12-09: two flat rows with hairline dividers, hover and selection as one pill covering name and close; workspaces reorder by drag, Alt+Arrow and menu; middle-click closes tabs and workspaces. See [VERIFICATION.md](VERIFICATION.md). |

## Phase 6 filesystem widgets

Local Explorer and Viewer are implemented. Verification covers bounded directory and log workloads, concurrent mutations, workspace restoration, watcher teardown, and the three themes in two pane sizes. An SSH provider over SFTP is implemented (see [ARCHITECTURE.md](ARCHITECTURE.md)). Copying between this PC and a server is implemented. Remaining filesystem work includes copying between two servers, a container provider, Windows Hidden-attribute detection, cross-volume moves, navigation beyond the bounded listing and preview windows, and longer mixed terminal/filesystem load tests.

## Widget inventory

| Widget | State | Service and default behavior |
| --- | --- | --- |
| Terminal | Implemented widget | Terminal sessions; launch when opened. Hidden attached shells stay live by policy. |
| File Viewer | Implemented local widget | Bounded source, image, Markdown, and hex views, text editing, search and replace, JSON/XML formatting, log follow, and external-change checks. |
| File Explorer | Implemented local widget | Independent widget directory, virtualized details and lazy tree, favorites, file operations, optional terminal directory following, and leased filesystem events. |
| SSH manager | Implemented as the SSH Hosts block, beside the dialog and connection menu | Profiles listed, filtered and edited inline; Terminal, Files and Git open on a host; open blocks per host counted from the layout; import of single-host aliases from `~/.ssh/config`. Connects only on explicit action. |
| System Monitor | Implemented locally | Configurable groups for CPU, CPU cores, CPU hardware, memory and swap, disk, network, and GPU. Shared sampler and bounded history. Hardware availability depends on Windows counters and firmware. |
| Process Manager | Implemented locally | Shared process snapshots, virtualized list and tree, search, sorting, details, and native confirmation with process identity validation. |
| macOS build | Done on a Mac; the fixes are not merged into this branch yet | Built and fixed from `MACOS-PLAN.md` on macOS; merge pending. |
| Git integration | Commit window, update, branches, log, conflicts, stash, file history and annotate implemented; interactive rebase, tags, remotes, init and clone implemented; nested repositories, submodules and changelists implemented; core Git over SSH implemented (`GIT-PLAN.md` phase 16) | Git service, refresh on directory or repository events. |
| Serial terminal | Implemented locally | COM ports listed through the shared helper when a block is first shown; a port opens only on Connect (never on restore), one PowerShell bridge per open port, one block per port, at most 8. Output stays live while hidden, bounded by scrollback. Serial over SSH is not planned yet. |
| Command block | Implemented locally | One saved command per block. Waits after a restore unless its library entry allows running. |
| Command snippets | Implemented as a picker | Saved locally; no polling. Insert never executes. Running is a separate choice. |
| Projects | Implemented | Saved folders with their own workspace, linked commands, and linked snippets. Opens only on request. |
| Docker management | Implemented on this PC and over SSH | Docker CLI with argument arrays; one `docker events` reader leased by visible blocks. Image pull/build, Compose up/down, stats and remote engines are planned. |
| Embedded browser | Optional research | Isolated WebContents; one additional process only when justified by the widget. |

Revisit the runtime only through [ADR 0001](docs/adr/0001-runtime.md). The architecture can be implemented and measured on Electron first.
