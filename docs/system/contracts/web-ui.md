# Web UI

Rules every browser feature in `web/src/features/` follows, so that the UI never
shows data from the wrong scope, never claims an outcome the backend has not
recorded, and keeps every read and buffer bounded. Feature internals are in each
feature's `CONTEXT.md`; the stack choice is [decision 019](../../decisions.md#019-frontend-stack-and-engine-sdk-packaging).

## Ownership

| Concern                      | Owner                                                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes and route builders    | `web/src/app/routes.ts`, the only source of in-app URLs                                                                                                                                         |
| Server state                 | One TanStack Query client; keys from `web/src/app/queries.ts`, nested organisation → workspace → run → attempt                                                                                  |
| API access                   | The generated client from `contracts/`; no hand-written DTOs, no second client factory                                                                                                          |
| Session access               | The session gate's one verified read, passed down as `SessionContext` (`web/src/app/session.tsx`: read-only and restored backup); features never read the session                               |
| Input bytes                  | One byte client per paired session (`InputTransferContext`); see [inputs](inputs.md)                                                                                                            |
| Drafts, chart and form state | The feature that renders them; never in the query cache or browser storage                                                                                                                      |
| Visual tokens and motion     | `web/src/styles/tokens.css` (Darkroom and Scarab skins, `--status-*` roles, bundled fonts, reduced-motion policy) and the primitives in `web/src/components/`; features add no palette or fonts |

## Scope and lifetime

- Scope and run identities come from validated routes. A reply is rendered only
  after the generated client binds it to the requested organisation, workspace,
  run and attempt; a foreign, duplicate or misordered reply is rejected.
- A scope, session or attempt change retires the old view immediately: late
  replies may settle but cannot render, navigate, mutate a retired cache entry or
  issue another request. Pending or failed reads in a new scope never show the
  previous scope's values.
- Session replacement remounts the application. Logout and unmount remove global
  listeners and never focus a disconnected node.
- Within one organisation a cached reply stays until GC (60 s) so a returning page shows
  it at once while it refreshes; leaving a page cancels only its unfinished reads.
  Entering another organisation cancels and removes the one left (`app/scope-retention.ts`).
- At most one read per query is in flight. Manual refresh never cancels and
  overlaps an issued read (`cancelRefetch: false`; controls disabled while fetching).

## Truthful state

- Loading, empty, unavailable, stale, error and ready are distinct messages. An
  error hides cached figures or marks them unknown; missing values are never zero.
  Exception: the run timeline keeps its rows on a read error and labels them
  retained, not current (`runs/timeline/index.tsx`). Authoring and Script retain
  local draft/export intent through cached metadata refresh failures, with a warning.
- A query read refused with a retryable 503 (storage/capacity busy) retries 3 times within 350 ms; writes never retry.
- Artifact states are pending, absent, ready-empty and ready; an empty ready page
  is not source-free absence.
- Finalizing uses one indeterminate sealing card. Recorded events confirm files.
  K6 collect or seal entry confirms sampler closure when configured; seal confirms collection.
  Read errors label retained state and offer retry. Last-window time does not confirm execution stop.
- Run state and outcome come from the application. An engine-reported result is
  labelled provisional until the run is terminal; cancellation requested is not
  stopped, runtime exit is not passed, and a terminal run does not imply that the
  event stream or publication is complete.
- No synthetic progress, percentage with an unknown total, success badge after a
  browser hand-off, or download link before bytes are verified.
- Event rows show plain labels only: never raw event JSON, private runtime
  identifiers or filesystem paths. Event timestamps are for correlation, not
  elapsed time.
- Status colour is meaning. Success, warning, error, info and in progress paint only through `--status-<role>` (`-bg`, `-line`); the brand accent (`--amber`, `--accent`) never paints a state, since Scarab's accent is its success green. In progress uses the info blue, so Running reads as neither a pass nor a problem.
  `check:status-colours` resolves both skins: warning, error and in progress stay 45° of OKLCH hue from success (warning–error 30°), text is 4.5:1 and borders 3:1 on every surface, and status rules name no accent, raw palette or literal colour.
- Dynamic text is rendered as React text. Relative paths, IDs and names never
  become URLs except through route builders or the shared content-path helpers.

## Polling

| Surface                                              | Interval                                                                                                                   | Stops on                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Run result, Overview featured run (active)           | 2 s while visible                                                                                                          | Terminal run (then one final refresh after any issued read settles), error |
| Run timeline (active)                                | [Run event stream](run-event-stream.md#web-client); 2 s while it connects, after it is refused or fails, and after it ends | Terminal run (then one final refresh), error                               |
| Artifact publication (pending)                       | 2 s while visible                                                                                                          | Ready, absent, error; terminal run alone does not mean ready               |
| Export jobs list / single job                        | 2 s / 1 s                                                                                                                  | All jobs terminal, error                                                   |
| Retention batch (applied)                            | 2 s                                                                                                                        | Any other state                                                            |
| Overview aggregates, suite summaries, command search | Never                                                                                                                      | Manual refresh only                                                        |

Errors stop automatic polling; recovery is an explicit retry. A page with a next
cursor is backlog to drain at the normal cadence, not a tight loop.

## Bounded views

| Surface                  | Bound                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lists and folder pickers | Pages of 100; folder history 20 pages; one selected label across pages                                                                                                                                     |
| Run timeline             | 100 rows and 64 KiB of projected rows, oldest evicted with a visible notice; bootstrap uses at most 2 requests (limit 1, then a seek to `durableThrough - 100`); execute CPU folds into fixed rate buckets |
| Artifact inventory       | One current page of 100 descriptors; pages never appended across attempts or manifests                                                                                                                     |
| Result panel             | At most 128 declared artifacts, shown as declarations, never as download receipts                                                                                                                          |
| Live chart buffers       | At most 900 received windows; run-relative coordinates do not imply historical backfill                                                                                                                    |
| Script source            | verified text ≤ 1 MiB; at most 34 rendered rows and four index bytes per line; Copy/Export use complete source                                                                                             |
| Script changes           | two verified artifacts; ≤ 4,096 combined lines and 4M LCS cells, checked before allocation; same-suite choices from one page of 100 revisions                                                              |
| Command search           | First page of 100 per scope; query up to 128 characters; 40 results with the full match count                                                                                                              |
| Input upload             | One file up to 8 MiB; 64 KiB sequential appends; directory import 128 files, 8 MiB each, 128 MiB total, depth 8                                                                                            |
| Input download           | One verified result up to 8 MiB per control; one object URL, revoked on replacement or unmount                                                                                                             |

## Transfers

- Upload follows create → read → append → seal → read, binding every observed
  record to the prepared identity. No failed request retries automatically; an
  unknown outcome needs an explicit status read, and replay reuses the identical
  request ID and body. Cancel aborts but claims no rollback; a partial input may
  remain on the server and the UI says so.
- While an upload intent exists its file, name and folder are locked and one
  in-flight guard refuses a second submission. A `deleting`, `deleted` or
  `failed` record stops byte work with an explanation; the UI never recreates,
  compensates or deletes on its own. Download controls are hidden while the
  record is refreshing or pending deletion.
- The input detail route reads only the selected record and bounded usage. Download
  verifies the bytes before creating a Blob with a generated `input-<UUID>.bin` name; a Save link needs explicit activation.
- Run artifacts use a same-origin anchor from `runArtifactContentPath` with a fixed
  `artifact-<UUID>` name. The browser owns transfer progress and cancellation; the
  backend verifies length and digest before end of file (see
  [outputs collection](outputs-collection.md)).

## Command search

Navigation only: it never creates, cancels or mutates anything. One labelled modal dialog owns focus (Tab wraps, arrows move, Enter activates, Escape closes), captures the invoker and restores it on cancel, or focuses the main landmark after navigation. It closes on route change before another scope's queries run, uses the same query keys as list views, and closing it never cancels another observer. Control or Command+K opens it. An organisation scope searches its first page of workspaces; a workspace scope also searches its first pages of suites and runs. It ignores composition and repeated keystrokes, never takes focus from another modal and never resets an editor draft.

## Release notices

The backend has no internet route. The browser's release check (`features/release-notice/`) knows its own release from the bundle (`import.meta.env.BEETLE_VERSION`, stamped by `web/vite.config.ts` from `web/package.json`); a development build without a valid version shows nothing and asks nothing. Unless Settings › Installation › Upgrade turns off Check for updates (per browser, `localStorage`), it fetches `https://api.github.com/repos/beetlestance/beetle-lab/releases/latest` at most once per 24 h per browser with only an `Accept` header, no credentials and no referrer, reading at most 512 KiB within 10 s. The outcome, failures included, is cached in `localStorage`; failures, rate limits and drafts or prereleases show nothing, and it never uses the query cache, so it cannot raise the Connection lost banner. The app CSP's `connect-src` names `https://api.github.com` for this and the floor read below alone. Settings › Installation › Upgrade's Check for upgrade sends the same request on demand, even with Check for updates off (an explicit request), and shows the outcome inline in a polite live region, starting from the last recorded check: "Up to date: X is the latest release (checked HH:MM)", "X is available" with its release notes (which versions it upgrades from is left to those notes; the UI assumes no upgrade path), or "Couldn't reach GitHub" with the last successful check. The screen's Path row names only the running release's floor (`getUpgradeStatus.releases.floor`, [decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release)): "Beetle X upgrades in one step from F or later", pointing to a newer release's notes for its own. Each outcome records `failed` and `succeededAt` beside the version. Prepare upgrade is the primary action only when a newer release is known; otherwise it stays as a secondary "Upgrading from a downloaded release? Prepare upgrade…" link, so an offline host can still drain. Below the controls, while open or draining, **Pre-checks** ([decision 071](../../decisions.md#071-the-app-prepares-an-upgrade-the-operator-changes-the-image-tags); `features/upgrade/pre-checks.ts`) lists each check the upgrade would otherwise fail on as Passed, Refused (the host's code under Details), Not known or, for an in-place PostgreSQL migration, Back up first: free space and the metadata path from `getUpgradeStatus.preChecks` (which then replaces the Backup row and drives the space reason, margin included), and the release floor. Opening Prepare upgrade with a newer release known reads that release's floor, once, from `https://api.github.com/repos/beetlestance/beetle-lab/contents/package.json?ref=vX.Y.Z` (`Accept: application/vnd.github.raw+json`, no credentials or referrer, 10 s and 512 KiB, its `beetle.upgradesFrom`; `release-notice/floor.ts`); a success is cached per version in `localStorage` (`beetle.updates.floor`), a failure is not. The running release at or above it passes; below it is Refused (`upgrade_blocked release_not_supported`, "Upgrade to F or later first"); no newer release, no floor yet, a failed read or a development build is Not known, never Passed. The daily check and Check for upgrade still send only their one request. A `vX.Y.Z` tag newer by semver (a prerelease install is older than its release) shows "Update available" with GitHub release notes, dismissable per version. "What's new in X" links `/docs/reference/release-notes/` after this browser's recorded version moves forward to release X, until dismissed; a browser's first visit only records the version.

## Editors

New-suite links use `routes.newSuite` to select form or JSON authoring after the
user creates a named suite. Dismissing creation clears that entry intent.
The suite form and JSON views share one lossless draft; switching never drops
unknown fields. The suite page tab, editor view (form, Run setup, JSON) and open
request are URL state built by `routes.suitePage`, so deep links and back/forward
switch views without touching the draft. Invalid JSON stays editable but blocks conversion and saving. A
failed save keeps the draft; an unknown outcome offers replay of the identical
request; a stale version reads the latest head and offers explicit save as a new
revision, preserving earlier immutable history.

Script links resolve real organisation/workspace names before reading owners.
`routes.suiteScriptFromRun` carries one optional `run` UUID: the breadcrumb reads
and checks that run belongs to the suite, while labelling the selected script
revision separately. Malformed/duplicate origins issue no read. Cached namespace,
suite or revision refresh failures keep unknown export replay mounted; initial
not-found and foreign-suite data still refuse. Restored history disables run admission.
Changes compares generated JavaScript bytes, independently of configuration-derived
summary chips. Both sources bind scope, revision digest and published artifact
identity before rendering. Missing scripts require explicit preparation; comparison
never creates export jobs automatically or substitutes a configuration diff.

## Suite inventory

The Suites empty screen needs a complete folder page with root summary proving
zero suites and no non-root folders. A partial page or absent summaries stays
unknown. Loading uses one accessible status and decorative skeletons, with no
invented counts. Empty-state authoring opens the real engine and suite-details
flow; authoring controls are disabled in restored read-only history. Folder rows
use inline current names and measured durations, with one visible-tab clock for
actual runtime elapsed. Missing/unparseable/future starts stay explicit; restored
unfinished runs open recorded results, retain their state at backup and never tick
as current work; run, pending metric/artifact and timeline polling stays off.

## Overviews

Organisation and workspace overviews are one scoped GET each, built from metadata
in a single SQLite read transaction against the trusted server clock: exact
counts, 24 hourly UTC submission buckets over `[generatedAt − 24 h, generatedAt)`,
8 recent and at most 20 active run headers. The organisation snapshot also summarises the workspace list's first page (100 by id, `workspaceSummaries`): suites, 24-hour submitted/failed, active count and the newest active run's suite, as indexed correlated counts in the same read, never per-row reads; rows beyond it show unknown.
Workspace replies are capped at 32 KiB, organisation replies at 128 KiB (`app/src/application/overview/`, `organization-overview/`). Noncanonical stored timestamps make the snapshot
unavailable rather than miscounted; future submissions are excluded; active means
an active record, not a reachable engine; failed outcomes and execution errors are
counted separately. A missing scope is not found, never an empty dashboard.
Each hour partitions submissions by current passed, failed, in-progress and other
outcomes. The client checks bucket sums, scalar failure/state bounds and bounded
recent/active witnesses; colours never infer outcomes from a total submission count.
The header observes the current scope's successful cached snapshot without owning
another query. Suites and direct live-run headers own one snapshot read only after
organisation/workspace metadata succeeds, so a direct entry also fills the badge without early or duplicate
reads. Its badge counts active records exactly, including beyond the
20-header bound; absent/error snapshots and restored history show no badge.

The selected suite shows configuration summaries parsed from its immutable
revision (target origin without credentials or path, at most 8 scenarios, literal
durations only) and its latest retained run via a `suiteId` history filter. That
filter is resolved under the workspace before any run read, and its cursors are
bound to the suite; no retained runs does not mean never run. Resetting ordinary
filters keeps the suite context; an explicit workspace-history link clears it.

## History frame

Run history uses its existing page's scoped workspace name for the workspace frame;
a failed refresh hides cached names. Empty unfiltered history uses the exported
Runs illustration and opens the real suite creation flow; restored history keeps
only read navigation. A suite-filtered empty page never claims the workspace has
no runs. Names, row contexts and numeric facts never require per-row reads. Wide history tables retain readable columns in a named, keyboard-scrollable region.
The last column shares receipt-only pinning: unfinished runs hide it, restored pins are read-only at backup.
Accepted writes refresh history; uncertain writes permit identical replay; retention refusals preserve state.
Row and checkbox labels expand colliding source UUIDs, never inventing an ordinal.

`/` and Workspaces open the remembered or first organization; the header switcher is the only organization list, keeps naming the remembered organization on pages outside one (Engines), and ends with Create organization. The header has no Overview; the workspace tab is the one Overview. Header Workspaces leads to the organization's workspace list with its summary (the bare organization address redirects there with replace). A workspace is one persistent frame (`app/shell/WorkspaceFrame.tsx`): its heading and section tabs (Overview, Suites, Runs, Inputs, Exports, Settings) stay mounted while the section below dissolves; every workspace page is Workspaces in the header. Opening a workspace (`routes.workspace`, the bare workspace address, a replace redirect) lands on Suites; its Overview tab keeps `/overview`. Each header item and workspace tab returns to the last location visited inside it (per organisation and workspace, in memory); a current item leads to its root. Back and Forward restore scroll. Settings
offers Installation (Run limits, Shared capacity, Users at `?view=users`, Service accounts at `?view=service-accounts` and Audit at `?view=audit` for Owner and Admin, decision 077, Upgrade at `?view=upgrade`; a user's own tokens, shown once on create, are under Profile, My tokens; an organization's members and their roles are at `/organizations/:id/members`, for its Admins, and a workspace's Access tab lists and sets the roles on that workspace, decision 100) and Organization in one persistent frame, with no Workspace level; a workspace's settings are its own Settings section,
under the workspace heading and tabs, editing only that workspace with no level tabs. A selected workspace retention batch uses its own view at `?retentionBatch=<id>`. Page and tab entry fade in at 220 ms and honor reduced motion. The Connection lost banner identifies transport and timeout failures. Runs retains its last verified page on a failed transport refresh and pauses affected actions until recovery. An `upgrade_pending` refusal raises one Paused for upgrade banner. A `storage_stalled` refusal, or an installation status with `storageStall`, raises "Storage is stalled; new runs are paused until it recovers" (warning tone); while it shows, the installation status is read every 10 s and the banner leaves once a status without the stall, or admitted new work, is seen (`features/storage-stall/`). An installation status whose `storeStatus.artefacts` is `unreachable` (external artefact store, decision 044) shows "The artefact store is unreachable; new runs are paused until it answers" (warning tone) in the same slot; a 503 `storage_unavailable` refusal of a run, export or retention apply only prompts an immediate status read, and the banner shows only if that status confirms it. After this tab read an upgrade phase of draining or fenced (or a refusal), a backend that stops answering (transport, timeout, or a 502–504 without a Beetle error) is offline for the upgrade, not lost: the shell shows "Beetle is offline for the upgrade" in place of Connection lost, reads the upgrade status after 2, 4, 8 and 15 s and then every 30 s, and after 10 minutes says "Still offline" naming `setup upgrade status`; only a reply from a serving backend ends it, and it never concludes success (`features/upgrade/offline.tsx`). The announcement (operation, phase, offline start) is kept in sessionStorage, so a reload while Beetle is stopped shows the same copy on the session card instead of "Beetle is not answering"; a serving backend reporting open or activated clears it only for a different operation or none (`features/upgrade/announced.ts`). Settings › Installation › Upgrade names each reason an upgrade cannot go on (unfinished runs, exports, uploads and removals while draining; not enough or unknown free space for the backup), each with a link to where it is resolved (`features/upgrade/blockers.ts`). The panel keeps its title and one-line summary in a header row, each reason as a collapsible row (one or two start expanded, more collapsed) and its actions in a footer row at the bottom right; a per-item list scrolls inside a 240 px region with "K of M shown", or opens in a dialog over 8 items. The host's record of the last operation (`getUpgradeStatus.host`) adds Awaiting activation (from → to, the four health checks with when and how long, the backup path and the rollback command beside Activate), Rolled back (previous release restored from the backup, the cause in plain words, any failed check, the pause lifted, and the host's `restore` command `docker compose -f docker-compose.previous.yml up -d --no-build`, static copy because the status does not carry it) and Recovery required (failed step, cause, fix-forward command); when the record keeps `history`, a "What went wrong" row chains the earlier failures before the outcome, and an administrator's rollback gives the first of them as the reason; codes appear only in a details row (`features/upgrade/host-panels.tsx`). While draining, unfinished uploads are listed by workspace, each upload still `staging` with Discard after confirmation (`deleteInput` at its listed version); a stale version (409) and a refusal for a non-staging upload or the fence (503 `upgrade_pending`) each say that nothing was discarded (`features/upgrade/discard.tsx`). Docs opens the bundled `/docs/` site as a full
document navigation. `/reference` remains the standalone generated API viewer.

## Related

- [Web layout](web-layout.md), [public API](public-api.md), [inputs](inputs.md), [results](results.md), [exports](exports.md)
- [Decision 012: UI redesign after the functional rewrite](../../decisions.md#012-redesign-the-ui-after-functional-completion)
- [Architecture](../../engineering/architecture.md)

## Anchors

| Code                                           | Reviewed       |
| ---------------------------------------------- | -------------- |
| `web/src/features/runs/HistoryTable.tsx`       | `80be536a97d7` |
| `web/src/features/runs/result/PinControl.tsx`  | `ed6f156380e4` |
| `web/src/features/runs/result/usePin.ts`       | `722f5660f124` |
| `web/src/app/routes.ts`                        | `69990b61dab7` |
| `web/src/app/queries.ts`                       | `5d490bfc6589` |
| `web/src/app/navigation.ts`                    | `c389f2f34715` |
| `web/src/app/shell/AppShell.tsx`               | `a5deb9408e20` |
| `web/src/app/shell/WorkspaceFrame.tsx`         | `a3781568ee75` |
| `web/src/app/scope-retention.ts`               | `9bbb1664ef80` |
| `web/src/features/runs/timeline/read.ts`       | `cbd57b66d9b4` |
| `web/src/features/runs/timeline/projection.ts` | `d570ba052071` |
| `web/src/features/command-search/model.ts`     | `88ca924e38b8` |
| `web/src/features/release-notice/`             | `1bc4e7c2e9ff` |
| `web/src/features/input-directory/plan.ts`     | `f0ec22cf9b89` |
