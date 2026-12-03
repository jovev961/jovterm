# JovTerm

A Windows desktop terminal with resizable panes, saved workspaces, OpenSSH profiles, and a local file explorer. Use the tab strip for sessions, the activity bar for navigation, and the command palette for keyboard access to common actions.

## Run from source

Use an active Node.js 22 installation with npm. From this folder, run:

```powershell
npm install
npm start
```

Choose PowerShell, Command Prompt, or WSL from the dropdown next to the new-tab button. Set the shell for the new-tab button, keyboard shortcut, and new splits in **Settings → Terminal**. New shells inherit the focused terminal's last reported folder when it is compatible with the selected profile. Windows PowerShell and Command Prompt report folder changes at the prompt. WSL requires a configured distribution and a shell that emits OSC 7 or OSC 9;9 for live directory tracking.

- **Ctrl+Shift+T** opens a tab. **Ctrl+Shift+W** closes the focused pane.
- **Ctrl+Tab** and **Ctrl+Shift+Tab** cycle tabs. **F2** renames the active tab. Drag tabs to reorder them, use the tab context menu, or press **Alt+Left/Right** while a tab is focused.
- **Ctrl+Shift+P** opens the command palette. Type to filter, press the arrow keys to select a command, and press **Enter** to run it.
- **Ctrl+Shift+B** toggles the sidebar. Drag its separator or focus it and use the arrow keys to resize. **Ctrl+Shift+J** toggles distraction-free mode.
- **Ctrl+Shift+Arrow** focuses the nearest pane in that direction.
- **Ctrl+Shift+F** searches the active terminal and its retained scrollback. Use **Previous** and **Next** to step through matches.
- **Ctrl+Shift+C** copies selected terminal text. **Ctrl+Shift+V** pastes into the focused terminal.
- **Split right** and **Split below** divide the focused pane. Drag the divider to resize it, or focus it and use the arrow keys.
- **Files** opens the local Files sidebar. Launch **Add Widget File Explorer** from the palette for an independent folder pane. Browse grants folder access. Use the path field or breadcrumbs to navigate within granted folders. Options include tree and details views, sorting, filters, dotfiles, favorites, and following the local terminal directory. Right-click or press Shift+F10 with a row selected for file actions, or drag a row onto a folder to move it. Hold Ctrl while dropping to copy.
- **Open File Viewer** opens a selected local file as a widget. Find and replace, edit, and save plain text and source files up to 1 MiB. Ctrl+F opens Find and Ctrl+S saves edits. Options include reload, wrap, JSON/XML formatting, and Follow for live logs. The viewer also supports basic Markdown, bounded image and hex previews, and alerts when the file changes on disk.
- **Ctrl+click** opens HTTP and HTTPS links in your default browser.
- **Workspaces** saves the current tab names, terminal splits and sizes, profiles, and folders. Opening a workspace adds fresh shells in new tabs. Preview panes and terminal output are excluded.
- **SSH** saves a display name, host or OpenSSH alias, and optional username and port. It uses the installed Windows OpenSSH client and its usual authentication and host-key checks. JovTerm saves no passwords.
- **Add Widget: System Monitor** opens live local metrics from the command palette. Use **Configure** to choose one metric group or combine several, set refresh, and show the last 1, 3, 5, or 15 minutes. CPU, memory, disk, and network are enabled initially. The Disk selector switches between throughput and per-volume capacity history. Enable GPU and CPU hardware when you need them.
- **Add Widget: Process Manager** opens a searchable local process table. Click a column to sort, or choose **Process tree** and filters under **Configure**. Focus the table and use the arrow keys to inspect a row. **End Process** opens a Windows confirmation. Missing or restricted readings appear as dashes.
- **Settings** saves the theme, accent, terminal font and cursor, default shell, sidebar placement, pane header mode, and status options. Contextual headers give a single terminal more space and stay visible for splits, previews, and shells you can restart. JovTerm includes a Nerd Font symbols fallback for prompts that use it.
- The status bar shows the session type, shell exit state, reported directory, local Git branch, and dimensions where available.
- **Restart** starts a fresh shell in the same pane after the previous shell exits or fails to open.

Closing a terminal pane ends its shell. Save a workspace if you want to reopen its layout in a later session.

## Development

Run `npm run check` to syntax-check the application. On Windows, run `npm run verify:monitoring` for the monitoring integration suite and `npm run benchmark -- --check` for the terminal performance gate. Add `--monitoring` to measure the monitoring workloads. See [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), [PERFORMANCE.md](PERFORMANCE.md), [ROADMAP.md](ROADMAP.md), and [VERIFICATION.md](VERIFICATION.md).
