# Results

The k6 wrapper writes sealed artefacts inside the admitted container. The agent
carries them and the application verifies and serves scoped reads. Advisory live
metrics are unsealed. Numeric semantics and API shapes live in `contracts/`.

## Sealed artefact set

| Kind                                | File                                           | Ceiling                                    | Present when                          |
| ----------------------------------- | ---------------------------------------------- | ------------------------------------------ | ------------------------------------- |
| summary                             | `beetle-evidence.json`                         | 1 MiB                                      | native summary was produced           |
| `numeric-final`                     | `numeric-final.json`                           | 1 MiB less warnings and diagnostics        | always on a sealed performance result |
| `metric-windows` + `metric-index`   | `metric-windows.ndjson`, `metric-index.ndjson` | combined ≤ the history share below         | history retained                      |
| `endpoint-chart`                    | `endpoint-chart.json.gz`                       | what the small files leave of their shares | the history was cut                   |
| `k6-warnings`                       | `k6-warnings.json`                             | 4096 B                                     | native stderr was observed            |
| `k6-diagnostics`                    | `k6-diagnostics.json`                          | 32 KiB                                     | native diagnostics were observed      |
| `k6-native-log`                     | `k6-native-log.txt`                            | 64 KiB, marker included                    | native stderr was observed            |
| `performance-report`, `metrics-csv` | `performance-report.txt`, `metrics.csv`        | 256 KiB each, 512 KiB together             | collect succeeded                     |
| `target-runtime`                    | `target-runtime.json`                          | 1 MiB, 256 samples                         | `targetSampling` is configured        |

A sampled target is read every `targetSampling.intervalMs`, widened to whole seconds when the plan's longest duration
and cooldown would otherwise pass 256 samples (`contracts/src/run-plan/sampling.ts`), so the samples cover the whole run.

Every ceiling is carved from the accepted Offer output budget by
`engines/k6/wrapper/attempt/reservation.ts`; none raises a user budget or installed
ceiling. Order of carving: control clamp(total/32, 64 KiB, 64 MiB), numeric 1 MiB (including 4096 B warnings, 32 KiB diagnostics and the 64 KiB raw log), result 64 KiB, summary 1 MiB,
reports 512 KiB, target 1 MiB if enabled, live min(8 MiB, total/8) if enabled; of the remainder, active target recording reserves 1 MiB when sampling and live are enabled
([recording contract](target-recording.md)); history then takes the quarter of it, or all but what the compiled script may take (the manifest's prepare limit)
when that is more, and build ≤ 89 MiB. History is
further capped at 31 MiB less the target recording's share, under the 32 MiB a reader accepts, all counted as stored (gzipped). The execute phase
follows the run's own time limit and these shares, not figures of its own in the engine manifest (decision 090). History or build below 64 KiB, or a collect phase with less than
64 KiB drain room, fails `output_limit` before native load; history is never
silently disabled or thinned. The first second that does not fit the archive ends the history there and the run goes on
([decision 092](../../decisions.md#092-a-full-chart-history-ends-and-the-run-goes-on)): the archive seals the whole seconds before it, `numeric-final` adds `history.keptMs`, no p95 preview is
written, and every read reports `coverage.complete: false` with `coverage.historyKeptMs`. Totals, thresholds and
pass/fail cover the whole run; the endpoint chart does too where its copy was kept
([decision 097](../../decisions.md#097-the-endpoint-chart-of-a-cut-history-is-kept-with-the-result)); other charts, comparisons and latency-rise readings treat the history as partial. A reader that
does not know the field refuses the document. Any other full output still stops the run. Bytes are charged in their
producing phase.

All artefacts share one custody rule (`engines/k6/wrapper/artifact-custody`):
exclusive no-follow create, mode 0600, expected UID, one link, streaming SHA-256
through EOF in ≤ 64 KiB reads, fsync, original close, then a named identity recheck. Partial or unverified files stay retained and charged; no sealed manifest names them
and no speculative unlink runs. Only the atomic published manifest authorises reads. One exception: a stopped
run's newest approved metric prefix may be served, under a 15-minute hold, only to the backend's chart worker
and never published ([decision 073](../../decisions.md#073-raw-stopped-files-may-leave-the-agent-under-a-hold-for-the-worker-only)).
`k6-native-log` is raw stderr, never parsed: overflow keeps a UTF-8-safe prefix ≤ 65280 B and one marker, missing EOF an early-end marker. Its content route answers 410 `artifact_expired` from `Run.requestedAt` + `BEETLE_K6_RAW_LOG_DAYS` (default 90; 0 never) unless pinned; bytes leave with the Run ([decision 046](../../decisions.md#046-raw-k6-stderr-is-kept-as-a-bounded-artefact-and-served-for-90-days)).

## Metric history archive

| Rule         | Value                                                                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header       | plain JSON line; data version 2 (version 1 archives stay readable), index version 1; binds organisation, workspace, attempt, generation and data artefact UUID                      |
| Window       | exactly one source second (`end - start = 1000 ms`), strictly increasing, non-overlapping; gaps allowed and visible                                                                 |
| Data record  | version 2: `<length>\n<gzip member>\n`, one window gzipped on its own ([decision 093](../../decisions.md#093-chart-history-is-gzipped-second-by-second)); version 1: the plain line |
| Records      | sequence 1..65536; data record ≤ 1 MiB, stored and decoded; a data file decodes to ≤ 256 MiB; index record ≤ 256 B                                                                  |
| Index row    | sequence, start, end, byte offset (header included) and length of the stored record                                                                                                 |
| Data footer  | plain JSON line: window count                                                                                                                                                       |
| Index footer | count, stored data bytes and data SHA-256                                                                                                                                           |
| Writes       | serial, ≤ 64 KiB each; concurrent append or seal refuses as busy                                                                                                                    |

Unoccupied intervals are never written as zero observations. Readiness-scoped values
never enter history. Every frame, header and footer byte is charged before its write;
an excess is `output_limit`. With reserved footer space, a partial archive never gets a descriptor or
`windowsRetained: true`. If only its digest differs
after successful custody checks and close, a verified native summary can still
publish with a partial `artifact_incomplete` result. Its compact native figures
bind the summary digest. Archive bytes stay charged and custody failures stay fatal.

Its internal `completedPrefix()` retains the last complete data/index pair's IDs,
extents, hashes, scope, count and end time, without extra IO or sync. It is withdrawn
on fencing, failure, collection or sealing. These are advisory completed bytes, not
crash durability or sealed-result evidence. The getter and its optional
`archivePrefix` live-frame field do not grant public active-history access or
change the sealed read gate. The carried prefix binds the enclosing scope and
approved epoch, fixed file names and IDs; combined extents stay ≤ 256 MiB. Counts,
extents and end advance together; equal counts keep identical hashes. Omitted
frames retain the agent’s last immutable prefix baseline. Enrichment never displaces
available target readings or a metrics frame that fits the remaining write budget.

## Run result read

`GET …/runs/{runId}/result` returns the active attempt's sealed `EngineResult` or
null. The metadata reader resolves Run and active attempt in one transaction, then
re-verifies the adopted source envelope and derives the result from the sole
manifest; no extra summary body is stored. Replies are ≤ 73728 B and use the shared
large-original lane. The client matches run ID, scope, attempt and generation 1; the
UI also matches `Run.activeAttemptId` and engine and drops old results on any switch.
A sealed result renders as provisional until the Run is terminal; reading never
marks publication or outcome (`app/src/adapters/inbound/http/runs/result.ts`).

## Historical metric reads

`…/attempts/{attemptId}/metrics` lists series; `…/metrics/samples` reads one ordinal;
`…/metrics/latency-attribution` derives one p95 rise (see Derived presentation).
A read for an earlier attempt uses that attempt's own published artefacts, never the
Run's current engine or head pins.

| Limit                | Value                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| Page size            | 1..100 items, page ≤ 262144 B                                                                    |
| Series ordinal       | 0..4095                                                                                          |
| Cursor               | canonical base64url tuple ≤ 512 B, bound to scope, attempt, manifest, lane and selection/range   |
| Time range           | defaults 0..8640000000000000 ms, `from < to`; window overlaps when `end > from` and `start < to` |
| Descriptors examined | ≤ 128 published artefacts                                                                        |
| Index                | ≤ 1024 + 65536 × 256 + 256 B, streamed fully with SHA/EOF per sample query, ≤ 100 rows retained  |
| Data range           | one contiguous native read ≤ 8 MiB (newest suffix kept), one ≤ 1 MiB frame decoded at a time     |
| Deadline             | one 30 s monotonic budget across metadata, native read, parse and serialisation                  |

Availability is `pending | absent | unavailable | ready`; only `ready` carries
measurements. Recorded history needs exactly one `numeric-final` (v3–v5) plus one
window/index pair whose headers and footers bind the same scope, data UUID, bytes,
SHA and count. No pair is `unavailable/not_recorded`; an unknown private version is
`unavailable/unsupported_format`; a broken pair is a storage failure. Sample pages
walk backwards from the newest window, points within a page ascend, and a null
cursor means the requested range is exhausted, not that capture was complete.
Missing samples are absent points or null ratios, never zero. Public metrics, comparison and
indexing share one parser and one waiting slot. Overview and chart may wait within the original 30 s deadline.
Other foreground reads wait only behind indexing. Further overlap is busy. Abort retains native settlement.
Without byte or hash capability, ready reads fail 503. Owner: `app/src/application/run-metrics`; [result overview](result-presentation.md) adds one compact read.

The browser chart holds ≤ 1000 points and ≤ 1 MiB, issues ≤ 10 sequential page
requests per action, polls a pending catalogue every 2 s only while visible, and
draws real gaps rather than interpolating.

## Live metric snapshots

Advisory only; never a verdict input and never a substitute for sealed history.

| Stage           | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subset          | ≤ 20 execute/engine descriptors chosen by `contracts/src/k6-live` before effects: first `http_req_duration` + `http_req_failed` for the first 6 requests (complete endpoint rows: count, p50/p95, failed), then, only when there are more than 6 requests, the derived run totals `beetle_live_requests` (counter) and `beetle_live_failed` (rate) pooled over every execute request in the complete native window (per-request priority series are then skipped), then the derived checks rate when execute assertions exist, then priority metrics and remaining series; omissions counted in `excludedSeries`; prepare/control excluded. A live endpoint table shows the requests present and "N of M" from the revision's request count. Agent and image must run the same selection or frames fail closed as `subset`                                                             |
| Endpoint part   | optional `endpoints`: `window` (this frame's window) and `total` (all windows so far), one text of `;`-separated rows each, `index,requests,failures,p50,p95,p99[,worstP95]`, ascending, only endpoints with requests, ≤ 64 rows and 8192 B. The engine counts every window, also coalesced ones; totals come from merged distributions. The agent refuses a row outside the approved suite's request count (`subset`) and sends the part only to a backend that asks with `X-Beetle-Live-Endpoints: 1`, since an older one refuses unknown fields. The interim history keeps each kept window's rows and the newest totals; the chart worker adds them to a stopped run's history, and rebuilds a finished run's from `metric-windows` on request (`…/metrics/endpoint-chart`, ≤ 900 windows, ≤ 2 MiB; [decision 091](../../decisions.md#091-one-chart-and-table-for-every-endpoint)) |
| Approval        | scope, producer epoch UUID and subset digest derive from compile/launch inputs; readers never learn approval from a frame ([decision 014](../../decisions.md#014-live-metric-approval-authority))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Producer        | one pending projection, one write original, ≤ one publish per 2 s; writes ≤ min(65536, 1 + timeout/2000); no queue, retry, restart or final flush                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Frame           | version 1, ≤ 65536 B, `coalescedWindows = sourceSequence − publishedSequence`; series totals cover one source window only; `upstreamCoverage` unknown. The advisory checks rate pools all native execute assertions in that window before display selection. No checks means no rate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Frame channel   | the engine holds the envelope in memory and pushes its latest frame to the agent over HTTP; the agent keeps the newest and serves it as the mailbox image ([decision 013](../../decisions.md#013-bounded-live-mailbox-custody), amended by [074](../../decisions.md#074-the-engine-reports-to-the-agent-over-http-with-a-one-run-token))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Envelope        | `BLIVE001`, 128 B head and footer around a 65536 B payload (65792 B total); revision 1..65536 equals `publishedSequence`; payload is gzip, decoded ≤ 64 KiB                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Budget          | ≤ min(8 MiB, total/8), taken from history; the 65792 B extent and every write are charged to execute                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Agent read      | ≤ 5 s, two of the 32 shared transport credits; capture, window end and publication ≤ 10 s old (`LIVE_METRIC_FRESH_MS`), never future; concurrent reads of one attempt share one original; returns `X-Beetle-Live-Fresh-For-Ms` ≤ 10000; a missing, malformed or exhausted header makes the snapshot unavailable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Backend         | [Active history](active-history.md) is separate; `…/metrics/live`, resolves scope, run and active attempt before and after IO; ≤ 64 KiB reply; 5 s lifetime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Final frame     | after the engine exits on its own and until the agent retires the attempt (its output is still being collected), a read returns the last frame the agent verified while the engine ran, plus `final: true`, as a 200. Each answer carries a fresh budget of at most 10000 ms and does no engine IO; an engine frame that carries `final` is refused. With no verified frame (nobody read while it ran, or the agent restarted), after cancellation, or with the container missing, the read stays unavailable ([decision 048](../../decisions.md#048-the-last-live-frame-stays-readable-marked-final-while-a-run-collects))                                                                                                                                                                                                                                                            |
| Load ended      | when k6 has exited the engine says so ([installation](installation.md)); a backend that asks with `x-beetle-live-load-ended: 1` then gets `loadEnded: true` on each frame, and once no fresh frame is left the last verified one, as a 200 with a fresh budget. A backend that does not ask gets no mark and no repeated frame. An agent restart forgets it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Target readings | optional `target` only when `targetSampling` is configured: ≤ 8 newest `before`/`during` samples of 12 fixed target-reported keys (null = unknown), ascending, none after `publishedAtMs` or older than 8 × interval + 5 s; `omittedSamples` counts those dropped for that frame; the interval comes from approval (agent refuses any other as `target`); read synchronously at publication; a block that cannot be read or fit is dropped (`targetOmittedFrames`), never the metrics                                                                                                                                                                                                                                                                                                                                                                                                  |
| Browser         | polls the visible selected active attempt every 2 s after the previous read settles; a failed read keeps a still-current frame; switches to sealed history at terminal state; a `loadEnded` frame shows "Load finished" and is renewed by each answer; a `final` frame does not expire, ends polling and shows "Run finished: collecting results"; may keep target samples by `observedAtMs` (≤ 256, the artifact cap) for the run chart, showing each sample's own age                                                                                                                                                                                                                                                                                                                                                                                                                |

Freshness is compared only on the agent's wall clock; each HTTP hop carries
`X-Beetle-Live-Fresh-For-Ms` (1..10000), debiting its own whole request with monotonic
time. Public onSend rechecks expiry; browser receipt never renews it or compares UTC. Unchanged revisions keep their original timestamps and expiry; a final frame keeps its timestamps, but each agent answer gets a new budget. A truncated, mixed or
mis-hashed mailbox image, plaintext payload, regression or overlap is `unavailable`
without retry. A safe producer failure leaves the outcome alone; failed producer
cleanup prevents sealing. Advisory producers never throw into the native drain or
the authoritative metric callback. A duplicate, overlapping or out-of-order window,
or a counter or clock overflow, disables the live producer. The installed image marker
`BEETLE_K6_LIVE_METRICS_V2=1` enables publication during execute; collect drains it.
The k6 wrapper also writes two alternating, checksummed 4 KiB prefix slots from
the live allowance. One advisory write starts at the first complete window, then
at most once per 5 s until the phase fence. It syncs complete archive prefixes
before the slot. The 8 KiB charge covers peak retained extent. Collection stops and drains the writer before closing archives.

## Derived presentation

| Producer                                                                                         | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Performance report (`engines/k6/report`)                                                         | text and CSV derived from the mapped result and admitted numeric snapshot, never from configuration, target URLs, headers, request bodies, datasets or secrets; ≤ 4600 series; overflow rejects the whole report with `output_limit`; blank CSV cells mean unavailable; leading formula characters neutralised; no rate recomputation or percentile averaging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| k6 warnings (`engines/k6/wrapper/process/warnings.ts`)                                           | classifier keeps ≤ 4096 B per line, ≤ 65536 B per chunk; counts insufficient VUs, high cardinality, max duration and other; unknown or discarded input makes coverage `partial`; counters count log records, not incidents or dropped iterations, and a zero under partial coverage proves nothing; an arrival hint appears only for a single arrival-rate scenario, and its median comes only from the execute-scoped global `iteration_duration` trend, never request latency; no raw message, URL or request data persisted                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Target runtime (`engines/k6/wrapper/target-sampling`)                                            | one fetch at a time, `redirect: error`, no credentials, ≤ 64 KiB per body; interval 1000..60000 ms, timeout 100..5000 ms (≤ interval), cooldown 0..60000 ms inside execute; stops and marks `limited` at 256 samples or 1 MiB; the path is relative under the compiled target, with no query or fragment and no segment that changes the origin; a failed reading only marks that sample unavailable, but failing to write, verify or seal `target-runtime.json` fails the execution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Latency attribution (`…/metrics/latency-attribution`, `app/src/application/run-metrics/rise.ts`) | from the published 1 s windows only, in one SHA-verified pass (≤ 3600 windows, stored data ≤ 32 MiB, ≤ 64 request labels, else `too_large`; incomplete coverage is `incomplete_coverage`); window p95 = p95 of the merged execute `http_req_duration{request=rN}` distributions, counted only with ≥ 20 samples; baseline = median of counted p95 in the first third of windows (≥ 10, and ≥ 30 windows overall, else `too_few_windows`); elevated = p95 ≥ 1.5 × baseline and above it; the rise is the longest run of time-adjacent elevated windows (≥ 5, else `no_rise`; earliest wins a tie) with its span, peak and baseline; per request, excess = Σ count × (p95 − that request's own first-third median, ≥ 3 windows)⁺, and `endpoint` names the `rN` label only when it holds more than half of the total excess; a request without its own baseline, or no majority, leaves `endpoint` null; `rN` is the k6 catalogue label (index N in the revision's request order) |
| History summaries (`app/src/application/run-history-index/`)                                     | one turn every 1 s, 45 s deadline; busy defers 1 s, unpublished sources and retirement in progress 30 s; integrity, unavailable and deadline read failures persist `unavailable`; commits bind run, attempt, manifest and artifact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Load advice (`web/src/features/runs/load-advice`)                                                | dropped load needs one execute `dropped_iterations` counter with empty tags; planning needs complete coverage and one execute `iteration_duration` trend; VUs = ceil(median s × rate × (1 + headroom/100)); inputs ≤ 16 characters, rate ≤ 1000000, headroom 0..500 % (default 20 %)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Warnings and target readings are advisory; they never change assertions or
thresholds. Missing series or readings are unknown, never zero. Target values are
target-reported and never relabelled as engine resource measurements.

Browser artefact reads (`web/src/lib/verified-artifact.ts`) share two whole originals across kinds and serialize fetch/body wires; waiting, length/SHA-256 verification and decode share one 5 s budget.
Session, scope, attempt or artefact changes retire display without releasing unsettled originals.
The [artifact viewer](artifact-preview.md) uses a separate 32 MiB profile and bounded text excerpts.

## Recorded profiles

A run that chose recordings (decision 084) may seal a CPU and a memory profile, `heap-snapshot.heapsnapshot.gz`
(kind `heap-snapshot`; never parsed; its content route needs `ws:run`, or an Admin of the organisation where the run's environment
is or was `adminsOnly`, and writes `run.snapshot_download` to the audit list before the first byte,
[decision 099](../../decisions.md#099-who-may-download-a-heap-snapshot)) and `recordings.json`, which says what
became of each. A profile's first bytes decide its name: V8 JSON is `cpu-profile.cpuprofile` or
`memory-profile.heapprofile`; gzip is pprof, `cpu-profile.pb.gz` or `memory-profile.pb.gz` under the kinds
`cpu-profile-pprof` and `memory-profile-pprof`. Limits and names are in `@beetle/contracts/recordings`. They are
ordinary artifacts of the sealed set and are not charged to an execution phase. `getRunProfiles` needs `ws:read`,
reads published bytes, and returns a summary built by the chart worker with each recording's `format` (`v8` or
`pprof`); `pending` means ask again. A pprof file is unzipped to at most 32 MiB; over a limit is `limit`,
unreadable is `malformed`. Summaries are cached in memory and are never published evidence. Function names and URLs
are the target's text. `flame` lists the call tree depth-first: at most 1500 frames of 0.2% of the whole or more,
128 deep, without idle time. A reply that would pass the client's 2 MiB cap leaves out flame graphs, largest first;
the functions and downloads stay.

## Run comparison

`POST …/comparisons` is a CSRF-guarded read with no side effects.

| Rule        | Value                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Runs        | 2..4 distinct canonical IDs, first is baseline; all terminal and in scope, else 404 or conflict, never partial                             |
| Metric      | optional baseline `RunMetricKey`; request/assertion aliases remapped by stable ID per revision; deleted work is `not_applicable`           |
| Config diff | ≤ 100 pointers per peer, ≤ 65536 nodes, ≤ 4096 pending pairs, depth 64, ≤ 512 B per pointer; excess becomes a `limited` parent/root change |
| Reply       | ≤ 262144 B; optional native SLO facts and compact configured scenario intent; no targets, data or secret locators                          |
| Lifetime    | one active comparison per installation, ≤ 4 sequential run reads and metric lookups, one 30 s deadline                                     |

Identity, version, active attempt and pinned revision are rechecked after source
reads. Differences are facts with fixed warnings (unknown secret version, target
revision or contention, sampler disabled, different recordings, missing or partial result, limited diff,
metric unavailable or partial); they never claim runs are comparable. Engine result
summaries never override a Run's application outcome. Without a metric selection no
metric bytes are read, and a series ordinal is never a cross-run identity. Equal
revision pins skip the diff only after their content is proven equal; equal pins
with different content fail. Owner:
`app/src/application/run-comparison`.

## Resource observation publisher

`agent/src/observation/publisher.ts` turns resource samples into the journal
observation that admission reads. Interval 250 ms (10..5000), sample timeout
1000 ms (10..30000), freshness TTL 2000 ms (100..300000, greater than both); one
sample and one write original, one pending observation, snapshots ≤ 16 KiB.
Readiness needs a fresh acknowledged known sample while both output and timeout
guards are ready. Guard loss, expiry or clock failure publishes a full unknown
observation with zero capacity, and only a strictly newer complete sample restores
readiness. A `stored: false` reply only revokes readiness; a rejected or failed
journal write stops the publisher permanently, with no retry, and close then fails. `snapshot()` returns the acknowledged frame with its
original expiry; reads never renew it. Close publishes a final unknown revocation;
a failed revocation keeps ownership and rejects close.

## Related

- [Decision 008: measurement boundary](../../decisions.md#008-native-measurement-boundary-and-build-ownership)
- [Decision 009: result seal](../../decisions.md#009-engine-result-content-seal)
- [Decision 010: readiness metric isolation](../../decisions.md#010-readiness-and-measurement-metric-scope)
- [Decision 011: k6 outcome evidence](../../decisions.md#011-k6-outcome-evidence)
- [Decision 013: live metric mailbox custody](../../decisions.md#013-bounded-live-mailbox-custody)
- [Decision 014: live metric approval authority](../../decisions.md#014-live-metric-approval-authority)
- [Decision 026: live metric freshness budget](../../decisions.md#026-live-metric-freshness-is-measured-once-and-carried-as-a-monotonic-budget)
- [Exports](exports.md)

## Anchors

| Code                                        | Reviewed       |
| ------------------------------------------- | -------------- |
| `engines/k6/wrapper/attempt/reservation.ts` | `12f541325e84` |
| `engines/k6/wrapper/attempt/archive/`       | `99c7e6430715` |
| `app/src/application/run-metrics/`          | `339dfdeb5b1b` |
| `app/src/application/run-comparison/`       | `7e89cc89c778` |
| `contracts/src/k6-live/`                    | `05ac69d907d6` |
| `agent/src/live-metrics/`                   | `7fb297c9699c` |
