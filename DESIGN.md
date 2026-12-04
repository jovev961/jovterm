# JovTerm design system

JovTerm is a compact Windows terminal for sustained work. Keep the text grid dominant. The window is a dark backdrop holding rounded blocks, following Wave Terminal's layout with JovTerm's own palette, mark, and accent. Reserve the accent for a selected tab, the active block, focus, and the JovTerm mark. The mark pairs a hooked J with a cursor block. It uses theme colors in the title bar and the default Graphite colors in the Windows window icon.

## Color

| Role | CSS token | Graphite | Porcelain | Midnight |
| --- | --- | --- | --- | --- |
| Block and terminal canvas | `--bg` | #16171c | #f9f9fc | #0e1926 |
| Widget toolbars | `--panel` | #1c1d23 | #f0f1f6 | #13212f |
| Window backdrop and gaps | `--chrome` | #0d0e12 | #e2e4ec | #070e17 |
| Menus and dialogs | `--surface` | #22242b | #ffffff | #192a3c |
| Structural edge | `--edge` | #2a2c34 | #d3d7e3 | #23374a |
| Control boundary | `--line` | #3a3c47 | #c3c8d8 | #32475d |
| Primary text | `--fg` | #ecedf3 | #252937 | #e6edf8 |
| Secondary text | `--muted` | #a9adbd | #505971 | #aabbd1 |
| Selection and focus | `--accent` | #bdc6ff | #444e98 | #9ed1ee |

Graphite uses neutral near-black surfaces and a periwinkle default accent. Porcelain is a cool light palette, and Midnight is a deeper blue palette. Keep the stored theme IDs `dark`, `light`, and `midnight`. Teal and Violet are optional accent overrides. Define hover, selection, active-pane fill, errors, scrollbars, scrim, shadow, and ANSI colors as semantic tokens alongside the base palette. xterm consumes the canvas, foreground, cursor, selection, scrollbar and ANSI roles. Shell output controls its own ANSI formatting.

## Typography and sizing

- Use Segoe UI Variable Text with Segoe UI fallback. Controls and navigation use 13 px, dialog headings use 16 px, and pane labels and session status use 12 px. Section labels and dense metadata use 11 px. Use medium or semibold weights only for hierarchy and selection.
- Use the selected monospace family for terminal text. Default to Cascadia Mono with Consolas as a Windows fallback. Keep the default at 15 px and the supported range at 10–32 px. Paths, dimensions, and shortcut hints use monospace with tabular numerals where applicable.
- Bundle the upstream [Nerd Fonts v3.4.0 Symbols Only](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.4.0) monospaced face. The local face supplements private-use code points after the chosen and Windows fallback faces. It leaves ordinary text and cell measurement to the selected monospace stack and requires no OS font installation. See the [bundled license](assets/fonts/LICENSE).
- Use 4, 8, 12, 16, and 24 px for spacing. The title bar is 40 px, the widget bar is 58 px, block headers are 30 px, gaps are 5 px, and the optional footer is 27 px. Controls use a 5 px radius and blocks use 8 px. Reserve elevation for the magnified block and transient overlays.

## Chrome and navigation

- The title bar holds the mark, the workspace switcher, tabs, and the new-tab and connection controls. Keep the remaining strip draggable and use the native overlay geometry to reserve space for caption buttons. A selected tab combines a tinted fill, semibold label, and short bottom rule. Keep tab close and reorder accessible.
- The widget bar sits on the right with an 18 px outline icon over a short label. It is built from the widget registry, so a new widget appears without extra wiring. Labels hide in short windows. Search, palette, and settings stay at the bottom.
- Saved commands follow the widgets in the bar with their own icon and name. Commands linked to a project appear only in its workspace.
- Every block has a header with its icon, name, folder, and Git branch, then split, magnify, and close. A terminal that is not running shows its state there, with teal for Finished and the error color for Failed, and a Run, Restart, or Connect button. With a state showing, blocks under 400 px drop the folder and branch so the name stays readable. Narrow blocks drop the metadata and split buttons first and keep magnify and close. The whole header is the drag handle, except text fields in it.
- Project rows show the project's color on the icon, its path in mono, a dot while its workspace is open, and an options button.
- Dialogs are sheets: a header with title, one-line description and close button; a body; and a footer with Delete (danger, left), the status, then Close and the filled accent primary action on the right. Library dialogs (projects, commands, snippets, workspaces, SSH) put the saved list (`jov-list`, name plus mono detail) on the left with a New button, and the fields on the right in a 116 px label column. Errors appear at the field and saving confirms inline.
- Controls: filled fields with a hairline edge and an accent focus ring, themed customizable selects (`appearance: base-select`), switches (`role="switch"`) instead of checkboxes for on/off settings, and `--on-accent` text on primary buttons. Dialogs open with a 150 ms fade and lift that respects reduced motion. Settings rows are separated by hairlines.
- The palette also serves the block launcher and snippet picker. A row can show mono detail text on the right, which is searched too. Line breaks appear as ⏎.
- The gap between blocks is the resize handle. Moving it resizes only the blocks that touch it; blocks further away keep their size until a split reaches its 10% limit. It shows an accent line only while hovered, focused, or dragged. The active block uses an accent border when a tab has more than one block.
- Magnify floats one block at 95% over a scrim. Blocks behind keep their size and are inert and suspended.
- A tab can use one of five muted background colors. The color tints the gaps, block headers, and tab rule.
- An optional image, GIF or video (Settings › Appearance › Background) shows behind the gaps, widget bar and translucent blocks; each tab can use its own or hide the default from the tab menu. Block background (0–100%, default 55%) changes only the fill behind text; text and icons stay solid. Dim defaults to 10%; blur is opt-in. Rotate (Settings, or Rotate Background 90° in the tab menu) turns the background showing now and is saved per file, for media stored sideways. From Link… (Settings and the tab menu) downloads an image or video from a pasted link, including Pinterest pins. Terminals switch to a transparent canvas only while a background shows, and video pauses when the window is hidden or reduced motion is set.
- The status bar is off by default because headers carry the same information.
- Keep content selectable and draggable regions out of interactive controls. Keep resizing, block and tab movement, widget bar ordering, and palette actions keyboard accessible. Give every icon button an accessible name and a delayed themed tooltip for pointer or keyboard use.

## Interaction and motion

Use a subdued hover fill and a high-contrast focus indicator. Keep selected text readable on its actual fill and reserve disabled styling for unavailable actions. Menus and the palette share inset rows and the raised surface. A 100 ms opacity and position transition applies only when opening a menu or tooltip, with reduced-motion preferences respected. The terminal viewport and pane resize do not animate.

## Workspace widgets

Widgets use the existing pane hierarchy and semantic theme tokens. Block titles open widget actions and also act as drag handles. A drop preview shows the half a block will take, or the whole block for a swap. The command palette provides the same widget actions. Tab switches and drag operations preserve widget identity, focus, and live sessions. Give keyboard users the same move and split actions as pointer users. Suspend hidden visual work and resume from current state when shown. Keep optional monitors, serial sessions, and embedded content idle until used. See [ARCHITECTURE.md](ARCHITECTURE.md) and [PERFORMANCE.md](PERFORMANCE.md).

System Monitor uses a compact section grid that collapses to one column in narrow panes. Charts use theme-colored SVG traces with elapsed time on the horizontal axis. Solid and dashed traces distinguish paired metrics. Current values remain readable as text and missing data appears as a dash. Process Manager uses a sticky column row, tabular values, keyboard selection, and a compact status and details area. Use the pane's Configure control for display and cadence. Destructive confirmation appears in a native dialog with Cancel focused by default.

File Explorer puts its controls in the block header: back, location, hidden files, refresh, settings. The list starts directly below with sortable Name, Perm, Last Modified, Size, and Type columns, a parent row, 24 px striped rows, semibold names, mono metadata, solid blue folders (`--folder`), and typed file badges. Names sort alphabetically with folders mixed in unless Folders First is on. Columns recede as the block narrows. Typing filters, right-click opens actions, and the status line appears only for notices and errors. Use this header-first pattern for new widgets. File Viewer reserves the reading surface and uses the terminal’s mono typography for source, hex, editor, and the unwrapped line-number gutter. Status text exposes preview bounds, unsaved edits, and file conflicts. Native confirmation protects move, recycle, and discard.

## References

Warp informed the uninterrupted reading surface. Zed informed the separation of UI and terminal typography. Raycast informed keyboard command rows. WezTerm informed the symbols-only fallback strategy. Wave informed the block layout, widget bar, magnify, tab backgrounds, and workspace switcher.

- [Warp and Raycast references](awesome-design-md/design-md/)
- [Zed visual customization](https://zed.dev/docs/visual-customization)
- [Ghostty configuration](https://ghostty.org/docs/config/reference)
- [WezTerm font fallback](https://wezterm.org/config/fonts.html)
- [Wave Terminal workspaces](https://docs.waveterm.dev/workspaces)
