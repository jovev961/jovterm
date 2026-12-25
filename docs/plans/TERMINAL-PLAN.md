# Terminal plan

The terminal block is JovTerm's core, but beyond folder tracking (OSC 7, OSC 9;9), notifications (OSC 9, 777, 99), web links, search, copy on select and right-click paste it has had little work since the blocks arrived. Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; it records the design of terminal features, custom keyboard shortcuts and the File Viewer editor. `../ROADMAP.md` holds the summary and `../ARCHITECTURE.md` the implemented design.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| T1 | Command marks from shell integration (OSC 133): prompt and output marks, exit code and duration, jump between commands, copy a command's output | Implemented 2026-12-17 |
| T2 | File paths in output open in File Viewer at the line (`file:line:col`), folders in File Explorer | Implemented 2026-12-17; container shells 2026-12-25; WSL and relative SSH paths: #47 |
| T3 | Paste check: confirm multi-line pastes and show the lines first | Implemented 2026-12-17 |
| T4 | Type in several panes at once (broadcast input to chosen panes of a tab) | Implemented 2026-12-17 |
| T5 | Terminal settings: scrollback length, per-pane zoom (Ctrl+= / Ctrl+- / Ctrl+0), Unicode 11 widths | Implemented 2026-12-17 |
| T6 | Keyboard hints: label hashes, paths, URLs and IP addresses on screen and copy one by its label | Implemented 2026-12-22 |
| T7 | WebGL renderer and inline images (sixel, iTerm2) as options | #45, #46; needs benchmarks first |
| K1 | Shortcut registry: every app shortcut gets an action id, a default chord and a scope | Implemented 2026-12-21 |
| K2 | Settings → Keyboard: rebind, unbind and reset, with conflict and reservation checks | Implemented 2026-12-21 |
| K3 | Block shortcuts (Docker Alt+1–4, Git F4, Browser Ctrl+F, …) in the registry | Implemented 2026-12-22 |
| K4 | Export and import of custom shortcuts | #44 |
| F0 | File Viewer editor engine (see F) | Decided 2026-12-17: Monaco |
| F1 | Editor in File Viewer: one editing surface with line numbers, highlighting, theme and font from JovTerm | Implemented 2026-12-17 |
| F2 | Editing features: multi-cursor, folding, brackets, minimap, find and replace with regex, Go to Line, comment toggle, indentation | Monaco's defaults and a Minimap setting implemented 2026-12-17; render whitespace and indentation conversion: #48; the K2 conflict check for all of Monaco's keys (its main ones are listed): #49 |
| F3 | Several files per File Viewer block (file tabs) and Quick Open (Ctrl+P) inside the block's folder | Implemented: Quick Open 2026-12-22, file tabs 2026-12-23 |
| F4 | Git in the gutter: added, changed and deleted line marks; Annotate as a gutter column | #52 |
| F5 | Code intelligence that needs no server: JavaScript and TypeScript completion and errors, JSON schema checks | Implemented 2026-12-17 behind Settings → Editor → Code intelligence (off by default); JSON schemas: #53 |
| F6 | Markdown preview beside the source, scrolling together | #54 |

## T1 · Command marks (OSC 133)

The shell marks where its prompt starts (`OSC 133;A`), where the prompt ends and input begins (`B`), where output begins (`C`) and where the command finished (`D;<exit>`). These are the FinalTerm sequences that WezTerm, iTerm2, Ghostty, Windows Terminal and VS Code read, so a remote shell or prompt (Starship, oh-my-posh) that already prints them works too.

Shell hooks, injected the same way as the folder reports today (nothing in the user's home folder changes):

- PowerShell (Windows PowerShell and pwsh): the prompt wrapper in `src/main/shells.js` records `$?` and `$LASTEXITCODE` first, writes `D;<exit>` and `A`, then returns the original prompt text followed by `B`.
- cmd: `PROMPT` gains `A` before and `B` after the prompt (`src/main/terminal.js`). cmd cannot put `%ERRORLEVEL%` in its prompt, so its marks carry no exit code.
- bash (`shell-integration/bash/jovterm.bash`): the first `PROMPT_COMMAND` entry records `$?` and writes `D` and `A`; `B` is added at the end of `PS1` once.
- zsh (`shell-integration/zsh/.zshenv`): a `precmd` hook (first, so `$?` is the command's) writes `D` and `A`, a `preexec` hook writes `C`, and `B` is added at the end of `PS1`.
- fish: `fish_prompt`, `fish_preexec` and `fish_postexec` events.
- WSL, Nushell and SSH shells get no hooks; a shell that prints the sequences itself is still read.

When a shell gives no `C` (PowerShell, cmd, bash), the renderer takes the Enter typed at the prompt as the start of output, as the long-command timer already does. An Enter typed after a command ended and before the next prompt was drawn starts its command at that prompt's `B`. When a prompt theme drops `B`, the command text falls back to the renderer's prompt-row guess.

PowerShell reports `$LASTEXITCODE` for a failed command only when it changed during the command, so a failed cmdlet after a failed program reports 1, not the program's old code; the prompt puts `$LASTEXITCODE` back unchanged.

Renderer (`src/renderer/core/terminal-marks.js`, pure parsing in exported functions for tests):

- Each command keeps an xterm marker for its prompt, its output and its end, its exit code, start time, duration, folder (read at Enter, after the shell's folder report) and command text. At most 1000 commands per terminal; a command whose markers leave the scrollback is dropped. Nothing is saved with the layout.
- A resize rewraps lines and xterm can leave a marker on a continuation row; on Windows ConPTY then repaints and can move it again. `realign` puts prompts and ends back on the first row of their line, at the resize and 300 ms later.
- A 3 px bar in the left padding beside each finished prompt (xterm decoration, `allowProposedApi`): muted for success or unknown, `--danger` for a non-zero exit. Its tooltip gives the exit code and duration; clicking it opens a menu with Copy Command, Copy Output, Copy Command and Output, Select Output and Put at Prompt. With Effects on, command cards (`UI-PLAN.md`, slice 11) draw the whole command instead of the bar.
- Ctrl+↑ / Ctrl+↓ (⌘↑ / ⌘↓ on macOS) scroll to the previous or next prompt, only in the normal screen buffer and only in a shell that marks its commands, so full-screen programs (vim, htop, tmux) and unmarked shells keep those keys.
- Palette actions: Go to Previous Command, Go to Next Command, Copy Last Command Output.
- The long-command alert uses `D` for the end of a command, and says "failed (exit 2)" when the exit code is non-zero.
- A prompt drawn at or above an earlier command forgets that command: ConPTY clears a screen by blanking each row, so xterm keeps the markers of the cleared rows.
- Security: any program can print these sequences. Marks only move the view, copy text the terminal already shows and, with Put at Prompt, type one line at the prompt without Enter; they never run anything. Exit codes are parsed as bounded integers and other fields are ignored.

## T2 · File paths in output

A link provider (`term.registerLinkProvider`, `src/renderer/core/terminal-links.js`) finds paths in the line under the pointer, joining rows that wrapped and mapping wide characters to their cells: absolute Windows (`C:\x\y.js`) and POSIX paths, relative paths with a separator (`src/a.js`, `./a`, `../a`), and the location forms compilers and tools print: `file:12`, `file:12:5`, `file(12,5)` (MSBuild, tsc), `File "x.py", line 12` (Python), and `a/`/`b/` prefixes in `git diff` headers. URLs are left to the web links addon. A relative path needs an extension, a trailing separator or a line number, so words like `and/or` stay plain. Quotes bound a path only when it has spaces or Python's `, line N` follows. Hovering underlines; Ctrl+click (⌘-click) shows a menu of what to do with the path (below).

- Relative paths resolve against the folder of the command that printed them (from T1's marks), or the terminal's current folder.
- Opening goes through a new `term:open-path` channel (`src/main/terminal-paths.js`). The main process resolves the real path. Windows network paths (`\\server\share`, `//server`, `\\?\`) are refused before any lookup, because touching one signs in to that server. A file or folder inside a granted location opens at once; anything else asks first in a native dialog that names the real path ("Open C:\…\a.js in File Viewer?"). Shell reports still never grant access by themselves: the click and the native confirmation are the user's choice. A confirmed file is granted like a file opened with the picker; a confirmed folder is granted like a folder chosen with Browse.
- Files open in a File Viewer in the same tab, scrolled to the line with the line marked; a File Viewer already showing that file is reused. Folders open in a File Explorer.
- The Ctrl+click menu (December 2026). `term:inspect-path` finds the real path the same way without reading or granting anything and says whether it is a file, a folder or a program (Windows: `.exe`, `.com`, `.bat`, `.cmd`, `.ps1`; elsewhere the execute bit). A file offers **Open in File Viewer**, **Open With…** (`term:path-action` `open-with` grants the file, asking first outside the granted folders, then the existing `fs:open-with` chooser), **Show in File Explorer** (Finder, File Manager; `term:path-action` `reveal`, `shell.showItemInFolder`) and **Copy Path**; a folder **Open in JovTerm**, **Open in File Explorer** (`shell.openPath` on the folder) and **Copy Path**. A program also offers **Run in This Terminal**: it types the real path, quoted for the block's shell (`runPathCommand`: `& '…'` in PowerShell, `"…"` in cmd with `%` refused, single quotes in POSIX shells and fish, `^'…'` in Nushell), and Enter. It is enabled only in a shell block (not a saved command or Claude Code) whose shell is at its prompt, and never runs the printed text itself. SSH terminals offer Open in File Viewer and Copy Path.
- SSH terminals: absolute POSIX paths open in a remote File Viewer on the same profile; relative paths over SSH and WSL paths are #47.
- Container shells: an absolute path opens in that container, in File Viewer or File Explorer, after `container:inspect` says what it is. On an SSH host the look takes a Docker connection of its own and releases it. A relative path says why it does not open: the shell in the container does not report its folder.

File Viewer gained `reveal(line, column)`, which selects the line and scrolls it a third of the way down. A Go to Line field (Ctrl+G) moves to F2, where the editor brings its own.

## T3 · Paste check

Without bracketed paste (Windows PowerShell 5.1, cmd, older bash) a shell runs each pasted line as it arrives, and a trailing line break runs even a single command before it can be read. JovTerm's own paste paths ask first when the text has a line break and the program has not turned on bracketed paste: Ctrl+Shift+V (⌘⇧V), right-click paste, and the Edit menu's Paste on macOS (a capture-phase `paste` listener on the terminal host, ahead of xterm's). Plain Ctrl+V on Windows goes to the shell as ^V, where PSReadLine pastes by itself; JovTerm cannot see that. Serial blocks, snippets (which refuse unsafe inserts already) and the phone page are unchanged.

The sheet (`src/renderer/core/terminal-paste.js`, `#paste-dialog`) names the shell, lists the lines numbered (at most 200 lines of 400 characters, then a count), shows control characters as visible symbols in `--danger`, and offers Cancel, Paste as One Line (Paste Without Running for a single line) and Paste. Joining drops trailing line breaks and empty lines and removes the shell's continuation character at a line end (`` ` `` PowerShell, `^` cmd, `\` elsewhere and over SSH or in containers). Settings → Terminal → Confirm multi-line paste turns it off (`pasteCheck`, default on). A paste chosen after its terminal closed is dropped.

## T5 · Terminal settings (implemented 2026-12-17)

- **Scrollback.** Settings → Terminal → Scrollback (`scrollback`, 1000–100 000 in steps of 1000, default 4000; anything else on load falls back to 4000). `terminalOptions()` carries it, so a change reaches open terminals and Serial blocks at once; lowering it trims their history. xterm keeps 12 bytes per cell, so 10 000 lines at 120 columns hold about 14 MB of cell data per terminal (calculated, not measured). The benchmark keeps the default.
- **Per-pane zoom.** Ctrl+= / Ctrl+- / Ctrl+0 (⌘ on macOS, also with Shift and on the numeric keypad) change the focused terminal or Serial block by one pixel per step, between 6 and 48 px, and reset it. The step is kept per xterm instance (`terminalZoom`, a `WeakMap` in `renderer.js`) and never saved, so it ends with the block and a restored layout starts at 100%. It follows later font size changes as an offset. A zoomed block shows its size (`113%`) as a text button at the start of its header tools; clicking it resets. These chords no longer reach the program in the terminal (Ctrl+- would send ^_), as in Windows Terminal and VS Code. Palette: Terminal: Zoom In, Zoom Out, Reset Zoom.
- **Wide characters.** `@xterm/addon-unicode11` is loaded in every terminal and Serial block (`setUnicodeWidths`), so emoji and East Asian characters take two cells, as ConPTY and current shells count them. Settings → Terminal → Wide characters (`unicode11`, on by default) switches back to Unicode 6 widths for an older program whose cursor drifts. The phone page receives the choice with the terminal's look and loads the same addon, so shared screens line up.

## T4 · Type in several blocks (implemented 2026-12-17)

`src/renderer/core/terminal-broadcast.js`. Terminal blocks of one tab (shells, SSH and container shells, command blocks; not Serial blocks, where input reaches a device) form a group, and what is typed in any member goes to every other member until the group stops. The group is `tab.broadcast`, a `Set` of pane ids: live only, never saved with the layout, never across tabs.

- **Opening.** Ctrl+Shift+I (⌘⇧I, as in iTerm2) opens a sheet listing the tab's terminal blocks with the block name, folder or host and state; all start checked, or the current members when a group runs. Start needs two. With a group running the same chord stops it. Also in the palette (Terminal: Type in Several Blocks…, Terminal: Stop Typing in Several Blocks), the tab menu and the block menu.
- **Showing.** Each member has a 2 px accent rule along the top of its header (an inset shadow, so the header keeps its height; a `Highlight` border in forced colours) and a pressed header tool that stops the group. The status bar shows "Typing in N blocks", which opens the sheet.
- **Only typed input.** Capture-phase `keydown`, `keypress`, `input`, `compositionend` and `paste` listeners on each terminal host stamp the session, and JovTerm's paste paths stamp it too. Input is copied only within 150 ms of a stamp (xterm sends composed text from a zero-delay timer after `compositionend`), and never when `isTerminalReply` recognises it: mouse reports (SGR, urxvt, X10), focus in and out, device attributes, mode, status and window reports, and OSC, DCS and APC replies. A plain cursor position report looks like a modified F3 and is left to the time window. Mouse clicks, focus changes and the answers to a program's queries therefore stay in the block they belong to.
- **Delivery.** Each member receives the input through its own xterm (`term.input(data, true)`), so its command tracking, marks and start state apply as if typed there, and a block that is not running drops it as it would a key. A bracketed paste is unwrapped and given to `term.paste`, so each member brackets it only if its own program asked for bracketed paste. A flag stops members copying input they received.
- **Paste check.** A paste into a member asks when any member's program lacks bracketed paste, and the sheet says "Paste 2 lines into 3 blocks?". Paste as One Line joins with the continuation character of the block pasted into.
- **Ending.** A closed block, or one replaced by a connection switch, leaves the group; one block alone ends it. Closing the tab ends it.
- Not copied: snippet inserts, the Run of a command block, and input from a paired phone, which goes to its own terminal's PTY directly.

## T6 · Keyboard hints (implemented 2026-12-22)

`src/renderer/core/terminal-hints.js`. Ctrl+Shift+H (⌘⇧H; `terminal.hints`, or Terminal: Copy by Label… in the palette) labels the items on the screen of the focused terminal or Serial block, in full-screen programs too.

- **Items.** http(s) URLs, the paths T2 finds, UUIDs, IPv4 and IPv6 addresses with a port or prefix, hashes (7 to 64 hex characters with a digit and a letter) and numbers of 4 or more digits that are not part of a date, decimal or version. Where kinds overlap the first in this order wins. URLs behind OSC 8 link text are not listed.
- **Labels.** One letter each up to 26 texts, else two each (at most 676), so none is the start of another. The lowest item gets the easiest key, and equal texts share a label.
- **Keys.** A label copies its text as printed. With Shift on the last letter a URL opens in the browser and a path shows the Ctrl+click menu (T2) with the same checks; anything else, and paths in container shells and Serial blocks, is copied. Backspace takes a letter back; a letter without a label is ignored; any other key, a click, a resize or losing the focus closes. A JovTerm shortcut closes the hints and still runs; a Ctrl or Alt key meant for the program only closes them.
- **Input.** The overlay takes the focus while it is open, so keys, input methods and typing groups (T4) never reach a program. A program that asked for focus reports sees the focus leave and come back.
- **Output meanwhile.** Each frame xterm draws moves the labels with their text. New texts get none, and the hints close when no labelled text is left.

## T7

- **T7 Renderer and images.** The WebGL addon and the image addon are optional and off by default until the benchmark shows their cost.

## K · Custom keyboard shortcuts

K1, K2 and K3 are implemented in `src/renderer/core/shortcuts.js`. As built, where it differs from the plan below:

- The table is in its own file, not `chrome.js`, and groups actions by topic (Tabs and workspaces, Blocks, Terminal, Window and library). It also lists palette actions that have no default key, such as Settings, New workspace and Clear, so they can get one.
- Settings → Keyboard lists the blocks' keys that cannot be changed under "Inside a block", read only. A new shortcut that uses one of them says which blocks lose it.
- A saved change always wins over a default. An action whose key is taken shows "Not working: … uses these keys".
- The terminal warning covers every chord a terminal program reads, not only the listed ones. Copy terminal selection on Ctrl+C is worded differently: it copies only while something is selected and otherwise leaves ^C to the program.
- In a text field outside the terminal, keys that edit text (Ctrl+A/C/V/X/Z, word movement) keep editing even when an app shortcut uses them.
- Key names follow the keyboard layout (`navigator.keyboard.getLayoutMap`), because chords are matched on the physical key.
- Browser blocks forward the current app chords from the page (`browser:shortcuts`).
- The scope `browser` (2026-12-21, for Browser: Full Screen on F11) is the first block scope in the table: the action runs only while a Browser block is the current block, so terminals and other blocks keep the key. Full Screen also works when the block is current but does not have the focus.

**K1 · Registry.** One table in `chrome.js` gives each action an id (`tab.new`, `block.split-right`, `terminal.previous-command`, …), a title, a default chord and a scope: `app` (anywhere), `terminal` (a focused terminal) or a block type (`git`, `docker`, `browser`, …). The global handler, palette hints, tooltips and the shortcut list read from it, so a rebound key shows everywhere. Chords are stored platform-neutral, with `Mod` for Ctrl on Windows and ⌘ on macOS, and matched on the physical key (`event.code`), as `chordKey` does today.

**K2 · Settings → Keyboard.** A searchable list of actions grouped by scope, each with its chord as a `kbd`. Clicking the chord records the next key press (Escape cancels, Backspace unbinds). Before saving, the recorded chord is checked against:

1. **Other JovTerm actions** in the same scope, or in `app` scope when the new one is a block or terminal action and the reverse. The row shows "Already used by Split Right" with Replace (unbinds the other action) and Cancel.
2. **Reserved by the system**: chords the OS or Electron take before the page sees them, such as Alt+F4, Alt+Tab, Win-key chords, Ctrl+Alt+Delete on Windows, and ⌘Q, ⌘H, ⌘M, ⌘Tab, ⌘Space and ⌘` on macOS, plus the macOS Edit menu roles (⌘C, ⌘V, ⌘X, ⌘A, ⌘Z). These cannot be chosen and the row says why.
3. **Keys terminal programs need**: Ctrl+C, Ctrl+D, Ctrl+Z, Ctrl+R, Ctrl+L, readline's Ctrl+A/E/K/U/W and Alt+letter chords, Ctrl+←/→. Allowed for `app` and `terminal` scope, but only after a warning that programs in the terminal will no longer receive the key.
4. **Single keys without a modifier** (other than F-keys) are refused for `app` and `terminal` scope.

A program outside JovTerm that grabs a key globally (PowerToys, AutoHotkey) cannot be detected: the key never reaches the recorder, so the recorder says "Press the keys… If nothing appears, another program may be using them."

Each changed row has Reset; the footer has Reset All. Only changes are stored, in a new localStorage key `keybindings` (`{ version: 1, bindings: { id: chord | null } }`), validated on load: unknown ids are kept for newer versions, invalid chords fall back to the default, and a stored chord that now collides keeps the first action and marks the other as conflicting in the list instead of dropping it.

**K3 · Block shortcuts (implemented 2026-12-22).** The command keys of Git, Docker, GitHub, Jira, Network, Browser, File Explorer and File Viewer (Save) are in the table with their block as scope and a section each in Settings → Keyboard.

- Keys conflict only where both could answer: two blocks can share a key, and so can a block and a terminal.
- An app shortcut may cover a block's key after a warning. The block's action is not erased: its row says what covers it, and it works again when the app shortcut moves. A block action that wants an app shortcut's key asks to replace it.
- Each block keeps its own listener and asks `blockShortcut(event, scope)`, so when a key applies (which view, not while writing a message) has not changed. Commit and Commit and Push still work only in the message field.
- Not changeable: list navigation, Escape, single letters (rebase, Jira's M), Ctrl+Enter and Ctrl+S in forms and in the merge, rebase and diff editors, and Monaco's own keys. The K2 check knows the ones with a modifier.
- Letters and digits in Docker, GitHub, Jira and Network now match by physical key like every other shortcut.

**K4 · Export and import** of the `keybindings` value as a JSON file, validated like the stored value.

## F · File Viewer as a code editor

Today File Viewer is a `<pre>` for reading (a small regex highlighter for keywords, strings, comments and numbers, at most 3000 tokens) and a separate plain `<textarea>` for editing, with Find and Replace, JSON/XML formatting, log follow, Annotate and an external-change check. The goal is an editor that feels like VS Code for everyday edits, while File Viewer keeps its other views (image, hex, rendered Markdown, log follow) and its safety rules (bounded reads, revision-checked saves, non-UTF-8 and mixed line-ending files read-only, remote files over SFTP).

**F0 · Engine (decided 2026-12-17: Monaco).** The constraints are no bundler and no build step, a sandboxed renderer, and the CSP `script-src 'self'`.

| Option | For | Against |
| --- | --- | --- |
| Monaco (`monaco-editor`, the VS Code editor) | VS Code's editing, keys, find widget, minimap, folding and diff out of the box; its AMD build loads from `node_modules` with a script tag, no bundler; built-in JS/TS/JSON/CSS/HTML workers | Large: about 13 MB of files (roughly 4–5 MB more in the compressed installer, to be measured) and tens of MB of renderer memory once loaded; needs `worker-src 'self'` in the CSP; its own theme and keybinding system to map onto JovTerm's |
| CodeMirror 6 | Small and fast; very flexible theming | Ships as ES modules only, so it needs a bundler or a checked-in prebuilt bundle, which the project avoids |
| In-house (extend the textarea) | No dependency | Months of work to reach multi-cursor, folding, undo grouping and large-file speed |

Decision: Monaco, used unmodified from npm, loaded only when the first File Viewer block shows a text file (never at startup), one copy per window shared by all viewers, each editor disposed with its block. Memory and startup are measured with the benchmark before and after, and the result recorded in `../PERFORMANCE.md`. JovTerm changes it only through its public API (themes, commands, keybindings, language and completion providers), never by forking it: Monaco is built from the VS Code repository with its own build, and a fork would have to be rebuilt and merged on every release. If the API cannot do something, record it here first.

**F1 · Editor (implemented 2026-12-17).** One editing surface replaces the Source / Edit toggle for text files: always editable unless the file is read-only, and the status line then says "Read only" while typing shows why (part of a large file, not valid UTF-8, Follow end of file). JovTerm's three themes and accent map to an editor theme built from the CSS tokens (`editorTheme` in `src/renderer/widgets/file-editor.js`), redefined whenever Appearance changes; over a background image the text area is transparent like a terminal's. The font family, size and ligatures follow the terminal font setting. Save (Ctrl+S, an editor action per editor), the unsaved state, the revision check and the external-change conflict are as before; undoing back to the saved text is clean again (Monaco's alternative version id against the saved one, no text comparison per keystroke). Files over the edit limit and tail previews open read-only in the editor; a tail preview shows no line numbers. Rendered Markdown, images, hex dumps, Follow end of file, Format and Annotate stay. Annotate is drawn beside the editor from its visible lines, so it follows scrolling and folding; F4 moves it into the gutter.

Loading and lifetime: `loadMonaco` adds Monaco's AMD loader (`node_modules/monaco-editor/min/vs/loader.js`) the first time a File Viewer shows a text file, and the page keeps one copy. Nothing else in the page uses AMD after startup, so the loader's global `define` and `require` are safe. Each viewer owns one model (its text, undo history and unsaved edits) for its whole life and an editor widget only while it is visible: hiding the tab or workspace disposes the widget and keeps the model, and closing the block disposes both. Monaco starts its web workers from `blob:` URLs that `importScripts` the worker file, so the page's CSP gained `worker-src blob:`; scripts still load only from the app (`script-src 'self'`). Monaco is pinned (`0.58.0`, exact). Its README calls the AMD build deprecated, so a future Monaco release without it would need a checked-in build or a bundler; record that decision here before upgrading.

**F2 · Editing.** Multi-cursor (Alt+click, Ctrl+D), column selection, folding, bracket matching and auto-closing, minimap (setting), find and replace with regex, case and whole-word, Go to Line (Ctrl+G), toggle comment (Ctrl+/), indentation detection and conversion, render whitespace, word wrap. The editor's shortcuts take part in the K2 conflict check under a `file-viewer` scope. Implemented with F1 as Monaco's defaults: multi-cursor, column selection, folding, brackets, find and replace (the block's Find button and Ctrl+F open Monaco's find widget, Ctrl+H replace), Go to Line, comment toggle, indentation detection, the Wrap lines setting and Settings → Editor → Minimap. JovTerm's own Ctrl+Shift chords, F2 (rename tab) and Ctrl+Tab win over Monaco's, because the app's key handler runs first. Open: render whitespace and indentation conversion settings (#48), and the K2 conflict check for all of Monaco's keys (#49).

**F3 · Several files.** A strip of file tabs inside the block (unsaved dot, middle-click closes, closing an unsaved file asks), and Quick Open (Ctrl+P while the block is focused) listing files under the block's granted folder. The layout saves the open paths, never contents.

Quick Open is implemented (2026-12-22): a popup under the block's header, nearest files first, opening as a file tab in the same block. Decisions: every typed word must appear in the path (as in the palette, no fuzzy matching); the list is read each time it opens instead of being indexed and watched; a file with no granted folder around it offers Choose Folder…; SSH files are left out, because there is no granted folder there and a recursive SFTP walk is slow. File tabs are implemented (2026-12-23): files from Explorer, Git and terminal paths open in the File Viewer used last in the tab, wrap stays per block, and only the selected file is watched.

**F4 · Git in the gutter.** Added, changed and deleted line marks from the Git service against HEAD, refreshed on save and on repository events; clicking one shows the old lines with Revert Change. Annotate moves into the editor's gutter.

**F5 · Code intelligence without servers (implemented 2026-12-17).** Monaco's built-in workers give completion, hover and errors for JavaScript, TypeScript, JSON, CSS and HTML within the open file. Language servers for other languages are out of scope for now.

Settings → Editor → Code intelligence turns it on (`editorIntelligence`, off by default) and applies to open files at once. Monaco registers a language's service the first time a file of that language opens and cannot take it back, so with the setting off TypeScript, JavaScript, CSS, SCSS, Less and HTML files use a plain twin language (`jov-plain-typescript`, …) that loads the same highlighting through Monaco's own lazy loader and has no service, and no worker starts. Turning it on moves open files to the real language; turning it off moves them back, clears their checks and stops the workers. JSON's service switches in place (`setModeConfiguration`). Completion and hover popups follow the setting too.

A single file has no project around it, so TypeScript skips errors for imports it cannot resolve (2307, 2792, 7016) and JavaScript gets syntax errors only. JSON allows comments, warns on trailing commas and never fetches a schema (the CSP forbids network access anyway). JSON schema checks by `$schema` or file name are #53.

**F6 · Markdown.** Rendered Markdown beside the source, scrolling together, with the current safe renderer (no raw HTML).
