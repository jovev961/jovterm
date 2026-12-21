# Dockly plan: JovTerm terminals on a Dockly desk phone

[Dockly](https://github.com/Dharma-09/dockly) turns an old phone into a desk dashboard for the computer it runs on (Windows, macOS, Linux; a Python agent plus a phone page). The owner keeps a fork with a JovTerm card. This plan covers JovTerm's side, the **Dockly link**, and records the Dockly side so the two stay in step. Update the status table as steps land.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| D1 | `src/main/dockly-link.js`: server on 127.0.0.1 (system-chosen port), token, `dockly-link.json`, state and focus routes, settings kept between launches | Done; unit tested (`tests/dockly-link.test.cjs`) |
| D2 | Renderer `core/dockly.js`: answers `dockly:collect` from terminals, run lights and attention; `dockly:focus` reveals the block; Settings → Phone → Dockly | Done; checked on macOS with a temporary profile |
| D3 | Dockly fork: `agent/dockly/jovterm.py`, `POST /api/jovterm/focus/<id>`, the JovTerm card (`panel/jovterm.js`) | Done in the fork (branch `jovterm-integration`), tests in `tests/test_jovterm.py` |
| D4 | Checked on Windows and Linux | Not yet: the paths are by `app.getPath('userData')` and `path.join` and the Dockly side reads `%APPDATA%`, `~/Library/Application Support` and `$XDG_CONFIG_HOME`, but no run has been made there |
| D5 | Optional: attention badges per workspace on the card, a "new terminal in folder" action | Not started; each new action needs its own narrow route and a review of what a phone may do |

## What landed (December 2026)

- **Off by default.** Settings → Phone → **Show terminals in Dockly** asks once (native confirmation, `dockly-link` kind in `confirm.js`); the choice is kept in `dockly-link-settings.json` in the profile, so the link starts again with JovTerm without asking. Turning it off stops the server and removes the address file.
- **Discovery.** While on, `dockly-link.json` in the profile holds `{ protocol: 1, url: "http://127.0.0.1:<port>", token, pid }`, written atomically with mode 0600. The token is 32 random bytes and changes every start. The file is removed when the link stops or JovTerm quits; after a crash Dockly finds nothing listening and shows "JovTerm is not running".
- **Who gets in.** `Authorization: Bearer <token>` (compared in constant time), a `Host` of `127.0.0.1:<port>` or `localhost:<port>` (no DNS rebinding) and no `Origin` header (no browser page). Everything else gets 403 before any route runs.
- **What Dockly can do.** `GET /v1/state`: workspaces (name, current, attention count, and their tabs: an id for this run only, title, current, attention count) and up to 64 terminals (id, tab id, workspace, tab, name, folder or SSH host, local/ssh/container, shell state, run light `running`/`ok`/`fail`, run label, attention kind and message, whether it is the focused block). Never output, input, scrollback, environment or commands typed. `POST /v1/focus/<id>`: restores and focuses the window; a terminal id enters its workspace, activates the tab and focuses the block (the same path as a notification click, `revealPane`), a tab id enters the workspace and activates that tab as it was left; only ids in the current list. `POST /v1/show`: brings the window forward. No route types, starts, closes or changes anything.
- **Cost.** Nothing polls. Main asks the renderer only when Dockly asks (`dockly:collect` → `dockly:collect-reply`, 2 s timeout, one request in flight, answers cached 500 ms). Dockly asks once a second only while a page on a connected phone shows the JovTerm card.
- **Dockly side.** `jovterm.py` finds the newest valid link file in JovTerm's and JovTerm Dev's data folders, talks to 127.0.0.1 without any proxy, and cleans the answer again. The card groups by workspace, one row per tab showing its most urgent terminal (needs attention, then failed, running, passed, idle); a tapped row opens that terminal, or the tab as it was left when nothing in it needs a look; workspaces not opened since the session was restored say so; a tap posts `/api/jovterm/focus/<id>`, which needs a paired phone allowed to press buttons and is rate limited like the Claude routes.

## Verification

- `node --test tests/dockly-link.test.cjs` (cleaning, off by default, declined confirmation, private file and restart, host/origin/token checks, focus and show, renderer timeout and cache).
- macOS, December 2026: JovTerm from source with `--user-data-dir` set to a temporary folder and the link on; Dockly's `jovterm.snapshot` listed both terminals, showed `running` with the label while `sleep 10 && false` ran in a hidden tab and the `done` attention after it failed; `jovterm.focus` switched the window to the first tab. Screenshot: `screenshots/macos/settings-phone-dockly-dark.png`.
