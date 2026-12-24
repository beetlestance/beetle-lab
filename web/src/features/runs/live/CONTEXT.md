# Run views

RunDetail owns scoped queries/cancellation. Nonterminal runs select live; restored/
terminal records select results. Watched runs stay live until Open result remounts.
Route/run/attempt changes remount copy.phaseOf: waiting, starting, running, cancelling, finalizing, ended.
Accepted cancellation disables the action, outranks stale reads and starts the timeline retained through Finalizing.

Early boards use plain steps, an indeterminate bar, bottom cancellation, exported
Starting art and skeleton figures. Queue reads share a scoped query; errors hide
cached holders/capacity and expose retry. Preflight needs the verified revision;
compilation needs phase.started prepare/execute, never validate.finished alone.
Steps never invent progress, initiators or elapsed time. Phone whole chart retains source geometry, hover and sampled coverage.
Ultrawide aligns the whole-run chart, thresholds and endpoints. Phone endpoint
tables pin p95 and Failed. Engine labels use one scoped status read and exact matching.

plan reads pinned stages/requests/rules/target units; rN is request index N.
target-charts normalizes fully declared groups to MB/%/ms/count; otherwise the
group stays raw with source labels. Shared target formatting preserves tiny values.
model pools selected failure counts (empty endpoints contribute zero samples), uses the slowest endpoint when pooled latency is absent, and with endpoints unfollowed takes rate/failed from selected K6_LIVE_REQUESTS/FAILED totals (absent in a window = 0, unselected = unknown). Unknown values and missing/future/unparseable starts stay
explicit; they never become zero elapsed time or invalid geometry.

Feed checks scope case-insensitively. Pause freezes figures; stream owns leases and reconnect, and a quiet feed after the plan's load (its length without the drain) is `collecting` ("Load plan finished"), not reconnecting. No new frame is made while the target cools down, so the live endpoint answers 503 then; a plan with no fixed length cannot tell this from a stall and names the cooldown in its reconnecting text. A `loadEnded` frame (decision 048) sets `cooling`, which implies `collecting` and survives a quiet feed: "Load finished: cooling down", no pause control. A `final` frame sets `finished`, which implies `collecting`: "Run finished: collecting results", no pause control. WholeRun plots SeriesPicker choices from points that also keep failed share, checks and live endpoint rows; history keeps <=900 actual metric windows and <=256 recorded/live target samples.
Archive ordinals preserve duplicate UTC times, full values, phases/reasons/nulls;
live projections cannot overwrite recorded values. Detached target identity survives
omitted hints and retires on owner changes. Only producer count 256 marks its
limit; page-buffer capacity does not. Shared hover, source gaps and singleton
points remain visible. Strict recorded hover hides readings beyond coverage/gaps.
Optional per-series source coordinates retain independent observations; their
cursor uses requested time, never a fabricated union-grid reading. Stored values stay raw.
Bootstrap/coverage/lifetime rules: docs/system/contracts/active-history.md.

Namespace queries have scoped retry. After verification, one workspace snapshot
fills the passive badge; restored read-only views add no current-work polling. Cancellation and
read-only access use session context, never a new session read. Live downloads project <=900
retained windows as provisional TXT/CSV (compact menu); no extra read or publication.
While figures stall, useEngineStop reads run events: a sampled peak >=98% of the memory budget or a
runtime.exited reason heads the view as Engine stopped. EngineStopNotice serves compact live cards.
Script picker reads 20 summaries plus the pinned revision; older history links to the suite. Revisions
bind scope/suite/ID/digest; attribution reads sealed sources. Checks: live, live-metrics, live-history.
Header context line ends with RetryOf (a retry links to its source Run; run-retry.md).
