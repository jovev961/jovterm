# JovTerm verification

## Wrapper versions in the terminal (2026-12-31)

Issue #150. Plain `gradle` and `mvn` ran the system's version in a project with a wrapper.

- `npm run check` and `npm test` on Windows 11, with a new test: only the wrapper's exact version counts, one downloaded later is found by the next terminal, and a choice or System still wins.
- `npm run verify:loadout` passed on Windows 11. It now types `gradle` in a project's terminal and gets the wrapper's version, and checks what the card and the sheet say about a wrapper that has not downloaded its version. Captures looked at: `screenshots/ui/loadout-chip.png`, `loadout-sheet.png`, `loadout-missing-dark.png`.
- With the variables JovTerm sets, a real PowerShell ran Java 8 and Gradle 2.0 from a wrapper's folder while Gradle 4.1 was the system's. Java 8 and older know `java -version`, not `java --version`.
- Not checked: a real Maven wrapper, macOS and Linux in the running app. No benchmark was run.

## Start App (2026-12-30)

Issue #145. A project's own start commands in its menu and the palette.

- `npm run check`, `npm test` on Windows 11, and new `tests/app-starts.test.cjs`: package managers, Maven and Gradle with and without wrappers for both kinds of shell, modules, Docker Compose, names that try to add words to a command, and broken files.
- `npm run verify:start` (new; passed on Windows 11) in the running app: the menu, a web app through the real npm in its own tab with the project's variables, the live state, a second app, choosing a running one again, starting a stopped one again, a project without a start command, and the saved session. The web app and the Maven wrapper are scripts that print the frameworks' lines. Captures, looked at: `screenshots/ui/start-app-menu-dark.png`, `-light`, `-midnight`, `start-app-live-dark.png`.
- Looking at the captures showed a tooltip over the menu's second row; it was removed and the harness checks for it.
- Not checked: a real Spring Boot project, macOS and Linux in the running app. No benchmark was run.

## Download a missing Java or Node (2026-12-30)

Issue #109, from the Loadout sheet.

- `npm run check`, `npm test` on Windows 11, and new `tests/toolchain-downloads.test.cjs` with a scripted network and the system's `tar`: which build fits, systems without a build, a wrong checksum, wrong sizes, a redirect to another host, to plain HTTP and to another port, archives with paths or links out of their folder, another version, Cancel, one at a time, a version in use, and that every refusal leaves nothing behind. The test with links is skipped on Windows, where making them needs a permission; it runs on Ubuntu in CI.
- `npm run verify:downloads` (new; passed on Windows 11) in the running app with scripted sites: the question and No, progress, Cancel, a damaged file and Try Again, Node with the sheet closed, a new terminal with both, Remove refused and done. Captures, looked at: `screenshots/ui/download-offer-*.png`, `download-progress-*.png`, `download-failed-dark.png`, `download-ready-dark.png`.
- `npm run verify:downloads -- --real` on Windows 11 x64: the real Temurin 17 and Node 22 were downloaded, and `java -version`, `node --version` and `npm --version` ran in a new terminal of the project.
- `npm run verify:loadout` passed.
- Not checked: real downloads on macOS, Linux and ARM, and a network with a proxy. No benchmark was run.

## App started notice (2026-12-30)

Issue #110. An app started in a terminal tells when it is ready and shows as live until it stops.

- `npm run check`, `npm test` on Windows 11, and new `tests/terminal-ready.test.cjs`: 15 samples of startup lines, each whole and cut into pieces of 1, 7 and 64 characters; old logs, builds and similar sentences that must not count; log viewers; the output limit; addresses. The samples follow each framework's format and were written by hand.
- `npm run verify:ready` (new; passed on Windows 11): one notice from a background tab, the live block, tab and island, the end with Ctrl+C, a printed log, a saved command, a scripted SSH shell without prompt reports, and the setting. The apps are scripts that print the frameworks' lines.
- The same harness with real projects (`--project`): Vite 5 and Next.js 14 were each told once with their address.
- `npm run verify:attention` passed. Captures, looked at: `screenshots/ui/ready-block-dark.png`, `-light`, `-midnight`, `ready-tab-*.png`, `ready-settings-dark.png`.
- Not checked: a real Spring Boot app or the other frameworks, a real SSH host, macOS and Linux. No benchmark was run.

## Tabs in their own window (2026-12-30)

Issue #142. A tab dropped outside the window, or moved from its menu, gets a window of its own with its shells still running.

- `npm run check`, the unit tests on Windows 11, and new `tests/tab-windows.test.cjs` (which windows may open, their place on the display, which drops count).
- `npm run verify:tab-windows` (new; passed on Windows 11) in the running app: a drop inside, one without a position and one outside the window; a shell variable that survives the move there and back; real key events, resizing, Split right, the palette, find, a block menu, a message and a tooltip in the second window; no bridge there; the main window beside it and minimized, with timers at full pace; File Viewer kept in the main window; switching workspaces, closing the window, Return, the only tab, closing the tab, the saved session, and closing the main window. Captures, looked at: `screenshots/ui/tab-window-dark.png`, `-light`, `-midnight`, `tab-window-palette.png` and `tab-window-main.png`.
- `npm run verify:terminal`, `verify:loadout`, `verify:shortcuts` and `verify:git` passed after the change.
- Not checked: dragging by hand (the harness sends the event that ends a drag), two monitors with different scaling, blocks other than terminals in the second window, and macOS and Linux. On Wayland a drop may report no position; the menu works there. No benchmark was run.

## Project environments (2026-12-30)

Issue #108. A terminal in a project's folder gets that project's Java, Node, Maven and Gradle; the Loadout sheet chooses them.

- `npm run check` (187 files) and the unit tests on Windows 11. New: `tests/toolchains.test.cjs` (version files, matching, each platform's folders, saved environments, and real shells) and `tests/loadout.test.cjs` (the project a folder belongs to on each platform, the dial, which shells are left alone).
- Real shells: a startup file that sets another `JAVA_HOME` loses to the project in Windows PowerShell and cmd on Windows 11, and in bash, zsh, fish and dash in a Debian container, for interactive shells and saved commands. Two projects ran different versions at the same time.
- `npm run verify:loadout` (new; passed on Windows 11), with a temporary home folder of made-up installations: two projects open at once, a folder inside a project, no chip outside one, the chip's card, the dial by keys, typing and dragging, Use Detected, a refused variable name, saving, an open terminal that keeps its versions, a missing version whose terminal still starts, Rescan after installing it, Cancel, and a saved command. Captures, looked at: `screenshots/ui/loadout-chip.png`, `loadout-sheet.png`, `loadout-dial-dark.png`, `-light`, `-midnight`, `loadout-missing-dark.png`, `-light`, `loadout-effects-subtle.png`, `loadout-effects-off.png` and `loadout-narrow.png`. One of the first runs failed because the harness read an earlier answer still on the screen; it now numbers each question, and passed again alone and beside the unit tests.
- Not checked: Nushell, PowerShell 7 on macOS and Linux, forced colours in the running app, and macOS and Linux in the running app. No benchmark was run.

## Phone access stays connected (2026-12-30)

Issue #139. A paired phone can close the page and come back until JovTerm quits, phone access is turned off or the phone is revoked.

- `node --test tests/share.test.cjs` on Windows 11: 12 passed. New: the cookie's lifetime and its renewal, and Check Again, which keeps the address in use and unpublishes when access is turned off meanwhile.
- The real service and phone page in a phone-sized window on Windows 11, behind a small proxy standing in for Tailscale Serve: closing the page and opening it again showed the same terminal without pairing; an old pairing link opened again did too; after four seconds of 502 answers the stream came back by itself; Back is remembered; Revoke ended the open page at once.
- `npm run verify:share` has new steps for this, not run yet: on Windows it stops at pairing, on `main` too, and it needs zsh.
- Not checked: a real tailnet and Safari on an iPhone (#71). No benchmark was run.

## Editing files in containers (2026-12-25)

Issue #133. File Viewer saves text files in a container; File Explorer creates, renames and deletes there.

- `npm run check` (182 files) and the unit tests on Windows 11: 550 passed, 23 skipped for other systems. New: `tests/container-edit.test.cjs` (what reaches the container, every refusal, the native question, and on Linux the script itself with `sh`, `dash`, `bash` and busybox). Its Linux part was also run in an Alpine container, as root and as a normal user.
- `npm run verify:docker` (extended): saving, a file that changed in the container and is not overwritten, New File, Rename onto a name that exists, Rename, and Delete with Cancel and with Delete. 4 of the last 5 runs passed; in the other a simulated click on a path in the container shell did not land, as in #135. Captures, looked at: `screenshots/docker/container-file-saved.png` and `container-file-changed.png`.
- `npm run verify:remote` (extended; passed): saving a file with an accent in it in a container on an SSH host.
- `npm run verify:sftp`: 4 of 5 runs passed; the other failed as #121 describes.
- With the real Docker engine 29.9.2, on Alpine and Debian: names with spaces, accents and a leading dash; owner, group and mode kept; links and hard links kept; `/etc/hosts`, which cannot be replaced, written in place; a text that arrived cut off and a full disk left the old file alone; a disk that filled up while writing in place kept the whole text in a temporary file and named it; a user without rights was refused; mount points and folders that hold one were not deleted or renamed; a volume, a disk in memory and the container's own layer were told apart.
- A review found, before the merge, that Delete emptied a volume whose path had a space followed by a digit (the mount table was decoded wrongly on Debian) and that Save answered "Saved" when a write failed and the new text was as long as the old. Both were reproduced, fixed and covered by tests, with nine smaller points.
- Known limits: a change within the same second that keeps the size is not noticed, and extended attributes of a saved file can be lost.
- Not checked: a real SSH host, macOS and Linux in the running app. No benchmark was run.

## Copying from a container to this PC (2026-12-25)

Issue #132. File Explorer copies files and folders out of a container with Copy and Paste, by dragging, and with F5 to a local Explorer in the same tab.

- `npm run check` (180 files) and the unit tests on Windows 11: 543 passed, 11 skipped for other systems. New: `tests/tar-stream.test.cjs` (names, limits, links, hard links, damaged and cut-off archives), `tests/container-download.test.cjs` (Replace and Skip, cancel at any moment, waiting for the clean-up before the app quits, a copy that breaks off, refused requests, back-pressure of the CLI's output) and the choice of the other side in `tests/file-transfer.test.cjs`.
- `npm run verify:docker` (extended; passed): the menu, a question before replacing and Skip, a folder with Copy and Paste Here, dragging out, no drop into a container, and Cancel, which stops the CLI and leaves nothing. Captures, looked at: `screenshots/docker/container-copy-menu.png` and `container-copy-running.png`.
- `npm run verify:remote` and `npm run verify:sftp` (its download code moved to a shared file): passed. Neither copies out of a container over SSH; pausing and resuming the ssh stream is covered by `tests/ssh-exec.test.cjs`.
- With the real Docker engine 29.9.2: a folder with links, a hard link, a pipe, names with spaces and accents, a long name and a 40 MB file arrived whole except for the links and the pipe, with the hard link as a file of its own; a link, a pipe, a missing file, names that differ only in case and a name with a colon were refused with nothing left behind; Cancel worked. A warm copy of 40 MB took 0.5 s; the first read of that file took Docker 6.5 s by itself.
- Not checked: a real SSH host, macOS and Linux in the running app. No benchmark was run.

## Paths in container shells (2026-12-25)

The container part of issue #47. Ctrl+click on an absolute path in a container shell opens it in that container.

- `npm run check` (176 files) and the unit tests (510 passed, 10 skipped for other systems) on Windows 11.
- `npm run verify:docker` (extended; passed) with real mouse events in a container shell: a file with a line number (its path wraps to a second row), a folder, a path that does not exist and a relative path. Capture, looked at: `screenshots/docker/container-path-menu.png`.
- `npm run verify:remote` (extended; passed): the same menu for a container on an SSH host, and the look inside it releases its connection.
- `npm run verify:terminal` passed in 6 of 16 runs since the container files change, and in 7 of 11 on the code before it, partly run in turn. The same two failures came up on both: a command typed ahead that kept the old folder, and a click that did not land (#135). Every step passed in the green runs. The harness now prints what it saw when no menu opens.
- Fixed in the harness: the step for container suggestions waited for a focus event, which a window behind another one never gets.
- Not checked: a real SSH host, macOS and Linux in the running app. No benchmark was run.

## Files in containers, view only (2026-12-25)

Issue #55. Browse Files in the Docker block opens File Explorer on a running container, and its files open in File Viewer.

- `npm run check` (176 files) and the unit tests (510 passed, 10 skipped for other systems) on Windows 11. `tests/container-files.test.cjs`: the helper's replies, odd and forged names, truncation, path and container checks, argument arrays, reading small, large, binary, image and UTF-16 files, error codes, the saved config and its context. Five of its tests run the real helper with the system's `sh`, `dash`, `bash` and busybox; they skip on Windows (no POSIX shell) and macOS (another `stat`), so Linux in the pull request checks runs them.
- Fixed on the way: UTF-16 files, local ones too, opened as garbled Windows-1252 text, because the decoder was asked for a name it does not know. New test in `tests/files.test.cjs`.
- `npm run verify:docker` and `npm run verify:remote` (extended; passed) with a scripted container (`scripts/container-tree.cjs`): the working folder, a link to a folder, a missing folder, a read-only Viewer, no reads while hidden, the stopped, missing and no-shell states with Retry, and on an SSH host nothing read before Connect. Captures, looked at: `screenshots/docker/container-files-dark.png`, `-light`, `-midnight` and `-stopped`, `screenshots/ssh-remote/remote-container-files.png`.
- With the real Docker engine 29.9.2 and temporary Alpine and Debian slim containers, since removed: names with quotes, spaces and a leading dash, links, a FIFO, `/dev/zero`, a folder of 10,050 files, both ends of a 9 MB file, a user without permission, a stopped and a paused container, one without a shell and one that does not exist. A call takes about 0.2 s.
- `npm run verify:widgets`, `verify:terminal`, `verify:sftp` and `verify:git` passed. `verify:sftp` failed in some runs at the step of #121. `verify:terminal` passed in two of four runs; it fails the same way on the code before this change (#135).
- In a narrow block the container's name leaves little room for the path, as a server's name does.
- Not checked: a real SSH host, macOS and Linux in the running app. No benchmark was run.

## New Docker context (2026-12-25)

Issue #93. New Docker Context… in the Docker block's connection menu adds a context to the Docker CLI on this computer and moves the block to it.

- `npm run check` (173 files) and the unit tests (496 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/docker.test.cjs`: which addresses and names are accepted, a password in an address refused, the quoting of `--docker`, certificate files only from the native picker, errors that name their field, Docker 29's wording for an engine that is off, a local user without permission told apart from it, and a build step that finds no engine kept as a failed build with its log.
- `npm run verify:docker` (extended; passed) against its scripted Docker CLI: the note under the address, the certificate rows only for TCP, a mistake shown at its field, the created context in the menu, and no certificate path in saved settings. Captures, looked at: `screenshots/docker/docker-context-new-dark.png`, `-light`, `-midnight` and `-error`.
- With the real Docker CLI 29.9.2 on Windows and a temporary `DOCKER_CONFIG`: contexts for `tcp://` with a CA, certificate and key (one file name with a space, a comma and `=`), `ssh://`, `npipe://` and `unix://` addresses with commas, spaces and `=` read back exactly as given; a name that exists and a missing file report Docker's own message.
- Not checked: a connection to a real TLS engine, macOS and Linux in the running app. No benchmark was run.

## Saved commands on a Docker context (2026-12-25)

Issue #94. Run on in the saved command sheet lists the Docker CLI's contexts after the SSH profiles; the command runs with `docker --context <name> exec` in the container named there. New Command… in the Docker block also works on a context.

- Fixed on the way: a restored command block took its container from the library entry while its saved context named the old one, so it refused to open after the entry had moved. It now stays in the container it was opened on, as it already did for the host.
- `npm run check` (172 files) and the unit tests (492 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/commands.test.cjs`: the context in an entry, its reference and its arguments, a refused name, never together with an SSH host, a restored block that waits unless its library entry allows running, and the fixed case above.
- `npm run verify:docker` (extended; passed) against its scripted Docker CLI: New Command… on a context, the contexts in Run on, container suggestions from that engine, the message for a missing container name, and the saved entry. Captures, looked at: `screenshots/docker/docker-context-command.png` and `docker-context-command-error.png`.
- Not checked: a real remote engine, macOS and Linux in the running app. No benchmark was run.

## Notifications for long jobs (2026-12-25)

Issue #84. A Git or Docker job, or a copy to or from a server, that ran at least as long as Settings → Terminal → Long commands and jobs says and ends out of sight raises attention like a long command: a badge, and one Windows notification unless notifications are off.

- `npm run check` (172 files) and `npm test` (490 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/motion.test.cjs`: a job tells once how it ended and how long it ran, a cancelled one says nothing, and the time set in Settings (or Off) decides.
- `npm run verify:attention` (extended; passed): a job that ends while the window is in the background notifies once, also when its block is on screen; a short job and a cancelled one do not; with notifications off only the badge shows. Notifications are intercepted, and the page is told that it has no focus.
- Not checked: a real notification on the desktop, macOS and Linux in the running app. No benchmark was run.

## The new look: block settings, status line actions and the last leftovers (2026-12-25)

The last slice of issue #106.

- What changed: space instead of lines between the rows of a block's settings panel, and a plain label over grouped options in place of small capitals; an action in the status line (Open, Show in Folder, Retry) is a small shared key and Cancel there is quiet; Revoke in Settings → Phone uses the danger colour.
- `npm run check` (172 files) and `npm test` (488 passed, 5 skipped for other systems) on Windows 11. New test in `tests/controls.test.cjs`, "no block paints its own labelled button": every rule in `style.css` whose selector names a labelled button and sets a fill, a border or a shadow must be a shared control, a part of the window, or one of four things that are not push buttons (column names, a file tab's label, Jira's chooser and its status lozenge). It also checks the status line's keys, the settings rows and Revoke.
- Every harness of the issue's blocks passed on this branch, one at a time: `verify:widgets`, `verify:shortcuts`, `verify:github`, `verify:git`, `verify:git-ssh`, `verify:sftp`, `verify:docker`, `verify:remote`, `verify:jira`, `verify:monitoring` (with a new check and picture of the settings panel), `verify:network`, `verify:ssh-hosts`, `verify:serial` and `verify:browser`.
- Effects Subtle: `npm run capture:look -- <harness> <folder> effects=subtle` passed for `widget`, `github`, `docker`, `jira`, `network` and `ssh-hosts`, and their pictures were looked at. Effects Off and forced colours with reduced motion were run per block in the entries below.
- Captures, looked at: the harnesses rewrote their folders under `screenshots/`; `screenshots/ui-signal/monitor-settings.png` is new; `screenshots/look-finish/` holds four `-before` pictures and three in Effects Subtle (`-subtle`).
- Issue #106's "Done when" list: every screen uses the shared controls and the new test guards it; checked in Graphite, Porcelain and Midnight, with Effects Full, Subtle and Off, emulated reduced motion and forced colours, and narrow blocks; text and fill pairs added by these slices are at least 4.5:1 in the unit tests; `docs/DESIGN.md` describes the look, and before and after pictures are in `screenshots/`.
- Not checked: macOS and Linux in the running app (the pull request checks run the unit tests on Windows and Ubuntu; the macOS runner is switched off in the repository's settings), a real high contrast theme of the system, a screen reader, a walk through every block by keyboard alone (the harnesses drive keys for lists, tabs and dialogs), System Monitor and Process Manager in forced colours, and Effects Subtle for the blocks not named above. No benchmark was run.

## SSH Hosts, Serial and Browser in the new look (2026-12-25)

The twelfth slice of issue #106.

- `npm run check` (172 files) and `npm test` (487 passed, 5 skipped for other systems) on Windows 11. New test in `tests/controls.test.cjs`: the chosen host shares the key rule and is outlined in forced colours; no SSH Hosts, Serial or Browser rule keeps a selection fill or a field fill, and the rules for their icon buttons, selects, address and Find field set no colours; the address bar is in the shared field rule and the ssh command's copy button in the shared icon rule; the section heading is no longer capitals; Cancel is quiet, Clear Browsing Data… is a danger key, and Save and Terminal share one main button.
- `npm run verify:ssh-hosts`, `npm run verify:serial` and `npm run verify:browser` passed, with new checks: a quiet Cancel beside Import, Save as the only main button while a profile has changes and Terminal once it is saved, the address as a 24 px well, and Clear Browsing Data… as a danger key.
- `npm run capture:look -- <harness> <folder> effects=off` and `… forced reduced` passed for all three.
- Captures, looked at: `screenshots/ssh-hosts/`, `screenshots/serial/` and `screenshots/browser/` (rewritten by the harnesses), and in `screenshots/hosts-look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: a real SSH host, a real serial device, Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## System Monitor, Process Manager and Network in the new look (2026-12-25)

The eleventh slice of issue #106. System Monitor keeps its cards and their separating lines; only the card label changed.

- `npm run check` (172 files) and `npm test` (486 passed, 5 skipped for other systems) on Windows 11. New test in `tests/controls.test.cjs`: the chosen process or connection shares the key rule and is outlined in forced colours; no Process Manager, System Monitor or Network rule keeps a selection fill or a field fill; column names take the text colour when sorted or pointed at, without a fill; card labels are no longer capitals; Cancel is quiet.
- `npm run verify:monitoring`, `npm run verify:network` and `npm run verify:remote` passed.
- `npm run capture:look -- monitoring <folder> effects=off` passed, and `npm run capture:look -- network <folder> effects=off` and `… forced reduced` passed.
- The monitoring harness cannot run with forced colours or reduced motion emulated: it waits for the chart to glide to a new sample, and the app stops that glide on purpose in both. So Process Manager and System Monitor have no forced colours pictures; Network's Ports and Connections use the same table, and their chosen row was looked at in forced colours.
- Captures, looked at: `screenshots/wave/monitoring-*`, `screenshots/ui-signal/monitor-*`, `screenshots/network/` and `screenshots/ssh-remote/` (rewritten by the harnesses), and in `screenshots/monitor-network-look/` four `-before` pictures, three with Effects Off (`-off`) and three of Network in forced colours (`-forced`).
- Not checked: Process Manager and System Monitor in forced colours, Effects Subtle by eye, macOS and Linux in the running app, a real SSH host, a real high contrast theme, and a screen reader. No benchmark was run.

## Jira block in the new look (2026-12-25)

The tenth slice of issue #106: the board, the lists' choosers, the work item view, the composer, the image viewer and New Work Item. The list rows changed with the GitHub slice.

- `npm run check` (172 files) and `npm test` (485 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/controls.test.cjs`: the chosen choice and the open card share the key rule and are outlined in forced colours; no Jira rule keeps a selection fill or a field fill, and the toggle, Assign and file chip rules set no colours; the JQL row, board bar and detail bar hold keys in both copies of the key rule, with avatars and the status lozenge left out; the detail and image viewer bars hold the shared icon buttons; the choosers and the composer are wells; Cancel and Close are quiet and Search is no longer a main button; text keeps 4.5:1 on a chosen choice and in a chooser in every theme.
- `npm run verify:jira` passed.
- `npm run capture:look -- jira <folder> effects=off` and `… forced reduced` passed.
- Captures, looked at: `screenshots/jira/` (rewritten by the harness), and in `screenshots/jira/look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: a real Atlassian sign-in, Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## Docker block in the new look (2026-12-25)

The ninth slice of issue #106: the Docker lists, details, logs and the Pull, Build and New Volume / Network bars.

- `npm run check` (172 files) and `npm test` (483 passed, 5 skipped for other systems) on Windows 11. New test in `tests/controls.test.cjs`: the chosen row shares the key rule and is outlined in forced colours; no Docker rule keeps a selection fill, a field fill or colours for an icon button, select, input or the build arguments; the logs header, Pull bar and Build row hold the shared icon buttons, and the Build row shows pressed ones; Cancel is quiet, the Prune buttons are danger keys, and Pull and Build share one main button.
- `npm run verify:docker` passed, with new checks that a running pull shows a quiet Cancel and that the three Prune buttons are danger keys. `npm run verify:remote` passed.
- `npm run capture:look -- docker <folder> effects=off` and `… forced reduced` passed.
- Captures, looked at: `screenshots/docker/` and `screenshots/ssh-remote/` (rewritten by the harnesses), and in `screenshots/docker/look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: a real Docker engine, Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## File Explorer, File Viewer tabs and Quick Open in the new look (2026-12-25)

The eighth slice of issue #106: the Explorer's location, filter and column headers, File Viewer's file tabs, Quick Open, the SSH prompt and Transfer Files.

- `npm run check` (172 files) and `npm test` (482 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/controls.test.cjs`: the chosen file tab and Quick Open row share the key rule and are outlined in forced colours; no Explorer, file tab, column, Quick Open or SSH prompt rule keeps a selection fill or a field fill; the folder path is a well through the shared rule and the filter is built with `uiSearch`; a tab's name, folder and dirty dot keep their contrast on the chosen tab in every theme.
- `npm run verify:widgets` passed, with a new check that the filter is the shared search field and that its clear button empties it, and a new capture `screenshots/ui/explorer-filter.png`. `npm run verify:sftp` passed in four runs of seven. It fails now and then at its Viewer step, after a listing reports "The item no longer exists on the server"; five runs on the code before this slice gave four passes and the same failure once, so it is not from this slice. Filed as #121.
- `npm run capture:look -- widget <folder> effects=off` and `… forced reduced` passed.
- Captures, looked at: `screenshots/wave/files-*.png`, `screenshots/ui/file-tabs-*.png`, `screenshots/ui/quick-open-*.png`, `screenshots/ui/explorer-filter.png` and `screenshots/sftp/` (rewritten by the harnesses), and in `screenshots/files-look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: the SFTP harness with Effects Off or forced colours, Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. The Cancel in a block's status line (a running copy) is still a small bordered button; it is part of the last slice. No benchmark was run.

## Git block in the new look (2026-12-25)

The seventh slice of issue #106: Commit, Log, Stashes, the diff and merge bars, the branch popup, rebase, remotes and Push Commits.

- `npm run check` (172 files) and `npm test` (480 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/controls.test.cjs`: the chosen commit, branch, file and pushed commit share the key rule and are outlined in forced colours, while the changes tree keeps its accent fill; no Git rule keeps a selection fill, a field fill or colours for an icon button, select or input; the filter row, diff bar, commit area, rebase rows and forms hold wells; every Cancel and Close is quiet, Drop… and Abort… are danger keys, Amend is a switch; file state colours keep 4.5:1 and graph lines 3:1 on a chosen row in every theme.
- `npm run verify:git` passed, with new checks that Commit stops being the main button while the Update panel shows Update, that Cancel is quiet there and that Amend is a switch. `npm run verify:git-ssh` passed.
- `npm run capture:look -- git <folder> effects=off` and `… forced reduced` passed: the Git harness with Effects Off, and with forced colours and reduced motion emulated.
- Found and fixed on the way: on a chosen row an unversioned file name (terminal red) and the faded commit hash fell under 4.5:1 in Graphite and Midnight; they now use `--danger` and `--muted` there.
- Captures, looked at: `screenshots/git/` (rewritten by the harness), and in `screenshots/git/look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. A conflicted file's Merge… stays a main button beside Commit. No benchmark was run.

## GitHub block in the new look (2026-12-25)

The sixth slice of issue #106. The chosen row of a list becomes a raised key, in one shared rule that later blocks add their rows to. The Jira lists use the same rows, so they change with it.

- `npm run check` (172 files) and `npm test` (478 passed, 5 skipped for other systems) on Windows 11. New tests in `tests/controls.test.cjs`: the chosen pull request, changed file and job share the key rule and are outlined in forced colours; no GitHub rule keeps a selection fill, a field fill or colours for an icon button or select; every Cancel and Close of the block is quiet; state glyphs keep 3:1 and text 4.5:1 on the chosen row in every theme.
- `npm run verify:github` passed. It now also checks that Review… stops being the main button while a comment box or the review sheet shows its own, that Cancel is quiet, and that the chosen job is pressed. `npm run verify:jira` passed.
- `npm run capture:look` is new (`scripts/look-captures.cjs`): it runs a harness unchanged in another look and writes its pictures to another folder, for example `npm run capture:look -- github screenshots/github/look effects=off`. Options: `effects=off|subtle|full`, `forced` (forced colours) and `reduced` (reduced motion), the last two emulated through the DevTools protocol. The GitHub harness passed with Effects Off, and with forced colours and reduced motion.
- Found and fixed on the way: in a block under 720 px the changed-file select of Files changed drew its text at the top and its arrow at the bottom.
- Captures, looked at: `screenshots/github/` (rewritten by the harness, with the new `github-job-log.png`), and in `screenshots/github/look/` four `-before` pictures, three with Effects Off (`-off`) and three in forced colours (`-forced`).
- Not checked: Effects Subtle by eye, a real GitHub sign-in (#77), macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## Terminal: command cards, Find and header controls (2026-12-24)

The fifth slice of issue #106.

- `npm run check` (171 files) and `npm test` (473 passed, 5 skipped for other systems) on Windows 11. New tests: contrast of the Find result, the card labels, the sticky line and the card buttons in every theme; Run, Restart and Connect as shared, undimmed keys; the card of a shell that has ended. The test that keeps Signal styles behind Effects now covers every gated block, not only the first.
- `npm run verify:terminal`, `verify:serial`, `verify:shortcuts` and `verify:sftp` passed. With three harnesses running at once, `verify:sftp` failed once and `verify:shortcuts` passed its checks but ended with exit code 127; both passed when run again.
- With real keys: Tab through Find (field, Clear Search, Previous, Next, Close), and Escape, which closes it and returns the focus to the terminal. Clear Search keeps the focus in the field.
- Effects Full, Subtle and Off, reduced motion and forced colours (both emulated), and a 620 × 560 window.
- Found and fixed on the way: after a shell ended, its last command kept the light of a running one; in a narrow block Restart covered the block's name; the accent icons in block titles, search fields and the Type in Several Blocks sheet were too pale in forced colours; "Choose at least two blocks." was shown in the colour of success.
- Captures, looked at: `screenshots/terminal/`, with `-before` for four of them. The `terminal-*` pictures in `screenshots/ui/` still show the old look.
- Not checked: Find over a real background image, macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## Launchpad and overview (2026-12-24)

The fourth slice of issue #106: launchpad tiles and overview cards are shared keys.

- `npm run check` (171 files) and the unit tests (474 passed, 5 skipped for other systems) on Windows 11. New tests: both screens take the shared key with and without Effects; text and icon contrast on them in every tone, theme and accent; only the default shell is a main tile.
- In the running app with real keys: on the launchpad, arrows, Home, End, Enter and 2, with the new block taking the launchpad's place; in the overview, Ctrl+Shift+O with focus on the current card, Down into another workspace, Escape, and Enter on another tab's card. With reduced motion emulated, no tile is animated.
- `npm run verify:shell` stops at its background video step, as on `main` (#115). Its overview steps come before that and passed; the steps after it did not run.
- Found and fixed on the way: in forced colours the icons kept their pale theme colours, and focus did not show on the current tab's card.
- Captures, looked at: `screenshots/launchpad-overview/`, with `-before` for four of them. They cover the three themes, pointer, focus, Effects Off, a 760 × 530 window, forced colours (emulated) and a background image. Older captures still show the old tiles and cards.
- Not checked: the shorter entrance under Effects Subtle by eye, macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## Settings, dialogs, menus and palette (2026-12-24)

The third slice of issue #106. It also adds the quiet button for Cancel and Close, which the first slice had left out of the draft's controls.

- `npm run check` (171 files) and `npm test` (471 passed, 5 skipped for other systems) on Windows 11. New tests: contrast of details on a selected row, Settings categories, a pressed quiet button and a menu's current choice in every theme and accent; quiet Cancel and Close in every dialog footer in `index.html`; one shared sliding key for Settings and the palette scopes.
- `npm run verify:shortcuts`, `verify:ssh-hosts`, `verify:git`, `verify:github` and `verify:docker` passed. `npm run verify:shell` stops at its background video step, as on `main` (#115); the steps after it did not run.
- With real keys at 760 × 530: Tab and Shift+Tab through Settings (the pinned title and Close never cover the focused control), Escape back to the control that opened it, Tab and Shift+Tab through the palette scopes with the focus in the search field, and arrows and Escape in a tab menu.
- Effects Full, Subtle and Off, reduced motion and forced colours (both emulated), and a 760 × 530 window.
- Found and fixed on the way: a path beside a menu's current choice fell to 3.6:1 under the pointer, and the chosen Settings category's icon was too pale in forced colours.
- Captures, looked at: `screenshots/sheets/`, with `-before` for four of them. Push Commits shows sample commits. Other reference captures still show the old dialogs.
- Not checked: macOS and Linux in the running app (including the macOS-only Permissions page), a real high contrast theme, and a screen reader. No benchmark was run.

## Window frame (2026-12-23)

The second slice of issue #106: workspace and tab rows, command center, activity island, header chips, widget bar and status bar. It also dims the native caption buttons behind dialogs (#111) and gives the Git views their room in a narrow header (#113).

- `npm run check` (171 files) and the unit tests (470 passed, 5 skipped for other systems) on Windows 11. `tests/git.test.cjs` failed once while two apps were running and passed alone. New tests: the caption colours for no, one and two open dialogs; 4.5:1 text on a selected tab and 3:1 for every workspace and tab colour in every theme; the selection key when another workspace's tabs are hidden in the row.
- `npm run verify:git` (extended: a narrow header cuts off no view), `verify:git-ssh`, `verify:docker`, `verify:github`, `verify:jira`, `verify:ssh-hosts`, `verify:serial`, `verify:shortcuts`, `verify:attention`, `verify:widgets`, `verify:monitoring` and `verify:terminal` passed. Under load, `verify:git` failed twice at different steps and `verify:terminal` once; each passed when run again.
- `npm run verify:shell` fails at its background video step, on `main` as well: the harness's own WebM file does not open. Everything after that step passed in a temporary copy without it. Its list of widgets lacked `claude`; fixed.
- Caption buttons, from real window screenshots in all three themes: one dialog, two stacked, the palette, each closed again, a theme change made in Settings, and a dialog removed as it closes. The strip is within one step per colour channel of the page beside it.
- With real keys and mouse: arrows and Alt+Right in the tab row, arrows in the workspace row, and dragging a tab and a workspace to the end of their rows.
- Effects Full, Subtle and Off, reduced motion and forced colours (both emulated), and a background image. Rows, headers, blocks and bars measure the same as before, except the Git header's views and, in forced colours, open widget-bar items (2 px taller).
- Found and fixed on the way: with Effects on, the sliding selection could disappear once several workspaces were open; the widget bar's items sat off centre in the floating bar.
- Captures, looked at: `screenshots/frame/`, with `-before` for four of them. Other reference captures still show the old frame.
- Not checked: macOS and Linux in the running app, a real high contrast theme, and a screen reader. No benchmark was run.

## Shared controls (2026-12-23)

The first slice of issue #106: buttons, tabs, dropdowns, fields, switches and the shared search field.

- `npm run check` (171 files) and `npm test` (467 passed, 5 skipped for other systems) on Windows 11. `tests/controls.test.cjs` covers clearing and joining the search field, that every block uses it, and 4.5:1 text contrast from the tokens in every theme and accent.
- `npm run verify:github`, `verify:docker`, `verify:jira`, `verify:network`, `verify:ssh-hosts`, `verify:shortcuts`, `verify:git`, `verify:serial` and `verify:browser` passed. `verify:network` and `verify:shortcuts` each failed once while several harnesses ran at the same time, and passed when run again.
- Measured from the running app's pixels in all three themes: a main, plain and dangerous button at rest, under the pointer and pressed. The lowest contrast is 4.73:1 (a dangerous button at rest in Midnight).
- With real keys: arrows and Home in the tabs, Clear Search (keeps the focus and restores the list), Tab and Shift+Tab through the filter and search, and the dropdown with Space and Escape.
- Effects Full, Subtle and Off, reduced motion and forced colours (both emulated) in the running app. Block headers stay 30 px and other controls keep their size; tabs are up to 19 px wider because their text is larger.
- A read-only review found buttons and fields the shared rules had missed (merge bar, conflict banner, branch forms, serial selects, log and preview notices); fixed.
- Captures, looked at: `screenshots/controls/`, with `-before` for four of them. Other reference captures still show the old controls.
- Not checked: macOS and Linux in the running app, a real high contrast theme, a screen reader, a narrow window in every block. No benchmark was run.

## Transfer Files (2026-12-23)

- `npm run check` (170 files) and `npm test` (463 passed, 5 skipped for other systems) on Windows 11. `tests/sftp.test.cjs` covers Replace and Skip for uploads and downloads, with and without `posix-rename`, a replacement cancelled partway (old file kept, no temporary file left), refused folders, replacing between two servers, and dropped items without a grant and through a link; `tests/file-transfer.test.cjs` covers the selection and the summary.
- `npm run verify:sftp` (extended; passed) against the scripted server: the view opens left and right over the open connection, two files dropped on the list, a drop on a folder, a drop that would do nothing, F5 with Skip and Replace, a batch with one failure, a file outside every grant dropped on the server side and refused on the This PC side, and Cancel during a batch. Drags are synthetic events, and the dropped file is a chosen `File` with a real path.
- `npm run verify:ssh-hosts`, `verify:shortcuts` and `verify:widgets` passed.
- Captures, looked at: `screenshots/sftp/transfer-{dark,light,midnight}.png`, `transfer-menu.png` and `transfer-progress.png` (the file field at its foot belongs to the harness).
- Not checked: a real drag from Windows Explorer or Finder, a real OpenSSH server, macOS and Linux in the running app, and a screen reader. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` and `web-design-guidelines` were used.

## File tabs in File Viewer (2026-12-23)

- `npm run check` (168 files) and `npm test` (457 passed, 5 skipped for other systems) on Windows 11. `tests/file-tabs.test.cjs` covers old layouts, invalid, repeated and over-limit lists, the file selected after closing, and folders beside equal names, with Windows, macOS and Linux paths.
- `npm run verify:widgets` (extended; passed) with real keys and mouse: Quick Open adds a tab and keeps unsaved edits, Ctrl+Page Up and Page Down switch, undo survives a switch, a save that ends after a switch lands in its own file, a change on disk to a background file shows when it is selected, middle-click on an unsaved file with Cancel and Discard, Explorer opens into the existing viewer and Open in New Block does not, a saved layout restores its tabs and holds no text, arrows and Delete in the strip, and Ctrl+W on the last file.
- `npm run verify:sftp` (extended: a second server file opens as a tab over the same lease), `verify:terminal`, `verify:shortcuts` and `verify:git` passed.
- The captures showed the Markdown icon as a solid block in the strip; fixed.
- Captures, looked at: `screenshots/ui/file-tabs-{dark,light,midnight}.png` and `-compact`.
- Not checked: macOS and Linux in the running app, a screen reader, forced colours. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` was used.

## Quick Open in File Viewer (2026-12-22)

- `npm run check` (161 files) and `npm test` (446 passed, 5 skipped for other systems) on Windows 11. `tests/files.test.cjs` covers nearest-first order, skipped folders, a link out of the folder, both limits, cancelling, one search per lease and a location without a grant; `tests/file-quick-open.test.cjs` covers matching and ranking with both path separators.
- `npm run verify:widgets` (extended; passed) with real keys: Ctrl+P lists the files, Escape returns to the text, Enter opens a file in the same block, Cancel keeps unsaved edits, a click and the palette open one too, hiding the tab closes the popup, and a file without a granted folder offers Choose Folder… and then searches it. `npm run verify:sftp` and `npm run verify:shortcuts` passed.
- The captures showed the file name drawn over the header tools in a narrow File Viewer; fixed, and checked by the harness.
- Captures, looked at: `screenshots/ui/quick-open-{dark,light,midnight}.png`.
- Not checked: macOS and Linux in the running app, an SSH viewer's message in the running app, a screen reader, forced colours. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` and `web-design-guidelines` were used.

## Keyboard hints (2026-12-22)

- `npm run check` (159 files) and every unit test (437 passed, 5 skipped for other systems) on Windows 11. `tests/terminal-hints.test.cjs` covers each kind of item, near misses (dates, times, versions, MAC addresses, words), items inside others, labels, and cells over wrapped rows, wide characters, emoji and the edges of the view.
- `npm run verify:terminal` (extended with step 11; passed), and `npm run verify:terminal -- --hints` for that step alone, in about 15 seconds. Real keys: the shortcut opens and closes the hints; a hash, URL, address and path are copied exactly; Shift opens the path menu and copies an address; the boxes lie on their text; labels move with new output and leave with it; Ctrl+Shift+F closes the hints and opens Find; two-letter labels narrow and Backspace goes back; nothing reaches the shell.
- `npm run verify:shortcuts` passed.
- Found on the way: `logicalLine` counted an emoji as one character while matches count two, so a path after an emoji had its link one cell off. Fixed.
- Captures, looked at in the three themes: `screenshots/ui/terminal-hints-{dark,light,midnight}.png` and `terminal-hints-typed-dark.png`.
- Not checked: macOS and Linux in the running app, Serial, SSH and container blocks, opening a URL in the real browser, an input method, a screen reader, forced colours. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` was used.

## Block shortcuts (2026-12-22)

- `npm run check` and `npm test` on Windows 11. `tests/shortcuts.test.cjs` runs the block scopes with `platform` set to `win32`, `linux` and `darwin`: defaults without clashes, one key in two blocks, an app shortcut over a block's key and back, Replace leaving other blocks alone, and every block action handled by its block. `tests/browser.test.cjs` covers the page keys and their short list of commands.
- `npm run verify:shortcuts` (extended; passed) uses real key events in a Docker block: the default view key, a changed one, the old key left free, the tooltip and palette, and an app shortcut that covers the key and gives it back; a changed Git key is checked in its tooltip. It retries a capture when Electron answers `UnknownVizError`, which happened on the first frame after its reload.
- `verify:git`, `verify:git-ssh`, `verify:docker`, `verify:network`, `verify:github`, `verify:jira`, `verify:browser`, `verify:widgets` and `verify:sftp` passed with the default keys. Their synthetic key events now carry the physical key.
- `verify:sftp` read a downloaded file before its contents arrived, and its clean-up could end in an error box; both are fixed in the harness.
- Captures: `screenshots/ui/shortcuts-blocks.png` and `shortcuts-blocks-{dark,light,midnight}.png`.
- Not checked: macOS and Linux in the running app, changed Browser keys inside a page, changed keys on a non-US keyboard. No benchmark was run.

## Browser block: full screen (2026-12-21)

- `npm run check` (150 files) and `npm test` (407 passed, 5 skipped for other systems) on Windows 11. `tests/browser.test.cjs` covers which contents may go full screen, the order Escape leaves in, one block at a time, a window that was already full screen, an exit by the system, an exit asked for during the macOS animation, closing the block and turning the setting off. `tests/shortcuts.test.cjs` covers the `browser` scope and both defaults.
- `npm run verify:browser` (extended; passed) in real Electron: a page's own full screen fills the block's page area while the window and the page's bounds stay; F11 covers the display and the hint goes by itself; the palette opens over it; Escape leaves the page's own full screen, then the monitor; F11, another tab and closing the block leave; the old bounds come back; F11 in a terminal does not touch the window.
- Windows takes its caption buttons away in full screen: seen in screen pixels with a small test window that has the same title bar and a view over it, not with JovTerm itself. `navigator.windowControlsOverlay.visible` stays true there, so it cannot be used to check this.
- The check found two faults that were fixed: a finished download's line hid the exit hint, and stayed under the page on the monitor.
- `npm run verify:shortcuts` passed.
- Captures: `screenshots/browser/browser-video-full.png`, `browser-full-hint-{dark,light,midnight}.png` and `browser-full-palette.png`.
- Not checked: macOS and Linux in the running app, a real video site, a second monitor, forced colours. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` was used.

## Git and Docker jobs in the run light, gliding row hover (2026-12-21)

- `npm run check` (150 files) and `npm test` (404 passed, 5 skipped for other systems) on Windows 11. `tests/motion.test.cjs` covers two jobs in one block with either ending first, a cancelled job, ending a job twice, how an ending is worded, and the row under the pointer.
- `npm run verify:docker` (extended; passed): a pull lights the block and its tab and is named in the island; Cancel puts the light out; a failed build ends red; a pull that ends during a build leaves the block lit; the row highlight.
- `npm run verify:git` (extended; passed): commit, push and fetch end green, an update that stops on conflicts ends red; the row highlight in the changes tree.
- `npm run verify:monitoring`, `npm run verify:network` and `npm run verify:widgets` (extended; passed): the row highlight in Process Manager, Network and File Explorer, there also after scrolling to the end of 2,500 entries.
- Looked at with a temporary script and a scripted Docker CLI: a pull in the three themes, a real push refused by a slow `pre-push` hook while another tab was in front (island, red dot, toast), Effects Off, an 800 × 600 window, and the highlight under real mouse input in Git and File Explorer. With Effects on the hovered Git row has no fill of its own; with Effects off there is no highlight and the row has its plain fill.
- Captures: `screenshots/ui-signal/jobs-*.png` and `hover-git-*.png`.
- Not checked: macOS and Linux in the running app, forced colours, reduced motion, clone and Compose Up in the island by eye, the highlight in Log and Stashes by eye, jobs over SSH. No benchmark was run. `design-taste-frontend` is not available on this machine; `docs/DESIGN.md` and `web-design-guidelines` were used.

## System Monitor cards (2026-12-21)

- `npm run check` (150 files) and `npm test` (400 passed, 5 skipped for other systems) on Windows 11. `tests/monitoring.test.cjs` covers the reading and its unit, and the trace: it passes through every sample, stays in the range between neighbours, and breaks at a pause, a missing value or a clock that went back.
- `npm run verify:monitoring` (extended; passed) with real counters: the CPU reading, area, line, core bars and dot; the chart glides after a sample and is then still; Effects Off never moves it; the Process Manager highlight goes to the row under the pointer and leaves with it. Leases, suspend and disposal passed as before.
- `npm run verify:remote` and `npm run verify:network` passed on the cards' first version; the later changes were the order of two memory lines, the forced-colours tone and the place of the styles in the file.
- Looked at by hand with a temporary script: a translucent block over a gradient standing in for a background image, forced colours, a 420 px high window, a block with CPU only, the highlight under real mouse input and while scrolling, and no running animation under reduced motion.
- Captures: `screenshots/ui-signal/monitor-{graphite,porcelain,midnight,effects-off,narrow}.png` and `screenshots/wave/monitoring-*.png`.
- Not checked: macOS and Linux in the running app, a machine with more than 24 cores, a full history window. No benchmark was run. `design-taste-frontend` is not available on this machine; the draft, this repository's design rules and `web-design-guidelines` were used.

## Resizing one block in a grid (2026-12-21)

- Before: in a 2 × 2 tab the line between the rows was one divider, so a drag resized all four blocks, and its hover bar ran over 76% of the full width.
- `npm run check` (149 files) and `npm test` (394 passed, 5 skipped for other systems) on Windows 11. `tests/splits.test.cjs` covers 2 × 2, three-column and three-row layouts and both directions: no block moves when the tree is regrouped, Shift joins the pieces again, edges that are not level stay together, and ratios and depth stay within the limits.
- `npm run verify:shell` (extended; passed) with real mouse input on four PowerShell blocks: a drag changes only the two blocks beside the pointer and all four shells keep running; the edge snaps level again; Shift+drag moves all four; a click changes nothing; the arrow keys move the piece beside the active block; the handle covers exactly the piece that moves; the layout passes `normalizeWorkspace`.
- `npm run verify:widgets` passed (it also moves a divider with the keyboard).
- Captures: `screenshots/wave/split-piece-{dark,light,midnight}-{hover,drag}.png`, `split-line-dark-{hover,drag}.png`.
- Not checked: macOS and Linux in the running app, forced colours, a Browser block in the grid, and a full restart with a regrouped layout. No benchmark was run.

## Custom keyboard shortcuts (2026-12-21)

- `npm run check` (147 files) and `npm test` (388 passed, 5 skipped for other systems) on Windows 11. `tests/shortcuts.test.cjs` runs the table, chords, labels, refusals and saved values with `platform` set to `win32`, `linux` and `darwin`.
- `npm run verify:shortcuts` (new; passed on Windows 11) uses real key events: default chords; recording Ctrl+, for Settings; Escape and refused keys; Split right's key taken with Replace and given back with Reset; the warnings for Ctrl+T; an unbound palette key; Ctrl+V in the find field with an app shortcut on it; search; a reload; Reset All with Undo; no sideways scrolling and a visible header at 660 × 520.
- `npm run verify:browser` (extended; passed): a changed palette key works while a page has focus and the old one goes to the page. `npm run verify:terminal` passed.
- `npm run verify:shell` failed twice and passed once on this branch, and passed once on `main`. Both failures were the background video step: the harness records its own video, and the file had a header and no frames (110 bytes). Failed runs from 2026-12-18 left the same empty file, so this is an older fault of the harness.
- Captures: `screenshots/ui/shortcuts-dark.png`, `-light`, `-midnight`, `shortcuts-question-*.png`, `shortcuts-recording.png`, `shortcuts-conflict.png`, `shortcuts-narrow.png`.
- Not checked: macOS and Linux in the running app, a keyboard layout other than this machine's, forced colours. No benchmark was run.

## Every platform: CI on Windows, macOS and Ubuntu (2026-12-17)

- New `.github/workflows/ci.yml` runs `npm ci`, `npm run check` and `npm test` on `windows-latest`, `ubuntu-latest` and the self-hosted Mac for every pull request from this repository and every push to main.
- Before pushing, the same steps ran on this Mac (Apple silicon, Node 24): 134 files pass the syntax check, 349 tests pass, 4 skip. In a `node:22-bookworm` container (Linux arm64, Node 22): `npm ci` builds node-pty, 134 files pass, 346 tests pass, 7 skip, each a test for another system.
- `tests/platform.test.cjs` now checks `isLocalPath`, `pathKey`, `validName` and the default shell profile with `platform` set to `linux` as well as `win32` and `darwin`.

## Text over background images (2026-12-17)

- Reported: in Porcelain with a dark background image and a low Block background, block headers, File Explorer metadata and terminal headers were unreadable (dark text over the dark image). Reproduced with a one-off harness (a dark image with bright dots, File Explorer and a terminal, Block background 0/25/55% in all three themes); dark themes were readable, Porcelain was not.
- Fix: the image (or the video's first frame) is sampled to a 12 × 12 grid; the block fill is raised to the smallest value where theme text and muted text reach 4.5:1 over 90% of the cells, and terminals are measured against their scheme. The same harness after the fix: Porcelain raises the fill to 79% at a 55% setting and to 80% at 0% for that image, headers and metadata are readable; Graphite and Midnight stay at the chosen fill; Porcelain with the Tokyo Night scheme keeps the terminal at the chosen 15% (light text on a dark image) while the Explorer is raised. Before the fix the canvas read failed with "The canvas has been tainted by cross-origin data"; the scheme is now CORS-enabled.
- `node --test tests/backdrop-contrast.test.cjs` (6 passed): WCAG contrast, dark image raises Porcelain only, light image raises the dark themes only, a small bright patch does not raise the fill, no image leaves the chosen value, a scheme is measured with its own colors. The test reads each theme's tokens from `style.css`.
- `npm run verify:shell` (passed, with a new check): the dusk image is sampled (144 cells), Porcelain at 0% raises `--pane-alpha` and shows the note, 100% shows no note. Captures: `screenshots/wave/backdrop-{dark,light,midnight,blur,video,settings}.png`, `shell-background.png`.
- `npm run check` and `npm test` passed. Not run: macOS, benchmarks (not requested).

## File Viewer editor (Monaco) and Code intelligence (2026-12-17)

- Spike first: in the running app under its CSP, a worker built from a `blob:` URL that `importScripts` Monaco's worker file starts; a worker started straight from its `file://` URL fails. The CSP therefore gained `worker-src blob:`, and `font-src data:` for Monaco's icon font (without it the find widget showed empty boxes).
- `node --test tests/file-editor.test.cjs` (7 passed): token colors to Monaco hex colors with alpha (non-hex values refused); every theme in `style.css` gives a complete editor theme (background, text, cursor, selection at the theme's opacity, keyword color); transparent text area over a background image; read-only reasons; language from file name (exact names, longest extension, twins skipped); plain twins only for languages with a service; the Code intelligence switch never turns off JSON highlighting.
- `npm run verify:widgets` (updated, passed): the editor opens `example.txt`, an edit marks the block unsaved and undoing it is clean again, Save writes the file, Wrap lines sets the editor's word wrap and survives a workspace round trip, an unsaved edit plus a change on disk shows "Changed on disk" and Reload takes the disk text, a hidden tab drops the editor widget but keeps the unsaved edit (and undo) until the tab returns, Rendered Markdown, the log tail opens read-only and Follow shows new lines, and twelve open/close cycles leave no watcher. Captures: `screenshots/wave/files-{dark,light,midnight}-{wide,compact}.png`.
- `npm run verify:terminal` (passed): Ctrl+click on `src/app.js:12:3` opens the editor with line 12 selected and "Line 12, column 3" in the status; `src/app.js:30` moves the same viewer. Capture: `screenshots/ui/terminal-path-viewer-dark.png`.
- `npm run verify:sftp` (passed): the remote viewer opens `notes.md` in the editor, saves with the revision check, and an edit after a change on the server reports the conflict without writing. Captures: `screenshots/sftp/viewer-{dark,stale}.png`.
- `npm run verify:git` (passed): Annotate draws its rows beside the editor at the editor's line height, opens the commit from a row, and turns off. Captures: `screenshots/git/git-annotate-{dark,light,midnight}.png`.
- `npm run capture:ui` (passed): the viewer and its settings panel, and the new Settings → Editor page. Captures: `screenshots/ui/widgets-*.png`, `widget-settings-*.png`, `widgets-compact-*.png`, `settings-terminal-*.png`, `settings-editor-{dark,light,midnight}.png`.
- A one-off Electron harness with a temporary profile (not kept in the repository): a `.ts` file opens in the plain twin language with no markers; Code intelligence on moves it to TypeScript and shows "Type 'number' is not assignable to type 'string'" (2322) and unused-variable hints but no error for the unresolved `./money` import; completion lists `Array<Line>` members after `sample.`; off again clears the markers and returns the file to the twin. A CRLF file saved after an edit keeps CRLF. Counting `Worker` construction and `terminate` in the page: turning intelligence off stops the JSON, JavaScript and TypeScript workers (a Monaco-made `lib.dom.d.ts` model had restarted the TypeScript worker until it was disposed too), and the shared editor worker stops when the last viewer closes. Captures in all three themes: `screenshots/ui/file-editor-find-*.png` (find widget), `file-editor-check-*.png` (error hover), `file-editor-suggest-*.png` (suggestions).
- Light memory and installer measurement: see "File Viewer editor (Monaco) and Code intelligence" in `PERFORMANCE.md`. `npm run pack` puts 15 MB of Monaco in the app (`min/` only); the packaged app was inspected, not launched, because it would use the installed app's profile.
- `npm run check` and `npm test` (344 tests, 339 passed, 5 skipped, platform-specific) passed.
- Not run: macOS, Linux, keyboard use of the find widget with a screen reader, typing latency in the editor, and benchmarks (not requested).

## Typing in several blocks (2026-12-17)

- `node --test tests/terminal-broadcast.test.cjs` (3 passed): mouse (SGR, urxvt, X10), focus, device attribute, mode, status and window reports and OSC and DCS replies are recognised; keys (arrows, F-keys, Shift+F3, Alt+], Alt+P, Shift+Tab), text, composed text and bracketed pastes are not; bracketed pastes unwrap.
- `npm run verify:terminal` (extended with step 10; passed on Windows 11 with Windows PowerShell 5.1): a real Ctrl+Shift+I opens the sheet with both terminals checked; Start marks both headers and shows the status item, and the group is not in the captured layout; a mouse report, a focus report and a device attribute reply with a fresh typed stamp, and plain input without one, reach no other block; real keys for `echo jov-broadcast` and Enter in one block run the command in both; a two-line paste asks once with "Paste 2 lines into 2 blocks?" and runs in both; the block menu offers Stop; closing one block ends the group and clears the marks. Captures: `screenshots/ui/terminal-broadcast-sheet-dark.png`, `screenshots/ui/terminal-broadcast-{dark,light,midnight}.png` (with the status bar on).
- `npm run check` and `npm test` (344 passed, 9 skipped) passed.
- Not run: a manual pass with IME composition, SSH members and full-screen programs (vim, less) in the group. Benchmarks were not run (not requested).

## Terminal settings: scrollback, zoom, wide characters (2026-12-17)

- `npm run verify:terminal` (extended with step 9; passed on Windows 11 with Windows PowerShell 5.1): Scrollback 1000 reaches both open terminals and is saved, 250 is refused; a real Ctrl+= twice zooms only the focused block (+2 px, fewer columns, `113%` chip), Ctrl+- steps back, Ctrl+0 restores the size and column count and removes the chip, and the chip's click resets; an emoji takes two cells with Wide characters on and one with it off, and the choice is saved. Captures with a zoomed block: `screenshots/ui/terminal-marks-{dark,light,midnight}.png`.
- `npm run verify:serial` passed (Serial reads the shared options and loads the addon).
- Phone page: a one-off Electron check against the real share service and `share/client.js` found the emoji at two cells with the desktop's `unicode: '11'` and one cell after the desktop sent `'6'`. `tests/share.test.cjs` checks the value (`'6'` kept, anything else becomes `'11'`).
- `npm run check` and `npm test` (345 passed) passed.
- Not run: `npm run verify:share`. It drives zsh and `printf`, and on Windows it stops at pairing (step 2), before this change is involved. It was last run on the Mac. Benchmarks were not run (not requested). The scrollback memory figure in TERMINAL-PLAN.md is calculated from xterm's 12 bytes per cell, not measured.

## Terminal paste check (2026-12-17)

- `node --test tests/terminal-paste.test.cjs` (6 passed): asks only for line breaks without bracketed paste (a trailing `\n`, `\r\n`, lone `\r`); the preview splits lines, notes a trailing break, stops at 200 lines and 400 columns, and shows ESC, BEL and DEL as symbols while tabs stay; joining removes `\`, `` ` `` and `^` continuations, blank lines and trailing breaks; the continuation follows the profile, with `\` over SSH and in containers.
- `npm run verify:terminal` (extended; passed on Windows 11 with Windows PowerShell 5.1, which has no bracketed paste): a real Ctrl+Shift+V with two lines opens the sheet with both lines and nothing runs while it is open; Cancel sends nothing; Paste as One Line types `echo one echo two` without running it; Paste runs both lines; with the setting off the paste goes straight in. Captures: `screenshots/ui/terminal-paste-{dark,light,midnight}.png`.
- `npm run check` and `npm test` (337 tests, 328 passed, 9 skipped, platform-specific) passed.
- Not run: the macOS Edit menu path and shells with bracketed paste (zsh, bash 5.1), which the harness covers by expecting no sheet; benchmarks (not requested).

## Terminal command marks and file path links (2026-12-17)

- `node --test tests/terminal-marks.test.cjs` (12 passed): OSC 133 parsing and bounded exit codes; a command keeps text, output and exit code; a paste's text counts and wrapped rows join; empty Enter and missing D leave no half command; C replaces the Enter guess; output without a final line break; previous and next stop at the ends; at most 1000 commands, forgotten with their scrollback, released on dispose; `realign` after a rewrap; Enter typed before the next prompt; a prompt without B.
- `node --test tests/terminal-links.test.cjs` (5 passed): compiler, tsc, Node, Python, git and prompt paths with lines and columns; URLs, numbers and `and/or` ignored; quoted paths with spaces; wrapped lines and wide characters map to the right cells; relative paths resolve against the command's folder with `a/`/`b/` prefixes; Windows network paths refused; `term:open-path` opens granted paths at once, asks before others (declining grants nothing), grants a confirmed folder, and refuses SSH and WSL sessions.
- `node --test tests/terminal.test.cjs`: real PowerShell marks A, folder, B; `cmd /c exit 7` ends with D;7; a failed cmdlet after it with D;1; `$LASTEXITCODE` still prints 7; cmd marks D, A, folder and B without an exit code.
- `npm run verify:terminal` (new, Electron with a temporary profile; passed three runs in a row on Windows 11): real PowerShell commands keep text, output and exit codes (0, 3, 1); three marks, two failed; the mark sits in the padding left of the text; its menu has Copy Command, Copy Output, Copy Command and Output and Select Output, and Copy Output and Copy Last Command Output fill the clipboard; Ctrl+Up / Ctrl+Down step between prompts; Command Prompt marks `echo gamma` without an exit code; a real Ctrl+click on `src/app.js:12:3` asks once (the dialog names the real path), opens File Viewer with line 12 selected and "Line 12, column 3" in the status; `src/app.js:30` moves the same viewer without asking again; `./src/` opens File Explorer after its own confirmation; a missing file reports why; after the viewer narrowed the terminal every mark is on its prompt's first row. Captures: `screenshots/ui/terminal-marks-{dark,light,midnight}.png`, `terminal-mark-menu-dark.png`, `terminal-marks-jump-dark.png`, `terminal-path-viewer-dark.png`.
- `npm run verify:attention` passed (its app entry path fixed to `src/main/app.js`; it had still pointed at the old root `main`). `npm test`: 331 tests, 326 passed, 5 skipped (platform-specific).
- Not run: macOS and Linux shells (the zsh, bash and fish hooks are untested here; the POSIX shell test runs on macOS), SSH path links, and benchmarks (not requested).

## App icon that follows the theme, terminal color schemes (2026-12-16)

- `npm run icon` rendered nine Panes icons (three themes, three accents) into `assets/icons/` as `.ico` with 16, 20, 24, 32, 40, 48, 64 and 256 px images and as 512 px `.png` with the Dock margin, plus `build/icon.ico`, `build/icon.png` (1024 px), `assets/jovterm.png` and a square `share/icon.png`. The 16 to 48 px images were inspected enlarged on dark and light taskbars.
- `node --test tests/app-icon.test.cjs` (5 passed): file choice refuses unknown themes, accents and paths; every variant exists with all eight Windows sizes; the handler sets the window icon on Windows and Linux and the Dock on macOS, once per variant; every terminal scheme has sixteen ANSI colors and valid roles; the icon accents match `style.css`.
- A scripted run with a temporary profile switched Graphite, Porcelain and Midnight with Match theme and with Dracula: the xterm theme, the terminal padding and the viewport took the scheme's background in every theme and the choice was saved; Solarized Light in Graphite and the Settings preview (four lines and sixteen swatches) were captured. Over a background image the terminal took the scheme at the block's opacity and the viewport stayed transparent. Settings → Appearance showed the teal icon after Accent → Teal, App icon → Porcelain stayed after switching to Midnight, and `app:icon` refused an unknown theme.
- On the Windows taskbar a window with JovTerm's packaged app ID changed to the chosen icon. `npm start` registers the Electron executable as its app ID, so the development build keeps Electron's taskbar icon; this predates the change. Whether a pinned taskbar button follows the theme has not been checked yet.
- Screenshots: `screenshots/theme-icons/` (terminal in each theme with Match theme and Dracula, Solarized Light in Graphite, Settings → Terminal → Colors, Settings → Appearance → App icon, and its row in each theme: `settings-app-icon-row-*.png`). The Settings picture is the .ico's 64 px image with a 1 px outline, so the Porcelain tile stays visible on the light page. The title bar shows the same picture: `title-bar-*.png` in Graphite, Porcelain and Midnight, Graphite with Teal and Porcelain with Violet each loaded the matching 64 px image.

## Block header overflow (2026-12-16)

`npm run check`, `npm test`, `npm run verify:github`, `npm run verify:docker` and `npm run verify:jira` (four runs in a row) passed. Benchmarks were not run (on request only).

- A scripted run put the GitHub block beside a terminal at window widths of 1300, 900, 760 and 640 px. At every width the header fits and Close stays visible. At 1300 nothing moves. At 900 only the view switcher folds and every tool stays. At 760 and 640 the switcher folds and tools move, from the left, into ⋯. The More menu lists the moved tools, the view dropdown lists all four views, and choosing Issues from it switches the view. At 640 px Docker moves Pull, Build and Connection; Jira folds its switcher and moves three tools; Git and Network fit without changes. Closing the block released its header observers.
- `verify:jira` failed in two of three runs with this change (and passed in four on `main`): a card dragged right after another move was ignored. The Jira board emptied its rows when the same board reloaded after a move, so a drop during that reload found no card. The board now keeps its rows while the same board, sprint and filter reload, and clears them only when one of those changes; the suite then passed four runs in a row.

Follow-up the same day: buttons that narrow headers hid with container queries (Split right and Split below below 440 px, Git's tree, remote and console tools) now move into ⋯ in a set order instead, and every pane gets the More button, not only blocks with tools. A second scripted run put a terminal (folder `D:\Work\finance`, branch `develop`), then GitHub and then Git beside another block at window widths of 1300, 1100, 900 and 700 px: every header fits with Close visible. The terminal keeps all its buttons down to 317 px and shows the branch over the folder there; GitHub moves the splits, Open Repository in Browser and Connection, then folds its switcher; Git moves Group by folder, Expand all and Collapse all first. The harness must turn off background throttling: without it, resize notifications reach a background window one step late and the header looks unfitted. Captures: `terminal-split-*.png`, `github-beside-*.png`, `git-beside-*.png`.

Captures in `screenshots/header-overflow/`: GitHub at each width ([900](../screenshots/header-overflow/github-900.png), [640, Porcelain](../screenshots/header-overflow/github-640-light.png)), the [view dropdown](../screenshots/header-overflow/github-view-menu.png), the [More menu](../screenshots/header-overflow/github-more-menu.png), and Docker, Jira, Git and Network at 640 px.

## Widget bar scrolling and manager, Library page (2026-12-16)

`npm run check` and `npm run verify:shell` passed. Benchmarks were not run (on request only); the change touches no terminal or IPC path.

- The widget bar's item list scrolls by itself, with edge fades from a CSS scroll timeline; search, palette and settings stay pinned. A scripted run at 1100 × 640 checked that the list overflows and that the settings button does not move when the list scrolls to the end.
- Settings → Widget bar: the same scripted run checked Remove (the item leaves the bar and focus moves to its Add button), Add (back at the end of the bar), Move Up at the top (the button disables and focus moves to Move Down), Move Down and Reset to Default (the original order returns). `verify:shell` now checks that the page mirrors the bar's order, lists a removed item under Available, and adds it back at the end.
- `verify:shell` had been failing at startup on `main`: its expected widget bar lists predated the SSH, Serial, Network, GitHub and Jira blocks. Both lists are updated.
- Settings → Library shows a row per library with a description, a count and Manage…; Backgrounds is new there.

Captures in `screenshots/widget-bar/` for Graphite, Porcelain and Midnight: the bar at the top and scrolled (for example [bar-middle-dark](../screenshots/widget-bar/bar-middle-dark.png)), the right-click menu ([bar-menu-midnight](../screenshots/widget-bar/bar-menu-midnight.png)), the Widget bar page ([settings-widgetbar-dark](../screenshots/widget-bar/settings-widgetbar-dark.png), [Available list](../screenshots/widget-bar/settings-widgetbar-available-light.png)) and the Library page ([settings-library-dark](../screenshots/widget-bar/settings-library-dark.png)).

## Windows PATH refresh for tools installed while JovTerm runs (2026-12-16)

Found from a report: after installing the GitHub CLI with JovTerm open, the GitHub block (which also looks in the usual install folders) said "not signed in", but **Sign In in Terminal** failed with `gh` not recognized, because new shells inherited the PATH from JovTerm's launch. New shells and tool lookups now use the PATH re-read from the registry when Windows broadcasts `WM_SETTINGCHANGE` (installers and `setx` send it) and when a block's Retry looks a tool up again.

- `npm run check` and `npm test` (307 tests, 302 pass, 5 skipped on this machine) pass. `tests/platform.test.cjs` covers joining and de-duplicating PATH lists, parsing `reg query` output with `%VAR%` expansion, keeping the variable's own `Path` spelling, and (on Windows) a live refresh that keeps every folder JovTerm started with.
- A scripted run started the app with the GitHub CLI folder removed from PATH: a terminal reported `gh` missing; after a real `WM_SETTINGCHANGE` broadcast ("Environment"), a new terminal found it.
- Benchmarks were not run (on request only). Shell start is unchanged until a refresh happens; the refresh runs `reg.exe` twice in the background.

## Browser block: find in page, downloads and sign-in pop-ups (2026-12-15)

`npm run check`, `npm test` (243 tests, all pass) and `npm run verify:browser` passed. Benchmarks were not run (on request only).

- `tests/browser.test.cjs` adds: Ctrl+F and Ctrl+Shift+F forwarded from the page; find requests validated (empty, over 256 characters, non-string and unknown blocks ignored) and `found-in-page` reported; downloads asking with a sanitized default name, a cancelled save dialog left unreported, progress throttled, no paths sent to the renderer, a second download refused while a save dialog is open, the four-download cap, downloads from unknown web contents refused, cancel and Show in Folder only for the owning block (Show only once completed), a closed block's download allowed to finish, and `stopAll` cancelling the rest; pop-ups allowed only for `new-window` with http(s) or `about:blank`, with a parent window, a white background and isolated preferences, guarded navigation, a forced `host — title`, no nested windows, the two-per-block cap with a notice, Ctrl+W, and destruction with the block; `popupTitle` and `downloadName`.
- `npm run verify:browser` adds: Ctrl+F inside the page opening the find row, "1 of 3", Enter and Shift+Enter stepping through matches, "No matches", the page moving down under the row and back, the app's find (Ctrl+Shift+F) going to the Browser block instead of the terminal find bar, a real download saved to the temporary profile (the harness answers the save dialog with `setSavePath`) and reported as "Saved file.txt" with Show in Folder, and a sign-in pop-up in the same session, with no `window.jov`, a title of `127.0.0.1:port — Sign in`, a `postMessage` reaching its opener, and closing when the setting turns off. The harness's old check that no palette command matches "Browser" now looks only for `Browser:` commands, because the GitHub and Jira blocks added "Open … in Browser" commands after it was written.
- Not checked automatically: the real save dialog and Show in Folder opening Explorer (both are native and were left to a manual run).

Captures: [find row and download status](../screenshots/browser/browser-find-download.png), [sign-in pop-up](../screenshots/browser/browser-popup.png), and the theme captures (for example [Porcelain compact](../screenshots/browser/browser-light-compact.png)), which now include the find row and the download line.

## Docker volumes, networks, Build Image, commands in containers and contexts (2026-12-15)

`npm run check`, `npm test` (258 tests, all pass) and `npm run verify:docker` passed. Benchmarks were not run (on request only). Volume sizes (`system df -v`) are read only on request, and no new process runs until a block asks for it.

- `tests/docker.test.cjs` (30 tests) adds: volume rows with the containers that mount them, network rows with subnets, gateways and attached containers, creation arguments (names that cannot be options, a driver list, CIDR subnets), `system df -v` sizes, volume and network removal only for listed items with confirmations and Docker's own networks refused, Prune confirmed with the engine named, build arguments, local builds only in a granted folder (Dockerfile found or resolved inside it, progress, Cancel, a failed build with its last error line and log), remote builds with an absolute path and stderr merged, and Docker contexts (listing, `--context` on every call and reader, separate engine listings, `NOCONTEXT`).
- `tests/commands.test.cjs` adds: saved commands with a container (validated name and shell, `container` context on this PC or `host/container`), the block heading, and the `docker exec … -c` launch as an argument array here and quoted over SSH.
- `scripts/docker-verification.cjs` adds: Volumes (users, Measure, New Volume, Remove cancelled, Prune from the gear), Networks (subnets and containers, built-in networks without Remove, a refused subnet, New Network, Remove), Build Image (Browse grants the folder, build arguments not saved, a failed build with its log, success selects the image, Cancel), New Command… from a container, and a Docker context (menu, `--context` listing and reader, Open Shell on the context, a missing context with Use This PC, back to This PC with the context reader stopped).
- Not checked: a real Docker engine, a real remote context, and builds over SSH outside the unit tests.

Captures in `screenshots/docker/`: [Volumes](../screenshots/docker/docker-volumes.png), [Networks](../screenshots/docker/docker-networks.png) in [Graphite](../screenshots/docker/docker-networks-dark.png), [Porcelain](../screenshots/docker/docker-networks-light.png), [Midnight](../screenshots/docker/docker-networks-midnight.png) and [compact](../screenshots/docker/docker-networks-compact.png), [Build Image](../screenshots/docker/docker-build.png), [failed build](../screenshots/docker/docker-build-failed.png), [New Command](../screenshots/docker/docker-new-command.png), [context menu](../screenshots/docker/docker-context-menu.png), [context block](../screenshots/docker/docker-context.png) and [missing context](../screenshots/docker/docker-context-missing.png).

## Docker Compose actions, resource usage and Pull Image (2026-12-15)

`npm run check`, `npm test` (247 tests: 243 pass, 4 skipped as before, none fail), `npm run verify:docker` and `npm run verify:remote` passed. Benchmarks were not run (on request only). No `docker stats` process exists unless a visible Docker block shows the Containers view with usage on.

- `tests/docker.test.cjs` (21 tests) adds: Compose labels whose values contain commas (several `config_files`), Windows working folders, the fixed Compose verb table with files only for Up, compose actions only on listed projects with Down confirmed in main, `NOCOMPOSE` mapping, pull references that cannot be read as options, the stats stream (escapes stripped, a row split across chunks, unknown containers dropped, the first send after 100 ms then at most once a second, rows dropped after four seconds unseen, one reader for two leases, stopped by the last), no stats stream on a password host and the stream stopped with the host's last block, and pull progress, Cancel and failure.
- `scripts/docker-verification.cjs` adds: one stats reader for the visible block, CPU and Memory columns and the project row's sum, the Usage list for a container, selecting the project row (the chevron folds it), project details with folder and file, Compose Stop and Up with the exact arguments, Down cancelled in the confirmation, no usage lease on the Images view, Pull Image cancelled and then completed with progress (the new image is selected), Escape closes the bar, and usage leases released on a hidden tab, on close and after repeated open/close.
- `scripts/remote-verification.cjs` adds: one `docker stats` stream on the scripted host feeding the remote block, and Compose Stop and Start run on the host.
- Not checked: a real Docker engine. Docker Desktop (CLI 29.9.2, Compose v5.6.1) is installed, but its engine was not running, so real `docker stats` and `docker pull` output and real Compose runs were not exercised.

Captures in `screenshots/docker/`: [Compose project](../screenshots/docker/docker-compose.png), [Pull Image](../screenshots/docker/docker-pull.png), and the updated theme captures with usage ([Graphite](../screenshots/docker/docker-dark-wide.png), [Porcelain](../screenshots/docker/docker-light-wide.png), [Midnight](../screenshots/docker/docker-midnight-wide.png) and their `-compact` versions).

## Jira board and work item redesign (2026-12-15)

`npm run check`, `npm test` (239 tests, all pass) and `npm run verify:jira` passed. Benchmarks were not run (on request only).

- `tests/jira.test.cjs` (23 tests) adds: the rich text tree (marks, links limited to http(s), unknown nodes flattened, bounds), board, sprint and attachment parsers from anonymised real output (`boards.json`, `sprints.json`, `sprint-items.json`, `view-rich.json`), multiple JSON values in one output, exact arguments for boards, sprints and board items and the board-without-sprints answer, and previews against a fake session: unknown ids and non-images refused, off-site and login redirects, 401/403/406 and HTML as `NOSESSION`, size limits, magic bytes, and the request carrying cookies.
- `scripts/jira-verification.cjs` adds: the board chooser and picker, the active sprint in columns, the sprint picker, drag to another column (accepted, and refused with the card moving back), keyboard moves, the people filter and Only mine, a board without sprints, the project chooser and picker, the rich work item view (markup stays literal), attachments with previews, the image viewer, the preview sign-in notice, and captures in all three themes, wide and compact.
- Against the real site through the real acli (read-only): boards, sprints (one board with an active sprint, three without, which caught acli's message on standard output), sprint items, a project board, and details with five attachments whose comment media matched by name. Signed out of Atlassian in the Browser partition, the real site answered previews with 406, now treated as a missing sign-in. Previews with a real Atlassian sign-in were not tried.

Captures: [board](../screenshots/jira/jira-board.png), [board with details](../screenshots/jira/jira-board-details.png), [Graphite board](../screenshots/jira/jira-dark-board.png), [Porcelain board](../screenshots/jira/jira-light-board.png), [Midnight board](../screenshots/jira/jira-midnight-board.png) with their `-compact` versions, [details](../screenshots/jira/jira-details.png), [image viewer](../screenshots/jira/jira-lightbox.png), [preview sign-in](../screenshots/jira/jira-previews-signin.png), [projects](../screenshots/jira/jira-projects.png), [project picker](../screenshots/jira/jira-project-picker.png), [boards](../screenshots/jira/jira-boards.png), [sprints](../screenshots/jira/jira-sprints.png).

Limits: board columns are the statuses seen in the items and the project, not the board's own column configuration (acli cannot read it). Drag changes status only, not rank. Board moves and previews with a signed-in session were verified against fakes only.

## Jira block (2026-12-14)

`npm run check`, `npm test` (233 tests: 229 pass, 4 skipped, none failed) and `npm run verify:jira` (three consecutive passes) passed. Benchmarks were not run (on request only).

- `tests/jira.test.cjs` (17 tests): key, project, site, JQL, summary and body validation; view JQL (project keys cannot break out of quotes, unknown views refused); search rows, details, projects and work types parsed from anonymised real acli 1.3.42 output in `tests/fixtures/jira/`; Atlassian Document Format to text (lists, nested lists, tables, mentions, media, cards, length limit, deep nesting and nested tables); auth status parsing; error codes with emails and tokens masked; missing acli with Retry, signed out, the status cache; exact argument arrays for every command; shared reads; writes refused for unlisted work items, run one at a time, and Unassign confirming (declining runs nothing); create limited to listed projects and their work types; `stopAll`.
- `scripts/jira-verification.cjs`: a scripted acli. No process runs before the block is shown; missing acli, signed out and Sign In in Terminal (a command block running `acli jira auth login --web`); the assigned view with the site in the header and local search; details with the description and comments as text (markup stays literal, no elements); Transition from a menu of the project's statuses; Unassign declined then accepted; the reported and project views with the recent-projects select; Including done; a comment with Ctrl+Enter; a JQL error state and a query; New Work Item with work types (sub-tasks left out); captures in all three themes, wide and compact; six open/close rounds leave no read in flight.
- Against the real site through the real acli (read-only): sign-in status, recent projects, assigned and reported views, including done, one work item's details and comments, its project's statuses, a project's work types, and the `BADJQL` and `NOTFOUND` errors. The anonymised fixtures were checked for names, emails, hosts and keys before saving.
- A harness run caught the details pane blanking while it re-read after a change; the block now keeps the previous details until the new ones arrive.

Captures: [Graphite](../screenshots/jira/jira-dark-wide.png), [Porcelain](../screenshots/jira/jira-light-wide.png), [Midnight](../screenshots/jira/jira-midnight-wide.png), with their `-compact` versions, [details](../screenshots/jira/jira-details.png), [Transition](../screenshots/jira/jira-transition.png), [JQL error](../screenshots/jira/jira-jql-error.png), [New Work Item](../screenshots/jira/jira-new.png), [missing acli](../screenshots/jira/jira-missing.png), [signed out](../screenshots/jira/jira-signed-out.png), [settings](../screenshots/jira/jira-settings.png).

Limits: Transition, Assign, Comment and Create were verified against the scripted acli only, not a real site. The list shows no dates (acli's search does not return them) and at most 100 work items. Transition offers statuses seen in the project, not the work item's own workflow transitions. Rich text is shown as plain text; attachments appear as `[attachment]`. Comments are posted as plain text. Jira over SSH is not implemented.

## GitHub over SSH (2026-12-14)

`npm run check`, `npm test` (216 tests: 212 pass, 4 skipped, none failed), `npm run verify:github` (three consecutive passes), `npm run verify:git-ssh` and `npm run verify:remote` passed. Benchmarks were not run (on request only).

- `tests/github.test.cjs`: `ghCommand` quoting (a quote inside an argument, `env -u GH_REPO -u GH_HOST`, `LC_ALL=C`), `cd <path> &&` for a working folder and relative or `..` paths refused, `ghProbe` (gh found, `NOGH` naming the host), `gh: not found` mapped to `NOGH`; a repository at `ssh://me@build.example:22/srv/shop` reading status, pull requests and runs on the host, Check Out in `/srv/shop`, a run log streamed over SSH, the Inbox for a host folder outside a repository reading github.com with the host's gh, nothing run on this PC, a host without a lease refused, and `github:ssh-connect` using `ghProbe`.
- `scripts/github-verification.cjs`: the real `ssh-exec.js` with a scripted launch (Git commands through `scripts/fake-ssh-git.cjs` on a temporary repository shown as `/srv/repo`; gh commands parsed as a POSIX shell would and answered by the scripted gh). A GitHub block on `build` shows the host chip and `octo/shop`, reads status and lists with the host's gh, checks out #41 in `/srv/repo`, reads the Inbox and a failed run's log over SSH, saves the profile copy and the host path, and releases its lease and host when closed.
- The harness's job-log step waited for the block's Cancel button, which appears before main starts gh; it now also waits for the read to start, which removes an intermittent failure. Its temporary host folder is removed on quit without failing when a process still holds it.

Capture: [GitHub on an SSH host](../screenshots/github/github-ssh.png).

Limits: no real SSH host or real gh was used. In a narrow block the host chip shows only its icon (the name is in its tooltip and label).

## GitHub Inbox and notifications (2026-12-14)

`npm run check`, `npm test` and `npm run verify:github` passed. Benchmarks were not run (on request only).

- `tests/github.test.cjs`: notification rows (links built on the host for pull requests and issues, including a GitHub Enterprise API URL, the repository for releases, unknown reasons and types, malformed ids and repositories refused); the Inbox read on github.com without a folder and on the repository's host, with exact arguments from the home folder; mark as read only for listed ids; Mark All as Read confirmed (Cancel runs nothing) with a JSON body on standard input; the confirmation wording.
- `scripts/github-verification.cjs`: Alt+4 shows three unread notifications and a 3 on the Inbox button; a notification from another repository offers only Open in Browser; Show on a review request opens #41 in the Pull requests view and marks it read; the Inbox is read again when chosen; All lists read rows muted; Mark All as Read cancelled then confirmed clears the count; Notify while hidden (five minutes, shortened to 300 ms) reads while the tab is hidden and a new review request badges the block with its title; captures of the Inbox in all three themes.

Captures: [Inbox](../screenshots/github/github-inbox.png), [Graphite](../screenshots/github/github-inbox-dark.png), [Porcelain](../screenshots/github/github-inbox-light.png), [Midnight](../screenshots/github/github-inbox-midnight.png).

Limits: verified against a scripted gh only. The `X-Poll-Interval` header GitHub sends is not read; the block uses a fixed minute. Notifications are not grouped, and Discussion and security subjects open the repository page.

## GitHub Files changed and review comments (2026-12-14)

`npm run check`, `npm test` (212 tests: 208 pass, 4 skipped, none failed) and `npm run verify:github` passed. Benchmarks were not run (on request only).

- `tests/github.test.cjs`: `patchLines` (old and new numbers across hunks, a "No newline" note, no extra trailing line) and the commentable lines per side; file rows (a patch over 512 KiB dropped and marked large, a binary file without a patch, unknown statuses); review threads (side, comments without ids dropped, `javascript:` URLs removed, malformed thread ids refused); the file listing read 100 at a time and stopped at 300 with `more`, the GraphQL query's typed fields, and threads alone without files; line comments refused for an unread pull request, an unlisted file, a line not in the patch or on the wrong side, an empty body or a bad side, then posted as JSON on standard input with the read head commit; replies only to listed comments; Resolve only for listed threads in the opposite state; Submit Review with a summary required for Comment and Request Changes, Approve and Request Changes confirmed (Cancel runs nothing) and Comment not; the confirmation wording.
- `scripts/github-verification.cjs`: Files Changed on #40 hides the list, shows three files with totals, the patch with five added lines, the open thread under new line 4 and a resolved outdated thread above the patch; a comment on removed line 2 posted with Ctrl+Enter on the LEFT side with the head commit; a reply and Resolve on that thread; the binary file's "No text diff" after Alt+Down; Approve cancelled (no `gh pr review`), then confirmed; Escape back to the details; Files changed in all three themes, wide and compact (the file select below 720 px).

Captures: [Graphite](../screenshots/github/github-review-dark-wide.png), [Porcelain](../screenshots/github/github-review-light-wide.png), [Midnight](../screenshots/github/github-review-midnight-wide.png), with their `-compact` versions.

Limits: verified against a scripted gh only; GitHub's REST and GraphQL answers follow the documented shapes but were not exercised against github.com. Multi-line comments, suggestions, pending (draft) reviews and comments on whole files are not supported.

## GitHub block (2026-12-14)

`npm run check`, `npm test` (206 tests, including the new `tests/github.test.cjs`), `npm run verify:github` (three consecutive passes) and, because the Git service now exposes a local helper object, `npm run verify:git` passed. Benchmarks were not run (on request only).

- `tests/github.test.cjs`: remote URLs (https with credentials never returned, scp-style, `ssh://` with a port, `ssh.github.com`, GitHub Enterprise and `.ghe.com` hosts, malformed paths and owners refused), remote choice (block choice, `gh-resolved base`, the branch's remote, `origin`), gh errors mapped to codes with credentials masked, validators (numbers, run ids, titles, 65,536-character bodies, NUL), safe rows (label colors, `javascript:` URLs, head commits), the checks summary over check runs and status contexts, the UTF-8-safe log tail and escape removal, exact argument arrays with `--repo`, the home folder as the working folder for reads and the repository for Check Out and New Pull Request, the gh environment (`GH_PROMPT_DISABLED`, `GH_REPO` removed), the minute-long status cache, Retry finding gh again and gh found in the install folders, signed-out, non-GitHub and fork remotes, changes refused for unlisted items, confirmations that run nothing on Cancel and one confirmation at a time, comment and description text on standard input, `--match-head-commit`, an unpushed branch (`NOPUSH`) and a fork's `owner:branch` head, rerun and cancel, log tails, a pending log, Cancel and `stopAll`, shared reads in flight, and the confirmation wording.
- `scripts/github-verification.cjs` (`npm run verify:github`, real Electron, a real temporary Git repository with a GitHub `origin` and an upstream branch, and a scripted gh in-process): nothing runs before the block is shown; Choose Folder grants the folder; the missing-gh state with the install command, Retry finding gh, the signed-out state and Sign In in Terminal opening a command block for `gh auth login --hostname github.com`; five open pull requests with labels, review state and checks, reads never run in the repository, search; details with Markdown as text (an `<img onerror>` in a description stays text), the checks summary, comments and changes; Check Out in the repository; a comment posted with Ctrl+Enter on standard input; Merge cancelled (no gh call) then confirmed with the listed head commit; Review requested and Closed filters, Close and Reopen; New Pull Request from the last commit subject with a draft description on standard input; issues with their Assigned to me filter; Actions with a failed run's log kept to the last 512 KiB without escape sequences, Re-run Failed, one job's log cancelled while reading, Cancel Run; the 30-second timer (shortened to 300 ms) re-reading while visible and stopping while the tab is hidden; the saved config; the non-GitHub remote state; six open/close rounds with no log read or shared read left.

Captures in `screenshots/github/`: [pull request details](../screenshots/github/github-pull-details.png), [issues](../screenshots/github/github-issues.png), [Actions with a log](../screenshots/github/github-actions.png), [New Pull Request](../screenshots/github/github-new-pull.png), [settings](../screenshots/github/github-settings.png), [no folder](../screenshots/github/github-folder.png), [gh missing](../screenshots/github/github-missing.png), [signed out](../screenshots/github/github-signed-out.png), [not a GitHub remote](../screenshots/github/github-not-github.png), and [Graphite](../screenshots/github/github-dark-wide.png), [Porcelain](../screenshots/github/github-light-wide.png), [Midnight](../screenshots/github/github-midnight-wide.png) with their `-compact` (700 × 560) versions.

Limits: gh is not installed on this PC, so the block was verified against a scripted gh only; the JSON fields and error texts follow gh 2.6x and real output was not exercised, nor were the fallback install folders, GitHub Enterprise or a real merge. Repositories on SSH hosts are not supported.

## Network block (2026-12-14)

`npm run check`, `npm test` (188 tests, including the new `tests/network.test.cjs`), `npm run verify:network`, and as regression checks for the shared collector, helper and SSH reader `npm run verify:monitoring` and `npm run verify:remote` passed. Benchmarks were not run (on request only).

- `tests/network.test.cjs`: local socket records (states, IPv6 zones, malformed addresses, ports, states and PIDs dropped), adapters with checked addresses and per-adapter rates, `/proc/net` address decoding (IPv4, IPv6, mapped IPv4), `/proc/net` tables with owners and start times (a process name with parentheses), only the SSH user's own owners endable, Linux adapters from `/proc/net/dev`, `ip`, `/sys` and `resolv.conf` (addresses unknown without `ip`), the reader answering `sockets` and `ifaces` in `sh`, the JovNet source sent once after `jovnet-missing`, `process:kill` from a sockets lease (unsubscribed lease, wrong start time and JovTerm's own PID refused) locally and on a host, probe argument checks (option-like and oversized hosts, bad ports, unknown kinds, unknown leases), a real local port test (open, then refused), local ping replies streamed and Cancel killing the process, and remote ping and port commands with the host quoted.
- `scripts/network-verification.cjs` (`npm run verify:network`, real Electron, real sockets and adapters through the real helper, and a scripted SSH host in-process): nothing sampled before the block is shown; a listener in a separate process found by port with its PID, ended after a native confirmation; JovTerm's own listener not endable; an open connection to a local server shown with both ends as Established; the Loopback setting hiding it and the config saved as `{ interval, view, protocol, loopback }`; Alt+3 to Interfaces with sockets no longer sampled; a port test open and refused, a loopback ping with four replies, a ping to an unreachable address cancelled; the lease released while the tab is hidden and resumed when shown; released on close. On the host: ports with an owner hidden for another user's socket, ending the user's own node process after a confirmation naming the host, connections, adapters with gateway, DNS and MAC, ping and a port test through one quoted ssh command each, and the missing-`nc` message; the host's collector released with the block.
- The `sockets` and `ifaces` reader cases were also run against a real Linux (the WSL `docker-desktop` distribution, BusyBox): tables and adapters parsed, and a test `nc` listener on port 45678 was linked to its process through `ls -l /proc/*/fd`.
- On this PC the first `sockets` sample takes about 1 s (compiling JovNet once per helper process), later samples about 12 ms for ~200 sockets; adapters about 40 ms.

Captures in `screenshots/network/`: [ports with a selected row](../screenshots/network/network-ports-selected.png), [connections](../screenshots/network/network-connections.png), [settings](../screenshots/network/network-settings.png), [interfaces](../screenshots/network/network-interfaces.png), [ping and port test](../screenshots/network/network-probe.png), [Graphite](../screenshots/network/network-dark-wide.png), [Porcelain](../screenshots/network/network-light-wide.png), [Midnight](../screenshots/network/network-midnight-wide.png), their `-compact` (connections) and `-interfaces-compact` versions, and on an SSH host [ports](../screenshots/network/network-ssh-ports.png) and [interfaces](../screenshots/network/network-ssh-interfaces.png).

Limits: without elevation Windows hides the start time of service processes (svchost, System), so End Process is unavailable for them; on a host, sockets of other users have no owner unless the SSH user is root. The SSH path was verified against a scripted host and the reader script against BusyBox in WSL, not against a full distribution over a real SSH connection. IPv6 `/proc/net` decoding assumes a little-endian host.

## Browser block (2026-12-14)

`npm run check`, `npm test` (176 tests, 173 passed, 3 skipped, including the new `tests/browser.test.cjs`), `npm run verify:browser` and `npm run verify:widgets` passed. Benchmarks were not run (on request only).

- `tests/browser.test.cjs`: http(s)-only addresses (file, javascript, jov-media, data, about and oversized refused), forwarded chords and in-page keys, bounds clamped to the window, nothing opened while the setting is off, isolated web preferences (own `persist:` partition, no preload, sandbox, context isolation, no Node, no webview), permission and device handlers refusing everything but clipboard writes, invalid ids, duplicate ids and the eight-page cap, blocked navigation and redirects, `window.open` always denied (same view or the system browser), state, failed loads (aborted and subframe failures ignored), key forwarding, focus, cancelled downloads, visibility, zoom bounds, unknown commands ignored, idempotent close, setting off and `stopAll` closing every page, Clear Browsing Data only after confirmation, and the renderer's `browserConfig` and `browserAddress`.
- `npm run verify:browser` (`scripts/browser-verification.cjs`, real Electron with pages on 127.0.0.1): off by default (not in the widget bar or palette, a restored block shows the off state and opens nothing), Turn On from the block, no `window.jov`/`require`/`process` in the page and a separate session, the view placed exactly over the block surface, address field and Back, a `file:` link ignored, `window.open` loaded in place with no new web contents, Notification and geolocation denied, the palette and an open Zoom picker covering the page with its picture, the settings panel moving the page down, splits, a magnified neighbour and a tab switch, Ctrl+Shift+P from inside the page opening the palette, saved config `{ url, zoom }`, a restored block in a hidden tab opening nothing until shown, the setting turned off and on, and 20 open/close cycles (half closed while opening) returning to the baseline web contents count.

Captures in `screenshots/browser/` (the page appears through the block's own page picture, because window captures leave native views out): [off](../screenshots/browser/browser-off.png), [page](../screenshots/browser/browser-page.png), [palette over a page](../screenshots/browser/browser-palette.png), [zoom picker](../screenshots/browser/browser-zoom-picker.png), [settings](../screenshots/browser/browser-settings.png), [Graphite](../screenshots/browser/browser-dark-wide.png), [Porcelain](../screenshots/browser/browser-light-wide.png), [Midnight](../screenshots/browser/browser-midnight-wide.png) and their `-compact` versions.

Limits: real sites, sign-in flows that need pop-up windows, downloads, HTTP authentication prompts and client certificates were not exercised. Memory per page was not measured; each open page adds renderer processes that `app.getAppMetrics()` counts in the app's process tree.

## Serial block (2026-12-14)

`npm run check`, `npm test` (163 tests, including the new `tests/serial.test.cjs`) and `npm run verify:serial` passed. Benchmarks were not run (on request only).

- `tests/serial.test.cjs`: settings validation (ports, baud bounds, framing, DTR), port listing parse and sort with the helper released, open on `OPEN`, 16 ms output batching, writes, `E` lines as the reason (with PowerShell's "Exception calling" wrapper removed), CLIXML on stderr ignored, duplicate ports and the eight-port limit, the 10 s open timeout, close and `stopAll` without a closed event.
- `scripts/serial-verification.cjs` (`npm run verify:serial`, port listing and bridge replaced by a scripted device in the real service): nothing listed or opened at startup; no-ports state and Refresh; ports sorted with friendly names; no bridge before Connect; Connect with the chosen baud; bare-LF output on new lines; Enter as CR and CR LF; Ctrl+Shift+R connects and does not open twice; output received while the tab is hidden; device loss shown on the status line; Disconnect ends the bridge; a refused port explained in a fresh block; saved settings restored without connecting; close while a port is opening releases it; no `widgetTerminals` left; terminal colors follow the theme.
- The real bridge, run against a port that does not exist, rejected with "Could not open COM250. The port 'COM250' does not exist."; the real helper listed `[]`. Before the `E` line change that message was PowerShell CLIXML.

Captures in `screenshots/serial/`: [no ports](../screenshots/serial/serial-no-ports.png), [ready](../screenshots/serial/serial-ready.png), [settings](../screenshots/serial/serial-settings.png), [Graphite](../screenshots/serial/serial-dark-wide.png), [Porcelain](../screenshots/serial/serial-light-wide.png), [Midnight](../screenshots/serial/serial-midnight-wide.png) and their `-compact` versions, [disconnected](../screenshots/serial/serial-disconnected.png) and [refused](../screenshots/serial/serial-refused.png).

Limits: this PC has no COM port, so no real device was opened; reading, writing, flow control and DTR on hardware are unverified. Serial over SSH is not supported.

## Docker and monitoring over SSH (2026-12-11)

`npm run check`, `npm test` (155 tests), `npm run verify:remote`, and as regression checks `npm run verify:docker` and `npm run verify:monitoring` passed. Benchmarks were not run (on request only). No ssh process starts until a block on a host is shown.

- `tests/docker.test.cjs`: blocks on a host reach it only through their own lease; listings are kept per engine, so a local id cannot be acted on through the host or the reverse; removals name the host; remote engine failures map to NODAEMON naming the host; one events stream per host, change events carry the engine key, none on password hosts; releasing the last block forgets the engine.
- `tests/ssh-exec.test.cjs`: quoted Docker commands, the tool probe, and `stream` (slot, input, stop once, release).
- `tests/remote-metrics.test.cjs`: the reader script in a real `sh` (bad ids and malformed pids never reach `kill`), the /proc probe, CPU, memory, disk (whole disks only), df, network and hardware parsers, process rows with names holding parentheses and the own-process rule, numbered replies and timeouts, per-host collectors, and ending with snapshot, owner and start-time checks.
- `tests/commands.test.cjs`: the remote container shell's ssh arguments.
- `scripts/remote-verification.cjs` (`npm run verify:remote`, scripted host inside the process): a local Docker block switching to an SSH profile from its connection tool; remote listing, logs, Stop, an outside change arriving through the one events reader, Remove… with a confirmation naming the host; Open Shell opening "api · build-box" with a container context; System Monitor and Process Manager on the same host sharing one reader; ending a user process and End disabled for root's; layout keeping the host and no lease; closing releasing readers, collectors and the host; and a host without Docker or /proc showing that in the block.
- I ran the reader script in Git Bash's `sh` against MSYS `/proc` and against a real process: a stale start time answered `stale`, a matching one ended it.

Captures in `screenshots/ssh-remote/`: [Graphite](../screenshots/ssh-remote/remote-blocks-graphite.png), [Porcelain](../screenshots/ssh-remote/remote-blocks-porcelain.png), [Midnight](../screenshots/ssh-remote/remote-blocks-midnight.png), [Docker detail](../screenshots/ssh-remote/docker-graphite.png) and [missing tools](../screenshots/ssh-remote/remote-missing-tools.png).

Limits: monitoring needs Linux `/proc` and a POSIX login shell, and shows no GPU; a password-only host asks once per ssh process (the monitor reader, each Docker command) and gets no Docker events reader; Docker contexts and TCP engines are not used, only the `docker` CLI on the host.

## SSH Hosts block (2026-12-11)

`npm run check`, `npm test` (142 tests, including the new `tests/ssh-profiles.test.cjs`), `npm run verify:ssh-hosts`, and, as regression checks for the shared profile helpers, `npm run verify:sftp` and `npm run verify:git-ssh` passed. Benchmarks were not run (on request only). The block starts no process and reads nothing until it is shown; the SSH config is read only when Import is chosen.

- `tests/ssh-profiles.test.cjs`: `sshProfileProblem` (shared by the dialog and the block) accepts host names, IPv4 and IPv6 addresses, aliases, `DOMAIN\user` and ports 1–65535, and refuses option-like hosts (`-oProxyCommand=…`), spaces, names over 48 characters, `user@x` and invalid ports. The OpenSSH config parser keeps the first HostName, User and Port per Host block, splits several aliases on one line, reads `Key=value`, quotes, any keyword case and CRLF, and skips wildcards, negations, Match blocks and option-like aliases. The reader reports a missing file or a folder, strips a BOM and stops at 256 KiB on a whole line.
- `scripts/ssh-hosts-verification.cjs` (`npm run verify:ssh-hosts`, temporary profile and home folder, hosts under `.invalid`) checks: the empty state from the palette; Import from SSH Config listing four aliases with their config details, importing three, and a second import marking them Added; New Profile refusing an option-like host inline without saving; Ctrl+S saving; the SSH dialog listing the same profiles and an edit there reaching the block; unsaved edits holding the selection until a second choice, and Revert; Terminal, Files and Git opening blocks on the host beside the block with an `ssh` context, the row count and the Open on this host list following them, and choosing an entry focusing that block; Home, ArrowDown and Shift+F10 on the list; Duplicate; filtering and the no-match state; Delete… with a native confirmation (Cancel keeps the profile, Delete selects the neighbour); the counts switch and serialization; closing the opened blocks clearing the count; repeated open and close.

Captures in `screenshots/ssh-hosts/`:
- [Graphite](../screenshots/ssh-hosts/ssh-hosts-dark-wide.png), [Porcelain](../screenshots/ssh-hosts/ssh-hosts-light-wide.png) and [Midnight](../screenshots/ssh-hosts/ssh-hosts-midnight-wide.png) at 1280 × 800
- [Graphite](../screenshots/ssh-hosts/ssh-hosts-dark-compact.png), [Porcelain](../screenshots/ssh-hosts/ssh-hosts-light-compact.png) and [Midnight](../screenshots/ssh-hosts/ssh-hosts-midnight-compact.png) at 620 × 560
- [empty](../screenshots/ssh-hosts/ssh-hosts-empty.png), [import](../screenshots/ssh-hosts/ssh-hosts-import.png), [invalid host](../screenshots/ssh-hosts/ssh-hosts-invalid.png), [blocks open on a host](../screenshots/ssh-hosts/ssh-hosts-open.png) and [row menu](../screenshots/ssh-hosts/ssh-hosts-menu.png)

Limits: Include and Match in the SSH config are not followed. Open blocks keep the profile copy they started with, so renaming or editing a profile does not move them. Blocks in a restored workspace that has not been entered yet are not counted.

## Connection pickers, commands over SSH, copying between this PC and a server (2026-12-11)

`npm run check`, `node --test tests/commands.test.cjs tests/sftp.test.cjs` (18 tests) and `npm run verify:sftp` passed. The full `npm test`, `verify:git`, `verify:widgets` and benchmarks were not run; Explorer and Git now share `showConnectionMenu`, and `verify:sftp` exercises it through Explorer and the Terminal, not through Git.

- `tests/commands.test.cjs`: `remoteCommandLaunch` passes the command as one argument after `--` and the host, refuses control characters, long commands and option-like hosts; `term:start` refuses a command with a container, a multi-line command over SSH and an option-like host; command entries keep a valid SSH profile copy, the block's context follows it, and a restored block keeps its saved host after the library entry changes.
- `tests/sftp.test.cjs`: upload and download of a folder holding a 2.5 MiB file (each 1 MiB chunk at its own offset, which also covers a fix to same-host copies of files over 1 MiB, previously written at offset 0), refusing an existing name, moves that ask (`download-move`, `upload-move`) then recycle locally or delete remotely, refusal of ungranted local paths and of moving the granted folder itself, and Cancel leaving nothing on the server. Between two scripted servers, `sftp:relay` copies a folder holding a 2.5 MiB file, refuses an existing name, moves after `relay-move` and deletes the source, refuses the same lease twice, an unconnected lease and invalid paths, and Cancel on the destination or releasing the source lease leaves nothing behind.
- `npm run verify:sftp` adds: Paste Here in the server Explorer uploads a file from a granted local folder; Copy on the server and Paste Here in a local Explorer downloads it over the same ssh process (one launch, the borrowed lease released after); Copy on build-box then Paste Here in an Explorer on a second server copies a 41-item folder through this PC (`screenshots/sftp/copy-between-servers.png`), Cut and Paste Here moves a file after the native confirmation and the source Explorer drops it, pasting again reports the existing name, and each host keeps one ssh process; an SSH terminal shows its host chip, the chip opens the shared menu with the host marked, and This PC replaces it with a running local shell.

Captures: [copy to this PC](../screenshots/sftp/copy-to-pc.png), [terminal menu](../screenshots/sftp/terminal-connection-menu.png), terminal chip in [Graphite](../screenshots/sftp/terminal-chip-dark.png), [Porcelain](../screenshots/sftp/terminal-chip-light.png) and [Midnight](../screenshots/sftp/terminal-chip-midnight.png).

Not verified: a real OpenSSH server (none on this machine), so a command block over SSH was checked only through its argument array, and real large transfers and Cancel during a running copy (the test cancels before the copy starts) were not exercised.

## Git Phase 16: Git over SSH, core slice (2026-12-11)

`npm run check`, `npm test` (the new `tests/ssh-exec.test.cjs`: quoting round trips through a real POSIX shell, command building, remote root ids, the probe, the file helper in `sh`, and a whole Git session through the scripted ssh covering status, versions, a partial commit with the host-side temporary index, push to a bare repository, stash, the refused local-only channels, unleased hosts and watch), `npm run verify:git-ssh`, `npm run verify:git` and `npm run verify:sftp` passed. One `tests/terminal.test.cjs` case (resize of a command that exits immediately) failed once in the full run and passed when run alone; it does not touch this change. Benchmarks were not run.

`scripts/git-ssh-verification.cjs` starts the real main process with a temporary profile and replaces only the ssh executable with `scripts/fake-ssh-git.cjs`, which parses the command the way a POSIX shell would and runs the local git on a repository shown as `/srv/repo`. It checks: the Connection… menu replacing a local block, the remote empty state and folder form (relative paths refused), status, branch and header, the read-only diff, the tree menu without local-only actions, Clone refused, commit and push landing in the bare remote, the Log with Interactive Rebase disabled, no watchers or watch leases, refresh when the window regains focus, the layout keeping the profile and path but no contents, lease release on close, the password hint after real `SSH_ASKPASS` prompts, and an unreachable host with Try Again. No real SSH host was used.

Captures in `screenshots/git-ssh/`: [connection menu](../screenshots/git-ssh/connection-menu.png), [empty block](../screenshots/git-ssh/remote-empty.png), the Commit view in [Graphite](../screenshots/git-ssh/commit-dark.png), [Porcelain](../screenshots/git-ssh/commit-light.png) and [Midnight](../screenshots/git-ssh/commit-midnight.png), [Log](../screenshots/git-ssh/log-dark.png), [password hint](../screenshots/git-ssh/password-hint.png) and [unreachable host](../screenshots/git-ssh/failed.png).

## Git Phase 15: several repositories and changelists (2026-12-10)

`npm run check`, `npm test` (127 tests), `npm run verify:git` and `npm run verify:widgets` passed. Benchmarks were not run.

- `tests/git.test.cjs`: submodule flags from porcelain v2, the watcher ignore rule for nested object stores, and against temporary repositories `git:status` listing a nested repository and a real submodule in `nested` (the nested folder no longer an unversioned entry), the nested folder resolving to its own repository, and committing a moved submodule pointer.
- `tests/git-widget.test.cjs`: saved changelists keep valid, unique names and paths (each path once, never the default's name, 32 lists at most), and change keys of nested repositories are paths from the block's repository.
- `verify:git`: a workspace with a nested repository (own bare remote) and a detached submodule. It checks repository rows, the `+2` header, the submodule label, and the repository menu (tools made current, its Log shows its own history). It then checks one commit across both repositories (tools first, the submodule pointer recorded), the Push sheet with two repository headings pushing both remotes, Fetch over three repositories, and Update over two with the submodule skipped. For changelists it checks a refused duplicate name, a new list, F6 move, Set Active, a new change joining the active list checked, rename, the layout config holding only names and paths, and delete returning files to Changes. It also checks that one watcher and one lease serve the block with nested repositories present.

Captures: several repositories ([Graphite](../screenshots/git/git-multi-repo-dark.png), [Porcelain](../screenshots/git/git-multi-repo-light.png), [Midnight](../screenshots/git/git-multi-repo-midnight.png)), the [repository menu](../screenshots/git/git-repo-menu.png), Push across repositories ([Graphite](../screenshots/git/git-push-multi-dark.png), [Porcelain](../screenshots/git/git-push-multi-light.png), [Midnight](../screenshots/git/git-push-multi-midnight.png)) and changelists ([Graphite](../screenshots/git/git-changelists-dark.png), [Porcelain](../screenshots/git/git-changelists-light.png), [Midnight](../screenshots/git/git-changelists-midnight.png)).

## Push Commits sheet and untracked folder listing (2026-12-10)

`npm run check`, `npm test` (123 tests) and `npm run verify:git` passed. The new `tests/git.test.cjs` cases check `git:push-preview` against a local bare remote: an up-to-date branch with nothing to push, two commits ahead in newest-first order, a branch whose remote branch does not exist yet (marked created, listing every commit on no remote), a named other branch, a refused option-like name and a repository without origin. Another case checks that a new folder's files are listed one by one instead of as a single folder row. `verify:git` now checks that Commit and Push commits first and opens the sheet with `develop→origin/develop`, the new commit on top and its file listed, and that nothing reaches the remote until Push is clicked.

Captures: [Graphite](../screenshots/git/git-push-dark.png), [Porcelain](../screenshots/git/git-push-light.png) and [Midnight](../screenshots/git/git-push-midnight.png).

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

Captures in `screenshots/sftp/`: [connection menu](../screenshots/sftp/connection-menu.png), [host-key prompt](../screenshots/sftp/prompt-host-key-dark.png), [password prompt](../screenshots/sftp/prompt-password.png), remote Explorer in [Graphite](../screenshots/sftp/explorer-dark.png), [Porcelain](../screenshots/sftp/explorer-light.png) and [Midnight](../screenshots/sftp/explorer-midnight.png), [Viewer](../screenshots/sftp/viewer-dark.png), [stale save](../screenshots/sftp/viewer-stale.png), [restored block](../screenshots/sftp/restored-connect.png) and [refused connection](../screenshots/sftp/failed.png).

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
- [Graphite](../screenshots/docker/docker-dark-wide.png), [Porcelain](../screenshots/docker/docker-light-wide.png) and [Midnight](../screenshots/docker/docker-midnight-wide.png) at 1280 × 800
- [Graphite](../screenshots/docker/docker-dark-compact.png), [Porcelain](../screenshots/docker/docker-light-compact.png) and [Midnight](../screenshots/docker/docker-midnight-compact.png) at 700 × 560
- [images](../screenshots/docker/docker-images.png), [settings](../screenshots/docker/docker-settings.png), [container shell beside the block](../screenshots/docker/docker-shell.png), [engine off](../screenshots/docker/docker-engine-off.png) and [missing CLI](../screenshots/docker/docker-missing.png)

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
- [Graphite](../screenshots/tab-strip-dark.png), [Porcelain](../screenshots/tab-strip-light.png), [Midnight](../screenshots/tab-strip-midnight.png)
- [drop markers](../screenshots/tab-strip-drop.png): after Logs, and before Docs
- [760 × 530](../screenshots/tab-strip-compact.png)

Not checked:
- Real pointer drags. The drop handlers call the same `moveSpace` and `moveTab` that the suite checks.
- Forced-colors mode.

No benchmarks were run; heights are unchanged (40 px title, 34 px strip).

## Signal command cards (December 2026)

Slice 11 of `docs/plans/UI-PLAN.md`, checked on Windows 11 with Windows PowerShell 5.1 and Command Prompt:

- `npm run check` and the unit tests (378 tests, 373 pass, 5 skipped; `git.test.cjs` run in four parts at once), with new tests for command ranges, the cards in view, the sticky line, labels over text, refusing line breaks for Put at Prompt, release on dispose, and forgetting commands after a clear.
- `npm run verify:terminal` (extended; passed): four cards read ok, fail, fail, ok and "exit 3"; labels sit only over blank cells; the sticky line shows ten rows into an 80-line output, goes to the prompt on click and leaves at the bottom; Put at Prompt leaves `echo alpha; echo beta` at the prompt with nothing run, and refuses a command with a line break; Effects Off draws no cards and keeps the marks; the alternate screen has none; `clear` forgets the commands above it.
- Found on the way: after `clear` or `cls` on Windows, the marks of the cleared commands stayed on their old rows. This was there before the cards; `terminal-marks.js` now forgets them.
- The real app, off screen with a temporary profile: Graphite, Porcelain, Midnight, a light terminal scheme, a background image, a narrow split and Effects Off were viewed. Captures in `screenshots/ui-signal/`: `cards-*.png`; `screenshots/ui/terminal-cards-sticky-dark.png` comes from the harness, which also rewrote its other captures.
- Not checked: forced colours, reduced motion, a screen reader, WSL, bash, zsh and fish, macOS and Linux. No benchmark was run, so the cost of the overlay during heavy output is not measured.

## Signal launchpad (December 2026)

Slice 10 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test` (369 tests, 364 pass, 5 skipped), with new tests for the launchpad's script order, its absence from the widget bar and the New tab opens setting with its default.
- The real app, off screen with a temporary profile holding one SSH host, one project and one saved command: New tab opens → Launchpad saved `newTab: 'launchpad'`; the + button opened a "New tab" tab with Shells 3, SSH hosts 1, Projects 1, Saved commands 1 and Blocks 11, the first tile focused; Right and Down moved focus to the host; key 2 opened Command Prompt in its place and the tab took its name and icon; the widget bar's System Monitor replaced a launchpad instead of splitting; Ctrl+Shift+D on a launchpad gave a shell in its place; the launchpad opened as a block beside a terminal, and its Process Manager tile replaced only the launchpad, leaving the tab named after the terminal; a launchpad tab is saved in the session as a `launchpad` leaf titled "New tab"; the widget bar does not list it; with New tab opens → Default shell the + button opened PowerShell again. Graphite (with a focused tile's light), Porcelain, Midnight and Effects Off were viewed. Captures in `screenshots/ui-signal/`: `launchpad-graphite.png`, `launchpad-porcelain.png`, `launchpad-midnight.png`, `launchpad-effects-off.png`, `launchpad-beside.png`.
- Not checked: restoring a launchpad tab after a restart, a block narrower than one tile, a screen reader, forced colours, reduced motion, macOS and Linux. No benchmark was run.

## Signal dock (December 2026)

Slice 9 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test` (367 tests, 362 pass, 5 skipped), with new tests for `dockScale` and the dock markup and Labels switch. One run of `npm test` had a PowerShell test in `tests/terminal.test.cjs` time out; the file passed alone and the next full run passed.
- `npm run verify:shell` passes its widget bar steps (order, Remove, Available, Add back) and then times out waiting for the video background to play, as `main` does on this machine.
- The real app, off screen with a temporary profile: a terminal and System Monitor marked Terminal and System; a new tab without System Monitor dropped its mark and switching back restored it; pointing at Processes scaled it 1.32× and its neighbours 1.11× and 1.01×, and leaving cleared every scale; Subtle and Off scaled nothing; Labels off saved `widgetLabels: false` and gave 36 px items; the item list does not overflow at 900 px with labels on; the workspace is 1382 px wide at Full and at Off, so the capsule resizes no block. Dropping a dragged item on More (the block launcher), which did nothing before, now moves it to the end and saves the order (checked with DOM drag events at Full and Off; dropping the last item there keeps the order, and dropping on another item still places it before that item). Captures in `screenshots/ui-signal/`: `dock-graphite.png`, `dock-magnify.png`, `dock-labels-off.png`, `dock-labels-off-magnify.png`, `dock-porcelain.png`, `dock-midnight.png`, `dock-effects-off.png`.
- Not checked: dragging items to reorder with the mouse in the capsule, a background image behind the capsule, forced colours, reduced motion, macOS and Linux. No benchmark was run.

## Signal overview (December 2026)

Slice 8 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test` (365 tests, 360 pass, 5 skipped), with new tests for `layoutSchematic` (splits, bad nodes, ratio clamping, depth and block limits) and the sheet's markup and script order.
- `npm run verify:shell` now opens the workspaces menu from its button and checks that Ctrl+Shift+O opens the overview on the current tab and that a card goes to its workspace. The run passes that step and then times out waiting for the video background to play; `main` times out at the same step on this machine, so that step was not checked.
- The real app, off screen with a temporary profile: two open workspaces (three tabs with splits, System Monitor and Process Manager), one not opened yet and one saved. The overview listed four workspaces and six cards with their block titles, focused the current tab, showed "1 running" and a lit block for a tab running `ping`; Right, Down, Up, End and Home moved focus as described; Ctrl+Shift+O and Escape closed it and emptied the list; the card of the not-yet-opened workspace opened it at that tab, and the saved workspace's card opened it. Graphite, Porcelain, Midnight, Effects Off and a 760 px window were viewed, and the entrance with its animations paused part way. Captures in `screenshots/ui-signal/`: `overview-graphite.png`, `overview-porcelain.png`, `overview-midnight.png`, `overview-effects-off.png`, `overview-narrow.png`, `overview-entering.png`.
- Not checked: a screen reader, forced colours, reduced motion, many workspaces (32) for scrolling cost, macOS and Linux. No benchmark was run.

## Signal layout morph (December 2026)

Slice 5 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test` (362 tests, 357 pass, 5 skipped); new unit tests for the first frame of a morph.
- `npm run verify:terminal` (3 of 3 runs after the fix below), `npm run verify:widgets`, `npm run verify:browser` and `npm run verify:shell` pass. Two harnesses measured a block right after a layout change and read it mid-glide (terminal: the Ctrl+click point after File Explorer opened; shell: the boxes after restoring a magnified block, 1 px off from the spring's overshoot); both now wait until no `morph` animation runs. One `verify:shell` run timed out waiting for the video background to play, as before this change; the next run passed.
- The real app, off screen with a temporary profile: right after `splitActive` the new block is in the DOM (the change stays synchronous); split, magnify, restore, swap, split below and close each start one animation per moved block (420 ms, the `--spring` easing) and leave none behind, with every box matching the layout afterwards; Subtle runs 200 ms with `--out`; Off and emulated reduced motion start none. Frames were captured with the animations paused part way: `screenshots/ui-signal/morph-split-graphite.png`, `morph-split-porcelain.png`, `morph-split-midnight.png`, `morph-magnify.png`, `morph-swap.png`, `morph-close.png`.
- Not checked: a Browser block next to a morphing block by eye (the Browser harness passes, including magnify), dragging a block onto another with the mouse, macOS and Linux. No benchmark was run; the plan lists this slice as one worth a benchmark before Full stays the default.

## Signal activity island and toasts (December 2026)

Slice 7 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test`; `npm run verify:attention` passes.
- `npm run verify:terminal` failed in 2 of 4 runs on this branch and passed in 1 of 1 on `main`. Both failures timed out at the Ctrl+click path step: `src/app.js` was looked up in the shell's previous folder. A copy of the harness that logs each command's recorded folder passed, with the right folder, and the last two runs passed. The likely cause is a race in the harness, which types the next command as soon as the previous one is marked finished, possibly before the shell has reported its new folder. It is not proven unrelated to this change.
- The real app, started off screen with a temporary profile by a scratch script: `echo quick` never showed the island; `ping -n 6` in a hidden tab showed it after a second with the command and tab, then "passed · 5.1 s", then it left; a failing command (`cmd /c exit 4`) in the hidden tab while the window was in front showed "failed · exit 4" in the island, a red dot on the tab and one in-app toast, and no Windows notification; Show brought the block forward and removed the toast and the dot; with Effects Off the island still named a run; clicking it brought the block forward. Graphite, Porcelain and Midnight were viewed. Captures in `screenshots/ui-signal/`: `island-running.png`, `island-passed.png`, `island-effects-off.png`, `toast-failed-graphite.png`, `toast-failed-porcelain.png`, `toast-failed-midnight.png`.
- Not checked: macOS and Linux title bars with the island, forced colours, reduced motion, a screen reader with the toasts' live region. No benchmark was run.

## Signal command center and palette (December 2026)

Slice 6 of `docs/plans/UI-PLAN.md`, checked on Windows 11:

- `npm run check` and `npm test` (`tests/palette.test.cjs`: match ranges, the Unicode length guard, scope order and wrap, the markup and script order).
- `npm run verify:widgets` passes. `npm run verify:shell` passed on its second run; the first timed out waiting for the background video to play, a wait that does not touch the palette.
- The real app, started off screen with a temporary profile by a scratch script: the command center opened the palette (108 results in All); arrow keys moved the selection; "git show" gave 8 results with 16 highlighted parts; Tab twice reached the Tabs scope with three tabs in two workspaces and two workspace rows, and choosing the first row switched to the other workspace and its tab and closed the palette; at 880 px the command center was hidden. Graphite, Porcelain, Midnight and Effects Off were viewed. Captures in `screenshots/ui-signal/`: `command-center.png`, `palette-graphite.png`, `palette-tabs.png`, `palette-porcelain.png`, `palette-midnight.png`, `palette-effects-off.png`.
- Not checked: the macOS and Linux title bars with the command center, forced colours, reduced motion, a screen reader. No benchmark was run; the blur is drawn only while the palette is open.

## Signal effects, first slice (December 2026)

Effects setting, block look, sliding tab pill, run light and ambient light (`docs/plans/UI-PLAN.md`, slices 1 to 4 in part and 12 in part). Checked on Windows 11 with Electron's own Node:

- `npm run check` and `npm test` (`tests/motion.test.cjs` covers the level fallback, the Settings options and that every Signal style is behind the Effects setting).
- The real app, started off screen with a temporary profile by a scratch script on the model of `scripts/ui-captures.cjs`: a split tab with two shells and System Monitor; `ping` in one shell gave `data-run="running"` on the block and its tab with the orbit animation running; opening a second tab kept the first tab's ring and moved the pill; `cmd /c exit 3` gave `data-run="fail"`; Effects Off and Subtle were set through the Settings control. Graphite, Porcelain and Midnight were viewed. Captures are in `screenshots/ui-signal/`: `running-graphite.png`, `running-porcelain.png`, `running-midnight.png`, `failed-graphite.png`, `subtle-running.png`, `effects-off.png`, `settings-effects.png`.
- `npm run verify:shell`, `npm run verify:terminal` and `npm run verify:attention` pass with Effects at its default (Full). They rewrote their captures in `screenshots/wave/` and `screenshots/ui/` with the new look; the compact window (`shell-dark-compact.png`), the magnified block (`shell-magnified.png`), a background image (`backdrop-dark.png`) and a running command block (`command-running-dark.png`) were viewed.
- Not checked: macOS and Linux title bars with the ambient light, forced colours and reduced motion (the rules are written, not viewed). The other harnesses were not run.
- `npm run benchmark -- --check`, one run by the owner on 2026-12-18 with Effects at Full (Windows 10.0.26300, i7-1255U, Electron 45.5.0): **PASS performance budgets**. Startup 751 ms; median interactive command 25.6 ms; private memory for one / four / eight panes 322.9 / 454.0 / 560.9 MiB (ceilings 425 / 520 / 650); one-pane idle CPU 0.8% and minimized 1.9% of one core; burst 987.7 ms with a largest frame interval of 17.3 ms; post-churn growth 27.3 MiB; restore 166.4 ms and 30 tab switches to frames 127 ms. It is one run, not the three that a comparison needs, and there is no run of `main` on the same machine beside it, so it shows the budgets hold and does not show what the effects cost. The benchmark does not run a command long enough to light the run light, so the orbit itself is still unmeasured. An earlier run that day failed with "No rendered frames while switching workspace tabs" because the benchmark window was covered by another window; a covered window gets no animation frames with Effects at any level.

## macOS port (December 2026)

On an Apple silicon Mac (macOS 26, Node.js 24, Electron 45.5.0), with the owner's zsh (oh-my-zsh and powerlevel10k):

- `npm run check` and `npm test` pass (75 tests, 2 Windows-only skipped). `tests/platform.test.cjs` covers platform paths and file names, PATH lookup, shell catalogs and detection, zsh and bash startup with the user's `ZDOTDIR`, POSIX command launches, real zsh and bash sessions reporting OSC 7 from a folder with a space and `ü` and returning exit codes, the update feed, checksum rejection, bundle id, version and signature checks, and which bundles may update themselves. The 11 Git tests that failed on macOS (drive-letter path checks, `taskkill` cancel) now pass.
- `npm run verify:git` passes, except undoing a revert in the diff editor. That check is skipped on macOS with a printed note: the textarea's undo history is gone after the revert even though `insertText` succeeds with focus. Cmd+Z after a revert is unverified there. Captures: `screenshots/macos/git/`.
- `npm run verify:attention` passes: the bell, OSC 9, 777 and 99, toast clicks, and `sleep 11` at a zsh prompt reported as "sleep 11 finished after 11 s". This found and fixed two problems. Command text was read from the whole line, which picked up a right-side prompt, so it now runs from the prompt end to the cursor. The harness typed before a slow shell's first prompt, so it now waits for that prompt.
- `npm run capture:macos`: traffic lights clear of the mark and workspace tabs in [Graphite](../screenshots/macos/titlebar-dark.png), [Porcelain](../screenshots/macos/titlebar-light.png) and [Midnight](../screenshots/macos/titlebar-midnight.png); [fullscreen](../screenshots/macos/titlebar-fullscreen-dark.png) drops the gap; the palette lists the detected shells with ⇧⌘ shortcuts; settings show Login Shell (zsh) and Menlo; the window shows directory tracking in the header.
- `npm run dist:mac` builds an ad-hoc signed arm64 DMG and zip; `codesign --verify --deep --strict` passes and the packaged `spawn-helper` is executable. Opened from the Finder, the packaged app starts `/bin/zsh -l`, and it quits cleanly. Update staging was run against the real zip (hash, bundle id, version, signature), and the swap script replaced a copy of the app in a temporary Applications folder, which still verifies afterwards.
- macOS monitoring (December 2026, Apple M2 Pro, 10 cores, macOS 26.6.2, Node 24.14.1 for the unit runs): `tests/mac-metrics.test.cjs` covers the `ps`, `vm_stat`, swap, `df`, `ioreg`, `netstat -ibn`, `netstat -anvl`, `ifconfig`, hardware-port, route and ping parsers, a live read of every field, and that the collector stops sampling once the last subscriber leaves. `npm run capture:macos` now opens System Monitor, Process Manager and Network beside the shell in all three themes, with live rates, about 780 processes and named listening ports. The window, palette and settings captures show the owner's real processes and ports, so they are not in the repository. Median cost per sample, 10 sequential reads in Node: cpu 0 ms, memory 5.5 ms, network 6.6 ms, hardware 6.1 ms, interfaces 4.3 ms, disk 14.6 ms, processes 25.5 ms, sockets 26.4 ms (max 37.6 ms). End Process on a Mac was exercised by unit test only (guards), not by ending a real process in the harness.
- Phone access (December 2026, same Mac): `tests/share.test.cjs` (pairing once and expiry, host and Tailscale identity checks, cookie, read-only refusal, input size and rate limits, snapshot ordering and resync, revoke, Tailscale publish and unpublish against a scripted CLI). `npm run verify:share` drives the real app, a real zsh and the real phone page in a 390 × 760 window: confirmation, pairing through the link, snapshot, 200,000 lines to the desktop and two phone connections complete and in order (about 250 ms), touch scrolling and ↓ Latest, pinch zoom, Fit width and full screen in the phone page, the tab's background shown behind a see-through terminal and removed again ([scrolled](../screenshots/ios/phone-scrolled-dark.png), [fit width](../screenshots/ios/phone-fit-width-dark.png), [background](../screenshots/ios/phone-background-dark.png), [landscape](../screenshots/ios/phone-landscape-dark.png), [command line in sight](../screenshots/ios/phone-landscape-prompt-dark.png)), typing from the phone, read only, reconnect, resize, closing the terminal, revoke and turning access off. Captures: [phone list](../screenshots/ios/phone-empty-dark.png), [terminal dark](../screenshots/ios/phone-terminal-dark.png), [terminal light](../screenshots/ios/phone-terminal-light.png), [Settings → Phone with the code](../screenshots/macos/phone-settings-dark.png), [header tool while the phone types](../screenshots/macos/phone-tool-typing-dark.png), [Porcelain](../screenshots/macos/phone-tool-light.png), [Midnight](../screenshots/macos/phone-tool-midnight.png). Not checked: a real tailnet and Safari on an iPhone (Tailscale is not installed here), and the terminal benchmark (Windows-only; the change adds one map lookup per output batch when nothing is shared).
- Integrations on macOS (2026-12-14, same Mac, Node 24.14.1, Electron 45.5.0): ssh now comes from `sshProgram()` in `src/main/util.js` (`/usr/bin/ssh` outside Windows) for terminals, Git, Docker, GitHub, monitoring and SFTP. Outside Windows, SSH_ASKPASS is a fixed `askpass.sh` in a private folder (mode 700) beside a Unix socket, with the same per-connection token. `npm test` passes (271 tests, 2 skipped). The 17 that failed on the Mac assumed drive paths or Ctrl. New tests cover `sshProgram`, the tool folders for gh and acli, Open With on both platforms, the askpass script quoting and socket check, a real askpass round trip (answer, released token, unknown token, folder removed), and Cmd forwarding from Browser pages. Harnesses run on the Mac: `verify:sftp` (host-key and password prompts through the real Electron askpass), `verify:git-ssh`, `verify:github`, `verify:docker`, `verify:jira`, `verify:ssh-hosts`, `verify:remote`, `verify:browser`, `verify:network` (three runs in a row) and `verify:serial` all pass. Fixed along the way: the Browser block passed only Ctrl chords to the app, so Cmd+Shift+P, Cmd+L and Cmd+R did nothing in a page (now Cmd on macOS, Ctrl+Tab unchanged). The SFTP harness relied on askpass to make its fake ssh run as Node. The Browser palette check also counted "Open … in Browser" from GitHub and Jira. The Network harness could click a row in the frame before the search redrew it. Serial is Windows-only: not offered on macOS, and a restored block says so and keeps its layout entry ([capture](../screenshots/serial/serial-unavailable.png)). Open With on macOS picks an app from Applications and runs `open -a`; the picker itself was not driven by a harness. Not run on Windows in this change: the askpass named-pipe path is unchanged, apart from the environment being built in one place.
- Merge with the Jira boards and remaining shortcuts (2026-12-15, same Mac): `npm test` passes (282 tests, 2 skipped). `verify:jira`, `verify:github`, `verify:ssh-hosts`, `verify:docker`, `verify:network`, `verify:browser`, `verify:share` and `verify:git` pass. Cmd+Enter, Cmd+S, Cmd+C in the Log and the Cmd+Option chords now work in the Jira, GitHub, merge, rebase, SSH Hosts and Browser blocks, and Option+number switches views (macOS types another character there, so `chordKey` reads the physical key). Jira and GitHub sign-in start the platform's default shell instead of PowerShell, and install hints name the platform's tool. The Jira, GitHub and SSH Hosts harnesses also turn off macOS window occlusion, which suspended blocks in a covered window. Shortcuts were sent as synthetic events, not typed on a keyboard. Not run on Windows after this merge.
- Not checked: an update from one published release to the next (needs two tagged releases with macOS files), notifications on the desktop (intercepted in the harness), Intel Macs, and fish, Nushell and `pwsh`, which are not installed here (their launch arguments are unit tested). `verify:shell`, `verify:widgets`, `verify:monitoring` and the benchmark remain Windows-only; benchmarks were not run, per the owner's preference.

## Workspace tabs and attention

`npm run verify:attention` (`scripts/attention-verification.cjs`) intercepts Windows notifications and checks: a bell in a background tab badges the tab and its workspace; an OSC 9 message in another workspace, OSC 777, and a two-part OSC 99 notification produce toasts with the workspace and tab in the title; ConEmu progress (OSC 9;4) does not; a bell in a visible block raises nothing; showing a tab clears its badge; clicking a toast switches workspace, tab, and block; and a pasted `Start-Sleep 11` at a PowerShell prompt reports `finished after 11 s`. Captures: [badges](../screenshots/ui/attention-dark.png), [after a long command](../screenshots/ui/attention-tabs-dark.png). `tests/notify.test.cjs` covers text cleaning and bounds. Not checked: a real toast on the desktop (intercepted in the suite) and the installed app's Start menu id.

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
| Running command | [Graphite](../screenshots/wave/command-running-dark.png), [Porcelain](../screenshots/wave/command-running-light.png), [Midnight](../screenshots/wave/command-running-midnight.png) |
| Other states | [failed](../screenshots/wave/command-failed.png), [waiting](../screenshots/wave/command-waiting.png), [compact](../screenshots/wave/command-compact.png) |
| Dialogs and menus | [command](../screenshots/wave/command-dialog.png), [snippet](../screenshots/wave/snippet-dialog.png), [snippet picker](../screenshots/wave/snippet-picker.png), [project actions](../screenshots/wave/project-options.png) |

The project dialog and menu are captured in all three themes as `project-dialog-*.png` and `project-menu-*.png`. Not checked: WSL commands beyond their arguments, because this PC has only Docker's internal distribution, a snippet into an SSH session, native folder pickers, and a screen reader. The Web Interface Guidelines informed the dialogs. The `design-taste-frontend` and `playwright-cli` skills are not installed, so Electron drove input and captures.

## Wave layout, phases 0 and 1

Run `npm run check`, `npm test`, `npm run verify:shell`, `npm run verify:widgets`, and `npm run verify:monitoring`. All passed on Windows 26200. Suites write captures to `screenshots/wave/` and leave the earlier reference captures untouched.

`verify:shell` drives the real window. It checks automatic placement, that magnifying any of three blocks leaves the position, size, and grid of the others unchanged, restore by shortcut and backdrop, drop previews and swaps, the block launcher, widget bar order and visibility, parked workspaces with a live shell, session restore with a deferred SSH terminal, explicit saves, legacy and invalid layouts, recovery from a corrupt session, and migration of older preferences. A separate manual run quit the app 150 ms after a change and relaunched it with the same tabs and blocks.

`verify:monitoring` timed out on the unmodified code when another window covered the test window, because hidden widgets correctly suspend. The script now disables occlusion detection for itself.

| Theme | Wide | Compact |
| --- | --- | --- |
| Graphite | [1280 × 800](../screenshots/wave/shell-dark-wide.png) | [760 × 530](../screenshots/wave/shell-dark-compact.png) |
| Porcelain | [1280 × 800](../screenshots/wave/shell-light-wide.png) | [760 × 530](../screenshots/wave/shell-light-compact.png) |
| Midnight | [1280 × 800](../screenshots/wave/shell-midnight-wide.png) | [760 × 530](../screenshots/wave/shell-midnight-compact.png) |

Background media: [settings](../screenshots/wave/backdrop-settings.png), [Graphite](../screenshots/wave/backdrop-dark.png), [Porcelain](../screenshots/wave/backdrop-light.png), [Midnight](../screenshots/wave/backdrop-midnight.png), [blur](../screenshots/wave/backdrop-blur.png), and [tab video](../screenshots/wave/backdrop-video.png). Saved backgrounds: [Graphite](../screenshots/backgrounds-library-dark.png), [Porcelain](../screenshots/backgrounds-library-light.png), [Midnight](../screenshots/backgrounds-library-midnight.png), [empty](../screenshots/backgrounds-library-empty.png); a scratch Electron run with an isolated profile checked that launch pruning keeps library copies and removes an orphan, that Delete confirms, removes the file and clears the default and tab references, and that All Tabs applies. `tests/backgrounds.test.cjs` covers `background:list` and `background:remove` path validation. `verify:shell` draws a test image and WebM, checks the scheme refuses other paths, per-tab override and hiding, video playback, and release of the media element.

Also captured: [magnified block](../screenshots/wave/shell-magnified.png), [launcher](../screenshots/wave/shell-launcher.png), [workspaces](../screenshots/wave/shell-workspaces.png), [tab background](../screenshots/wave/shell-background.png), [tab menu](../screenshots/wave/shell-tab-menu.png), and [settings](../screenshots/wave/shell-settings.png).

The File Explorer was rebuilt after review against a reference capture supplied by the user, on the same folder and a similar width: [Graphite](../screenshots/wave/explorer-dark.png), [Porcelain](../screenshots/wave/explorer-light.png), [Midnight](../screenshots/wave/explorer-midnight.png), [narrow](../screenshots/wave/explorer-narrow.png), [actions](../screenshots/wave/explorer-menu.png), [settings](../screenshots/wave/explorer-options.png), and [no folder](../screenshots/wave/explorer-empty.png). `verify:widgets` uses real mouse and keyboard input for double-click, filtering, Back, sorting, and header alignment.

Default-theme text, accent, and status colors measured at least 5.37:1 against every base surface and tinted header. Accent overrides were measured as the teal and violet tokens. The Web Interface Guidelines skill informed review. The `design-taste-frontend` and `playwright-cli` skills are not installed, so Electron drove input and captures. Native pointer drag, a screen reader, authenticated SSH, and native caption buttons over the new backdrop remain unchecked.

## Phase 5 monitoring

Run `npm run check`, `npm run verify:widgets`, and `npm run verify:monitoring` on Windows. The monitoring suite opens the real panes through the registry and palette, checks nonempty chart paths and a live process table, enables all seven metric groups, and inspects the serialized configuration. It verifies a bounded visible row pool, hierarchy indentation, PID search, keyboard selection, lease sharing, minimize and restore, and last-consumer teardown. A disposable PowerShell process verifies both the Cancel and End Process paths. The test supplies the native dialog response and checks that Cancel is the default, so the image appearance of the system dialog is outside the capture.

| Theme | Live renderer captures |
| --- | --- |
| Graphite | [1200 × 800](../screenshots/phase5-dark-wide.png), [760 × 530](../screenshots/phase5-dark-compact.png) |
| Porcelain | [1200 × 800](../screenshots/phase5-light-wide.png), [760 × 530](../screenshots/phase5-light-compact.png) |
| Midnight | [1200 × 800](../screenshots/phase5-midnight-wide.png), [760 × 530](../screenshots/phase5-midnight-compact.png) |

The repo's Web Interface Guidelines skill and the bundled Warp and Raycast references were used. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable in the installed locations. Electron supplied live UI checks and screenshots. React guidance was inapplicable to the plain JavaScript renderer.

The revised monitoring suite, existing widget suite, and `npm run check` passed. The Windows reference machine supplied live GPU engine utilization and CPU clock speed. It did not expose an identifiable CPU thermal zone, so the temperature field showed a dash. The desktop suites emitted the known node-pty cleanup diagnostic. The existing widget suite refreshed its Phase 4 screenshots while exercising the regression cases. Monitoring benchmark results and the intermittent minimized terminal IPC failure are recorded in [PERFORMANCE.md](PERFORMANCE.md).

## Phase 4 modular workspace

Run `npm run check` and `npm run verify:widgets` on Windows. The isolated Electron suite runs real PTYs and filesystem IPC with deterministic picker results. It checks center-drop identity, keyboard divider resizing, maximize, palette search, explorer settings and watcher activity, preview reopening and wrapping, versioned save and restore, legacy records, unavailable widget placeholders, lazy activation of restored tabs, and disposal. The benchmark additionally drives native terminal input and checks retained sessions and shell PIDs. Performance observations are recorded in [PERFORMANCE.md](PERFORMANCE.md).

Renderer captures were reviewed in [Graphite](../screenshots/phase4-dark.png), [Porcelain](../screenshots/phase4-light.png), and [Midnight](../screenshots/phase4-midnight.png). The suite drives Chromium drag events directly. Native pointer drag and authenticated SSH remain outside this check. The Web Interface Guidelines skill and bundled Raycast and Warp references informed review. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable, so the suite used Electron directly. React is outside this app?s stack.

## Phase 6 visual refinement

The application was launched and inspected before changes. The first implementation was reviewed in a second live capture, including splits, settings, the palette, and a tooltip. The final pass improved settings alignment and footer legibility, narrowed the scrollbar thumb and separator focus treatment, and refined the hooked J mark.

- [Phase 6 baseline](../screenshots/phase6-before.png), [first refinement](../screenshots/phase6-pass2.png), and [final single terminal](../screenshots/phase6-final.png)
- [Final split panes](../screenshots/phase6-final-splits.png), [compact window](../screenshots/phase6-final-compact.png), and [hover tooltip](../screenshots/phase6-final-tooltip.png)
- [Command palette](../screenshots/phase6-final-palette.png), [Porcelain settings](../screenshots/phase6-final-settings.png), and [Midnight](../screenshots/phase6-final-midnight.png)

Chromium reported that the shipped Symbols Nerd Font Mono rendered both previously missing Powerline prompt glyphs. The default single-pane view showed 39 rows at the baseline dimensions, up from 37. The caption overlay reported a 40 px height, and the layout buttons ended at the start of the native caption region. Phase 6 screenshots are renderer captures. The native window capture source was unavailable for the isolated test window.

The final Electron regression run passed terminal I/O, search, tab and split operations, workspace restore, SSH refusal handling, text and image previews, local Git metadata, and both new and legacy settings. It also passed contextual and always-visible pane headers, shell exit and Restart, and tooltip behavior. Across 135 base palette combinations, the lowest measured foreground, muted, or accent contrast was 5.68:1. `npm run check` passed.

An exploratory run returned a Windows exception during shutdown. Both final runs exited normally and the existing node-pty `AttachConsole failed` cleanup diagnostic remained. The native backend was left intact. The local `design-taste-frontend` and `playwright-cli` skills were unavailable. The installed web-design guidelines, bundled Warp and Raycast references, and Electron inspection informed verification.

## Phase 6 File Explorer and File Viewer

`npm run check` and `npm run verify:widgets` passed under the installed Node 22 runner. The Electron suite used an isolated profile, real filesystem IPC and PTYs, and deterministic picker and move/discard confirmation responses. It verified virtual scrolling through 2,500 entries, on-demand tree expansion, dotfile visibility, watcher refresh and suspension, scoped access refusal, competing creates, rename, copy and move, text editing and saving, external-change detection with draft retention and confirmed reload, workspace restoration, exact JSON number formatting, basic XML formatting, safe Markdown rendering, PNG decoding, hex reads, and append-follow on a log above 2 GiB. It also exercised legacy workspace loading and repeated widget creation and disposal. The renderer stayed sandboxed. Test-only background throttling was disabled so the occluded desktop runner could capture frames; the hidden-tab lifecycle was tested separately inside the app.

Both widgets were visually inspected in Electron at 1,350 × 800 with details and source and at 820 × 600 with a tree and editor. The Web Interface Guidelines and bundled Warp reference informed review. The dedicated design-taste-frontend, awesome-design-md, and playwright-cli skills were unavailable. Electron renderer captures and native widget automation supplied the visual fallback.

| Theme | Wide | Compact |
| --- | --- | --- |
| Graphite | [Details and source](../screenshots/phase6-files-dark-wide.png) | [Tree and editor](../screenshots/phase6-files-dark-compact.png) |
| Porcelain | [Details and source](../screenshots/phase6-files-light-wide.png) | [Tree and editor](../screenshots/phase6-files-light-compact.png) |
| Midnight | [Details and source](../screenshots/phase6-files-midnight-wide.png) | [Tree and editor](../screenshots/phase6-files-midnight-compact.png) |

Native pointer drag, a screen-reader pass, the Windows Recycle Bin UI, and sustained concurrent terminal/filesystem throughput remain unverified. Hidden-file filtering currently uses dot-prefixed names. Moves use same-volume rename, and recursive copy skips symlinks. Search covers the loaded directory tree and file window. Markdown supports basic headings, lists, quotes, emphasis, and fenced code. See [PERFORMANCE.md](PERFORMANCE.md) for limits and benchmark outcomes.

## Baseline and redesign

The original Electron app used a native title bar, a tab row, a wrapping toolbar, and an outlined terminal pane. Most features shared the same top-level visual weight. Saved workspaces and SSH profiles were accessible through dialogs, and the app had no workspace sidebar or command palette. The PTY startup handler returned before registering output, input, resize, and exit tracking. The redesign restores that event path.

The renderer remains plain JavaScript with xterm.js and node-pty. Electron's caption overlay supplies native window controls. The redesigned shell gives frequent navigation a rail, contextual actions to pane headers, and session metadata to the status bar. The render path still writes PTY output directly to xterm.

| Capture | Evidence |
| --- | --- |
| [Original app](../screenshots/before.png) | Existing toolbar, tabs, and pane chrome |
| [Redesigned Windows window](../screenshots/after-native.png) | Native caption buttons and integrated tabs |
| [Terminal](../screenshots/after.png) and [compact window](../screenshots/after-compact.png) | Real PowerShell output, including at 760 × 550 |
| [Split panes](../screenshots/after-splits.png) and [workspace sidebar](../screenshots/after-workspaces.png) | Multiple tabs, split directions, and saved layout |
| [Command palette](../screenshots/after-palette.png), [profile picker](../screenshots/after-profiles.png), [tab menu](../screenshots/after-tab-menu.png), and [search](../screenshots/after-search.png) | Keyboard-accessible transient controls |
| [Settings](../screenshots/after-settings.png), [Porcelain](../screenshots/after-light.png), and [Midnight](../screenshots/after-midnight.png) | Theme and sidebar variations |
| [SSH profile editor](../screenshots/after-ssh.png), [file explorer](../screenshots/after-files.png), and [Git status](../screenshots/after-git.png) | Connection management, file preview, and local branch metadata |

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

## Dockly link (December 2026, macOS)

`node --test tests/dockly-link.test.cjs` passes (8 tests), `npm test` passes (414 of 418, 4 skipped as before) and `npm run check` is clean on Node 22. JovTerm ran from source with a temporary `--user-data-dir` and the link on: the link started at launch from the kept setting, wrote `dockly-link.json` with mode 0600, and Dockly's client (`agent/dockly/jovterm.py` in the Dockly fork) listed both terminals, saw `running` with the command's label and then the `done` attention of a failing command in a hidden tab, and focused the first tab. Settings → Phone with the switch on: `screenshots/macos/settings-phone-dockly-dark.png` (Graphite only; Porcelain and Midnight not captured). Not yet run on Windows or Linux.

## Claude block, bookmarks and the wider Dockly link (December 2026, Windows)

`node --test tests/claude-launch.test.cjs tests/dockly-link.test.cjs` passes (18 tests), `npm test` and `npm run check` pass on Node 22. A scratch Electron harness ran JovTerm from source with a temporary profile and stubbed confirmations, turned on the link and both new switches, and checked over HTTP: capabilities, targets (the saved project and the open workspace), two bookmarks (a `javascript:` address refused, bare hosts given http), the PTY pid from main; the tail holding a marker echoed in PowerShell; a failed command block (`exit 3`) reporting `canRestart` and running again from `/v1/terminal/<id>/restart` while the running shell got 409; a bookmark opening in the default browser (stubbed `openExternal`); `/v1/claude` refusing `bypassPermissions` and starting Claude Code in plan mode in the project's workspace, its block listed with kind `claude` and a session id and its screen readable; and a captured layout restoring the block waiting for Resume with the same session id. The Claude dialog, the Bookmarks dialog, Settings → Phone and the launchpad were inspected in Graphite, Porcelain and Midnight. The Dockly card (`panel/jovterm.js` in the fork) was inspected with its `?demo=1` data: rows with the Claude chip, the detail view with filters and last lines, the launcher, bookmarks and the Claude conversation. Screenshots were inspected, not stored. Not run: macOS and Linux, and Dockly's agent against a live JovTerm on a phone.

## Ctrl+click path menu (December 2026, Windows)

`node --test tests/terminal-links.test.cjs` passes (8 tests: quoting for PowerShell, cmd, POSIX shells, fish and Nushell with refusals; programs by extension and execute bit; `term:inspect-path` and `term:path-action` reveal and Open With, declined and accepted). `npm run verify:terminal` passes with Ctrl+click now choosing Open in File Viewer and Open in JovTerm from the menu. A scratch Electron harness with a temporary profile printed the path of a `.cmd` in a folder with a space: the menu listed Run in This Terminal, Open in File Viewer, Open With…, Show in File Explorer and Copy Path; Show in File Explorer named the real path (stubbed `showItemInFolder`); Run typed `& '…\my tools\hello.cmd'` and the program's output appeared; Run was disabled outside a shell block; a folder listed Open in JovTerm, Open in File Explorer and Copy Path and opened a File Explorer block. The menu was inspected in Graphite, Porcelain and Midnight; screenshots were not stored. Not run on macOS or Linux.

## Settings → Permissions (December 2026, macOS)

Cause, on the installed 0.4.1: Screen Recording was on in System Settings, `screencapture` in a JovTerm terminal failed, and the `com.apple.TCC` log said `Failed to match existing code requirement for subject dev.jovterm.app`. After the permission was given again and JovTerm reopened, `screencapture` worked.

`node --test tests/mac-permissions.test.cjs` passes (4 tests), and `npm test` (442 of 446, 4 skipped) and `npm run check` pass on Node 24. A scratch Electron run from source with a temporary profile read the real state and showed the page in all three themes; the installed app's Repair state was set by hand for the captures (`screenshots/macos/settings-permissions-dark.png`).

Signing: two `electron-builder --mac dir` builds with different versions have different code hashes and the same designated requirement (`identifier "dev.jovterm.app" and certificate leaf = H"35e2…"`); the second satisfies the first's, the installed ad-hoc 0.4.1 does not, and `codesign --verify --deep --strict` passes for both. A signed build started with a temporary home folder and opened a shell.

- Not checked: a permission kept through a real update between two signed releases, signing on the release runner (offline), Repair in a packaged build (`tccutil` is stubbed in the tests), a screen reader. No benchmark was run.
