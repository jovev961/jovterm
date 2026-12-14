# JovTerm verification

## Browser block (2026-12-14)

`npm run check`, `npm test` (176 tests, 173 passed, 3 skipped, including the new `tests/browser.test.cjs`), `npm run verify:browser` and `npm run verify:widgets` passed. Benchmarks were not run (on request only).

- `tests/browser.test.cjs`: http(s)-only addresses (file, javascript, jov-media, data, about and oversized refused), forwarded chords and in-page keys, bounds clamped to the window, nothing opened while the setting is off, isolated web preferences (own `persist:` partition, no preload, sandbox, context isolation, no Node, no webview), permission and device handlers refusing everything but clipboard writes, invalid ids, duplicate ids and the eight-page cap, blocked navigation and redirects, `window.open` always denied (same view or the system browser), state, failed loads (aborted and subframe failures ignored), key forwarding, focus, cancelled downloads, visibility, zoom bounds, unknown commands ignored, idempotent close, setting off and `stopAll` closing every page, Clear Browsing Data only after confirmation, and the renderer's `browserConfig` and `browserAddress`.
- `npm run verify:browser` (`scripts/browser-verification.cjs`, real Electron with pages on 127.0.0.1): off by default (not in the widget bar or palette, a restored block shows the off state and opens nothing), Turn On from the block, no `window.jov`/`require`/`process` in the page and a separate session, the view placed exactly over the block surface, address field and Back, a `file:` link ignored, `window.open` loaded in place with no new web contents, Notification and geolocation denied, the palette and an open Zoom picker covering the page with its picture, the settings panel moving the page down, splits, a magnified neighbour and a tab switch, Ctrl+Shift+P from inside the page opening the palette, saved config `{ url, zoom }`, a restored block in a hidden tab opening nothing until shown, the setting turned off and on, and 20 open/close cycles (half closed while opening) returning to the baseline web contents count.

Captures in `screenshots/browser/` (the page appears through the block's own page picture, because window captures leave native views out): [off](screenshots/browser/browser-off.png), [page](screenshots/browser/browser-page.png), [palette over a page](screenshots/browser/browser-palette.png), [zoom picker](screenshots/browser/browser-zoom-picker.png), [settings](screenshots/browser/browser-settings.png), [Graphite](screenshots/browser/browser-dark-wide.png), [Porcelain](screenshots/browser/browser-light-wide.png), [Midnight](screenshots/browser/browser-midnight-wide.png) and their `-compact` versions.

Limits: real sites, sign-in flows that need pop-up windows, downloads, HTTP authentication prompts and client certificates were not exercised. Memory per page was not measured; each open page adds renderer processes that `app.getAppMetrics()` counts in the app's process tree.

## Serial block (2026-12-14)

`npm run check`, `npm test` (163 tests, including the new `tests/serial.test.cjs`) and `npm run verify:serial` passed. Benchmarks were not run (on request only).

- `tests/serial.test.cjs`: settings validation (ports, baud bounds, framing, DTR), port listing parse and sort with the helper released, open on `OPEN`, 16 ms output batching, writes, `E` lines as the reason (with PowerShell's "Exception calling" wrapper removed), CLIXML on stderr ignored, duplicate ports and the eight-port limit, the 10 s open timeout, close and `stopAll` without a closed event.
- `scripts/serial-verification.cjs` (`npm run verify:serial`, port listing and bridge replaced by a scripted device in the real service): nothing listed or opened at startup; no-ports state and Refresh; ports sorted with friendly names; no bridge before Connect; Connect with the chosen baud; bare-LF output on new lines; Enter as CR and CR LF; Ctrl+Shift+R connects and does not open twice; output received while the tab is hidden; device loss shown on the status line; Disconnect ends the bridge; a refused port explained in a fresh block; saved settings restored without connecting; close while a port is opening releases it; no `widgetTerminals` left; terminal colors follow the theme.
- The real bridge, run against a port that does not exist, rejected with "Could not open COM250. The port 'COM250' does not exist."; the real helper listed `[]`. Before the `E` line change that message was PowerShell CLIXML.

Captures in `screenshots/serial/`: [no ports](screenshots/serial/serial-no-ports.png), [ready](screenshots/serial/serial-ready.png), [settings](screenshots/serial/serial-settings.png), [Graphite](screenshots/serial/serial-dark-wide.png), [Porcelain](screenshots/serial/serial-light-wide.png), [Midnight](screenshots/serial/serial-midnight-wide.png) and their `-compact` versions, [disconnected](screenshots/serial/serial-disconnected.png) and [refused](screenshots/serial/serial-refused.png).

Limits: this PC has no COM port, so no real device was opened; reading, writing, flow control and DTR on hardware are unverified. Serial over SSH is not supported.

## Docker and monitoring over SSH (2026-12-11)

`npm run check`, `npm test` (155 tests), `npm run verify:remote`, and as regression checks `npm run verify:docker` and `npm run verify:monitoring` passed. Benchmarks were not run (on request only). No ssh process starts until a block on a host is shown.

- `tests/docker.test.cjs`: blocks on a host reach it only through their own lease; listings are kept per engine, so a local id cannot be acted on through the host or the reverse; removals name the host; remote engine failures map to NODAEMON naming the host; one events stream per host, change events carry the engine key, none on password hosts; releasing the last block forgets the engine.
- `tests/ssh-exec.test.cjs`: quoted Docker commands, the tool probe, and `stream` (slot, input, stop once, release).
- `tests/remote-metrics.test.cjs`: the reader script in a real `sh` (bad ids and malformed pids never reach `kill`), the /proc probe, CPU, memory, disk (whole disks only), df, network and hardware parsers, process rows with names holding parentheses and the own-process rule, numbered replies and timeouts, per-host collectors, and ending with snapshot, owner and start-time checks.
- `tests/commands.test.cjs`: the remote container shell's ssh arguments.
- `scripts/remote-verification.cjs` (`npm run verify:remote`, scripted host inside the process): a local Docker block switching to an SSH profile from its connection tool; remote listing, logs, Stop, an outside change arriving through the one events reader, Remove… with a confirmation naming the host; Open Shell opening "api · build-box" with a container context; System Monitor and Process Manager on the same host sharing one reader; ending a user process and End disabled for root's; layout keeping the host and no lease; closing releasing readers, collectors and the host; and a host without Docker or /proc showing that in the block.
- I ran the reader script in Git Bash's `sh` against MSYS `/proc` and against a real process: a stale start time answered `stale`, a matching one ended it.

Captures in `screenshots/ssh-remote/`: [Graphite](screenshots/ssh-remote/remote-blocks-graphite.png), [Porcelain](screenshots/ssh-remote/remote-blocks-porcelain.png), [Midnight](screenshots/ssh-remote/remote-blocks-midnight.png), [Docker detail](screenshots/ssh-remote/docker-graphite.png) and [missing tools](screenshots/ssh-remote/remote-missing-tools.png).

Limits: monitoring needs Linux `/proc` and a POSIX login shell, and shows no GPU; a password-only host asks once per ssh process (the monitor reader, each Docker command) and gets no Docker events reader; Docker contexts and TCP engines are not used, only the `docker` CLI on the host.

## SSH Hosts block (2026-12-11)

`npm run check`, `npm test` (142 tests, including the new `tests/ssh-profiles.test.cjs`), `npm run verify:ssh-hosts`, and, as regression checks for the shared profile helpers, `npm run verify:sftp` and `npm run verify:git-ssh` passed. Benchmarks were not run (on request only). The block starts no process and reads nothing until it is shown; the SSH config is read only when Import is chosen.

- `tests/ssh-profiles.test.cjs`: `sshProfileProblem` (shared by the dialog and the block) accepts host names, IPv4 and IPv6 addresses, aliases, `DOMAIN\user` and ports 1–65535, and refuses option-like hosts (`-oProxyCommand=…`), spaces, names over 48 characters, `user@x` and invalid ports. The OpenSSH config parser keeps the first HostName, User and Port per Host block, splits several aliases on one line, reads `Key=value`, quotes, any keyword case and CRLF, and skips wildcards, negations, Match blocks and option-like aliases. The reader reports a missing file or a folder, strips a BOM and stops at 256 KiB on a whole line.
- `scripts/ssh-hosts-verification.cjs` (`npm run verify:ssh-hosts`, temporary profile and home folder, hosts under `.invalid`) checks: the empty state from the palette; Import from SSH Config listing four aliases with their config details, importing three, and a second import marking them Added; New Profile refusing an option-like host inline without saving; Ctrl+S saving; the SSH dialog listing the same profiles and an edit there reaching the block; unsaved edits holding the selection until a second choice, and Revert; Terminal, Files and Git opening blocks on the host beside the block with an `ssh` context, the row count and the Open on this host list following them, and choosing an entry focusing that block; Home, ArrowDown and Shift+F10 on the list; Duplicate; filtering and the no-match state; Delete… with a native confirmation (Cancel keeps the profile, Delete selects the neighbour); the counts switch and serialization; closing the opened blocks clearing the count; repeated open and close.

Captures in `screenshots/ssh-hosts/`:
- [Graphite](screenshots/ssh-hosts/ssh-hosts-dark-wide.png), [Porcelain](screenshots/ssh-hosts/ssh-hosts-light-wide.png) and [Midnight](screenshots/ssh-hosts/ssh-hosts-midnight-wide.png) at 1280 × 800
- [Graphite](screenshots/ssh-hosts/ssh-hosts-dark-compact.png), [Porcelain](screenshots/ssh-hosts/ssh-hosts-light-compact.png) and [Midnight](screenshots/ssh-hosts/ssh-hosts-midnight-compact.png) at 620 × 560
- [empty](screenshots/ssh-hosts/ssh-hosts-empty.png), [import](screenshots/ssh-hosts/ssh-hosts-import.png), [invalid host](screenshots/ssh-hosts/ssh-hosts-invalid.png), [blocks open on a host](screenshots/ssh-hosts/ssh-hosts-open.png) and [row menu](screenshots/ssh-hosts/ssh-hosts-menu.png)

Limits: Include and Match in the SSH config are not followed. Open blocks keep the profile copy they started with, so renaming or editing a profile does not move them. Blocks in a restored workspace that has not been entered yet are not counted.

## Connection pickers, commands over SSH, copying between this PC and a server (2026-12-11)

`npm run check`, `node --test tests/commands.test.cjs tests/sftp.test.cjs` (18 tests) and `npm run verify:sftp` passed. The full `npm test`, `verify:git`, `verify:widgets` and benchmarks were not run; Explorer and Git now share `showConnectionMenu`, and `verify:sftp` exercises it through Explorer and the Terminal, not through Git.

- `tests/commands.test.cjs`: `remoteCommandLaunch` passes the command as one argument after `--` and the host, refuses control characters, long commands and option-like hosts; `term:start` refuses a command with a container, a multi-line command over SSH and an option-like host; command entries keep a valid SSH profile copy, the block's context follows it, and a restored block keeps its saved host after the library entry changes.
- `tests/sftp.test.cjs`: upload and download of a folder holding a 2.5 MiB file (each 1 MiB chunk at its own offset, which also covers a fix to same-host copies of files over 1 MiB, previously written at offset 0), refusing an existing name, moves that ask (`download-move`, `upload-move`) then recycle locally or delete remotely, refusal of ungranted local paths and of moving the granted folder itself, and Cancel leaving nothing on the server.
- `npm run verify:sftp` adds: Paste Here in the server Explorer uploads a file from a granted local folder; Copy on the server and Paste Here in a local Explorer downloads it over the same ssh process (one launch, the borrowed lease released after); pasting an item from another server is refused with "Copying between two servers is not available yet."; an SSH terminal shows its host chip, the chip opens the shared menu with the host marked, and This PC replaces it with a running local shell.

Captures: [copy to this PC](screenshots/sftp/copy-to-pc.png), [terminal menu](screenshots/sftp/terminal-connection-menu.png), terminal chip in [Graphite](screenshots/sftp/terminal-chip-dark.png), [Porcelain](screenshots/sftp/terminal-chip-light.png) and [Midnight](screenshots/sftp/terminal-chip-midnight.png).

Not verified: a real OpenSSH server (none on this machine), so a command block over SSH was checked only through its argument array, and real large transfers and Cancel during a running copy (the test cancels before the copy starts) were not exercised.

## Git Phase 16: Git over SSH, core slice (2026-12-11)

`npm run check`, `npm test` (the new `tests/ssh-exec.test.cjs`: quoting round trips through a real POSIX shell, command building, remote root ids, the probe, the file helper in `sh`, and a whole Git session through the scripted ssh covering status, versions, a partial commit with the host-side temporary index, push to a bare repository, stash, the refused local-only channels, unleased hosts and watch), `npm run verify:git-ssh`, `npm run verify:git` and `npm run verify:sftp` passed. One `tests/terminal.test.cjs` case (resize of a command that exits immediately) failed once in the full run and passed when run alone; it does not touch this change. Benchmarks were not run.

`scripts/git-ssh-verification.cjs` starts the real main process with a temporary profile and replaces only the ssh executable with `scripts/fake-ssh-git.cjs`, which parses the command the way a POSIX shell would and runs the local git on a repository shown as `/srv/repo`. It checks: the Connection… menu replacing a local block, the remote empty state and folder form (relative paths refused), status, branch and header, the read-only diff, the tree menu without local-only actions, Clone refused, commit and push landing in the bare remote, the Log with Interactive Rebase disabled, no watchers or watch leases, refresh when the window regains focus, the layout keeping the profile and path but no contents, lease release on close, the password hint after real `SSH_ASKPASS` prompts, and an unreachable host with Try Again. No real SSH host was used.

Captures in `screenshots/git-ssh/`: [connection menu](screenshots/git-ssh/connection-menu.png), [empty block](screenshots/git-ssh/remote-empty.png), the Commit view in [Graphite](screenshots/git-ssh/commit-dark.png), [Porcelain](screenshots/git-ssh/commit-light.png) and [Midnight](screenshots/git-ssh/commit-midnight.png), [Log](screenshots/git-ssh/log-dark.png), [password hint](screenshots/git-ssh/password-hint.png) and [unreachable host](screenshots/git-ssh/failed.png).

## Git Phase 15: several repositories and changelists (2026-12-10)

`npm run check`, `npm test` (127 tests), `npm run verify:git` and `npm run verify:widgets` passed. Benchmarks were not run.

- `tests/git.test.cjs`: submodule flags from porcelain v2, the watcher ignore rule for nested object stores, and against temporary repositories `git:status` listing a nested repository and a real submodule in `nested` (the nested folder no longer an unversioned entry), the nested folder resolving to its own repository, and committing a moved submodule pointer.
- `tests/git-widget.test.cjs`: saved changelists keep valid, unique names and paths (each path once, never the default's name, 32 lists at most), and change keys of nested repositories are paths from the block's repository.
- `verify:git`: a workspace with a nested repository (own bare remote) and a detached submodule. It checks repository rows, the `+2` header, the submodule label, and the repository menu (tools made current, its Log shows its own history). It then checks one commit across both repositories (tools first, the submodule pointer recorded), the Push sheet with two repository headings pushing both remotes, Fetch over three repositories, and Update over two with the submodule skipped. For changelists it checks a refused duplicate name, a new list, F6 move, Set Active, a new change joining the active list checked, rename, the layout config holding only names and paths, and delete returning files to Changes. It also checks that one watcher and one lease serve the block with nested repositories present.

Captures: several repositories ([Graphite](screenshots/git/git-multi-repo-dark.png), [Porcelain](screenshots/git/git-multi-repo-light.png), [Midnight](screenshots/git/git-multi-repo-midnight.png)), the [repository menu](screenshots/git/git-repo-menu.png), Push across repositories ([Graphite](screenshots/git/git-push-multi-dark.png), [Porcelain](screenshots/git/git-push-multi-light.png), [Midnight](screenshots/git/git-push-multi-midnight.png)) and changelists ([Graphite](screenshots/git/git-changelists-dark.png), [Porcelain](screenshots/git/git-changelists-light.png), [Midnight](screenshots/git/git-changelists-midnight.png)).

## Push Commits sheet and untracked folder listing (2026-12-10)

`npm run check`, `npm test` (123 tests) and `npm run verify:git` passed. The new `tests/git.test.cjs` cases check `git:push-preview` against a local bare remote: an up-to-date branch with nothing to push, two commits ahead in newest-first order, a branch whose remote branch does not exist yet (marked created, listing every commit on no remote), a named other branch, a refused option-like name and a repository without origin. Another case checks that a new folder's files are listed one by one instead of as a single folder row. `verify:git` now checks that Commit and Push commits first and opens the sheet with `develop→origin/develop`, the new commit on top and its file listed, and that nothing reaches the remote until Push is clicked.

Captures: [Graphite](screenshots/git/git-push-dark.png), [Porcelain](screenshots/git/git-push-light.png) and [Midnight](screenshots/git/git-push-midnight.png).

## Remote files over SFTP and Explorer OS actions (2026-12-10)

`npm run check`, `npm test` (121 tests, including the new `tests/sftp.test.cjs` and `tests/files.test.cjs`), `npm run verify:sftp`, `npm run verify:widgets` and `npm run verify:shell` passed. Benchmarks were not run.

`tests/sftp.test.cjs` runs the real SFTP client and connection pool against an in-process SFTP server over a temporary folder (`scripts/fake-sftp-server.cjs`). It covers remote path and name validation, Windows command-line splitting for the askpass helper, the ssh argument array (`-s`, forwarding off, `-p`/`-l` and `--` before the host), listing, bounded and tail reads, revision-checked saves with a stale refusal and no leftover temporary file, the in-place fallback without `posix-rename@openssh.com`, create, rename, copy, move and delete with confirmations, a refused connection reporting ssh's stderr and freeing its lease, and text printed before SFTP. `tests/files.test.cjs` checks that `fs:reveal` and `fs:open-with` refuse paths outside a grant, non-local paths and folders.

`scripts/sftp-verification.cjs` (`npm run verify:sftp`) starts the real main process with a temporary profile and replaces only the ssh executable with the fake server script, which asks its questions through the real `SSH_ASKPASS` helper, named pipe and renderer dialog. It checks:
- nothing connects before the connection button is used; choosing a profile replaces the block in place
- the host-key prompt (Trust Host) and the password prompt, with the block showing "Waiting for your answer"
- listing `/home/user`, the header chip, one connection and one lease, in all three themes
- no local-only actions in the remote menu; New Folder; Delete with a native confirmation
- pasting an item copied on this PC is refused (replaced on 2026-12-11 by copying between this PC and the server)
- File Viewer opens on the same connection (two leases, one ssh process), saves, and refuses to overwrite a file changed on the server
- the captured layout holds the profile copy and paths, never contents or the password
- closing releases every lease; a restored block waits for Connect and reuses the idle connection
- Connection refused shows ssh's message with Retry; Cancel at the host key and a wrong password fail with OpenSSH's words

Not verified: a real OpenSSH server. This machine has no `sshd`, so Windows OpenSSH's own SSH_ASKPASS launch was exercised only through the same command line the fake ssh uses. Show in File Explorer and Open With… were checked only by unit tests, not by clicking in the app.

Captures in `screenshots/sftp/`: [connection menu](screenshots/sftp/connection-menu.png), [host-key prompt](screenshots/sftp/prompt-host-key-dark.png), [password prompt](screenshots/sftp/prompt-password.png), remote Explorer in [Graphite](screenshots/sftp/explorer-dark.png), [Porcelain](screenshots/sftp/explorer-light.png) and [Midnight](screenshots/sftp/explorer-midnight.png), [Viewer](screenshots/sftp/viewer-dark.png), [stale save](screenshots/sftp/viewer-stale.png), [restored block](screenshots/sftp/restored-connect.png) and [refused connection](screenshots/sftp/failed.png).

## Docker block (2026-12-09)

`npm run check`, `npm test` (112 tests, including `tests/docker.test.cjs`), `npm run verify:docker`, `npm run verify:widgets` and `npm run verify:shell` passed.

`tests/docker.test.cjs` covers:
- row parsing and image references
- option-like ids
- NODAEMON mapping
- confirmation kinds
- the action allow-list and the rule that actions and logs need an item from the latest listing
- removals asking first
- one shared events reader, stopped by the last lease and started again at once after a deliberate stop
- a lease released while the CLI is located starting nothing
- debounced events, and a reader exit reported once without a respawn loop

`scripts/docker-verification.cjs` (`npm run verify:docker`) swaps the service's `which`, `run` and `spawn` for a scripted Docker CLI with a Compose project, paused, exited and untagged items, and an events emitter. It checks:
- nothing runs before a block is shown
- listing, Compose folding, search and the no-match state
- the header summary and details
- logs, including an empty log
- Pause, Resume and Start
- Remove (Cancel, then confirm with Delete); the dialog stub asserts that Cancel is the default
- refresh on an engine event
- the Images view with Alt+2, and image removal by tag
- Show stopped and serialized settings
- Open Shell: a `container` terminal context with `{id, name, shell}`; invalid ids and shells are dropped
- a hidden tab and a minimized window release the lease and stop the reader, and showing the block restarts both
- engine stop → "Docker engine is not running" → Retry → listing and a new reader
- six open/close rounds leave no leases or reader
- the missing-CLI state

Captures in `screenshots/docker/`:
- [Graphite](screenshots/docker/docker-dark-wide.png), [Porcelain](screenshots/docker/docker-light-wide.png) and [Midnight](screenshots/docker/docker-midnight-wide.png) at 1280 × 800
- [Graphite](screenshots/docker/docker-dark-compact.png), [Porcelain](screenshots/docker/docker-light-compact.png) and [Midnight](screenshots/docker/docker-midnight-compact.png) at 700 × 560
- [images](screenshots/docker/docker-images.png), [settings](screenshots/docker/docker-settings.png), [container shell beside the block](screenshots/docker/docker-shell.png), [engine off](screenshots/docker/docker-engine-off.png) and [missing CLI](screenshots/docker/docker-missing.png)

`verify:shell` widget-bar expectations now include Docker. Its background-video step failed three runs in a row with media error 4. In those runs the recorded fixture video comes out at different sizes, so the recording in the renderer is timing-sensitive. The same step then passed in three later runs; on the previous commit it passed once.

Not checked:
- A real Docker engine: Docker Desktop is installed on this PC, but its engine was not running, so the real CLI output, actions and `docker exec` were not exercised.
- The `design-taste-frontend` and `playwright-cli` skills are not installed. The Electron harness drove input and took the captures.

No benchmarks were run (on request only). No Docker process exists until a Docker block is visible.

## Flat tab strip, workspace reorder and middle-click close (2026-12-09)

`npm run check` and `npm run verify:shell` passed. The shell suite now checks:
- moving a workspace (`moveSpace`) reorders `spaces` and the title-bar row, the saved session lists the new order, and moving it back works
- middle-click (`auxclick`, button 1) on a tab and on a workspace reaches `closeTab` and `closeSpace`

Its widget-bar expectations now include the Git block, which they had been missing since the Git block was added.

The captures show the follow-up, in which hover and the selected item are one pill covering the name and close button. They came from a one-off script, not a repository script. It opened three workspaces (accent, teal, amber) and four tabs, with Tide on the selected tab and Moss on an unselected one, and hovered the second tab:
- [Graphite](screenshots/tab-strip-dark.png), [Porcelain](screenshots/tab-strip-light.png), [Midnight](screenshots/tab-strip-midnight.png)
- [drop markers](screenshots/tab-strip-drop.png): after Logs, and before Docs
- [760 × 530](screenshots/tab-strip-compact.png)

Not checked:
- Real pointer drags. The drop handlers call the same `moveSpace` and `moveTab` that the suite checks.
- Forced-colors mode.

No benchmarks were run; heights are unchanged (40 px title, 34 px strip).

## Workspace tabs and attention

`npm run verify:attention` (`scripts/attention-verification.cjs`) intercepts Windows notifications and checks: a bell in a background tab badges the tab and its workspace; an OSC 9 message in another workspace, OSC 777, and a two-part OSC 99 notification produce toasts with the workspace and tab in the title; ConEmu progress (OSC 9;4) does not; a bell in a visible block raises nothing; showing a tab clears its badge; clicking a toast switches workspace, tab, and block; and a pasted `Start-Sleep 11` at a PowerShell prompt reports `finished after 11 s`. Captures: [badges](screenshots/ui/attention-dark.png), [after a long command](screenshots/ui/attention-tabs-dark.png). `tests/notify.test.cjs` covers text cleaning and bounds. Not checked: a real toast on the desktop (intercepted in the suite) and the installed app's Start menu id.

## Widget and popup consistency pass

`npm run check`, `npm test` (28 tests, including `tests/confirm.test.cjs`), `npm run verify:widgets`, and `npm run verify:monitoring` passed on the final code. Both suites were updated for the new DOM: the header gear replaces the monitor Configure button, Wrap and Follow are switches, and failed blocks use `.widget-state`. No benchmarks were run.

`npm run capture:ui` (`scripts/ui-captures.cjs`) opens every widget with fixture files in an isolated profile and writes captures to `screenshots/ui/` for Graphite, Porcelain, and Midnight: `widgets-*` (1280 × 800), `widgets-compact-*` (760 × 530), `widget-settings-*` (all four settings panels open), `widget-states-*` (empty viewer, explorer without access, a block that cannot mount), `file-dialog-*`, `widget-menu-*`, `settings-terminal-*` (with Copy on select), and `ssh-error-*` (inline field error). Inspecting them found and fixed a file dialog that focused Close instead of its field and a Process Manager whose name column collapsed in narrow panes.

Copy on select was checked with real mouse input sent to the window: with the switch off a drag left the clipboard unchanged, and with it on the dragged text replaced it. Right-click paste was checked the same way: off, a right-click left the prompt empty; on, it pasted `echo PASTED` at the prompt without running it, and with a selection it copied the selection and cleared it. Not checked by hand: Shift+right-click inside a program that reads the mouse. Not checked: native confirmation dialogs (the suites stub them) and a screen reader.

## Wave phase 2: commands, snippets, and projects

`npm run check` and `npm test` (17 tests) passed on the final code. `verify:shell` passed once on the final code. A planned series of ten, `verify:widgets`, `verify:monitoring`, and the three benchmark runs after the phase were stopped by low memory on the host and **have not run on the final code**.

`verify:shell` now also runs real PowerShell and Command Prompt commands with quotes, pipes, `&`, variables, and non-ASCII text, and checks exit codes, Ctrl+C, and Run again. It checks widget bar order and cleanup, that inserting a snippet does not run it, the multi-line refusal, project workspaces, linked items, and deletion. After a reload it checks that only a command allowed by the library starts by itself.

Defects found by this work:

- A command that exited before its first output raised `Cannot resize a pty that has already exited` in a blocking dialog. Reproduced in `tests/terminal.test.cjs` and fixed by applying the size after the first output.
- Exited shells leaked memory, a thread, and a console host. Fixed and covered by the same test. See [PERFORMANCE.md](PERFORMANCE.md).
- Closing the app sometimes aborted the process. The phase 1 commit failed this way in 2 of 12 runs, one of them before the suite finished. Its suite with only the new terminal module exited abnormally in 8 of 34 runs, one of them a hang. After the app waits for closed shells before quitting, all 34 runs exited cleanly. The wait took 104 to 248 ms with the window already closed.

One intermittent failure is unexplained. A Phase 1 step that types into a parked shell timed out once in 18 runs of the suite before the exit fix. It did not recur in 12 runs of the phase 1 commit or in 68 runs of that commit's suite with the new terminal module. The suite now prints every terminal's contents on a timeout. One other run failed on a screenshot with `UnknownVizError` from Electron.

| Surface | Captures |
| --- | --- |
| Running command | [Graphite](screenshots/wave/command-running-dark.png), [Porcelain](screenshots/wave/command-running-light.png), [Midnight](screenshots/wave/command-running-midnight.png) |
| Other states | [failed](screenshots/wave/command-failed.png), [waiting](screenshots/wave/command-waiting.png), [compact](screenshots/wave/command-compact.png) |
| Dialogs and menus | [command](screenshots/wave/command-dialog.png), [snippet](screenshots/wave/snippet-dialog.png), [snippet picker](screenshots/wave/snippet-picker.png), [project actions](screenshots/wave/project-options.png) |

The project dialog and menu are captured in all three themes as `project-dialog-*.png` and `project-menu-*.png`. Not checked: WSL commands beyond their arguments, because this PC has only Docker's internal distribution, a snippet into an SSH session, native folder pickers, and a screen reader. The Web Interface Guidelines informed the dialogs. The `design-taste-frontend` and `playwright-cli` skills are not installed, so Electron drove input and captures.

## Wave layout, phases 0 and 1

Run `npm run check`, `npm test`, `npm run verify:shell`, `npm run verify:widgets`, and `npm run verify:monitoring`. All passed on Windows 26200. Suites write captures to `screenshots/wave/` and leave the earlier reference captures untouched.

`verify:shell` drives the real window. It checks automatic placement, that magnifying any of three blocks leaves the position, size, and grid of the others unchanged, restore by shortcut and backdrop, drop previews and swaps, the block launcher, widget bar order and visibility, parked workspaces with a live shell, session restore with a deferred SSH terminal, explicit saves, legacy and invalid layouts, recovery from a corrupt session, and migration of older preferences. A separate manual run quit the app 150 ms after a change and relaunched it with the same tabs and blocks.

`verify:monitoring` timed out on the unmodified code when another window covered the test window, because hidden widgets correctly suspend. The script now disables occlusion detection for itself.

| Theme | Wide | Compact |
| --- | --- | --- |
| Graphite | [1280 × 800](screenshots/wave/shell-dark-wide.png) | [760 × 530](screenshots/wave/shell-dark-compact.png) |
| Porcelain | [1280 × 800](screenshots/wave/shell-light-wide.png) | [760 × 530](screenshots/wave/shell-light-compact.png) |
| Midnight | [1280 × 800](screenshots/wave/shell-midnight-wide.png) | [760 × 530](screenshots/wave/shell-midnight-compact.png) |

Background media: [settings](screenshots/wave/backdrop-settings.png), [Graphite](screenshots/wave/backdrop-dark.png), [Porcelain](screenshots/wave/backdrop-light.png), [Midnight](screenshots/wave/backdrop-midnight.png), [blur](screenshots/wave/backdrop-blur.png), and [tab video](screenshots/wave/backdrop-video.png). Saved backgrounds: [Graphite](screenshots/backgrounds-library-dark.png), [Porcelain](screenshots/backgrounds-library-light.png), [Midnight](screenshots/backgrounds-library-midnight.png), [empty](screenshots/backgrounds-library-empty.png); a scratch Electron run with an isolated profile checked that launch pruning keeps library copies and removes an orphan, that Delete confirms, removes the file and clears the default and tab references, and that All Tabs applies. `tests/backgrounds.test.cjs` covers `background:list` and `background:remove` path validation. `verify:shell` draws a test image and WebM, checks the scheme refuses other paths, per-tab override and hiding, video playback, and release of the media element.

Also captured: [magnified block](screenshots/wave/shell-magnified.png), [launcher](screenshots/wave/shell-launcher.png), [workspaces](screenshots/wave/shell-workspaces.png), [tab background](screenshots/wave/shell-background.png), [tab menu](screenshots/wave/shell-tab-menu.png), and [settings](screenshots/wave/shell-settings.png).

The File Explorer was rebuilt after review against a reference capture supplied by the user, on the same folder and a similar width: [Graphite](screenshots/wave/explorer-dark.png), [Porcelain](screenshots/wave/explorer-light.png), [Midnight](screenshots/wave/explorer-midnight.png), [narrow](screenshots/wave/explorer-narrow.png), [actions](screenshots/wave/explorer-menu.png), [settings](screenshots/wave/explorer-options.png), and [no folder](screenshots/wave/explorer-empty.png). `verify:widgets` uses real mouse and keyboard input for double-click, filtering, Back, sorting, and header alignment.

Default-theme text, accent, and status colors measured at least 5.37:1 against every base surface and tinted header. Accent overrides were measured as the teal and violet tokens. The Web Interface Guidelines skill informed review. The `design-taste-frontend` and `playwright-cli` skills are not installed, so Electron drove input and captures. Native pointer drag, a screen reader, authenticated SSH, and native caption buttons over the new backdrop remain unchecked.

## Phase 5 monitoring

Run `npm run check`, `npm run verify:widgets`, and `npm run verify:monitoring` on Windows. The monitoring suite opens the real panes through the registry and palette, checks nonempty chart paths and a live process table, enables all seven metric groups, and inspects the serialized configuration. It verifies a bounded visible row pool, hierarchy indentation, PID search, keyboard selection, lease sharing, minimize and restore, and last-consumer teardown. A disposable PowerShell process verifies both the Cancel and End Process paths. The test supplies the native dialog response and checks that Cancel is the default, so the image appearance of the system dialog is outside the capture.

| Theme | Live renderer captures |
| --- | --- |
| Graphite | [1200 × 800](screenshots/phase5-dark-wide.png), [760 × 530](screenshots/phase5-dark-compact.png) |
| Porcelain | [1200 × 800](screenshots/phase5-light-wide.png), [760 × 530](screenshots/phase5-light-compact.png) |
| Midnight | [1200 × 800](screenshots/phase5-midnight-wide.png), [760 × 530](screenshots/phase5-midnight-compact.png) |

The repo's Web Interface Guidelines skill and the bundled Warp and Raycast references were used. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable in the installed locations. Electron supplied live UI checks and screenshots. React guidance was inapplicable to the plain JavaScript renderer.

The revised monitoring suite, existing widget suite, and `npm run check` passed. The Windows reference machine supplied live GPU engine utilization and CPU clock speed. It did not expose an identifiable CPU thermal zone, so the temperature field showed a dash. The desktop suites emitted the known node-pty cleanup diagnostic. The existing widget suite refreshed its Phase 4 screenshots while exercising the regression cases. Monitoring benchmark results and the intermittent minimized terminal IPC failure are recorded in [PERFORMANCE.md](PERFORMANCE.md).

## Phase 4 modular workspace

Run `npm run check` and `npm run verify:widgets` on Windows. The isolated Electron suite runs real PTYs and filesystem IPC with deterministic picker results. It checks center-drop identity, keyboard divider resizing, maximize, palette search, explorer settings and watcher activity, preview reopening and wrapping, versioned save and restore, legacy records, unavailable widget placeholders, lazy activation of restored tabs, and disposal. The benchmark additionally drives native terminal input and checks retained sessions and shell PIDs. Performance observations are recorded in [PERFORMANCE.md](PERFORMANCE.md).

Renderer captures were reviewed in [Graphite](screenshots/phase4-dark.png), [Porcelain](screenshots/phase4-light.png), and [Midnight](screenshots/phase4-midnight.png). The suite drives Chromium drag events directly. Native pointer drag and authenticated SSH remain outside this check. The Web Interface Guidelines skill and bundled Raycast and Warp references informed review. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable, so the suite used Electron directly. React is outside this app?s stack.

## Phase 6 visual refinement

The application was launched and inspected before changes. The first implementation was reviewed in a second live capture, including splits, settings, the palette, and a tooltip. The final pass improved settings alignment and footer legibility, narrowed the scrollbar thumb and separator focus treatment, and refined the hooked J mark.

- [Phase 6 baseline](screenshots/phase6-before.png), [first refinement](screenshots/phase6-pass2.png), and [final single terminal](screenshots/phase6-final.png)
- [Final split panes](screenshots/phase6-final-splits.png), [compact window](screenshots/phase6-final-compact.png), and [hover tooltip](screenshots/phase6-final-tooltip.png)
- [Command palette](screenshots/phase6-final-palette.png), [Porcelain settings](screenshots/phase6-final-settings.png), and [Midnight](screenshots/phase6-final-midnight.png)

Chromium reported that the shipped Symbols Nerd Font Mono rendered both previously missing Powerline prompt glyphs. The default single-pane view showed 39 rows at the baseline dimensions, up from 37. The caption overlay reported a 40 px height, and the layout buttons ended at the start of the native caption region. Phase 6 screenshots are renderer captures. The native window capture source was unavailable for the isolated test window.

The final Electron regression run passed terminal I/O, search, tab and split operations, workspace restore, SSH refusal handling, text and image previews, local Git metadata, and both new and legacy settings. It also passed contextual and always-visible pane headers, shell exit and Restart, and tooltip behavior. Across 135 base palette combinations, the lowest measured foreground, muted, or accent contrast was 5.68:1. `npm run check` passed.

An exploratory run returned a Windows exception during shutdown. Both final runs exited normally and the existing node-pty `AttachConsole failed` cleanup diagnostic remained. The native backend was left intact. The local `design-taste-frontend` and `playwright-cli` skills were unavailable. The installed web-design guidelines, bundled Warp and Raycast references, and Electron inspection informed verification.

## Phase 6 File Explorer and File Viewer

`npm run check` and `npm run verify:widgets` passed under the installed Node 22 runner. The Electron suite used an isolated profile, real filesystem IPC and PTYs, and deterministic picker and move/discard confirmation responses. It verified virtual scrolling through 2,500 entries, on-demand tree expansion, dotfile visibility, watcher refresh and suspension, scoped access refusal, competing creates, rename, copy and move, text editing and saving, external-change detection with draft retention and confirmed reload, workspace restoration, exact JSON number formatting, basic XML formatting, safe Markdown rendering, PNG decoding, hex reads, and append-follow on a log above 2 GiB. It also exercised legacy workspace loading and repeated widget creation and disposal. The renderer stayed sandboxed. Test-only background throttling was disabled so the occluded desktop runner could capture frames; the hidden-tab lifecycle was tested separately inside the app.

Both widgets were visually inspected in Electron at 1,350 × 800 with details and source and at 820 × 600 with a tree and editor. The Web Interface Guidelines and bundled Warp reference informed review. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable. Electron renderer captures and native widget automation supplied the visual fallback.

| Theme | Wide | Compact |
| --- | --- | --- |
| Graphite | [Details and source](screenshots/phase6-files-dark-wide.png) | [Tree and editor](screenshots/phase6-files-dark-compact.png) |
| Porcelain | [Details and source](screenshots/phase6-files-light-wide.png) | [Tree and editor](screenshots/phase6-files-light-compact.png) |
| Midnight | [Details and source](screenshots/phase6-files-midnight-wide.png) | [Tree and editor](screenshots/phase6-files-midnight-compact.png) |

Native pointer drag, a screen-reader pass, the Windows Recycle Bin UI, and sustained concurrent terminal/filesystem throughput remain unverified. Hidden-file filtering currently uses dot-prefixed names. Moves use same-volume rename, and recursive copy skips symlinks. Search covers the loaded directory tree and file window. Markdown supports basic headings, lists, quotes, emphasis, and fenced code. See [PERFORMANCE.md](PERFORMANCE.md) for limits and benchmark outcomes.

## Baseline and redesign

The original Electron app used a native title bar, a tab row, a wrapping toolbar, and an outlined terminal pane. Most features shared the same top-level visual weight. Saved workspaces and SSH profiles were accessible through dialogs, and the app had no workspace sidebar or command palette. The PTY startup handler returned before registering output, input, resize, and exit tracking. The redesign restores that event path.

The renderer remains plain JavaScript with xterm.js and node-pty. Electron's caption overlay supplies native window controls. The redesigned shell gives frequent navigation a rail, contextual actions to pane headers, and session metadata to the status bar. The render path still writes PTY output directly to xterm.

| Capture | Evidence |
| --- | --- |
| [Original app](screenshots/before.png) | Existing toolbar, tabs, and pane chrome |
| [Redesigned Windows window](screenshots/after-native.png) | Native caption buttons and integrated tabs |
| [Terminal](screenshots/after.png) and [compact window](screenshots/after-compact.png) | Real PowerShell output, including at 760 × 550 |
| [Split panes](screenshots/after-splits.png) and [workspace sidebar](screenshots/after-workspaces.png) | Multiple tabs, split directions, and saved layout |
| [Command palette](screenshots/after-palette.png), [profile picker](screenshots/after-profiles.png), [tab menu](screenshots/after-tab-menu.png), and [search](screenshots/after-search.png) | Keyboard-accessible transient controls |
| [Settings](screenshots/after-settings.png), [Porcelain](screenshots/after-light.png), and [Midnight](screenshots/after-midnight.png) | Theme and sidebar variations |
| [SSH profile editor](screenshots/after-ssh.png), [file explorer](screenshots/after-files.png), and [Git status](screenshots/after-git.png) | Connection management, file preview, and local branch metadata |

## Functional checks

- `npm run check` passed under Node.js 22. The repository has a syntax-check script and runs directly from source. It has no separate lint, format, type-check, test, or production-build script.
- An isolated Electron run passed PowerShell and Command Prompt input/output, terminal find, profile picker, tab rename and reorder, both split directions, keyboard pane navigation, divider resizing, window resizing, saved workspace restore, and terminal disposal.
- Local explorer navigation and text and PNG preview passed through real IPC. Picker results were supplied by the harness so it could use repeatable files.
- SSH profile save, real OpenSSH launch, connection refusal, and exited state passed against a closed loopback port. Successful authenticated SSH and a general-purpose WSL distribution were unavailable. The only enumerated WSL distribution was Docker Desktop's internal distribution.
- The command palette shortcut, search and keyboard selection, sidebar resizing and visibility shortcuts, distraction-free mode, theme persistence, and loading legacy preferences passed. Saved workspace and SSH profile records persisted through renderer reload.
- The native window capture shows Windows minimize, maximize, and close buttons. Electron reported a 40 px overlay and a separate caption region. Native tooltip presentation and screen-reader output were outside the automated checks.
- Foreground, muted text, and accent tokens met 4.5:1 contrast against the four base surfaces across all built-in theme and accent combinations.

## Performance and shutdown

These measurements are from one Windows machine using an isolated profile with the user's PowerShell startup profile.

| Metric | Observed |
| --- | --- |
| Electron main entry to first terminal text | 993 ms |
| Input to parsed terminal output over five commands | 43–61 ms |
| 1,500-line PowerShell burst to parsed completion marker | 486 ms |
| Longest sampled animation-frame interval during the burst | 17 ms |
| Renderer working set after the functional run | 169 MiB |
| Tracked shell processes remaining after app exit | 0 of 13 |

The original PTY registration defect prevented a comparable baseline for terminal I/O. The measurements cover a short synthetic run. Longer sessions, IME behavior, and memory over time need further measurement. The default node-pty backend emitted an `AttachConsole failed` cleanup diagnostic during the run. All tracked shells had exited by the process check. The bundled alternative ConPTY backend crashed under this workload and was reverted.

The installed accessibility guidelines informed the implementation and review. The bundled design references covered Linear, Raycast, Cursor, and Warp. Wave's workspace documentation informed navigation. The dedicated `awesome-design-md`, `design-taste-frontend`, and `playwright-cli` skills were unavailable locally. The Windows computer-use helper could not connect to its native pipe, so verification used Electron's desktop capture, input, and renderer APIs. React guidance was inapplicable to this plain JavaScript renderer.

`verify:shell` drags both dividers of a stacked column beside a File Explorer and checks that only the blocks touching the held divider change size. Capture: `screenshots/wave/shell-resize.png`.

`verify:git` builds a temporary repository with a local bare remote, opens the Git block from the palette, grants the folder through the picker, and checks the changes tree, default inclusion, mixed group state, a commit of only the checked files (with other staged work left alone), Amend, Commit and Push to the remote, watcher refresh, Rollback, layout serialization without the message, and closing the block. It also selects a 60-line source file with a modified line, an insertion and a deletion and checks the three-change summary, the base label, word highlights, F7 and Shift+F7, inserted rows, wheel steps over either pane moving both panes equally and never more than one step through the insertion, both ends and both tops reached together by wheel and by scrollbar, scroll alignment three rows apart past the insertion, unified mode, folding and expanding, the saved viewer choice, a deleted file, and the stacked, unified fallback in a narrow block. Captures: `screenshots/git/git-{dark,light,midnight}-{wide,split,compact}.png` (wide is the magnified block), `git-diff-unified.png`, `git-choose-folder.png`, `git-after-commit.png`. It then unchecks the inserted function in `src/app.js` with its gutter checkbox, checks the mixed file checkbox and the "2 included" summary, toggles the change with Space, refreshes, commits, and compares `HEAD:src/app.js` with the expected text (modified line and deletion, no insertion) while the file on disk keeps the function; the later Commit and Push then commits the rest. Unified rows in the narrow block carry change checkboxes. Capture: `screenshots/git/git-partial.png`. After the first commit it types into "Your version" through Electron's input path, checks the live diff, the Unsaved label and the close guard, saves with Ctrl+S through the checked write, confirms the watcher refresh keeps the editor, reverts a change with », undoes it with Ctrl+Z, reverts and saves again (the file on disk matches), and checks that collapsing unchanged lines makes the side read-only. Capture: `screenshots/git/git-edit.png`. For Phase 7 a second clone pushes work: Fetch reports one updated reference and the header shows ↓1; Ctrl+T opens Update Project, which merges the new commit while keeping an uncommitted local change; a conflicting update shows the banner with Continue disabled, Abort restores the local commit, and the Git Console lists the fetch, the failed merge and the abort. Captures: `git-update-panel.png`, `git-conflict-banner.png` (Midnight), `git-console.png` (Porcelain). For Phase 10 it merges a local branch that changes one line of `src/merge.js` on each side, makes one more one-sided change on each side, and deletes a file you edited: the banner counts 2 conflicts and the tree says "Both modified" and "Deleted by them"; the deleted file's state also offers Merge…, and Accept Theirs… (stubbed confirmation) removes and stages it. The other file's state names `develop` and `feature/merge`; Merge… opens the view with both one-sided changes applied, the conflict at the base, "1 conflict left · 3 changes", two arrow groups and conflict bands; under 700 px it switches to the narrow layout and between Yours and Theirs. Taking your line resolves the conflict, setting the text back as Ctrl+Z would brings the conflict back and restoring it resolves it again, + appends theirs, a typed edit marks the result Unsaved and registers the close guard, and Apply writes the expected text, leaves no unmerged entries, clears the guard, and lets Continue create the merge commit. Captures: `git-conflict-state.png`, `git-merge-{dark,light,midnight}-wide.png` (magnified block), `git-merge-compact.png`, `git-merge-resolved.png`. `tests/git.test.cjs` covers the unmerged codes, conflict versions with labels for a merge and a rebase (yours is the replayed commit), Accept Theirs on a both-modified and a deleted-by-them file with the confirmation and Cancel, validation, the console entry and Continue, decoding and encoding (UTF-8, BOMs, UTF-16 LE/BE, Windows-1252), and `git:merge-result` (validation, refusal after an outside change, a UTF-16 write that is staged, and an empty result removing a file their side deleted); `tests/git-diff.test.cjs` covers the three-way merge (one-sided, identical, adjacent, shifted, both-added, CRLF, missing final newline, budget fallback), result remapping after edits and pane alignment. `tests/git.test.cjs` covers fetch counting, redaction, merge and rebase updates with autostash, conflict, abort and continue, the missing-upstream message, and cancelling a fetch that waits on a local server that never answers. For Phase 8 it opens the branch popup from the header label and checks the action rows, the current branch, the `fix/` folder and the remote branch; filters by "login" with the match highlighted; opens New Branch with Ctrl+Alt+N, rejects an existing name, creates and checks out `feature/ledger`; lists `develop` under Recent, checks its submenu items and checks it out; stars `release/2.0` (listed first, saved in the layout); and deletes `feature/ledger` through the confirmation. Captures: `git-branches.png`, `git-branches-search.png`, `git-branch-new.png` (Midnight), `git-branch-menu.png` (Porcelain). `tests/git.test.cjs` covers ref parsing, branch names, create, rename, checkout (local, remote tracking, revision), Smart Checkout with a conflicting pop, compare, local delete with the unmerged confirmation, merge, rebase, checkout and rebase, update without checkout, push with upstream setup, remote delete and a new worktree; `tests/git-branches.test.cjs` covers the popup's rows (recent, folders, favourites, search). For Phase 9 it creates a branch commit, a `--no-ff` merge and, with `git fast-import`, a 520-commit branch, then switches to the Log and checks: the Commit view and its tools hide; the merge row carries the current `develop` label and a hollow merge dot with graph lines; the merge's details say "against the first parent" and its file and diff load; clicking and ArrowUp change the selection; text, author (no matches, Clear Filters) and path filters, with the graph hidden while text filters; choosing the 520-commit branch shows "Commits (500+)" and scrolling to the end loads the rest; All branches lists the side commit; the commit menu items; New Tag (label appears); Cherry-pick and Revert (status, HEAD subjects); Reset to the merge in Hard mode through the stubbed confirmation (HEAD restored); Compare with Local listing the edited README with the Your Version diff and Back to Commit; and Alt+0 back to Commit with the view saved. Captures: `git-log-{dark,light,midnight}-{wide,compact}.png`, `git-log-no-matches.png`, `git-log-menu.png`, `git-log-tag.png`, `git-log-reset.png`, `git-log-compare-local.png`. For Phase 11 it commits a 30-line `ledger.txt`, changes two far-apart lines, edits the README and adds an unversioned `draft.txt`, unchecks the first ledger change in the diff, and opens Stash Changes from the palette command: the scope is Checked changes and the unversioned switch is hidden. Stashing "Ledger tweak" leaves only the unchecked change on disk, restores the README, keeps `draft.txt`, and Git's own `stash@{0}:ledger.txt` holds only the checked change. Alt+8 opens Stashes with the entry selected, `stash@{0}` in its row, its details, both files and a "Stashed ·" diff. Pop is refused with "Local changes to ledger.txt would be overwritten" while the unchecked change is on disk, then pops after it is rolled back, leaving the empty state. Stash Changes… from the toolbar defaults to All local changes; with Include unversioned files it clears the working tree, labels the row "unversioned", and the preview shows Changes and Unversioned Files groups with `draft.txt` read from the stash. Enter applies it and keeps it; Apply as New Branch from the row menu checks out `from-stash` with the changes and drops the stash; Drop… (stubbed confirmation) removes one of two stashes and Clear All… the other. The branch popup's action rows now include Stash Changes… and Unstash…. Captures: `git-stash-form.png`, `git-stash-{dark,light,midnight}-{wide,compact}.png` (wide is the magnified block), `git-stash-empty.png`, `git-stash-unversioned.png`, `git-stash-menu.png`. `tests/git.test.cjs` covers stash list parsing, entry and request validation, push with nothing to stash, with a message, with unversioned files and of chosen files, the untracked preview through the third parent, a stale entry refused, apply, pop, apply with Restore index, a conflicting pop that keeps the entry with "Stashed changes" as the other side, Apply as New Branch, Drop and Clear with their confirmations answered and cancelled, and a partial stash (an added, an unversioned and a deleted file plus part of a file) refused after an outside change, stored with Git's three-parent shape, leaving only the left-out part on disk, and popping back after it is committed; the stash listing test also checks the wording and count rule of the two new confirmations. `tests/git.test.cjs` covers log request validation, decorations, name-status parsing, paging, parents and refs, author/text/path/scope/date filters and hash search, commit details for a root commit, a rename and local, revision versions, cherry-pick (clean, conflict, merge refused), revert, reset (soft, refused and accepted hard) and tags; `tests/git-graph.test.cjs` covers linear history, merges, lanes closing, octopus merges, paging continuity and unlisted parents. For Phase 12 it renames `login.txt` to `signin.txt`, commits, and edits it; Show History from the tree menu (which also offers Show Diff with Branch…) opens the Log with the path set, Follow renames pressed and the graph hidden, listing Rename login and Fix login; choosing Fix login selects `login.txt` (its old name); turning Follow off leaves only the rename. Show Diff with Working Tree on `fix/login` in the branch submenu shows "Changes between fix/login (…) and your files" with `signin.txt`. In File Viewer, Annotate shows the first line from Fix login (author Verifier) and the edited line as not committed, the layout does not contain the annotations, clicking the first row opens Fix login in the file's history in the same Git block, and turning Annotate off hides the column. Captures: `git-history-{dark,light,midnight}-{wide,compact}.png`, `git-diff-branch-dark.png`, `git-annotate-{dark,light,midnight}.png` (magnified File Viewer). `tests/git.test.cjs` covers follow-log and blame parsing, follow validation, history across a rename with per-commit names, a branch name as the commit for Compare with Local, blame of committed and uncommitted lines and from a subfolder, blame refusals (untracked, over 1 MiB, binary, outside the repository), and an unwatch that arrives while a watch is still starting (no lease left; this race was found by the annotate captures, which hide the Git block right after showing it). The harness's undo-after-revert check needs the window to have OS focus (Chromium runs editing commands only then); without it the step restores the text and prints a SKIP line. The diff's live recompute after an edit or undo was fixed in this phase (its 150 ms timer cleared itself before flushing, so the diff only caught up on the next refresh). For Phase 13 it commits four ledger files, opens "Interactively Rebase from Here…" from the Log's commit menu, and checks that the plan replaces the history with four picks and Start Rebasing off. Alt+Down moves the first commit below the second, S squashes it (the message pane joins both messages), the joined message is rewritten, R rewords the third commit with a new message, Delete drops the fourth, and the edited plan registers the close guard. Ctrl+Enter rebases: the Log returns, the guard clears, the two newest subjects are the reworded and squashed messages and the dropped file is gone. Undo Commit… on the HEAD row switches to Commit with the message filled, HEAD one commit back and the file staged. Moving an edit above the one it builds on stops on conflicts: the Rebase banner and the status line show it and Abort restores HEAD. Cancelling an edited plan with Escape (stubbed confirmation) leaves no guard and HEAD unchanged. Captures: `git-rebase-{dark,light,midnight}-{wide,compact}.png` (wide is the magnified block; compact asserts the stacked layout), `git-undo-commit.png`, `git-rebase-conflict.png`. `tests/git.test.cjs` covers plan validation and the generated todo (order, reword and squash amends, quoting of a path with a space and an apostrophe, `--no-verify`), a rebase that reorders, squashes with a written message, rewords and drops, a fixup from the root commit, a stale HEAD, local changes refused and then autostashed, merge and detached-HEAD refusals, a conflicting reorder that is aborted and then continued through two stops with the reword applied in between (the helper folder is removed each time), and Undo Commit (staged changes and message, first commit and stale hash refused, the pushed-commit confirmation answered and cancelled). Finally it reads the Git service's counters through a harness-only wrapper of `src/main/git.js` and checks that closing the block releases its watcher, a block in a hidden tab holds none and takes one back when shown, and six open/close rounds (some closed while still loading) leave no watchers, leases, jobs or unsaved-edit registrations. `tests/git-diff.test.cjs` covers the diff engine, chunk signatures, whitespace grouping and composed text. `tests/git.test.cjs` covers the service: argument hardening, request validation, temporary-index partial commits, rollback and delete confirmations, and push upstream setup.

Phase 14 in `verify:git`: the branch popup lists Push All Tags, Manage Remotes… and a folded Tags section; a tag's submenu pushes it to the local bare remote, deletes it there and then locally (stubbed confirmations), checked against the remote with `git tag`. Manage Remotes (from the palette command) adds a remote whose URL holds a token and asserts the token appears nowhere in the page while the masked URL shows; renaming it keeps the stored URL, and Remove deletes it. An unversioned `debug.log` offers Add to .gitignore and Ignore All .log Files; the latter writes `*.log` and the file leaves the tree. A new Git block opened on an empty folder shows Not a Git repository with Create Repository, which creates `.git`; Clone from the palette fills the folder name from the URL, picks the parent through the (stubbed) picker and opens the clone in a new block. The extra blocks are closed before the lifecycle checks, which still find no watchers, leases, jobs or operations. Captures: `git-tags.png`, `git-remotes-{dark,light,midnight}-wide.png`, `git-remotes-compact.png`, `git-ignore-menu.png`, `git-init-empty.png`, `git-clone.png`. `tests/git.test.cjs` covers remote names and URLs (including `ext::` and option-like input), masked listings, tag listing, push (one and all), local and remote delete with declined confirmations, remote add, rename with the URL kept, set URL and remove, init inside and outside a repository, clone into a new and an empty folder, refusal of a full folder, a cancelled clone against a silent server leaving no folder, and `.gitignore` escaping, CRLF preservation, duplicates and a non-file. `tests/git-branches.test.cjs` covers the Tags rows. Run on 2026-12-09: `npm run check`, `npm test` and `npm run verify:git` pass. Two earlier `verify:git` runs that day failed in the diff wheel-scroll check (one wheel step measured as 132 and 260 px), which is unchanged code and passed on the next run; it appears timing-sensitive under load. The stacked Git body now scrolls (`overflow: auto`) instead of drawing over the status line in short blocks.
