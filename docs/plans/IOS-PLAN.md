# iOS plan: shared terminals on iPhone and iPad

ROADMAP item 7. Electron does not run on iOS, so the desktop app stays the host and the phone is a client. Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; update the status table as steps land.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| A1 | Share service on 127.0.0.1, published by Tailscale Serve on the tailnet (HTTPS 8443) | Done; Tailscale path unit tested against a scripted CLI, not yet against a real tailnet (#71) |
| A2 | Pairing (QR code, one-time code, device cookie), revoke, owner-only Tailscale identity | Done |
| A3 | Share per terminal from its header: Not shared, Read only, Can type | Done |
| A4 | Phone page: list, live terminal, snapshot on open and reconnect, key row, Home Screen | Done; checked in a phone-sized Electron window, not yet in Safari on an iPhone (#71) |
| A5 | Verification: unit tests, `npm run verify:share`, captures | Done |
| B | Native iOS app (SwiftUI + SwiftTerm), push notifications for attention events | #73; needs an Apple Developer account and the owner's sign-off (adds Swift to the repository) |

## What landed (December 2026)

- **Service:** `src/main/share.js`. Off until Settings → Phone → Phone access, after a native confirmation. Listens on `127.0.0.1:47821` only. When the Tailscale CLI is found (PATH, the macOS app bundle or `Program Files`) and running, it runs `tailscale serve --bg --https=8443 http://127.0.0.1:47821`, and `tailscale serve --https=8443 off` when access is turned off or the app quits. Never Funnel. Without Tailscale it says so and the page works only in a browser on this computer.
- **Who gets in:** every request must name `127.0.0.1:47821` (a browser on this computer, no Tailscale headers) or the tailnet host with a `Tailscale-User-Login` equal to this computer's signed-in login. Other hosts (DNS rebinding) and other tailnet users get 403. The API also needs a device cookie: pairing uses a 32-byte code in the QR link's fragment (never sent in a request line), valid five minutes and once; the phone then holds an HttpOnly, SameSite=Strict (and Secure over the tailnet) cookie with a random secret. The cookie lasts 30 days from the last visit, so the phone can close the page and come back without pairing again. Devices live in memory only, so quitting JovTerm unpairs them; Settings lists them with Revoke. State-changing requests need an `X-JovTerm` header. The page has a strict CSP (scripts from itself only).
- **What a phone can do:** list shared terminals, watch one (Server-Sent Events) and, for "Can type" shares, send keystrokes (4 KiB a request, 32 KiB a second per device). Nothing else in the app is reachable. Closing the terminal, setting Not shared or turning access off ends the share on every phone.
- **Stream:** `terminal.js` calls the share tap after each output batch it sends to the renderer, so phones see the same batches in the same order. A phone that opens a terminal gets `hello`, then a `snapshot` (the desktop xterm's screen and last 500 lines through `@xterm/addon-serialize`, taken after every write queued before the request), then live `data`; output arriving meanwhile waits in that viewer's buffer. A viewer more than 1 MiB behind stops receiving and gets a fresh snapshot when its connection drains. The desktop owns the size; phones follow `resize` events and pan or zoom.
- **Phone page:** `share/` (static, no framework, xterm.js from `node_modules`). It opens the terminal it showed last while that is still shared, and keeps trying when its stream is lost. The desktop's terminal colors and its tab's background image or video (fit, turn, dim and pane opacity as on the desktop, updated live; without a desktop look, light or dark from the phone's setting), the bundled symbols font for prompts, a key row (Esc, Tab, sticky Ctrl, arrows, `| ~ / -`); touch scrolling with momentum through the desktop's rows (taller than a phone) and then the history, with the cursor row kept in sight at the live end and the page sized to the area above the iOS keyboard and a ↓ Latest button (in full-screen programs a swipe sends arrow keys when the share can type); pinch to change the text size (5–28 pt) plus an Aa bar with A−/A+, Fit width (the desktop's columns fill the phone) and Full screen (true full screen where the browser allows it, as on iPad; on iPhone the page hides its own bars, and opening from the Home Screen removes Safari's); on a phone on its side the header and key row share one compact bottom row (the terminal keeps about 89% of the page's height); on the phone a desktop background is Readable by default (blurred, fill at least 85%), or As on Mac, or Off; Add to Home Screen manifest, safe-area insets; EventSource reconnects after the phone sleeps and gets a fresh snapshot.
- **Desktop:** `phone.js` (Settings → Phone with Tailscale state, Pair a Phone… with the QR code, paired devices, recent activity; the Share to Phone header tool on every terminal, hidden while access is off, marked while a phone types).

## Remaining

- #71: run against a real tailnet with an iPhone in Safari (needs Tailscale on the Mac and the phone, MagicDNS and HTTPS certificates on in the Tailscale admin console).
- #72: optional: remember paired devices across restarts (hashed secrets in the profile), a setting for the port.
- #73: phase B as above.

## Trying it with an iPhone

1. Install Tailscale on this computer and on the iPhone, and sign in to the same account on both.
2. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
3. In JovTerm: Settings → Phone → Phone access, then Check Again until it shows the `https://….ts.net:8443` address.
4. Pair a Phone…, scan the code with the iPhone camera and open the link. Optionally Share → Add to Home Screen.
5. In a terminal's header choose the phone icon → Read only or Can type.
