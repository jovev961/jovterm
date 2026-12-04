# Git integration plan

JovTerm's Git integration follows IntelliJ's Git tooling: a Commit window first, then update, branches, log, conflicts and the rest, delivered as independently verifiable slices. This file records the plan and its status; `ROADMAP.md` holds the summary and `ARCHITECTURE.md` the implemented design.

## Decisions

- The Commit window comes first; log, branches, stash and conflicts follow as phases.
- One `git` widget with an inner split: changes and commit on the left, diff on the right, stacked under 640 px.
- Per-change include in the diff, then an editable "Your version" with change revert.
- The system `git.exe`, started on demand with argument arrays; a missing Git shows a "Git not found" state.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| Slice 1 | Harden and register the Git service | Done |
| Slice 2 | Widget shell, changes tree, commit | Done |
| Slice 3 | Read-only diff viewer | Done |
| Slice 4 | Per-change include and partial commit | Done |
| Slice 5 | Editable "Your version" and change revert | Done |
| Slice 6 | Final verification and documentation pass | Done |
| Phase 7 | Update, fetch and pull | Done |
| Phase 8 | Branches | Done |
| Phase 9 | Log | Next |
| Phases 10–16 | Conflicts, stash, history, rebase, tags/remotes, multi-repo, SSH | Planned |

## Commit window

### Slice 1: Git service (done)
`src/main/git.js`, registered in `main.js` through the validated `handle()` wrapper and stopped on navigation, renderer crash and window close.
- Every call uses `-C root` and turns off repository-configured programs: `core.fsmonitor=false`, empty `diff.external`, `core.pager=cat`, `core.editor=false`, `sequence.editor=false`, and filter drivers disabled on reads (`required=false`). `GIT_LITERAL_PATHSPECS=1`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`.
- Hooks run only on Commit; the **Run Git hooks** setting passes `--no-verify` and points `core.hooksPath` at a missing folder when off.
- Channels: `git:available`, `git:status`, `git:log`, `git:versions` (HEAD, index and working text, 2 MiB per side, binary and UTF-8 round-trip flags), `git:head-message`, `git:commit`, `git:push`, `git:add`, `git:rollback` (native `git-rollback` confirmation), `git:delete` (native `git-delete` confirmation, Recycle Bin), `git:switch`, `git:remote`, `git:watch` / `git:unwatch`.
- Commits go through a temporary index: `read-tree HEAD` (or `--empty`), whole files added or removed, `content` entries written with `hash-object -w --stdin --path` and `update-index --cacheinfo`, `commit -F -`, then `reset -q HEAD -- <committed paths>` so other staged work stays. Push without an upstream uses `--set-upstream origin HEAD`.
- One exclusive job queue per repository; one leased recursive watcher per repository sends `git:changed` after 400 ms.
- Tests: `tests/git.test.cjs` (parsers, validation, and temporary-repository integration for partial commit, amend, rollback, delete, push and NOTREPO).

### Slice 2: Widget, changes tree and commit (done)
`git-widget.js`, registered as the `git` widget.
- Header: repository, branch with ahead/behind, Refresh, Rollback, Group by folder, Expand/Collapse all, gear (Show unversioned, Run Git hooks, Sign-off, Choose Repository).
- Virtualized 24 px tree with Changes, Merge Conflicts and Unversioned Files; tri-state checkboxes; Space, Enter, Delete and a context menu (Include/Exclude, Open in File Viewer, Rollback, Add to VCS, Delete, Copy Path).
- Commit area: Amend (loads the last message), message (Ctrl+Enter commits, Ctrl+Alt+Enter commits and pushes), subject hint past 72 characters, Commit and Commit and Push; results stay in the status line.
- The layout saves only settings; messages, contents and diffs are never saved.

### Slice 3: Diff viewer (done)
`git-diff.js` (pure) and `git-diff-view.js`.
- Myers line diff with an edit and time budget (approximate fallback), whitespace modes, word diff for modified chunks, symmetric folding of unchanged runs.
- Side by side with a shared gutter, curved bands and one shared scroll position (equal speed for wheel and keys on either pane, both ends reached together); unified view; narrow viewers fall back to unified.
- F7 / Shift+F7 changes, Alt+Left/Right files, F4 opens in File Viewer, draggable divider.

### Slice 4: Per-change include (done)
- A checkbox per change in the gutter (side by side) or after the line numbers (unified); Space toggles the current change; the file checkbox shows a dash when some changes are left out; the summary counts included changes.
- Choices are kept per exact chunk signature (`gitChunkSignatures`), so they survive refreshes and whitespace modes while the change is unchanged; an edited change is new and included by default. Whitespace-ignoring views map to exact chunks with `gitChunkGroups`.
- At commit, a partly included file is re-read and `gitComposeText` builds its working text with excluded changes restored from HEAD; it is committed as a `content` entry. The working file is never written; left-out changes stay modified and are included by default afterwards.
- Only text files present in HEAD and on disk that round-trip through UTF-8 can be split; others stay all-or-nothing.

### Slice 5: Editable "Your version" and change revert (done)
- Side by side, the right pane is a transparent textarea over the highlighted rows, sized to the whole text so it scrolls with the shared position. Read-only in unified view, while unchanged lines are collapsed, and for files File Viewer would not edit (over 1 MiB, non-UTF-8 round trip, mixed line endings, conflicts, deleted).
- Each edit re-runs the diff after 150 ms. Saving goes through `fs:write` with the revision from `fs:read` (refused if the file changed on disk), keeping line endings and encoding; on Ctrl+S, switching files, committing, and hiding the block. Unsaved edits register in `dirtyFilePanes`, so closing asks first.
- A » arrow per change (`gitRevertEdit`) puts the base lines back through the textarea's editing commands, so Ctrl+Z undoes it; it is saved like any edit.
- Verified by `verify:git`: typing, live diff, Unsaved label and close guard, Ctrl+S, watcher refresh keeping the editor, revert, undo, save, and read-only when collapsed.

### Slice 6: Final verification and documentation (done)
- `scripts/git-verification.cjs` reads the service's `stats()` through a harness-only wrapper of `src/main/git.js` and checks that closing releases the watcher, a block in a hidden tab holds none and takes one back when shown, and six open/close rounds (some closed while still loading) leave no watchers, leases or jobs. Screenshots in all three themes at wide (magnified), split and compact sizes, plus partial, edit and unified captures.
- `npm run check`, `npm test`, `npm run verify:git` and `npm run verify:widgets` pass. Docs reconciled. Git starts nothing at launch; the watcher exists only while a Git block is visible. No benchmarks were run (on request only).

## Later phases

The widget gains top-level views **Commit | Log | Branches** as a segmented control. Each phase adds validated service channels with temporary-repository tests, UI from the widget kit, `verify:git` steps with screenshots in all themes, and documentation.

- **Phase 7, Update, fetch and pull (done):**
  - Header buttons Update Project (Ctrl+T), Push (Ctrl+Shift+K) and Fetch, plus palette entries; Ctrl+K focuses the commit message. Narrow blocks hide the tree-layout tools to make room.
  - Update Project panel: merge or rebase, and stash local changes (Git's `--autostash`), both remembered. It fetches the upstream's remote, then merges or rebases onto `@{u}`; reports already up to date, updated, or stopped on conflicts.
  - Progress row with Git's latest progress line and Cancel; cancel kills the process tree, and only network steps can be cancelled.
  - Banner for a merge, rebase, cherry-pick, revert or am in progress with Continue (when no conflicts remain) and Abort (native confirmation). Resolving conflicts in the block is Phase 10.
  - Git Console drawer: the last 100 mutating commands per repository with their output, credentials redacted.
  - Verified by `tests/git.test.cjs` (including cancel against a silent local server) and `verify:git`.
- **Phase 8, Branches (done)** (IntelliJ's branch popup, opened from the branch in the block header and from the palette; `git-branches.js`). Implemented as listed below, with these notes: Commit… focuses the commit message; New Worktree opens the new folder in another Git block; Compare with Current lists the commits on each side (up to 200), and "Show Diff with Working Tree" moves to Phase 12 with Show Diff with Branch. Favourites start empty. Verified by `tests/git.test.cjs`, `tests/git-branches.test.cjs` and `verify:git`.
  - One search field filters both branches and actions.
  - Top actions with shortcuts: Update Project… (Ctrl+T, Phase 7), Commit… (Ctrl+K, focuses the commit message), Push… (Ctrl+Shift+K).
  - New Branch… (Ctrl+Alt+N) validated with `check-ref-format`, with Checkout; New Worktree… (`worktree add` into a folder chosen in a native picker; opens it in a new block); Checkout Tag or Revision… (hash, tag or branch, detached-HEAD warning).
  - Sections Recent, Local and Remote; branches grouped into folders by prefix (`fix/…`); starred favourites listed first (stored by name in the widget config); the current branch marked; each branch shows its upstream (`origin/fix/…`) and ahead/behind.
  - Per-branch submenu: Checkout, New Branch from Here, Checkout and Rebase onto Current, Compare with Current, Show Diff with Working Tree, Rebase Current onto Selected, Merge into Current, Update, Push, Rename, Delete (native confirmation when unmerged).
  - Smart Checkout with local changes (stash, switch, pop).
- **Phase 9, Log:** virtualized commit list with a graph column (pure `git-graph.js` from `log --parents`, pages of 500); subject, author, date, refs; filters for branch, author, date, path and text; details pane with read-only diffs; Copy Hash, Checkout Revision, New Branch/Tag, Cherry-pick, Revert, Reset (Hard confirms), Compare with Local.
- **Phase 10, Conflicts:** Accept Yours / Accept Theirs / Merge… per file; three-pane merge (Yours | Result | Theirs) from stages 1–3 with automatic non-conflicting changes; `add` marks resolved; Continue / Abort banner for merge, rebase, cherry-pick and revert.
- **Phase 11, Stash:** Stash Changes with message and untracked option; list with Apply, Pop, Drop (confirms) and preview; partial stash reuses slice 4 selection.
- **Phase 12, History and annotate:** Show History (`--follow`) from File Explorer, File Viewer and the tree; Annotate with `blame --porcelain` in File Viewer, lazy and size-bounded; Show Diff with HEAD or a branch.
- **Phase 13, Interactive rebase:** reorderable Pick / Reword / Squash / Fixup / Drop list from the Log, applied through a sequence-editor helper that writes the prepared todo; messages edited in the widget; Undo Commit (`reset --soft HEAD~1`).
- **Phase 14, Tags, remotes and setup:** tags (create, push, delete with confirmation); Manage Remotes; Init Repository and cancellable Clone with a native folder picker; Add to .gitignore.
- **Phase 15, Multiple repositories and changelists (optional):** nested repositories and submodules grouped by repository; commit, push and update across them; named changelists stored by path only.
- **Phase 16, SSH context:** the same widget over an SSH execution context after the SSH and remote-files roadmap work, keeping configured programs disabled and OpenSSH authentication.

## Rules for every step

- Git runs only on a user action or a watcher event; nothing polls.
- One job queue per repository; destructive actions confirm in a native dialog with Cancel focused.
- Arguments are arrays, paths are validated relative paths, and no secrets are stored.
- Mutating commands will log stderr to a capped Git Console panel (from Phase 7).
- Each step adds regression coverage against a temporary repository and keeps all three themes and narrow blocks working.

## Resuming

1. Read `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, then this file and the Git sections of `ARCHITECTURE.md`.
2. Start the next step in the Status table. Code lives in `src/main/git.js`, `git-widget.js`, `git-branches.js`, `git-diff.js`, `git-diff-view.js` and `style.css` (Git and diff tokens).
3. Verify with `npm run check`, `npm test` and `npm run verify:git`; inspect `screenshots/git/`; update this table and the docs.
