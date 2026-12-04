# JovTerm verification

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

Background media: [settings](screenshots/wave/backdrop-settings.png), [Graphite](screenshots/wave/backdrop-dark.png), [Porcelain](screenshots/wave/backdrop-light.png), [Midnight](screenshots/wave/backdrop-midnight.png), [blur](screenshots/wave/backdrop-blur.png), and [tab video](screenshots/wave/backdrop-video.png). `verify:shell` draws a test image and WebM, checks the scheme refuses other paths, per-tab override and hiding, video playback, and release of the media element.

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
