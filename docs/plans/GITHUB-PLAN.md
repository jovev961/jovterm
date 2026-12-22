# GitHub integration plan

The GitHub block is the first developer service (roadmap phase 6). It shows pull requests, issues and Actions runs for the GitHub repository of a local folder, and performs the common write actions, through the GitHub CLI (`gh`). Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; it records the plan and its status; `../ROADMAP.md` holds the summary and `../ARCHITECTURE.md` the implemented design.

## Decisions

- Sign-in belongs to `gh`: JovTerm runs it with argument arrays and stores no tokens. Without gh the block shows how to install it; signed out, it opens `gh auth login` in a terminal.
- The repository comes from the Git service (granted folder, `rev-parse`), and its GitHub remote from the Git config: the remote chosen in the block, then the one `gh repo set-default` marked, then the branch's remote, `origin`, or the only remote. `github.com` and `*.ghe.com` are GitHub; another host counts when gh is signed in to it.
- Reads run with `-R HOST/OWNER/NAME` from the home folder, so gh never reads the repository's configuration. Only Check Out and Create Pull Request run in the repository.
- On this PC and on SSH hosts (gh on the host, P8). Jira has its own plan in `JIRA-PLAN.md`.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| P1 | Service, states and the pull request and issue lists | Done |
| P2 | Pull request and issue details, Open in Browser, Copy Link, Check Out | Done |
| P3 | Actions runs, jobs, bounded log, Rerun and Cancel | Done |
| P4 | New Pull Request, comments, Merge, Close and Reopen | Done |
| P5 | Verification harness, screenshots and docs | Done |
| P6 | Files changed: patches, review threads, line comments, replies, Resolve, Submit Review | Done |
| P7 | Notifications: an Inbox view, mark as read, opt-in alerts while hidden | Done |
| P8 | GitHub over SSH: gh on the host, connection chip | Done |

Verified on 2026-12-14 against a scripted gh (see `../VERIFICATION.md`); a run against a real gh sign-in is #77.

## Rules for every step

- gh runs only for a visible block or a user action. Timers re-read Actions runs and pending checks every 30 seconds while the block is visible and something is running, and the Inbox every minute while it is shown. The one exception is the opt-in Notify while hidden (off by default): a read of unread notifications every five minutes while the block is hidden.
- Arguments are arrays with `--flag=value`; bodies go through standard input; titles, bodies, numbers and run ids are validated in main.
- Mutations accept only items from the latest listing; merge, close, rerun and cancel confirm in a native dialog with Cancel focused, worded by main.
- Titles, bodies, comments, labels and logs are untrusted text: no HTML, bounded sizes, http(s) links only.
- Each step adds regression coverage (`tests/github.test.cjs`, `npm run verify:github`) and keeps all three themes and narrow blocks working.

## Resuming

1. Read `AGENTS.md`, `CLAUDE.md`, `../DESIGN.md`, then this file and the GitHub paragraph of `../ARCHITECTURE.md`.
2. Code lives in `src/main/github.js`, `github-widget.js`, `github-review.js` (Files changed) and the GitHub section of `src/renderer/style.css`.
3. Verify with `npm run check`, `node --test tests/github.test.cjs` and `npm run verify:github`; inspect `screenshots/github/`.
