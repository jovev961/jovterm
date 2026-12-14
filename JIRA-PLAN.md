# Jira integration plan

The Jira block is the second developer service (roadmap phase 6). It lists Jira Cloud work items (assigned to me, reported by me, a project, or a JQL query), shows details with comments, and performs the common write actions, through the official Atlassian CLI (`acli`). This file records the plan and its status; `ROADMAP.md` holds the summary and `ARCHITECTURE.md` the implemented design.

## Decisions

- Sign-in belongs to `acli`: JovTerm runs it with argument arrays and stores no tokens. Without acli the block shows how to install it; signed out, it opens `acli jira auth login --web` in a terminal.
- The site and account come from acli's current sign-in; the block is not tied to a folder.
- acli's `--json` output is not documented, so the parsers are built from real output captured on a signed-in site (J0) and tolerate missing fields.
- Atlassian plans to deprecate acli in favour of the Teamwork Graph CLI (no date announced). All CLI-specific code stays in `src/main/jira.js` so the backend can be swapped.
- On this PC first; Jira over SSH (acli on the host) comes later.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| J0 | Capture real acli output on a signed-in site; anonymised fixtures | Done |
| J1 | Service `src/main/jira.js`, IPC channels and preload entries | Done |
| J2 | Block `jira-widget.js`: list, details, Transition, Assign, Comment, Create, Open in Browser | Done |
| J3 | Unit tests, `npm run verify:jira` against a scripted acli, screenshots and docs | Done |
| Later | Jira over SSH, boards and sprints, work-item keys in Git branch names | Planned |

Verified on 2026-12-14 against a scripted acli (see `VERIFICATION.md`), and the read channels against a real acli 1.3.42 sign-in. Writes have not been run against a real site yet.

What J0 found about acli 1.3.42:

- `auth status` prints `✓ Authenticated` with `Site:`, `Email:` and `Authentication Type:` lines; signed out it exits 1 with `✗ Error: unauthorized: …` on standard error. Errors always go to standard error as `✗ Error: …`.
- `workitem search --json` returns Jira REST issue objects, but `--fields` accepts only `key,summary,status,assignee,issuetype,priority,reporter,labels` (no dates). `view KEY --json` accepts any field, including `description` and `comment` in Atlassian Document Format.
- `comment list --json` has no dates, so comments come from `view --fields=comment`.
- There is no command for a work item's available transitions; `transition --status=NAME` is refused by Jira when the workflow does not allow it.
- `project view --key=KEY --json` includes `issueTypes`. Flags accept the `--flag=value` form.

## Rules for every step

- acli runs only for a visible block or a user action; no polling.
- Arguments are arrays; JQL is one bounded argument; keys, project keys, summaries, bodies and assignees are validated in main.
- Mutations accept only work items from the latest listing or detail; unassigning confirms in a native dialog worded by main.
- Summaries, descriptions, comments and names are untrusted text: no HTML, bounded sizes, http(s) links only.
- Each step adds regression coverage (`tests/jira.test.cjs`, `npm run verify:jira`) and keeps all three themes and narrow blocks working.

## Resuming

1. Read `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, then this file and `GITHUB-PLAN.md` (the block follows the GitHub block's patterns).
2. Code lives in `src/main/jira.js`, `jira-widget.js` and the Jira section of `style.css`; fixtures in `tests/fixtures/jira/`.
3. Verify with `npm run check`, `node --test tests/jira.test.cjs` and `npm run verify:jira`; inspect `screenshots/jira/`.
