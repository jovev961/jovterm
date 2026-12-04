# JovTerm

A Windows desktop terminal with resizable panes, saved workspaces, OpenSSH profiles, and a local file explorer. Terminals, files, and monitors are blocks you arrange side by side. The widget bar on the right opens blocks, the workspace switcher beside the tabs changes projects, and the command palette reaches every action from the keyboard.

## Run from source

Use an active Node.js 22 installation with npm. From this folder, run:

```powershell
npm install
npm start
```

Choose PowerShell, Command Prompt, or WSL from the dropdown next to the new-tab button. Set the shell for the new-tab button, keyboard shortcut, and new splits in **Settings → Terminal**. New shells inherit the focused terminal's last reported folder when it is compatible with the selected profile. Windows PowerShell and Command Prompt report folder changes at the prompt. WSL requires a configured distribution and a shell that emits OSC 7 or OSC 9;9 for live directory tracking.

- **Ctrl+Shift+T** opens a tab. **Ctrl+Shift+W** closes the focused block.
- **Ctrl+Tab** and **Ctrl+Shift+Tab** cycle tabs. **F2** renames the active tab. Drag tabs to reorder them, use the tab context menu, or press **Alt+Left/Right** while a tab is focused.
- **Ctrl+Shift+P** opens the command palette. Type to filter, press the arrow keys to select a command, and press **Enter** to run it.
- **Ctrl+Shift+N** opens the block launcher for shells, widgets, and saved SSH connections. **Ctrl+Shift+D** splits right and **Ctrl+Shift+E** splits below. A block opened from the widget bar splits the roomiest block.
- **Ctrl+Shift+M** magnifies the focused block over the others and restores it. Clicking the dimmed area also restores it. Shells behind it keep running at their own size.
- **Ctrl+Shift+B** toggles the widget bar. **Ctrl+Shift+J** toggles distraction-free mode. Drag widget bar items to reorder them, or right-click one to move or remove it.
- **Ctrl+Shift+Arrow** focuses the nearest block in that direction, and **Ctrl+Shift+1–9** focuses a block by its position. Drag a block header to move it.
- **Ctrl+Shift+F** searches the active terminal and its retained scrollback. Use **Previous** and **Next** to step through matches.
- **Ctrl+Shift+C** copies selected terminal text. **Ctrl+Shift+V** pastes into the focused terminal.
- Drag the gap between blocks to resize them, or focus it and use the arrow keys. Only the blocks touching that gap change size, until one reaches its minimum.
- **Files** in the widget bar opens a File Explorer block. Browse grants folder access. Click the path in the header to type a location, double-click `..` or press Backspace to go up, and use Back or Alt+Left to return. Going above a granted folder asks you to choose it. Click a column to sort, type or press Ctrl+F to filter, and use the eye button for dotfiles. The settings button has the tree view, type filter, favorites, Folders First, and following the local terminal. Right-click or press Shift+F10 for file actions, or drag a row onto a folder to move it. Hold Ctrl while dropping to copy. Perm shows what Windows reports, which is only the read-only attribute.
- **Open File Viewer** opens a selected local file as a widget. Find and replace, edit, and save plain text and source files up to 1 MiB. Ctrl+F opens Find and Ctrl+S saves edits. Options include reload, wrap, JSON/XML formatting, and Follow for live logs. The viewer also supports basic Markdown, bounded image and hex previews, and alerts when the file changes on disk.
- **Ctrl+click** opens HTTP and HTTPS links in your default browser.
- **Workspaces** (Ctrl+Shift+O) hold their own tabs. Switching keeps the other workspace's shells running. JovTerm reopens your workspaces at launch with fresh shells, and SSH blocks wait for **Connect**. Turn this off in **Settings → Terminal**. **Save or Edit Workspace** stores a named layout, icon, and color that you can reopen later. Terminal output and file contents are never saved.
- **Projects** (Ctrl+Shift+G, or **projects** in the widget bar) are saved folders. Clicking one opens a workspace for it with a terminal in that folder. If its workspace is already open, JovTerm switches to it and adds another terminal, File Explorer, or both, depending on the project's **On click, open** setting. The **…** button or a right-click opens something else, switches without opening anything, or runs a linked command. After a restart the first click restores the project's blocks without adding one. New shells in a project workspace start in its folder. Use **Browse** to choose the folder if you want File Explorer to open it without asking.
- **Saved commands** (**command** in the widget bar) run a tool such as `npm run dev` or `lazygit` in its own block. Each appears in the widget bar, the block launcher, and the palette. When it ends, the block shows the result and a **Run** button. An empty folder means the linked project's folder, or the folder of the terminal you are in. After a restart the block waits for **Run** unless you turned on **Run when a workspace reopens**. **Ctrl+Shift+R** runs or restarts the focused block when it is not running.
- **Snippets** (Ctrl+Shift+S) insert saved text into the focused terminal. **Enter** inserts and **Ctrl+Enter** inserts and runs. Text with several lines or tabs is inserted only where the program supports bracketed paste, because other shells would run each line.
- Link a command or snippet to a project to list it first there and hide it in other workspaces. Commands and snippets are stored as plain text, so leave out passwords and tokens.
- Right-click a tab to pick a background color for it.
- **SSH** connections are in the menu beside the new-tab button. A profile saves a display name, host or OpenSSH alias, and optional username and port. It uses the installed Windows OpenSSH client and its usual authentication and host-key checks. JovTerm saves no passwords.
- **Add Widget: System Monitor** opens live local metrics from the command palette. Use **Configure** to choose one metric group or combine several, set refresh, and show the last 1, 3, 5, or 15 minutes. CPU, memory, disk, and network are enabled initially. The Disk selector switches between throughput and per-volume capacity history. Enable GPU and CPU hardware when you need them.
- **Add Widget: Process Manager** opens a searchable local process table. Click a column to sort, or choose **Process tree** and filters under **Configure**. Focus the table and use the arrow keys to inspect a row. **End Process** opens a Windows confirmation. Missing or restricted readings appear as dashes.
- **Settings** saves the theme, accent, terminal font and cursor, default shell, widget bar, and status bar options. JovTerm includes a Nerd Font symbols fallback for prompts that use it.
- Block headers show the shell, its folder, the local Git branch, and its state when it is not running. The optional status bar repeats this with terminal dimensions.
- **Restart** starts a fresh shell in the same pane after the previous shell exits or fails to open.

Closing a terminal block ends its shell. JovTerm runs one window; opening it again focuses the existing one.

## Build an installer

```powershell
npm run dist      # dist\JovTerm-Setup-<version>.exe, a per-user installer with Start menu and desktop shortcuts
npm run pack      # dist\win-unpacked\JovTerm.exe without an installer
npm run icon      # re-renders build\icon.png from the mark
```

The installer is not code-signed, so Windows SmartScreen asks for confirmation on first run (More info › Run anyway). The installed app uses the same data folder as `npm start` (`%APPDATA%\jovterm`), so settings, workspaces and backgrounds carry over. Both share one window: close the installed app before testing with `npm start`.

## Release an update

Installed copies check [GitHub Releases](https://github.com/jovev961/jovterm/releases) at launch and every six hours (Settings › About can turn this off or check now). A newer version downloads in the background and installs when you restart or quit.

1. Raise the version and tag it: `npm version patch` (or `minor`). Installed copies only update to a higher version.
2. Push the commit and tag: `git push --follow-tags`.

The [Release workflow](.github/workflows/release.yml) then checks that the tag matches `package.json`, runs `npm run check` and `npm test`, builds the installer on a Windows runner, and publishes it with `latest.yml` using the workflow's own token. Follow it under the repository's Actions tab. Releases are published only by the workflow, so every release carries the installer, `latest.yml` and the block map together.

Updates are verified against the SHA-512 in `latest.yml` and downloaded over HTTPS. The app is not code-signed, so a signature is not checked; anyone who can publish releases on the repository can ship an update.

## License

[MIT](LICENSE). The bundled Nerd Fonts symbols are under their [own license](assets/fonts/LICENSE).

## Development

Run `npm run check` to syntax-check the application and `npm test` for unit tests. On Windows, run `npm run verify:shell` and `npm run verify:widgets` for the desktop suites, `npm run verify:monitoring` for the monitoring integration suite and `npm run benchmark -- --check` for the terminal performance gate. Add `--monitoring` to measure the monitoring workloads. See [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), [PERFORMANCE.md](PERFORMANCE.md), [ROADMAP.md](ROADMAP.md), and [VERIFICATION.md](VERIFICATION.md).
