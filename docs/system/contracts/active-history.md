# Active history

`GET …/runs/{runId}/attempts/{attemptId}/metrics/live-history` returns actual source
windows and optional complete target samples from captured prefixes while running. It is an
advisory read, without publication, result, release or crash-durability authority.

## Authority and lifetime

- The backend resolves the scoped run and physical execution binding before and
  after the remote read. Terminal, cancelled, changed or foreign owners refuse it.
- The agent uses an existing running supervisor actor. Installed policy independently
  approves scope, producer epoch and subset; frame bytes cannot establish approval. A reporting engine's prefix files reach the agent only when the run's files are uploaded after k6 exits, so the agent's own prefix read finds nothing during such a run; the backend serves the [interim history](#interim-history) it kept from the pushed frames instead.
- A prefix becomes visible only after both data and index writes finish. File IDs
  stay fixed; count, extents and end advance together. Equal counts retain hashes.
- Native reads use retained no-follow descriptors, exact UID/mode and dev/inode
  checks. Files may append and the directory timestamps may change. Replacement,
  truncation below the captured extent and changed prefix bytes fail.
- All captured prefix hashes, headers, sequences, offsets, lengths and source
  times are verified before success. Actual closes and final named checks precede
  returning data. Sealed-output readers and their gates remain separate.
- Cancel/timeout hints retain issued originals. A failed native close keeps its
  admission credit and blocks retirement. Control cancellation does not wait on it.

## Bounds and sampling

| Boundary                  | Bound                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| Agent and backend ingress | One history original each; no queue or automatic retry                                         |
| Lifetime                  | 30 s per read, without extending a run's execution budget                                      |
| Native admission          | Shared output range credits; overlapping cleanup excluded                                      |
| Captured archive          | Metric data + index ≤ 256 MiB / 65536 windows; target ≤ 1 MiB / 256 samples                    |
| IO and records            | ≤ 64 KiB reads; data record ≤ 1 MiB, header ≤ 1 KiB, index row ≤ 256 B; target record ≤ 16 KiB |
| Partial reads             | ≤ 4 × ceil(prefix bytes / 64 KiB) + 1024 calls per file                                        |
| Reply                     | Existing 2 MiB API ceiling, 65536 JSON nodes, depth 64, 4096 entries per collection            |
| Samples                   | ≤ 900 actual metric windows, first/final retained; every captured target sample retained       |

The scan validates every source record. It selects candidate windows across the
prefix, then removes selected interior windows when byte/node budgets require it.
Values are never averaged; a sampled p95 is an actual window estimate. Gaps remain
visible in source times. `sampled: false` covers every retained prefix window,
not omitted upstream observations or the unfinished rest of the run.

The response binds scope, producer epoch, subset digest and prefix identity.
`contracts/src/api/live-history.ts` owns capture/encoding/decoding. The agent's
private `/runner/v1/attempts/{id}/live-history` route shares this DTO and normal
runner authentication. Latest-window reads retain their separate 5 s / 64 KiB limits.
With an approved [target prefix](target-recording.md#prefix-transport), the same native
owner opens the fixed target file and verifies scope, UUID, interval, contiguous
sequence/count, complete hash/extent and final name. The response's `targetSamples`
exists iff that prefix exists, with its exact sample count and the full shared
36-key target values, phases, nulls and optional GC pause windows. No cross-peer UTC comparison drops
recorded samples. Target metadata bytes/nodes are reserved before metric windows;
pressure thins only metric windows. No new route, read credit, queue or retry.
The shared sample schema is the existing runner `target-runtime-report` definition.

## Browser presentation

The active-run view reads history on its first verified feed and after reconnect,
not on each live poll. Pause, hidden documents, navigation and the 30 s deadline
abort its presentation lease. The browser keeps one issued original admitted until
fetch, body, hash and cleanup actually settle; an ignored abort cannot free it early.
Failure preserves existing readings and exposes an explicit retry.

The browser validates the bounded JSON, subset SHA-256, scope, epoch and current
archive identity before projecting at most 900 actual chart points. Archive window
ordinals and feed publication sequences remain separate. Charts deduplicate shared
windows, retain endpoints, label sampled coverage, and break across missing source
time. The same bootstrap merges all captured target samples and later live readings,
keeping at most 256 points and full fixed-key values, phases, reasons and nulls.
Each point also keeps that window's failed share, checks ratio and followed-endpoint
rows for the whole-run Series menu; nothing is pooled across windows.
Recorded ordinals preserve duplicate UTC observations; overlapping live projections
cannot overwrite recorded values. The target UUID/interval/equal-count digest
baseline is detached, survives omitted hints and resets on scope/epoch/subset changes.
Unplottable timestamps reject presentation rather than yielding invalid geometry.
Only a verified producer prefix count of 256 marks the hard observation limit;
page-buffer capacity alone does not. Captions distinguish recorded and page-only
observations. Request/target charts share hover without interpolated values.
Undeclared target units stay as reported; unit-format acceptance remains separate.

The live download menu creates a provisional TXT report and CSV locally from the
same bounded browser projection, without another read. Both identify the run,
attempt, producer epoch, metric subset and sampled coverage. The report describes
the last retained window. CSV preserves actual window timestamps, source ordinals,
gaps, missing values and zeroes. Final artifacts remain a separate sealed path.

## Internal stopped checkpoint hold

The agent no longer scans a stopped checkpoint. When a caller supplies
independent launch approval, the exact stopped output root identity and the
admitted byte limit, the native owner opens only the two fixed 4 KiB slots,
picks the newest complete approved prefix and returns the identity of its data,
index and target extents. It parses no record and hashes nothing. The shared
range lease excludes cleanup until actual close. Stopped roots and files must keep
their full native signature through the final named checks. The prepared output
root must stay exclusive after stop. Bytes beyond the selected extents are ignored.

The agent commits a _stopped archive hold_ alongside the original absence receipt
or the delivery closure: `held` with scope, producer epoch, subset, prefix, root
identity and each file's lane, size and native identity, or `missing` when the stop
was eligible and nothing was usable. A hold lasts 15 minutes ([decision 073](../../decisions.md#073-raw-stopped-files-may-leave-the-agent-under-a-hold-for-the-worker-only)).
The hold JSON is at most 32 KiB. Rows written by earlier releases hold a finished history
and stay readable; they are purged at settlement as before.

The authenticated runner routes `GET …/source/absence/history` and
`GET …/source/history` share the source credits and return the hold under the key
`hold` (or `observation: null` for a legacy row), with the same proof, digest and
`source_pending` / `source_absent` rules. The route
`GET /runner/v1/attempts/:id/source/stopped-archive?lane&offset&length` serves one range
of a held file, base64 in JSON, at most 1 MiB. It shares the 2 source credits, rechecks the frozen file
identity before and after the read, and refuses with `source_unavailable` when the hold has
expired, is `missing`, or a file changed. The [chart worker](chart-worker.md) verifies the
bytes and builds the history; the scan itself lives in `contracts/src/stopped-archive`.

The backend waits for the exact released snapshot and full event acknowledgement
before fetching the hold. It compares the companion proof to the retained proof and
commits the hold with a chart job in the finalisation transaction. The installed agent and
backend use matching release images.

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `web/src/features/runs/live-history/`                | `92d2e3aefd8a` |
| `web/src/features/runs/live/backfill.ts`             | `359fdea05c65` |
| `web/src/features/runs/live/provisional-download.ts` | `pending`      |
| `web/src/features/runs/live/history.ts`              | `67a96cbaa036` |
| `app/src/application/live-attempt/`                  | `f142d17a3e6c` |
| `app/src/application/run-live-history/`              | `ddb71f298e44` |
| `app/src/adapters/inbound/http/run-live-history/`    | `5f005441d44a` |
| `app/src/adapters/outbound/runner/live-history.ts`   | `3565a7c2df1a` |
| `agent/src/collection/live-history/`                 | `e8907b76b6c5` |
| `contracts/src/api/live-history.ts`                  | `019e342ddd15` |
| `web/src/features/runs/live/current.ts`              | `3b7b190f7469` |
| `web/src/features/runs/live/target-history.ts`       | `bffc0d996bc2` |

## Interim history

[Decision 076](../../decisions.md#076-a-run-that-is-still-going-keeps-its-chart-so-far). While a run goes, the backend's
recorder takes the agent's newest live frame about every 2 s (the same verified read the page polls) and keeps its one
window in `execution_live_history` and `execution_live_windows` (metadata schema 60). The live-history route reads that
store first and only then asks the agent. The reply is an ordinary `LiveMetricHistory`: the prefix is the newest archive
prefix a frame carried without its target half (no `targetSamples`), `sequence` is the frame's source sequence, and
`sampled` is true unless every window was kept. A sampled history may start after window 1 and stop before the prefix's
end; the validator still requires ascending, non-overlapping windows inside the prefix, and still checks a complete
history exactly.

| Bound            | Value                                                                                |
| ---------------- | ------------------------------------------------------------------------------------ |
| Windows kept     | 600 per attempt                                                                      |
| Series JSON      | 1.5 MB per attempt                                                                   |
| JSON nodes       | 60 000 per attempt (the reply allows 65 536)                                         |
| Thinning         | a stride of 2 s doubled each time a bound is passed; rows closer than it are dropped |
| Attempts tracked | 32 per turn, one frame read each                                                     |

A new producer epoch or subset digest starts the history over. The recorder is advisory: a failed turn is logged by code
and the next one starts afresh. The history is deleted when the attempt's files are finalised and no chart job is queued,
running or failed (see [chart worker](chart-worker.md#read)); a stopped run without a usable recorded chart keeps it as
its chart until the run is deleted.
