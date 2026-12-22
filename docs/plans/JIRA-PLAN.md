# Jira integration plan

The Jira block is the second developer service (roadmap phase 6). It lists Jira Cloud work items (assigned to me, reported by me, a project, or a JQL query), shows details with comments, and performs the common write actions, through the official Atlassian CLI (`acli`). Open work is in GitHub issues (see "Tasks" in `AGENTS.md`), not in this file; it records the plan and its status; `../ROADMAP.md` holds the summary and `../ARCHITECTURE.md` the implemented design.

## Decisions

- Sign-in belongs to `acli`: JovTerm runs it with argument arrays and stores no tokens. Without acli the block shows how to install it; signed out, it opens `acli jira auth login --web` in a terminal.
- The site and account come from acli's current sign-in; the block is not tied to a folder.
- acli's `--json` output is not documented, so the parsers are built from real output captured on a signed-in site (J0) and tolerate missing fields.
- Atlassian plans to deprecate acli in favour of the Teamwork Graph CLI (no date announced). All CLI-specific code stays in `src/main/jira.js` so the backend can be swapped.
- On this PC only; Jira over SSH (acli on the host) is not planned.

## Status

| Step | Scope | Status |
| --- | --- | --- |
| J0 | Capture real acli output on a signed-in site; anonymised fixtures | Done |
| J1 | Service `src/main/jira.js`, IPC channels and preload entries | Done |
| J2 | Block `jira-widget.js`: list, details, Transition, Assign, Comment, Create, Open in Browser | Done |
| J3 | Unit tests, `npm run verify:jira` against a scripted acli, screenshots and docs | Done |
| J4 | Board view: a Jira board's active (or chosen) sprint, or its project's open work, in status columns; drag or Move to… changes status; people filter and Only mine | Done |
| J5 | Work item view redesign: Jira rich text drawn as elements, Details card, activity timeline, attachments with image previews and an image viewer | Done |
| J6 | Project and board choosers in the body and searchable pickers in the header and New Work Item | Done |
| Later | Board column configuration (acli cannot read it), backlog, work-item keys in Git branch names | #79, #80, #81 |

Verified on 2026-12-14 against a scripted acli (see `../VERIFICATION.md`), and the read channels against a real acli 1.3.42 sign-in. Writes have not been run against a real site yet (#78). J4–J6 were verified on 2026-12-15 against the scripted acli and a scripted preview session, and their reads against the real sign-in.

What J0 found about acli 1.3.42:

- `auth status` prints `✓ Authenticated` with `Site:`, `Email:` and `Authentication Type:` lines; signed out it exits 1 with `✗ Error: unauthorized: …` on standard error. Errors always go to standard error as `✗ Error: …`.
- `workitem search --json` returns Jira REST issue objects, but `--fields` accepts only `key,summary,status,assignee,issuetype,priority,reporter,labels` (no dates). `view KEY --json` accepts any field, including `description` and `comment` in Atlassian Document Format.
- `comment list --json` has no dates, so comments come from `view --fields=comment`.
- There is no command for a work item's available transitions; `transition --status=NAME` is refused by Jira when the workflow does not allow it.
- `project view --key=KEY --json` includes `issueTypes`. Flags accept the `--flag=value` form.

What J4–J5 found:

- `board search --json` returns `{values: [{id, name, type, location}]}`; `location` reads `Project name (KEY)`. Team-managed boards are type `simple` and may have sprints.
- `board list-sprints --id=N --state=active,future --json` returns `{sprints: [...]}`. A board without sprints exits 1 with `✗ The board does not support sprints` on standard output and only `✗ Error: command execution failed` on standard error.
- `sprint list-workitems --board=N --sprint=M --fields=… --jql=… --limit=500 --paginate --json` returns `{issues: [...]}`. With `--paginate`, `--limit` still caps the total. `--fields=key` alone returns nulls.
- `workitem view --fields=attachment` lists attachments with id, filename, mimeType, size, created and author. acli cannot download them. Media nodes in rich text carry the file name as `alt`, which matches an attachment; some (files in a media group) have none.
- Attachment content and thumbnails at `https://<site>/rest/api/3/attachment/{content|thumbnail}/ID` need an Atlassian web session: signed out, Jira answers 403, or 406 when the request asks for images only. Signed in, it redirects to Atlassian's media host.

## Rules for every step

- acli runs only for a visible block or a user action; no polling.
- Arguments are arrays; JQL is one bounded argument; keys, project keys, summaries, bodies and assignees are validated in main.
- Mutations accept only work items from the latest listing or detail; unassigning confirms in a native dialog worded by main.
- Summaries, descriptions, comments and names are untrusted text: no HTML, bounded sizes, http(s) links only. Rich text reaches the renderer as a tree of known node kinds and is drawn with text nodes.
- Image previews use the Browser block's partition session and nothing else; acli's token is never read.
- Each step adds regression coverage (`tests/jira.test.cjs`, `npm run verify:jira`) and keeps all three themes and narrow blocks working.

## Resuming

1. Read `AGENTS.md`, `CLAUDE.md`, `../DESIGN.md`, then this file and `GITHUB-PLAN.md` (the block follows the GitHub block's patterns).
2. Code lives in `src/main/jira.js`, `jira-widget.js` (the block), `jira-board.js` (board columns), `jira-rich.js` (marks, rich text, attachments, image viewer), `jira-picker.js` (choosers) and the Jira section of `src/renderer/style.css`; fixtures in `tests/fixtures/jira/`.
3. Verify with `npm run check`, `node --test tests/jira.test.cjs` and `npm run verify:jira`; inspect `screenshots/jira/`.
