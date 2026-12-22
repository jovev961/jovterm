# Linux plan

JovTerm targets Windows, macOS and Linux (Ubuntu, Debian, Fedora and other desktop distributions); see "Every platform" in `AGENTS.md`. The POSIX work done for macOS (shell profiles, OSC 7 folder reports, `/usr/bin/ssh`, Unix-socket askpass, POSIX paths) already applies to Linux. Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; it records the steps and what is known. Update the status table as steps land.

| Step | Scope | Status |
| --- | --- | --- |
| L1 | Every-platform rule in `AGENTS.md` and `CLAUDE.md`; pull-request CI (`.github/workflows/ci.yml`) running `npm run check` and `npm test` on Windows, macOS and Ubuntu; `linux` cases in the helper tests | Implemented 2026-12-17 |
| L2 | Launch from source on Linux: window chrome (native frame or drawn caption buttons), the top tab row, shell detection on Ubuntu, screenshots in the three themes under `screenshots/linux/` | #60 |
| L3 | System Monitor, Process Manager and Network block on this PC: reuse the `/proc` and `ip` parsers that `src/main/remote-metrics.js` and `src/main/network-data.js` use for SSH hosts | #61 |
| L4 | Clear unavailable states: Serial (Windows-only bridge), Open With (no app chooser yet; `xdg-open` or a portal), notifications and anything else found in L2 | #62 |
| L5 | Packaging: `npm run dist:linux` (AppImage and deb, x64), a Linux job in `release.yml`, node-pty's native build in CI | #63 |
| L6 | Updates: AppImage through electron-updater; deb shows a "download the new version" notice | #64 |
| L7 | Electron harnesses (`verify:terminal`, `verify:git`, …) on Ubuntu under `xvfb-run`, in CI | #65 |

## Known state (2026-12-17)

- `npm run check` and `npm test` pass on Linux (Debian bookworm, Node 22, in Docker on the Mac): 346 pass, 7 skip (macOS updater and collector, Windows PATH refresh, PowerShell and cmd shells, one Windows-only node-pty workaround).
- `openWithCommand` rejects Linux with a message; Serial reports itself unavailable outside Windows.
- The app itself has not been launched on Linux yet.
