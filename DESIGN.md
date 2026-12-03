# JovTerm design system

JovTerm is a compact Windows terminal for sustained work. Keep the text grid dominant. Use slight changes in surface tone to establish hierarchy, and reserve the accent for a selected session, the active pane, focus, and the JovTerm mark. The mark pairs a hooked J with a cursor block. It uses theme colors in the title bar and the default Graphite colors in the Windows window icon.

## Color

| Role | CSS token | Graphite | Porcelain | Midnight |
| --- | --- | --- | --- | --- |
| Terminal canvas | `--bg` | #13151e | #f9f9fc | #0b1420 |
| Sidebar | `--panel` | #1b1e2a | #eff0f6 | #111f2f |
| Activity rail | `--rail` | #171924 | #eaeaf2 | #0e1927 |
| Window and status chrome | `--chrome` | #191b27 | #e9eaf2 | #101b2b |
| Menus and dialogs | `--surface` | #232635 | #ffffff | #192a3c |
| Structural edge | `--edge` | #282c3b | #dfe1eb | #23374a |
| Control boundary | `--line` | #323647 | #cbd0df | #32475d |
| Primary text | `--fg` | #e9ebf6 | #252937 | #e6edf8 |
| Secondary text | `--muted` | #a7afc6 | #505971 | #aabbd1 |
| Selection and focus | `--accent` | #bdc6ff | #444e98 | #9ed1ee |

Graphite uses cool ink surfaces and a periwinkle default accent. Porcelain is a cool light palette, and Midnight is a deeper blue palette. Keep the stored theme IDs `dark`, `light`, and `midnight`. Teal and Violet are optional accent overrides. Define hover, selection, active-pane fill, errors, scrollbars, scrim, shadow, and ANSI colors as semantic tokens alongside the base palette. xterm consumes the canvas, foreground, cursor, selection, scrollbar and ANSI roles. Shell output controls its own ANSI formatting.

## Typography and sizing

- Use Segoe UI Variable Text with Segoe UI fallback. Controls and navigation use 13 px, dialog headings use 16 px, and pane labels and session status use 12 px. Section labels and dense metadata use 11 px. Use medium or semibold weights only for hierarchy and selection.
- Use the selected monospace family for terminal text. Default to Cascadia Mono with Consolas as a Windows fallback. Keep the default at 15 px and the supported range at 10–32 px. Paths, dimensions, and shortcut hints use monospace with tabular numerals where applicable.
- Bundle the upstream [Nerd Fonts v3.4.0 Symbols Only](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.4.0) monospaced face. The local face supplements private-use code points after the chosen and Windows fallback faces. It leaves ordinary text and cell measurement to the selected monospace stack and requires no OS font installation. See the [bundled license](assets/fonts/LICENSE).
- Use 4, 8, 12, 16, and 24 px for spacing. The title bar is 40 px, the activity rail is 44 px, pane headers are 28 px, and the footer is 27 px. Controls use a 5 px radius. Keep docked surfaces square and reserve elevation for transient overlays.

## Chrome and navigation

- Center tabs and tools vertically in the Windows caption strip. Keep the remaining strip draggable and use the native overlay geometry to reserve space for caption buttons. A selected tab combines a tinted fill, semibold label, and short bottom rule. Keep tab close and reorder accessible.
- Give the activity rail consistent 19 px outline icons on 34 px targets. Indicate an open panel using a slim outside marker and selected fill. The sidebar uses a panel title, flat section groups, concise empty-state actions, and a separator with a larger resize hit area. Show pane counts for tabs with multiple panes.
- In Contextual mode, a single running terminal uses title-bar split actions and an uninterrupted canvas. Split panes, previews, and terminals with a restart action retain headers. Always show keeps the headers visible. Use a short, tinted header with an inset accent edge on the focused pane. When a pane is too narrow for both split buttons, keep close and restart available and expose splits through the palette.
- Use separate footer groups for the observed session and scope, directory and Git branch when available, and measured columns and rows. Truncate long values with the full path or branch available on hover. Give exited or failed sessions a distinct text state.
- Keep content selectable and draggable regions out of interactive controls. Keep split resizing, tab reorder, and palette actions keyboard accessible. Give every icon button an accessible name and a delayed themed tooltip for pointer or keyboard use.

## Interaction and motion

Use a subdued hover fill and a high-contrast focus indicator. Keep selected text readable on its actual fill and reserve disabled styling for unavailable actions. Menus and the palette share inset rows and the raised surface. A 100 ms opacity and position transition applies only when opening a menu or tooltip, with reduced-motion preferences respected. The terminal viewport and pane resize do not animate.

## Workspace widgets

Widgets use the existing pane hierarchy and semantic theme tokens. Pane titles open widget actions and also act as drag handles. The command palette provides the same widget actions when contextual headers are hidden. Tab switches and drag operations preserve widget identity, focus, and live sessions. Give keyboard users the same move and split actions as pointer users. Suspend hidden visual work and resume from current state when shown. Keep optional monitors, serial sessions, and embedded content idle until used. See [ARCHITECTURE.md](ARCHITECTURE.md) and [PERFORMANCE.md](PERFORMANCE.md).

System Monitor uses a compact section grid that collapses to one column in narrow panes. Charts use theme-colored SVG traces with elapsed time on the horizontal axis. Solid and dashed traces distinguish paired metrics. Current values remain readable as text and missing data appears as a dash. Process Manager uses a sticky column row, tabular values, keyboard selection, and a compact status and details area. Use the pane's Configure control for display and cadence. Destructive confirmation appears in a native dialog with Cancel focused by default.

File Explorer uses a compact command row, editable path and breadcrumbs, a filter field, and a keyboard-navigable virtualized item list. Metadata columns recede as the pane narrows. Secondary controls live in Options to keep the file canvas available in narrow splits. File Viewer reserves the reading surface and uses the terminal’s mono typography for source, hex, editor, and the unwrapped line-number gutter. Status text exposes preview bounds, unsaved edits, and file conflicts. Native confirmation protects move, recycle, and discard.

## References

Warp informed the uninterrupted reading surface. Zed informed the separation of UI and terminal typography. Ghostty informed contextual terminal chrome. Raycast informed keyboard command rows. WezTerm informed the symbols-only fallback strategy. Wave informed the distinction between sessions and workspaces.

- [Warp and Raycast references](awesome-design-md/design-md/)
- [Zed visual customization](https://zed.dev/docs/visual-customization)
- [Ghostty configuration](https://ghostty.org/docs/config/reference)
- [WezTerm font fallback](https://wezterm.org/config/fonts.html)
- [Wave Terminal workspaces](https://docs.waveterm.dev/workspaces)
