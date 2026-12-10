# macOS port plan

JovTerm is built and verified on Windows only. This file lists what ties it to Windows and the planned steps for a macOS build, so the port can start on a Mac without rediscovering them. Nothing here is implemented yet; update the status table as steps land.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| 1 | Run from source on macOS (`npm start`) with a login shell | Planned |
| 2 | Paths, grants and validation for POSIX paths | Planned |
| 3 | Window chrome (traffic lights instead of the Windows caption overlay) | Planned |
| 4 | Process control, Git cancel and tool lookup | Planned |
| 5 | Monitoring collector for macOS | Planned |
| 6 | Shell profiles, SSH and directory tracking | Planned |
| 7 | Packaging, signing, notarization and updates | Planned |
| 8 | Verification harnesses and screenshots on macOS | Planned |

## Windows-specific code to adapt

- **Paths:** `src/main/util.js` `localPathPattern` and `isLocalPath` accept only drive paths (`C:\…`). `renderer.js` (`savedDirectory` and OSC 7 / OSC 9;9 handling), `main.js` (`folder:branch`), `commands.js` (directory check), `src/main/git.js` (`validRelative` rejects `C:`) and the widget configs assume drive letters or backslashes. Introduce one platform-aware path validator in `util.js` and reuse it; keep `..` rejection, control-character rejection and the grant checks. Path comparisons that lowercase (`sameFilePath`, `openGitWidget`, `parseRefs` worktree check) must stay case-insensitive on Windows only. APFS is usually case-insensitive but can be case-sensitive.
- **Terminal profiles:** `src/main/terminal.js` starts PowerShell, cmd and WSL from `System32`, wraps commands with `-EncodedCommand`, and uses ConPTY. On macOS, add a `shell` profile that runs the user's login shell (`$SHELL -l`, falling back to `/bin/zsh`) and hide the Windows profiles. `profileNames` in `chrome.js` and saved `profile` values must keep loading. Command blocks need a POSIX wrapper that reports exit status (like the WSL branch). Directory tracking needs OSC 7 from zsh (`precmd` hook), similar to the cmd `PROMPT` injection.
- **SSH:** `terminal.js` runs `System32/OpenSSH/ssh.exe`; on macOS use `/usr/bin/ssh`. Keep host-key verification and OpenSSH authentication.
- **Window chrome:** `main.js` uses `titleBarOverlay` (Windows caption buttons) and the `themeWindow` IPC sets overlay colours. On macOS use `titleBarStyle: 'hiddenInset'` with `trafficLightPosition`, leave room for the traffic lights at the left of the top tab row, and keep `-webkit-app-region` drag areas. `setAppUserModelId` is already Windows-only.
- **Shortcuts:** shortcuts are Ctrl-based (Ctrl+Shift+letters for the app, Ctrl+T/K in the Git block). On macOS map them to Cmd where the platform expects it, show the right labels in the palette and tooltips, and leave Ctrl free for the terminal.
- **Process control:** Git cancel in `src/main/git.js` kills the process tree with `taskkill /T /F`. On macOS, spawn Git in its own process group (`detached: true`) and kill the group (`process.kill(-pid, 'SIGTERM')`, then `SIGKILL`). `which()` in `util.js` uses `where.exe`; use `/usr/bin/which` or a PATH search. GUI apps on macOS start with a minimal PATH, so resolve the login shell's PATH once (Homebrew Git lives in `/opt/homebrew/bin`).
- **Monitoring:** `src/main/helper.js` and `src/main/metrics.js` collect metrics through a PowerShell helper. macOS needs its own collector (`os` module plus `ps`, `vm_stat`, `sysctl`, `iostat`/`netstat` or `top -l`), behind the same lease-based provider. Feature-detect what is missing instead of faking values.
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
3. `npm start` will fail to start a shell until step 1 of the plan adds a macOS profile; start there.
