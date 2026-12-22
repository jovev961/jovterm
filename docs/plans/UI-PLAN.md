# UI plan: Signal

Status: **in progress**. The owner approved the look on 2026-12-18 and the first slice is in the app on the
`ui-signal` branch (see "Done so far"). The draft is a standalone prototype in
[`docs/drafts/ui/`](../drafts/ui/index.html); open `index.html` in Chrome or Edge and press **Play tour**.
Screenshots of the draft are in `screenshots/ui-draft/`.

The owner asked for a much bolder interface than the current restrained one. This plan says what "bolder" means,
shows it in a draft, and lists the slices that would bring it into the app without breaking the terminal, the
performance budgets or the three platforms.

## Open work

Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file. "Not yet" and "still open" below describe the time each slice landed.

- #82: badge pop (slice 2)
- #83: pause the orbit for blocks out of sight (slice 4)
- #84: notify when a Git or Docker job ends in the background (slice 4)
- #88: group headings in the palette (slice 6)
- #85: ambient light drift (slice 12)
- #86: Git graph (slice 13)
- #87: theme reveal and Zen motion (slice 14)
- #89: measure the cost of the effects

## The idea

Signal is one design language with four rules.

1. **Light is information.** A block's border runs while its command runs, flashes green when it passes and red
   when it fails. The tab shows the same state, and one island in the title bar names what is running anywhere.
   Light never decorates; it always reports something.
2. **Motion explains layout.** When a block is split, closed, magnified or moved, every block travels from where
   it was to where it is. Selection slides between tabs. Nothing jumps.
3. **One front door.** The command center in the title bar opens a palette that reaches actions, blocks, tabs,
   workspaces and themes.
4. **The terminal stays still.** The text grid never animates, never sits under blur and never loses a pixel to
   an effect. Effects live in the chrome around it.

Everything that costs frames is behind one setting, **Effects: Full, Subtle or Off**. Off is today's still
interface and is what reduced motion gets.

## What the draft shows

The draft is simulated: no shell, no Git, no Docker. It reuses the app's token names (`--bg`, `--panel`,
`--chrome`, `--surface`, `--edge`, `--accent`, the ANSI tokens), so accepted styles can move into
`src/renderer/style.css` as they are.

| In the draft | What it is | Where it would land in the app |
| --- | --- | --- |
| Run light | Orbiting gradient on a block's edge while a command runs, green or red flash at the end | New run state on the pane, fed by command marks (`terminal-marks.js`), command blocks, and the Git, Docker and GitHub progress rows |
| Tab state | Spinner, check or cross in place of the tab icon; badge on hidden failures | `attention.js` badges plus the tab rows in `chrome.js` and `spaces.js` |
| Activity island | Title-bar pill with the running command, its place and progress; click jumps to it | New, small; reads the same run state |
| Toasts | In-app notices for a failure out of sight, once per tab until seen | Beside the system notifications `attention.js` already sends |
| Sliding selection | One pill that glides between workspaces and between tabs | The two strips in `style.css` (they already paint one pill per item) |
| Layout morph | Split, close, magnify and open animate each block to its new place | `splitActive`, `closePane` and magnify in `renderer.js`, through View Transitions |
| Active ring | Gradient ring and soft glow on the focused block; pointer light on the edge | Block styles; overlays only, no layout change |
| Command center and palette | Title-bar field, scopes, match highlighting, gliding selection | Extends `openPalette` and the shared action catalog in `chrome.js` |
| Overview | Every workspace and tab as a schematic of its layout | Extends All Workspaces (Ctrl+Shift+O) in `spaces.js` |
| Dock | Widget bar as a floating capsule with open markers and pointer magnification | `renderWidgetBar` in `chrome.js` |
| Launchpad | A new tab page with shells, hosts, projects and blocks | New block type in the registry |
| Command cards | Each command as a card: sticky command line, status, duration, copy and rerun | xterm decorations on the existing OSC 133 marks |
| Ambient light | Slow blurred light behind the gaps, tinted by the workspace colour | One more choice in the existing background system |
| Theme reveal | A theme change spreads from the pointer | `applySettings` in `renderer.js` |
| Zen | Chrome steps away with motion | The existing distraction-free mode (Ctrl+Shift+J) |
| Monitor traces, list hover | Glowing traces with a live head; one hover highlight that glides between rows | `monitoring.js`, and the list rows of Explorer, Git, Docker and Network |

## Rules this changes

`docs/DESIGN.md` and `AGENTS.md` currently ask for restrained styling, no unnecessary gradients, elevation only
for the magnified block and overlays, and motion only when a menu or tooltip opens. Signal keeps their intent and
changes their letter. When the first slice lands, these lines change with it:

- Motion: allowed for selection, layout changes and state changes, through shared tokens (`--spring`, `--bounce`,
  `--out`). Still forbidden: animating the terminal text grid or its resize.
- Gradients and glow: allowed only where they carry state (run light, active ring, progress) or mark the brand.
  No decorative gradients on surfaces.
- Elevation: blocks get a soft shadow; glass (blur) stays on transient overlays and the dock, never on blocks.
- Every effect has an Off, and Off equals today's interface. Reduced motion and forced colours get Off.

Unchanged: terminal space first, keyboard-first, visible focus, three themes, native caption controls, no fake
controls, widget kit for every block.

## Done so far

First slice, 2026-12-18 (`src/renderer/core/motion.js`, the Signal part of `style.css`, hooks in `renderer.js`):

- Slice 1, done: motion tokens, the `effects` preference, `data-fx`, Settings → Appearance → Effects. The default
  is **Full**, because the owner asked for the bold look; this plan had recommended Subtle. It is one word in
  `defaults` and in `effectLevel`.
- Slice 2, in part: the sliding pill on both tab rows and the tab's running ring and failure dot. Not yet: the
  badge pop.
- Slice 3, in part: block shadow, larger radius and gap, gradient edge and glow on the focused block of a split,
  dimmed header tools, divider glow. The tools dim instead of fading out, so they stay discoverable.
- Slice 4, in part: the run light for terminal and command blocks (orbit under Full for twelve turns, then a
  steady edge; steady under Subtle; green or red at the end when the exit code is known). Not yet: Git and
  Docker jobs, and pausing the orbit for blocks out of sight (hidden tabs do not paint, but the animation is
  not paused by code).
- Slice 12, in part: still ambient gradients behind the chrome and gaps when there is no background image. No
  drift animation.

Second slice, 2026-12-18 (`src/renderer/core/palette.js`, the command center and palette part of `style.css`):

- Slice 6, done: the command center in the title bar, palette scopes (All, Blocks, Tabs, Snippets; Tab cycles
  them), match highlighting, a key and count footer, and with Effects on the glass sheet, gradient edge, icon
  tiles, gliding selection and spring opening. The draft's Ctrl+K is not used: shells read Ctrl+K, so the palette
  keeps Ctrl+Shift+P. Not done: group headings in the results, which the listbox would need as `role="group"`.

Third slice, 2026-12-18 (`motion.js`, the island and toasts part of `style.css`, one check in `attention.js`):

- Slice 7, done: the activity island (a run shows after its first second; ending check or cross for 2.8 s;
  click to go there) and in-app toasts for a failure in a tab out of view, once a tab until seen. The draft's
  progress percentage is left out: a shell does not report progress, and the island shows no clock.

Fourth slice, 2026-12-18 (`motion.js`, four call sites in `renderer.js`):

- Slice 5, done: split, close, magnify and restore, move and swap glide each block to its new place. Built
  with Web Animations on each block (transform and clip) after a synchronous change, not View Transitions:
  a View Transition applies the change a frame later, which every caller of `addWidget` and the harnesses would
  have to wait for, and it blocks the pointer while it runs. This way also needs no snapshot of a terminal
  canvas. The Browser block moves without the glide.

Fifth slice, 2026-12-18 (`overview.js`, its sheet in `index.html` and `style.css`):

- Slice 8, done: Ctrl+Shift+O opens the overview instead of the workspaces menu (the menu stays on its button
  and gains an Overview row). Open, not-yet-opened and saved workspaces, each tab a schematic with block
  titles, run state and attention. The draft's shrinking of the window behind it is left out: the sheet's
  backdrop blur does the same job without touching the terminals.

Sixth slice, 2026-12-18 (`motion.js`, a wrapper in `index.html`, the dock part of `style.css`):

- Slice 9, done: the widget bar becomes a glass capsule in the same column, with open marks (every level) and
  pointer magnification (Full). Labels stay on by default and Settings → Widget bar → Labels turns them off,
  which answers open question 2. Customize Widget Bar, saved commands, drag order and More are unchanged.

Seventh slice, 2026-12-18 (`widgets/launchpad-widget.js`, `place` in `renderer.js`, the launchpad part of `style.css`):

- Slice 10, done: the launchpad is a block type (`launchpad`, kept out of the widget bar) listing the installed
  shells, saved SSH hosts, projects, saved commands and available blocks as tiles, with keys 1 to 9 and arrow
  keys. The first block opened in its tab takes its place, and a tab that held only the launchpad takes that
  block's name. Settings → Terminal → New tab opens chooses Default shell (the default) or Launchpad, which
  answers open question 3; the palette also has New tab page (launchpad). The draft's empty sections are left
  out rather than filled with examples.

Eighth slice, 2026-12-21 (`core/terminal-cards.js`, `terminal-marks.js`, the command cards part of `style.css`):

- Slice 11, done: each command with marks is a card with a rail in its state's colour, a hairline under it, a faint
  red wash when it failed, its status and duration at the right of the prompt row, and Copy and Put at Prompt under
  the pointer. Scrolled back into long output, its command stays in the top row. The cards are one overlay per
  terminal, not xterm decorations as planned: xterm hides a decoration once its first row leaves the view. The
  draft's Run again became Put at Prompt, which types the command and leaves Enter to the user, because any program
  can print command marks. Left out: a running clock, the smooth caret and ghost suggestions.

Ninth slice, 2026-12-21 (`widgets/monitoring.js`, the monitoring parts of `style.css`):

- Slice 13, in part: System Monitor as the draft's cards (big reading, chart to the card's edges, a tone per metric,
  core bars, live dot) at every Effects level, with the glow, halo and glide behind Effects, and the gliding hover on
  Process Manager's rows. Changed from the draft: the chart glides for 600 ms after a sample instead of sliding all
  the time, so the block is idle between samples; the curve is monotone, so it never shows a value that was not
  measured between two samples' range; the dot is whole instead of cut by the edge. Not yet: the gliding hover in
  Explorer, Git, Docker and Network, and the Git graph.

Tenth slice, 2026-12-21 (`motion.js`, `git-widget.js`, `docker-widget.js`, the lists' files, the row hover part of `style.css`):

- Slice 4, now done for Git and Docker: fetch, update, push, clone and commit, and image pulls, builds and Compose Up,
  show in the run light, the tab, the island and the failure toast. A block with several jobs stays lit until the last
  one ends. GitHub has no long local job, so it has no light. Not done: a Windows notification when such a job ends
  while JovTerm is in the background, and pausing the orbit by code for blocks out of sight.
- Slice 13, further: the gliding hover is shared (`glideHover`) and used by Process Manager, Network, Docker, File
  Explorer and Git's changes, Log and Stashes. Not yet: the Git graph. The interactive rebase list, popups and
  pickers keep the plain hover.

Verification and what was not checked: `docs/VERIFICATION.md`, "Signal effects, first slice". One run of
`npm run benchmark -- --check` passes the budgets with Effects at Full. Still open: a three-run comparison against
`main` on the same machine, and the cost of the orbit while a command runs, which the benchmark does not exercise.

## Slices

Each slice is one pull request, works alone, and leaves the app usable. Order is by value for effort.

| # | Slice | Main files | Notes |
| --- | --- | --- | --- |
| 1 | **Motion and effects foundation.** Motion tokens, the `effects` preference (`full`, `subtle`, `off`), `data-fx` on the root, Settings → Appearance → Effects | `style.css`, `renderer.js` (`defaults`, `applySettings`), `chrome.js` | Saved settings merge over defaults, so no migration. Nothing visible changes at Off |
| 2 | **Strips.** Sliding pill, tab state glyph, badge pop | `style.css`, `chrome.js`, `spaces.js`, `attention.js` | Keep drag reorder, Alt+Left/Right and the drop marker |
| 3 | **Block shell.** Edge overlays, active ring, tools that fade in, gutter light | `style.css`, `chrome.js` | Tools keep their layout box, so `layoutHeader` measures the same widths |
| 4 | **Run light.** One run state per pane; orbit, pass and fail | `renderer.js`, `terminal-marks.js`, `commands.js`, Git and Docker blocks | Runs only while the block is in view and Effects is Full; Subtle shows a steady edge |
| 5 | **Layout morph.** View Transitions for split, close, magnify, move, swap | `renderer.js` | See risks: terminal canvases and the Browser block |
| 6 | **Command center and palette.** | `index.html`, `chrome.js`, `style.css` | The field must stay out of the drag region and clear of the caption buttons and the macOS traffic lights |
| 7 | **Island and toasts.** | `attention.js`, `chrome.js` | Toasts respect the existing notification setting |
| 8 | **Overview.** | `spaces.js`, `chrome.js` | Schematics from layout trees only; no live thumbnails, no extra renderers |
| 9 | **Dock.** | `chrome.js` (`renderWidgetBar`) | Keep Customize Widget Bar, saved commands, overflow into More, and a labels option |
| 10 | **Launchpad.** | registry, new block file under `widgets/` | Opt-in: New tab opens the default shell unless the owner chooses the launchpad |
| 11 | **Command cards.** | `terminal-cards.js`, `terminal-marks.js` | Built as an overlay, not decorations (see "Done so far"); the smooth caret and ghost suggestions in the draft need a feasibility check and are not promised |
| 12 | **Ambient light.** | backgrounds in `chrome.js`, `style.css` | Blocks stay opaque, so terminals keep their normal canvas; pauses when the window is hidden |
| 13 | **Block polish.** Monitor traces, gliding hover, Git graph | block files | Small, block by block |
| 14 | **Theme reveal and Zen motion.** | `renderer.js`, `chrome.js` | Zen keeps the title bar on Windows, where the caption buttons live |

Every slice ends with: `npm run check`, `npm test`, the affected `verify:*` harness, `npm run capture:ui` in all
three themes, a look at narrow panes, forced colours and reduced motion, the macOS and Linux title bar, and the
matching update to `docs/DESIGN.md`.

## Performance and safety

- Benchmarks run only when the owner asks. Slices 4, 5 and 12 are the ones worth a benchmark before Full becomes
  a default, because they add per-frame work.
- Costs, as built in the draft: blur only on overlays and the dock; the run light repaints one block's edge per
  frame while a command runs; ambient light is three blurred layers moved by transform only.
- Overlays never change a block's size, so no effect causes a terminal resize or reflow. PTY batching, output
  order and input latency are untouched.
- No slice is expected to need a new IPC channel, preload entry or main-process change. The renderer CSP already
  forbids inline scripts; the draft follows that.

## Risks

- **View Transitions and terminals.** A transition cross-fades snapshots. xterm's WebGL canvas should snapshot
  like any element, but this is unproven with live output; the fallback is no morph for terminal blocks.
- **Browser block.** Its page is a native view above the window and is not in a snapshot. It already swaps to a
  still picture under overlays; a layout morph needs the same swap.
- **Title bar space.** Windows reserves the caption overlay, macOS the traffic lights. With many workspaces the
  command center gives way first, as in the draft.
- **Taste.** Full is loud on purpose. If it tires in daily use, Subtle should be the default.

## Open questions for the owner

1. Default level: Subtle (recommended) or Full? Full for now, see "Done so far".
2. Dock without labels (tooltips only), or keep today's labels as an option? Both: labels by default, a switch to turn them off.
3. Should a new tab open the launchpad, or stay the default shell? The shell, with Settings → Terminal → New tab opens to choose the launchpad.
4. Which slices first? Recommended: 1, 2, 3, 4, then 6.

## Limits of the draft

- Drawn: Terminal, System Monitor, Git (Log and Commit), Docker, Files, launchpad, palette, overview, look panel,
  toasts. Not drawn: Settings, dialogs, menus, File Viewer, Processes, SSH Hosts, Serial, Network, GitHub, Jira,
  Browser, the macOS and Linux title bars.
- Layout morphs and the theme reveal need a Chromium browser. Electron 45 has what they use.
- The window buttons in the draft are a picture; the app keeps the native ones.
- `design-taste-frontend`, which `AGENTS.md` requires for UI work, is not installed on this machine. The draft
  leaned on the bundled Raycast reference in `awesome-design-md` instead. A `web-design-guidelines` review of the
  draft has not been run; each slice gets one when it is built in the app.
