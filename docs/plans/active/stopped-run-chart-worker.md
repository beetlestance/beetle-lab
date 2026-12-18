# Stopped-run chart worker: the agent ships raw files, a worker rebuilds the chart

Status: proposed on 18 December 2026 for the next release; nothing is built. It plans
[decision 065](../../decisions.md#065-a-worker-container-rebuilds-a-stopped-runs-chart). The limits come from the
chart-worker limits measurement. Paths come from
reading `71a8c1d0`.

## Goal

When a run stops early, the agent no longer verifies its partial metric archive. It decodes the two 4 KiB
checkpoint slots only to learn which extents to ship, holds those files, and serves them. A worker
container next to the backend verifies the archive and builds the chart history under its own queue, CPU,
memory and deadline. A failure leaves one reason on the stopped result: `timeout`, `limit`, `malformed`,
`queue_full` or `missing`. Nothing is retried or resumed.

## What the code imposes

- **The rebuild runs on the agent today.** `recoverStoppedObservation` (agent/src/installation/stopped-history.ts)
  calls `readStoppedHistory` (agent/src/collection/live-history/index.ts) under one 30 s deadline, the
  agent's one CPU and the shared native range lease. Any failure but `busy` returns no observation and no
  reason. The backend only checks the finished ≤ 2 MiB history (app/src/bootstrap/output-runtime/source-history.ts,
  absence.ts) and stores it in the finalisation transaction.
- **Two stopped paths.** Source-backed (`closeOutputDelivery`, journal `stopped_delivery_observations`
  from journal migration 029, runner `GET …/source/history`, metadata `execution_source_stopped_history`
  from metadata migration 042) and source-free (`closeOutputAbsence`, `stopped_history_observations` from
  028, `GET …/source/absence/history`, `execution_stopped_history` from 041). Both change.
- **Partial files never leave the agent.** [Results](../../system/contracts/results.md#sealed-artefact-set):
  "Partial or unverified files stay retained and charged; no sealed manifest names them … Only the atomic
  published manifest authorises reads." The source chunk route only resolves a declared `artifactId`
  (agent/src/output-transfer/range.ts).
- **The scan already reads through one method.** `scan` (live-history/scan.ts), `PrefixLines` and
  `targetSamples` call only `PrefixFiles.read(lane, buffer, position)` and `owner.check()`. The app may not
  import agent code (tools/architecture.ts), and `contracts/src` avoids Node built-ins.
- **One image per role.** `candidateRoles` (tools/delivery/identity.ts) is six roles; the installer's
  control reserve (tools/install/starter/policy.ts, tools/install/capacity/share.ts) is exactly backend +
  agent + frontend: 2100 mCPU, 576 MiB, 160 PIDs.

## Limits (from the measurement)

| Limit           | Value                                              | Basis                                                      |
| --------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| Concurrency     | 1 job                                              | One CPU; parallel jobs only split it and cost 1.4–1.6× CPU |
| Deadline        | 90 s wall clock from child start                   | Worst idle 7.9 s at 256 MiB; 55.5 s at a fifth of the CPU  |
| Child memory    | `--max-old-space-size=64`, `oom_score_adj` 1000    | Peak heap 30 MiB, 16 MiB fails; peak RSS 153 MiB uncapped  |
| Container       | `cpus: 1`, `mem_limit: 256m`, `pids_limit: 32`     | Supervisor about 61 MiB + child ≤ 153 MiB                  |
| Queue           | 8 waiting + 1 running, durable in metadata         | One agent runs ≤ 8 tests (decision 063)                    |
| Agent file hold | 15 min after the stop, then the files are released | Worst queue wait 8 × 90 s = 12 min                         |

The control reserve grows by the worker's 1000 mCPU, 256 MiB and 32 PIDs, to 3100 mCPU, 832 MiB, 192 PIDs.

## Slices

Each slice merges alone with its tests green. Until (d) adds the service and switches the path, (b) and
(c) are unused and the agent's read stays the only path, so no release carries half a path. Migration
numbers are the next free metadata and agent journal migrations at build time.

### (a) Custody-free scan behind a byte-range reader (no behaviour change)

- **Files.** New `contracts/src/stopped-archive/` (subpath `@beetle/contracts/stopped-archive`):
  `RangeSource { read(lane, bytes, position): Promise<number> }`, an injected incremental SHA-256
  (`ArchiveHasher`), `ArchiveScanError` (`integrity`, `invalid_options`, `missing`), and moved from
  agent/src/collection/live-history: `scan.ts`, `lines.ts` (Buffer → Uint8Array), `target.ts`,
  `records.ts`, `samples.ts`, plus the pure slot choice of `stopped-slots.ts` (`selectPrefix(slots,
approval, cap)`). The agent keeps `files.ts`, `stopped-identity.ts`, the slot I/O, `options.ts` and the
  lease; `PrefixFiles` implements `RangeSource` and maps `ArchiveScanError` to `OutputFailure`.
- **Contracts.** active-history.md anchors keep their text; live-history/CONTEXT.md points at the new
  module. contracts/package.json gains the subpath.
- **Risks.** Hidden coupling to `OutputLifetime` (deadline and cancellation reach the scan through
  `owner.check()`; keep it as a `check()` callback). Each module ≤ 400 lines.
- **Decisions.** None.

### (b) Raw-file transport and state

- **Agent.** At stop, under the existing range lease and the same stop proof and root identity checks as
  today, decode the slots, choose the newest approved prefix that fits the admitted bytes, and journal a
  _stopped archive hold_: slot bytes and digest, the data, index and target extents (path, bytes, SHA-256
  from the slot), root identity, charged bytes and an expiry 15 min ahead. No record parse, no hash of the
  extents. New runner routes, sharing the source credits: `GET …/source/stopped-archive` (the hold, or
  `source_pending`, `source_absent`, `missing`) and `GET …/source/stopped-archive/:lane?offset&length`
  (streamed, ≤ 8 MiB per request, 64 KiB reads, only inside a journalled extent, recheck of the frozen
  size and identity before and after). `DELETE` of the hold, or its expiry, releases the files to retirement.
  Files: agent/src/installation/stopped-history.ts (becomes `prepareStoppedArchive`), delivery.ts,
  absence.ts, agent/src/transport/sources.ts and a new transport/stopped-archive.ts, agent/src/journal/
  (new `stopped-archive-store.ts`, journal migration: table `stopped_archive_holds`, guard that the
  extents plus slots fit `budget.outputBytes − verifiedBytes`). The old observation tables stay readable
  for rows written before the upgrade.
- **Backend.** On finalisation the stopped result commits at once with chart state `pending` (or
  `unavailable` + reason when the agent reported `missing` or nothing fits). A job row joins the queue,
  or `queue_full` is recorded. Only when a job starts does the backend fetch the extents, hashing as it
  writes into the spool, and charge them as retained payload inside the run's output budget
  (`output_finalization_evidence`: `maximum_payload_bytes − retained_payload_bytes`); too little room
  records `limit` without a fetch. After the job the spool is deleted, the raw bytes are released and only
  the ≤ 2 MiB history is charged. Files: app/src/bootstrap/output-runtime/source-history.ts, absence.ts,
  a new chart-jobs.ts; app/src/adapters/outbound/runner/ (new stopped-archive client);
  app/src/adapters/outbound/sqlite/output-finalization/stopped-history.ts and output-absence/;
  metadata migration: table `execution_stopped_chart_jobs` (attempt, path, state `queued|running|done|failed`,
  reason, raw bytes charged, timestamps), the queue bound as a trigger, and the history insert triggers
  of migrations 041/042 relaxed from "in the finalisation transaction" to "while the job is running";
  the PostgreSQL baseline, chain and snapshots alike (app/src/adapters/outbound/postgres/).
- **Contracts.** results.md custody: a journalled stopped archive hold authorises exact-extent reads of
  partial files for the worker only, never publication. outputs-collection.md (source routes, range
  credits, delivered-source accounting), outputs-settlement.md (H becomes raw bytes while held, then
  history), active-history.md "Internal stopped checkpoint read" (the agent reads only slots),
  storage.md schema rows, execution-protocol.md unchanged.
- **Risks.** Agent CPU for streaming (measure it); the 15 min hold keeps output reserved longer; a
  restart between finalisation and fetch; the two paths drifting apart (one shared hold type).
- **Decisions.** Amend results.md custody through a new decision record (raw stopped files may leave the
  agent under a hold); note it in decision 065's Consequences.

### (c) The worker

- **Image.** The backend image with a second entrypoint, `/beetle/backend/chart-worker.js`, and a job
  entry `chart-job.js` (tools/build-api.ts). Same pinned base, code and supply-chain exceptions; no new
  delivery role, release build or scan; the upgrade receipt already leaves the backend image unpinned.
  Its own image would add a role to tools/delivery/identity.ts and the image-count checks for no gain.
- **Shape.** No network, no database, no credentials. The backend hands one job at a time through a
  spool subpath `data/chart-work/<attempt>/` (files, `job.json`); the supervisor spawns
  `node --max-old-space-size=64 chart-job.js <dir>` with `oom_score_adj` 1000, kills it at 90 s, and
  writes `result.json` (history, or a reason). The backend rechecks the history with
  `captureStoredStoppedObservation` before storing it. Files: app/src/bootstrap/chart-worker/
  (supervisor.ts, job.ts, protocol.ts), app/src/bootstrap/output-runtime/chart-jobs.ts.
- **Reasons.** `timeout` (deadline), `limit` (room in the output budget, exit 137 or 139, any signal),
  `malformed` (`ArchiveScanError` integrity, hash mismatch in the spool), `queue_full` (9th job),
  `missing` (no approved slot, hold expired or absent). Stored on the job row; API: a `chartHistory.reason`
  value or a `stoppedHistory` state on the result (contracts/api/v2/run-chart-history.schema.json,
  `getRunStoppedHistory`); web: RecoveredHistory.tsx and Summary.tsx show "Chart being rebuilt" and one
  sentence per reason, without a retry button.
- **Contracts.** result-frame.md "Recovered observations", result-presentation.md, public-api.md;
  a new contract page `chart-worker.md` (queue, limits, reasons, spool).
- **Risks.** The spool is a new writable mount; the event-loop stall stays in the child.
- **Decisions.** None beyond (b).

### (d) Compose, installer, upgrade and installation contract

- **Files.** docker-compose.yml: service `chart-worker` (backend image, entrypoint above, `x-runtime`,
  user 1000:1000, `network_mode: none`, mount `data/chart-work` rw only, healthcheck on a heartbeat file);
  compose.rewrite.yml alike; backend gains the spool mount. tools/install/starter/policy.ts and
  tools/install/capacity/share.ts reserves; tools/install/upgrade/candidate.ts a third spec and probe;
  tools/release/compose.ts shape checks.
- **Contracts.** installation.md topology table and hardening rules, upgrade.md health check, resources.md
  control reserve, docs/system/overview.md components and diagram.
- **Risks.** A smaller host loses 1 CPU and 256 MiB of run capacity; the setup refuses hosts that no
  longer fit.

## Open questions

1. A backend restart while a job runs: record a new `interrupted` reason (recommended) or `timeout`?
2. Should a queued job whose agent hold expires record `missing`, or should holds wait for the queue?
3. Remove the agent's 30 s stopped read in (b), or keep it one release as a fallback when no worker runs?
