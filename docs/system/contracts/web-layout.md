# Web layout, keyboard and visual acceptance

The app follows the Penpot "Screens" boards in both skins (Darkroom and Scarab). This page
records the layout, keyboard and screen-state rules that apply across features; data,
polling and bounds are in [Web UI](web-ui.md).

## Layout

| Rule               | Detail                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Widths             | Desktop 1440, tablet 834, phone 390 and ultrawide 2560 are the reference sizes                                             |
| No sideways scroll | A page never scrolls horizontally at any reference size                                                                    |
| Preformatted text  | The report, schema and artifact viewers scroll inside their own keyboard-focusable region; long lines never widen the page |
| Dialogs            | Centred on desktop; at 760 px and below they become bottom sheets that respect the safe area                               |
| Phone result       | Report, What happened, Artifacts and Diagnostics become disclosures ([result frame](result-frame.md))                      |
| Field rows         | Four-column editor rows are top-aligned so a field's hint never lifts its input above its neighbours'                      |

## Keyboard and motion

- Tab order: skip link, brand, scope switcher, navigation, Search, skin, Sign out, then
  page content. With OIDC the signed-in account's name or email precedes Sign out as text. Every stop shows a focus ring.
- Dialogs trap focus, close on Escape and return focus to the control that opened them.
- Cmd-K or Ctrl-K opens search; Escape closes it. The phone menu closes on Escape and
  returns focus to Menu.
- With reduced motion, no animation or transition longer than 10 ms remains.

## Screen states

| Surface                 | States                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run pin (`PinControl`)  | Pin; Pending (disabled, spinner, no badge until the receipt: retention depends on it, so nothing is optimistic); Pinned (badge on the result header and the Runs row); Unpin pending (badge stays until the receipt). The 257th pin shows "256 runs are pinned in this workspace. Unpin one to pin this run." with a link to the Pinned filter. Conflict or unavailable shows Retry and re-reads. Hidden while the run is unfinished; disabled with `cleanup_in_progress` once removal is admitted; read-only "Pinned at backup" in restored history |
| Delete run              | A pinned run's dialog offers Unpin first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Suite folder view       | Filter chips show All plus each group with a nonzero count; a folder row says "Has N subfolders"; search matches suite names only; rows load 8, then 12 more at a time, up to 100 ([suite listing](suite-listing.md))                                                                                                                                                                                                                                                                                                                                |
| New suite engine picker | Only k6 can be chosen (the API accepts `engineId` k6); other engines are listed but muted and cannot be chosen                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Live p95 chart          | Empty until samples arrive: the live read has no backfill                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Visual acceptance

`web/visual/` captures every screen and state in both skins at the reference sizes,
compares them with committed baselines and scans each capture with axe (WCAG 2.2 A/AA,
serious or critical violations fail). `web/visual/run.sh` runs it in a pinned Playwright
container; the specs are the case list and each run writes `web/visual/dist/report.json`. A screen is
accepted when its capture matches the Penpot board and the baseline has been reviewed.

## Related

- [Web UI](web-ui.md), [result frame](result-frame.md), [suite listing](suite-listing.md)
- [Decision 012](../../decisions.md#012-redesign-the-ui-after-functional-completion)

## Anchors

| Code                                          | Reviewed       |
| --------------------------------------------- | -------------- |
| `web/src/components/primitives.css`           | `a33f5d734e5e` |
| `web/src/app/shell/AppShell.tsx`              | `a5deb9408e20` |
| `web/src/features/runs/result/PinControl.tsx` | `ed6f156380e4` |
| `web/src/features/suites/FolderView.tsx`      | `1ef7daff2f66` |
| `web/src/features/suites/NewSuite.tsx`        | `61e688c673cc` |
| `web/src/features/suite-editor/editor.css`    | `bad5e3b7005f` |
