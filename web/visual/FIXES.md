# Fixes from the screenshot review

Every finding from the screenshot suite (CASES.md) that needs a change in the app. The Penpot
boards are the spec: where the app and a board differ, the app changes, unless the board
shows data the API cannot provide (those go to Backend and contract below).

Status: `[ ]` open, `[x]` fixed and screenshot re-checked against the board, `[~]` partly
fixed (note says what is left), `[-]` not changed (note says why).

Each package is one branch (`fix/<package>`) with its own files. Board PNGs are named by
slug (`Run result / Failed` → `run-result-failed.png`).

## First review pass

- Phone document width now stays within the viewport on populated Overview, Inputs and Exports. Wide
  inventories scroll inside their own keyboard-focusable region.
- Settings subsections are in browser history and use the existing route transition. Reduced motion
  continues to disable the animation.
- Gallery labels identify shared skin references and viewport fallbacks.
- Folder suite counts remain direct by design. The result headline uses the aggregate overview when
  available. Source and sample data need checking before making changes to either.

## Fresh review pass

Codex re-exported all 150 Penpot boards and checked the seven prototype flows in Chromium
against `806200f9`. Its findings are folded into the packages below (P1, P4, P5, P6) and the
new P7 motion package. The fresh gallery paired 145 boards with app screenshots.

Live Reconnecting waits for fresh metrics, Cancelling waits for settlement, and restored history
remains read-only.

## P1 overview-shell — `web/src/features/workspace-overview`, `organization-overview`, app shell

- [~] org-overview-tab — the Organization page is the board's hero plus workspace table, with Organization settings, the note and Create workspace below it. Left: Suites and 24-hour columns and the running suite name per workspace (one aggregate read needs a contract; per-row Overview reads would fan out)
- [~] org-overview-states — Empty has its own copy and actions; Loading shows hero and table skeletons. Left: the board's round illustration (ready.svg stands in); Search is the command palette
- [x] overview-blank-space — the accessibility table no longer expands the document
- [x] overview-width — ultrawide art capped at 580px and right-aligned; hero, live card and lower row align in the contained page
- [x] overview-refresh-line — removed; Refresh appears only in the error state
- [x] overview-section-tabs — Overview has no heading or workspace section tabs at any width
- [x] workspace-landing — opening a workspace lands on Suites (bare workspace address redirects there); Overview lives at `/workspaces/:id/overview` and is the header Overview target
- [x] overview-copy — summary, "Local agent" title and status line as on the board; the engine id and version stand in for the board's image name, which InstallationStatus does not carry. CPU and memory bars use measured host use
- [x] phone-live-card — Phone Overview keeps the active phase label above the progress marker at 390 px.
- [x] phone-menu-sign-out — verified at 390 px with keyboard dismissal and focus restoration
- [x] phone-org-table — at 390px each workspace is a card with Rename and Delete on screen
- [x] connection-lost — Runs keeps the last verified page and its timestamp during a failed refresh. Filters, paging, comparison and pinning pause until a successful refresh. First-load failures and permission refusals hide rows.
- [x] nav-highlight — Overview highlighted only on Overview; every workspace page highlights Workspaces. The org page highlights Overview (the boards show none)

## P2 namespaces — organization, workspace and folder dialogs

- [x] folder-menu-delete — the open popover stays interactive as the pointer leaves the row
- [x] create-dialogs — New organization and New workspace use the boards' titles, Name with a counter, and an address derived from the name until edited
- [x] workspace-name-taken — create and rename show the taken name on the field from the server's `/name` conflict
- [x] suite-rename — Rename suite dialog with `patchSuite`; a bare conflict re-reads and shows Changed elsewhere with the latest name
- [x] delete-organization-blocked — The retirement refusal lists active workspace names with verified suite and run totals and links to Workspaces. Unavailable counts are identified.
- [~] refusal-blockers — refusals explain in plain words: active workspaces, runs in progress with links, folder contents counts, What stays. Left: exports, uploads and input counts, and a distinct `unfinished` / `not_empty` reason with blockers (Backend and contract)
- [x] namespace-copy — board wording in `namespace-deletion/copy.ts`

## P3 suites — suites list, suite page, editor, script, start run

- [-] folder-count — the agreed count includes direct suites; subfolders are separate
- [x] new-suite-picker — both shortcuts use the picker and retain the requested editor mode
- [x] sample-file-folder — Folder choice (workspace root by default); name taken is checked per folder; samples match the boards
- [x] export-file-name — scripts save as `<suite>-r<revision>.js` / `.zip`, safe filename, `suite.js` when unknown
- [x] budget-units — Start run shows bytes in the unit the value is whole in, as Settings does ("512 MiB", "4 GB") and submits the exact value
- [x] budget-over — an out-of-range value shows "Over budget: the limit is …" on its field and Start run waits; new visual case
- [x] dialog-backdrop — not an app bug: a fixed backdrop spans one viewport in full-page screenshots; start-run captures are viewport-only. Fixed the Start run dialog running past the bottom of the screen
- [x] suites-copy — suite header and save conflict copy as on the boards; "(latest)", Time limit and "by name" kept deliberately

## P4 runs-results — runs list, live run, run result, compare

- [x] runs-paging-text — "Showing 1 to 8 of 24" from the exact counts; range left, Newer/Older right
- [x] p95-headline — already uses the run's p95 from the overview or history
- [x] delete-run-dialog — compact check and confirmation use the existing protected preview
- [x] incomplete-target — Target runtime shows only when a target report was published
- [x] target-resize-reread — the same report stays ready across the phone breakpoint
- [x] results-copy — failed thresholds read "p99 was 322 ms, over its 300 ms limit"; "Averaged … over" kept (the board's wording claims a steady rate)
- [x] compare-copy — headline "p95 5% slower, and it failed the p99 limit"; chart and table notes shortened
- [x] failed-result-header — Failed desktop results group the status, Run again, Export script and Pin. Compare, Download, Refresh and Delete are in More actions. Idle and Starting… are captured in both skins.
- [x] run-explanation-format — What happened and Diagnostics lead with one cause line, then rows with codes in monospace; all-transport-failure runs say no check could be evaluated
- [x] live-engine-stopped — live view and Overview card say "k6 reached its memory limit" when the sampled peak meets the budget and figures stop, then "ran out of memory and was stopped" with budget and peak once `runtime.exited` lands; the result names the cause
- [~] run-script-view — the Script page shows the revision's saved definition read-only under "No standalone k6 script yet" and keeps Prepare script. Left: the generated k6 JavaScript without an export needs a script-read API
- [x] live-download-menu — compact 236px menu, one line per item with file type at the right

## P5 inputs-exports

- [~] inputs-detail — usage grouped by suite with the current revision, folder and board metadata rows. Left: Rename (needs an input rename API)
- [x] upload-dialog — staged dialog with a drop zone; name and folder appear once a file is ready
- [x] upload-checking — Checking stage with spinner and file facts before any server request
- [x] upload-interrupted — confirmed-bytes bar, "Beetle confirmed the first …", Refresh/resume/discard. Resume after a closed tab is not possible (drafts live in the page)
- [x] delete-input-in-use — quiet alertdialog with a Used by panel and Close
- [x] export-rows — second line from the job state and saved revision
- [-] export-cancelled-invariant — the server cannot produce it: cancel sets `cancellation_requested` in the same write and a trigger forbids clearing it; the client fails closed by design

## P6 session-settings

- [x] session-copy — all session screens use the board copy; automatic loopback mode avoids the board's false "even if you reload other tabs"
- [~] session-address — Local/Remote install footer and loopback-only intro. Left: the expected-address box and Open button (the 403 does not carry the allowed origin; needs a security decision)
- [x] session-countdown — "Checking again in N s · last tried …" with Try now on Can't reach; no board shows an expiry countdown
- [x] settings-workspace-tab — all known levels are reachable from either settings entry point
- [~] settings-inherited — Turn off for retention age and "Will inherit from installation, not saved yet". Left: the inherited value itself (needs `inherited` per leaf)
- [x] settings-field-errors — errors replace the row's origin line with a red outline; a refused save lands on its row (server `fields` paths when present, otherwise the only drafted value)
- [x] settings-retention — Workspace retention preview and progress open on the batch screen. Expiry disables Apply and a stale apply removes nothing.
- [~] settings-copy — Changed elsewhere, Saved and refused bars as on the boards. Left: "a moment ago" and the per-field yours/now line (the 409 carries no new data)
- [x] settings-range-text — bounds in whole units ("1 byte to 512 MiB") and the error names where the limit comes from, with a link to raise it

## P7 motion — `web/src/styles/tokens.css`, overlays and menus

The prototype uses a 220 ms dissolve for pages and panels and a 120 ms dissolve for small
menus and tooltips. Reduced motion already works and must keep working.

- [x] motion-page-duration — pages and tab panels dissolve across two surfaces at 220 ms; reduced motion swaps at once
- [x] motion-search — Search opens with a 220 ms fade and Escape still closes it immediately.
- [x] motion-download — Results and Live Download menus fade in at 120 ms.
- [x] motion-compare-picker — The Results Compare picker fades in at 220 ms.
- [x] motion-artifact-close — Artifact viewer closes with a 220 ms fade and restores focus. Reduced motion closes it immediately.

## Backend and contract — after the packages, one owner

- [x] host-usage — the agent measures host CPU and memory (checked against Docker's totals) and status reports them; the Overview panel shows bars
- [x] live-rates — `beetle_live_requests` / `beetle_live_failed` run totals when not every endpoint is followed; the live view and Overview card use them. Needs a rebuilt k6 engine image
- [-] upgrade-draining — no draining phase exists: the upgrade fence is set offline after a quiescence check with services stopped
- [~] capacity-from-ui — the agent reports what Docker can give (minus control reserve) and settings show it under the pool rows. Left: raising the pool from the UI; the agent reads its pool from a read-only config checked at startup, so live adoption needs a receipted backend-to-agent policy change, journal persistence and idle-only adoption
- [ ] refusal-detail — distinct `unfinished` / `not_empty` refusal reasons with bounded blockers (runs, exports, uploads, folder contents counts) and active workspace detail on organization refusals
- [ ] input-rename — patchInput route, receipt, version and worker operation
- [ ] settings-inherited-value — `inherited {value, source}` on each scoped settings leaf
- [ ] settings-field-paths — settings `invalid_value` fills `fields` with JSON pointers
- [ ] export-cancelled-by — who cancelled an export (migration, guard, schema field)
- [ ] org-workspace-counts — per-workspace suites and 24-hour activity in one organization read
- [ ] session-allowed-origin — allowed origin on the forbidden session reply (security decision first)
- [ ] script-read — read the generated k6 script of a revision without an export

## Not app changes

- Notes (Note / Live run vs Run result, Note / Run result vs Live run) and States / Controls are design pages.
- Sticky save bar half-way down full-page screenshots, and the running row's live figures on the runs list, come from how the screenshots are taken.
