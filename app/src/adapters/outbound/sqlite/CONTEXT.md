# Application metadata worker

Public entrypoint: `index.ts`; caller supplies `path`, compiled `workerUrl`, explicit
`installation` record and `runtime: {ceilings,execution,observedAtMs,expiresAtMs}|null` source observation.
`openMetadata()` returns one worker owning one exclusive WAL SQLite connection. Modules take a `SqlConnection` (`connection.ts`: prepare/run/get/all, exec, isTransaction, close; `function` is SQLite-only) that `node:sqlite` `DatabaseSync` satisfies unwrapped; `sqlFailure` classifies driver errors for `safeCode`. `schema.ts` (open, migration chain), `migration0NN.ts` and the BEGIN IMMEDIATE in `transaction.ts` stay SQLite.
`namespaces.execute`, `settings.execute`, `suites`, `inputs`, `runs` and private `dispatch` implement ports.
Public commands verify intent/receipt; dispatch owns separate scan/read/claim/observe transactions. Kind `run` carries createRun or retryRun (`admitRun`; run-retry.ts copies the source snapshot, run-retry.md).
Domain decisions and original receipt writes commit atomically with public commands.
`get({kind,scope,id})`, `list({kind,scope,limit,cursor?,parentFolderId?})` and
`getSettings(scope)` expose API-derived namespace/settings values.
Settings rows validate UUID/scope/version/value schemas before projection. Identity
reads validate scope/UUID only, preserving receipt replay without policy/runtime.
Folder paths query <=9 ancestors. Subtree evidence reads one level per statement
(`subtreeLevelSql`, <=9): <=10,000 nodes with the top, depth<8 edges, no node twice;
each level LIMIT remaining+1 (<=10,000 child rows enumerated, including overflow).
Only settings values/overrides persist; domain resolution computes effective views; a refused settings/getSettings reply may add closed settings `fields` (invalid_value only, re-checked on capture). `updateRuntime(observation|null)` preserves the producer's source timestamp.
runtimeTtlMs defaults to 5000 ms, bounds 1..60000; stale/future/invalid incoming timestamps
are rejected at caller ingress and worker dequeue, preserving fresh state.
Worker reads/decisions treat expired observations and clock rollback as unknown.
Rollback-time updates are discarded; a persistent high-water source-time fence requires a
genuinely later observation before recovery. Queueing never refreshes age.
A settings change cancels the queued runs and exports that fitted before it and no longer do, writes who did it on
each run and one `cancelOutgrownWork` audit row with the counts, all in its transaction (`outgrown.ts`).
Which queued work fits its limits is one test (`queued-work.ts`), shared with the status read that counts it.
Protected runs by a service account (decision 094, `service-account-runs.ts`): allowed in the run's own transaction
from `access/environments.ts`, asked again at claim; disabling, deleting or unlisting an account cancels in the same
transaction through the hook `store.ts` passes to `Access`, which the access modules cannot import themselves.
Unprotecting or archiving an environment empties its entries (`forgetEnvironment`, from `environments/change.ts`) and cancels nothing.
Settings reductions retain charges; input admission counts payload+64 KiB and one
configured reserve. Private advances require exact versions and trusted byte service.
Queue <=64(default32); suites/large reads/readOffer/ingest/output sources SHARE TWO originals, post-run producers <=1 (`largeLane`; `listRunArtifacts` filtered to `kinds`, at most 8 files in one page, is not one of them; a request leaves 8 places free and waits in turn, at most 64 in a line for at most 3 s, before `queue_full`; the backend's own work goes first and waits without limit, because several loops stop for good on a refusal, `place-wait.ts`); input 64 KiB/reply 1 MiB;
revision 2 MiB/config 1 MiB, Offer reply 2 MiB+64 KiB with fixed carrier; worker heap<=128 MiB.
SQLite cache 2 MiB/busy 100 ms; startup fails after 5 s without open/migration `progress` (decision 041), then 30 s without a completed worker reply (decision 085); `storage-latency.ts` keeps rolling p50/p99/max (diagnostics only: `storage_slow` over 1 s, latency fields on `worker_failed`).
Bounded FIFO bursts can exceed 30 s total while progressing; no mutation retry, except
capacity-wait.ts: settings/export create, once, after a definite capacity refusal and the next observation (<=2 s).
Close drains admitted FIFO work; close/abort await worker termination, including failure paths.
access_* (migration 061, access/, dec. 077; supersedes oidc_owner 052 and automation_token 053, which stay unused): users, grants on workspaces and (076, dec. 100) on organisations, both made one role per workspace by `loadPrincipal`, sessions, tokens, service accounts, seen machines, audit and settings, one `access` operation family (`wire.ts` closed specs, one transaction per command) routed through the local-session credential dispatch. access_tokens.can_manage and access_audit.token_id (065, dec. 079); access_tokens.session_made and the index access_audit_at (076, dec. 101), by which `pruneAudit` removes old audit rows, 500 a pass. access_attribution (062, dec. 077): who created a run, suite, revision, input or export, written in the creating transaction (`access/attribution.ts`; the caller travels with the worker message). attempt_set_asides (054, attempt-set-aside/, dec. 064): a per-attempt integrity refusal (`AttemptIntegrityError`, code `unavailable`) in copy release, retirement, reclamation, deletion (with retention Apply) or settlement records one immutable marker and refuses `attempt_set_aside`, which does not fail the worker (`setAsideRefusals` at the Store; copy release and retirement in their own transaction); scans exclude marked attempts and deletion facts refuse them; attempt_set_aside_clearances (057, set-aside-clearance/): the owner's clearRunSetAside re-runs every check in one transaction and, if they pass, deletes the marker beside its permanent clearance row. execution_stopped_chart_jobs (058, chart-jobs/, dec. 065): one trigger-free row per stopped attempt, cascading with it; the finalisation transaction enqueues it, `claimChartJob`/`finishChartJob`/`recoverChartJobs` drive it for the backend's chart queue (see the chart worker contract). execution_live_history and execution_live_windows (060, live-history/, dec. 076): the interim chart of a going run, one header and at most 600 thinned windows per attempt, cascading with it; `listLiveAttempts`/`recordLiveFrame`/`readLiveHistory`/`sweepLiveHistory` serve the backend's recorder and the live-history route, and the stopped history read falls back to it. run_pins (migration 033, run-pins/): receipt-first pin/unpin, terminal runs, <=256 per workspace;
triggers fence retention frames, retirement, admitted removal and pinned-run intents; epoch advances; retirement releases its pins first, 050 frees retired inputs from pin guards (decision 056). Retention apply (retention-accounting-guard/apply.ts) prepares a page set-based (retention-apply/reads.ts), writes intents, files, receipts and progress as multi-row inserts each owner trigger admits row by row in prepared order, then rechecks Begin's conditions and every row. Frame state for triggers is a guard-state/ flag; each executor checks its exact rows first, refusing as the trigger would (retention-accounting-guard/checks.ts, backend-settlement-guard/checks.ts).
Migrations are transactional; legacy rows stay unadopted and indexed.\nRun history uses one scoped read snapshot, fixed covering indexes (migration 017),\nlimit+1 time/UUID keys and a strict query-bound cursor; no native/metric reads.
Immutable indexed pins serialize with deletion; tombstones stay charged; counts/shapes: input-metadata.md.
execution_intents: order/identity/profile digest/budget/mode/policy 1 staging scalars.
execution_records: immutable intent/order, charge, bounded snapshot/gen1/outbox custody; header admissionWait only while offered (045; `cpu_unavailable` from 055, decision 066; `engine_image_missing` from 064).
attempt_output_allocations: scoped immutable maximum+65536/version 1; no settlement.
Deferred claim links need record/output/possible delivery together; usage charges input/output once.
Private reserveRunOutput requires a caller transaction; hasUntrackedOwnership uses partial indices, independent of Run state/Offer bytes.
Authoring (031): run_notes own noteVersion+same-transaction note grams; Run reads add note and durable runtime start/exit via run_events_runtime (<=4 rows), batched by run-projection.ts (5 statements per <=256 Runs, with set-aside attempts, 054); revisions stamp savedAt/savedBy. Listing (034): triggers keep suites.latest_* and suite_revision_run_counts; suite-list/ merges per-group index keysets in one read transaction; folder summaries and latest-run headers are batched per page. attempt-reads.ts runs per-attempt custody/proof/charge reads directly or once per query for a retention window (retention-selection/window-reads.ts); answers equal the one-attempt read.
Contracts: docs/system/contracts/storage.md#metadata-worker, run-delivery.md#dispatch-storage, outputs-collection.md#storage-accounting (output allocation), authoring.md, suite-listing.md.

Both threads capture a reply with `reply-capture.ts`. One over its bounds is refused by the worker as `answer_too_large`, for that request only; a change bounds its receipt inside its transaction, so a refused one is not made. A reply that fails on the main thread is a broken one and ends the worker. Every refusal logs `reply_refused` with the operation, code and size. An operation's error ends the worker only when storage cannot be trusted (`safe-code.ts`); anything else fails that request, after its transaction rolls back.
