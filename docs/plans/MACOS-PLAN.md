# macOS port plan

JovTerm was built on Windows. This file tracks the macOS port: what tied it to Windows and what has landed. Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; update the status table as steps land.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| 1 | Run from source on macOS (`npm start`) with a login shell | Done |
| 2 | Paths, grants and validation for POSIX paths | Done |
| 3 | Window chrome (traffic lights instead of the Windows caption overlay) | Done |
| 4 | Process control, Git cancel and tool lookup | Done |
| 5 | Monitoring collector for macOS (System Monitor, Process Manager, Network) | Done; CPU temperature and GPU load need root and show as unavailable |
| 6 | Shell profiles, SSH and directory tracking | Done |
| 7 | Packaging and updates (self-signed, no notarization) | Done; end-to-end update check: #70 |
| 8 | Verification harnesses and screenshots on macOS | Partial: unit tests, `verify:git`, `capture:macos`; `verify:shell`, `verify:widgets`, `verify:monitoring` and the benchmark are still Windows-only (#68) |

## What landed (December 2026)

- **Shells:** `src/main/shells.js` holds the profile catalog per platform (Windows: PowerShell, cmd, WSL; macOS and Linux: the login shell plus installed zsh, bash, fish, Nushell and `pwsh`, found in `/etc/shells`, Homebrew and the system folders). `shell:profiles` reports what is installed; the renderer keeps the same ids in `chrome.js` (`profileCatalogs`) and hides missing shells. Saved commands run as `shell -l -i -c command` so aliases and PATH load. Shells started from the Finder get `LANG=en_US.UTF-8` when no locale is set.
- **Directory tracking:** `shell-integration/zsh/.zshenv` (via `ZDOTDIR`, restoring the user's own) and `shell-integration/bash/jovterm.bash` (via `--rcfile`, reading the login files itself) emit OSC 7 at each prompt; fish uses `--init-command` and `pwsh` the prompt wrapper. The renderer accepts OSC 7 only from this machine's host name, so `ssh` inside a local shell is not mistaken for a local folder.
- **Paths:** `isLocalPath`/`pathKey` in `src/main/util.js` and `isLocalPathText`/`pathKeyText`/`pathSeparator` in `chrome.js` dispatch on the platform. Comparisons are case-insensitive on Windows only. Grants store real paths, because `/tmp` and `/var` are links into `/private`. File names reject only `/`, NUL and control characters outside Windows.
- **Processes:** `which()` searches the login shell's PATH (read once with `$SHELL -ilc`), which Git, Docker and helpers also get. Git operations that can be cancelled start in their own process group and `stopTree` signals the group (`taskkill /T` on Windows).
- **Window:** `hiddenInset` title bar with the traffic lights at (14, 13), 78 px kept for them in `.titlebar` (dropped in fullscreen), a minimal app menu (About, Hide, Quit, Edit, Window) without reload or close, and Cmd as the app modifier (`primaryKey`, `shortcutLabel`). Cmd+C/V come from the Edit menu, Cmd+K clears.
- **node-pty:** its 1.1.0 prebuilt `spawn-helper` ships without the execute bit; `scripts/fix-pty.cjs` (postinstall) and `scripts/after-pack.cjs` (build) fix it.
- **Monitoring:** `src/main/mac-metrics.js` is the macOS provider behind the same collector. There is no helper process: each due field runs one short system tool by absolute path (`ps`, `vm_stat`, `sysctl vm.swapusage`, `ioreg` disk statistics, `df`, `netstat -ibn`, `netstat -anvl`, `ifconfig`, `route`, `networksetup`) with the C locale, an 8 s timeout and a bounded reply, so nothing runs while no visible block reads a field. Used memory counts app, wired and compressed pages as Activity Monitor does; the network total leaves out loopback, tunnels and peer-to-peer links. `netstat -anvl` names every socket's pid without root; names and start times come from `ps`. Processes are identified by pid and start second; only the user's own can be ended, after the confirmation, and the start time is read again just before `SIGTERM`. CPU temperature and GPU load need `powermetrics` as root and are reported as unavailable; Apple silicon reports no clock. Local ping in the Network block runs `/sbin/ping` (`/sbin/ping6` for IPv6 addresses).
- **Packaging and updates:** `npm run dist:mac` builds an arm64 DMG and zip (see Signing). `src/main/mac-updater.js` replaces electron-updater on macOS: it reads `latest-mac.yml`, verifies the zip's SHA-512, bundle id, version and signature, and swaps the bundle after the app quits. The release workflow builds Windows and macOS in parallel and publishes one release from a third job.

- **Signing (2026-12-22):** `scripts/mac-sign.cjs` signs every build with the self-signed certificate "JovTerm Signing" (valid to December 2046), chosen by the SHA-1 fingerprint in that file. The private key is only in the login keychain of the owner's Mac, which is also the release runner. macOS ties Screen Recording and Accessibility to the bundle id and this certificate, so they last through updates. The release workflow sets `JOVTERM_REQUIRE_SIGNING`, which stops a build without the certificate; other builds fall back to ad-hoc. Gatekeeper still asks on the first open. To use another certificate, change the fingerprint; everyone then has to allow the permissions once more. Back up the key by exporting it from Keychain Access.
- **Integrations (2026-12-14):** ssh launches go through `sshProgram()` in `util.js`. SSH_ASKPASS outside Windows is a fixed `askpass.sh` with a Unix socket, both in a private temp folder that is removed at quit. The prompt reaches the helper in `JOVTERM_ASKPASS_PROMPT`, so no command line is parsed. gh and acli are also looked for in Homebrew and `~/.local/bin` and `~/bin` (`posixToolDirectories`). Open With picks an app and runs `open -a`. "Show in Finder" is labelled for the platform (`fileManagerName`). Browser pages forward Cmd chords. Serial is Windows-only for now (`available` and a clear state in a restored block). All the Electron integration harnesses except `verify:shell`, `verify:widgets`, `verify:monitoring` and the benchmark pass on macOS.

## Remaining

- #66: Serial block on macOS: a bridge for `/dev/cu.*` ports (the PowerShell bridge is Windows-only).
- #67: Monitoring: CPU temperature and GPU load (they need root through `powermetrics`, or a private framework).
- #68: Step 8: port `verify:shell`, `verify:widgets` and the benchmark (process-tree memory through `ps`) to macOS.
- #69: Intel Macs: add `x64` (or `universal`) to the mac target if needed.
- #70: check an update between two published releases.
- Linux: see `LINUX-PLAN.md`.

## Windows-specific code to adapt

- **Paths:** `src/main/util.js` `localPathPattern` and `isLocalPath` accept only drive paths (`C:\…`). `renderer.js` (`savedDirectory` and OSC 7 / OSC 9;9 handling), `src/main/app.js` (`folder:branch`), `commands.js` (directory check), `src/main/git.js` (`validRelative` rejects `C:`) and the widget configs assume drive letters or backslashes. Introduce one platform-aware path validator in `util.js` and reuse it; keep `..` rejection, control-character rejection and the grant checks. Path comparisons that lowercase (`sameFilePath`, `openGitWidget`, `parseRefs` worktree check) must stay case-insensitive on Windows only. APFS is usually case-insensitive but can be case-sensitive.
- **Terminal profiles:** `src/main/terminal.js` starts PowerShell, cmd and WSL from `System32`, wraps commands with `-EncodedCommand`, and uses ConPTY. On macOS, add a `shell` profile that runs the user's login shell (`$SHELL -l`, falling back to `/bin/zsh`) and hide the Windows profiles. `profileNames` in `chrome.js` and saved `profile` values must keep loading. Command blocks need a POSIX wrapper that reports exit status (like the WSL branch). Directory tracking needs OSC 7 from zsh (`precmd` hook), similar to the cmd `PROMPT` injection.
- **SSH:** `terminal.js` runs `System32/OpenSSH/ssh.exe`; on macOS use `/usr/bin/ssh`. Keep host-key verification and OpenSSH authentication.
- **Window chrome:** `src/main/app.js` uses `titleBarOverlay` (Windows caption buttons) and the `themeWindow` IPC sets overlay colours. On macOS use `titleBarStyle: 'hiddenInset'` with `trafficLightPosition`, leave room for the traffic lights at the left of the top tab row, and keep `-webkit-app-region` drag areas. `setAppUserModelId` is already Windows-only.
- **Shortcuts:** shortcuts are Ctrl-based (Ctrl+Shift+letters for the app, Ctrl+T/K in the Git block). On macOS map them to Cmd where the platform expects it, show the right labels in the palette and tooltips, and leave Ctrl free for the terminal.
- **Process control:** Git cancel in `src/main/git.js` kills the process tree with `taskkill /T /F`. On macOS, spawn Git in its own process group (`detached: true`) and kill the group (`process.kill(-pid, 'SIGTERM')`, then `SIGKILL`). `which()` in `util.js` uses `where.exe`; use `/usr/bin/which` or a PATH search. GUI apps on macOS start with a minimal PATH, so resolve the login shell's PATH once (Homebrew Git lives in `/opt/homebrew/bin`).
- **Monitoring:** done (see What landed). Windows keeps the PowerShell helper in `src/main/helper.js`; `registerMetrics` picks `src/main/mac-metrics.js` on macOS.
- **Files:** `files.js` uses `shell.trashItem` (works on macOS) and rejects Windows-invalid name characters; on macOS only `/` and NUL are invalid. `fs:reveal` uses `shell.showItemInFolder` (works on macOS, label it "Show in Finder"); `fs:open-with` starts `rundll32.exe shell32.dll,OpenAs_RunDLL` and needs a macOS replacement (for example an app picker followed by `open -a <app> <file>`).
- **SFTP:** `src/main/sftp.js` starts `%SystemRoot%\System32\OpenSSH\ssh.exe`; use `/usr/bin/ssh`. `src/main/askpass-helper.js` reads its prompt back through PowerShell and CIM and uses a Windows named pipe; on macOS use a small shell script as `SSH_ASKPASS` that sends `$1` to a Unix socket, and keep the per-connection token.
- **Fonts:** the default terminal font is Cascadia Mono; fall back to `SF Mono` / `Menlo` on macOS.
- **Notifications:** `src/main/notify.js` uses Electron notifications (macOS asks for permission on first use; the app must be signed for them to show reliably).

## Packaging and release

- `package.json` builds only `win` / `nsis`. Add a `mac` target (`dmg` and `zip`, `arm64` and `x64` or `universal`), `build/icon.icns`, and `hardenedRuntime` with entitlements that node-pty needs (`com.apple.security.cs.allow-jit` and `allow-unsigned-executable-memory` are typical for Electron).
- node-pty is a native module: rebuild it for the Electron version on the Mac (`npmRebuild` is off for Windows prebuilds; check whether macOS prebuilds ship, otherwise turn rebuilding on for the mac build).
- Signing and notarization need an Apple Developer ID and `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` (or an API key) as GitHub secrets. Unsigned builds run only after the user allows them in System Settings, and auto-update (`src/main/updates.js`) does not work for unsigned macOS apps.
- `.github/workflows/release.yml` runs on `windows-latest` only. Add a `macos-latest` job that builds the mac files and uploads them to the same release (the publish step must create the release once and add files from both jobs, as the comment in the workflow explains). `latest-mac.yml` is the macOS update manifest.

## Verification on macOS

- `npm run check` and `npm test` are platform-neutral except tests that assume Windows paths or `taskkill`; make those tests platform-aware rather than skipping them silently.
- The Electron harnesses (`verify:git`, `verify:widgets`, `verify:shell`, `verify:monitoring`) assume PowerShell sessions and Windows paths; adapt them per platform and store macOS screenshots under `screenshots/macos/`.
- Keep all the security rules in `AGENTS.md` and `CLAUDE.md`: sandboxed renderer, validated main-frame IPC, argument arrays, no secrets stored.

## Setting up the Mac

1. Install Node.js 22 (nvm or Homebrew), Git, and Xcode Command Line Tools (`xcode-select --install`, needed for node-pty).
2. Clone the repository, run `npm install`, then `npm run check` and `npm test` to see which tests are Windows-only.
3. `npm install` makes node-pty's `spawn-helper` executable (postinstall). `npm start` then opens your login shell.
