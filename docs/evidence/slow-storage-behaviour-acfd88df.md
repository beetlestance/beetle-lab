# Slow storage at acfd88df: methods and per-component behaviour

Measured and read on 12 December 2026 at `acfd88df`. This is the behaviour **before** the
changes it led to ([decisions 041](../decisions/041-startup-progress.md) and
[042](../decisions/042-slow-and-stalling-storage.md)); current behaviour is in
[storage](../system/contracts/storage.md). Measurements are in
[slow storage at acfd88df](slow-storage-acfd88df.md).

### Methods

- **fsync injector** ([`slow-storage-acfd88df/slowfs.c`](slow-storage-acfd88df/slowfs.c)): a `DYLD_INSERT_LIBRARIES` shim
  that interposes `fsync` and `fcntl(F_FULLFSYNC/F_BARRIERFSYNC)`.
  - It adds a configurable delay, or blocks while a flag file exists (a stall).
  - It delays only paths matching `SLOWFS_MATCH`, so the test tooling is not slowed.
  - It logs every sync with its path and duration.
  - Check: 5 WAL commits at 200 ms per fsync took 1047 ms, one fsync each.
  - Run vitest with `node node_modules/vitest/vitest.mjs`, not `npx`. SIP strips `DYLD_*`
    when the process starts through `/usr/bin/env`.
- **Experiments on the real workers** (`journal-slow-storage.experiment.test.ts` and
  `metadata-slow-storage.experiment.test.ts`) use the existing fixtures and the real
  worker bundles. They were run from `agent/test/journal/` and `app/test/storage/`, then
  moved out of the test tree. They skip without the injector.
- **Real throttled device**: Docker Desktop on macOS **does** apply
  `--device-write-bps` and `--device-write-iops` to `/dev/vda` (cgroup `io.max`
  confirmed: `254:0 … wbps=1048576`).
  - `capture.experiment.test.ts` recorded the real worker bundles, their `workerData` and
    real Journal/metadata commands.
  - `replay.mjs` replayed them inside `beetle-lab-backend:rewrite` against a named volume.
  - It applied the product's 5 s rules as observers. Metadata used `runtime: null`, as
    production does (`app/src/bootstrap/configuration.ts:192`).
  - One temporary volume was used, `slowdisk-probe`. It was removed and no containers
    remain.
- **Not done:**
  - Running the full Compose installation (backend + agent + engine) on a throttled
    volume, so UI and run-level effects are from code reading.
  - A large-Journal upgrade migration.
  - A real NFS mount.
  - Throttling a loop device: it was not needed, because `io.max` on the VM disk works.

### 1. Per-component behaviour

| Component | Slow write/fsync | Full stall | Exit and restart | Work lost? | What the operator and user see |
| --- | --- | --- | --- | --- | --- |
| **Agent Journal**: `agent/src/journal/journal-worker.ts:202-208` (progress), `index.ts:106` (startup), `schema.ts:108-131` | Queue latency grows freely. Fails only if one operation goes 5 s without a reply (≈1.7 s/fsync). Fresh open: 12 fsyncs; first write after open: 3 | `progress_timeout` at 5.0 s; fenced, all pending rejected `unavailable` | `storage-failure.ts`: close, then `process.exit(1)` within 10 s, then Compose restarts. **During a real stall the exit blocks until I/O returns** | No. The "failed" write had committed; reopen shows it (unknown outcome, never retried) | stderr `{"component":"journal","event":"worker_failed","reason":"progress_timeout","code":"unavailable","pending":1,"operation":"cancel"}`, then `{"component":"agent","event":"storage_failed","codes":["unavailable"]}`. `/healthz` 503 until exit. The backend sees an unreachable agent; the Engines card shows "Unavailable" with "Beetle can't reach the runner agent." |
| **Journal startup** | 5 s covers worker boot, WAL open and **all migrations in one transaction** (`schema.ts:117-123`) | `startup_timeout` | `startup_failed`, exit 1, restart. Converged in 2 attempts at ≤ 1 s/fsync; a migration > 5 s can never commit | Nothing written | `worker_failed` `startup_timeout`, then "Beetle Lab agent startup failed. Check private installation configuration and runtime access." That message is misleading for a slow disk. |
| **Backend metadata** (`app/src/adapters/outbound/sqlite/metadata-worker.ts:323-329`, `index.ts:362`, `schema.ts:114-184`) | Same watchdog. Fresh open: **58 fsyncs**, migrations **one transaction per step** (`schema.ts:184`); first writes after reopen: 2 ops, 4 fsyncs | `progress_timeout` (CI dm-suspend profile: `docs/evidence/source-profiles-8874589a.md:34-37`) | Exit 1, restart. Fresh install converges across restarts (measured) | No. Receipts replay the original request (stall profile: one workspace) | `{"component":"metadata","event":"worker_failed",…}`. `/healthz` 503, then exit. The browser shows "Beetle is not answering" or `503 storage_unavailable` |
| **Mailbox / live metrics** (decision 013) | tmpfs, not on the data disk. If the engine is slowed by the disk, frames go stale and the live view shows unavailable (`agent/src/live-metrics/index.ts:135`, `LIVE_METRIC_FRESH_MS=10000`) | Same | No exit | Advisory data only | "Reconnecting", or live metrics unavailable; the run continues |
| **Recovery-control store** (`app/src/bootstrap/recovery-control/storage.ts`) | Main-thread `DatabaseSync`, `synchronous=EXTRA`, no timeout; used at startup (`api.ts:389`) and by the history viewer | Hangs backend startup (synchronous) | No exit, no restart | n/a | Nothing; backend never becomes healthy |
| **Output publication** (`app/src/adapters/outbound/files/custody/promotion.ts`; 300 s job deadline `application/output-transfer/ownership.ts:95`, checked only between native ops) | Fails at 300 s, then `output_failure`, then `agent_runtime_failed`, then exit 1 | **Hangs; two transfer slots** (`bootstrap/output-runtime/scheduler.ts`), then publication stops silently | No | Recovered on restart (durable writer tokens) | Nothing until 300 s or never |
| **Output deletion** (`application/output-deletion-runtime/index.ts:57-63`) | 30 s real timer | Fails at 30 s, then `agent_runtime_failed`, then exit (blocks until I/O returns) | Yes | Resumable | `agent_runtime_failed` |
| **History index** (`application/run-history-index/turn.ts:18-24`) | 45 s per turn, then `failed` **permanently** | Same | No | Index only | `history_summary_index_failure` once; summaries stop updating until restart |
| **Upload staging** (backend `request-lifetimes/context.ts:26-30`, 30 s per request) | Client gets a reset or `503 storage_unavailable`; the slot stays held until the op returns | Permanent `503 capacity_unavailable` after 64 retained contexts | No | Pending uploads reconciled after restart | Upload errors in the UI |
| **Agent staging** (`agent/src/staging/index.ts:113`, `installation/drive.ts:98`) | 30 s boundary, then the attempt is released with collection `failed` (`setup_failed`) | `quiesced` never settles, so the drive lane and its staging slot hang | No | Attempt fails inconclusive | Run errors; no storage-specific signal |
| **k6 engine output** (`engines/k6/wrapper/control/budget.ts:9-43`: append + fsync ≤ 60 s; result `O_EXCL` + fsync) | Phase deadline, then the attempt stops; publication "unconfirmed" | Agent timeout watchdog stops the container at the attempt deadline; collection reads can hang (`controller/collection-session.ts:97`) | No | Result may be missing; run inconclusive / `artifact_incomplete` | Run result state only |

The non-SQLite rows come from code reading. I did not reproduce them.

### 4. Visibility today

| Surface | What it shows |
| --- | --- |
| **Logs** | Only at failure: `worker_failed` (`reason`, `code`, `pending`, `operation`), `storage_failed`, `agent_runtime_failed`, `shutdown_deadline`. Nothing before failure, and no latency or elapsed fields. The agent's startup message points at configuration, not storage. |
| **`/healthz`** | 200 or 503 with `storage: ready/closing/unavailable` (`app/src/bootstrap/storage-health.ts:5-10`, `agent/src/transport/storage-health.ts:13-20`), plus the agent's `capabilities` reason after 120 s. No latency. After `process.exit` starts during a stall, nothing answers at all. |
| **Installation status** | `DiskFacts` shows free and total bytes only (`contracts/api/v2/installation-status.schema.json:61-86`). No latency. |
| **UI** | "Beetle is not answering", the Engines card "Unavailable" with "Beetle can't reach the runner agent", "Storage unavailable" on 503s, "Execution lost" for lost attempts. None of these names storage speed. |
| **Setup** | No storage preflight: no latency, fsync, filesystem-type or free-space check (`tools/install/src/inspection.ts`). |
| **Docs site** | `start/install.md:16-21` says only "About 1.6 GB for the images, plus room for results". `guides/move-data-to-volume.md:25-28` explains the Docker Desktop scanner pauses. Nothing on SSD vs HDD, NFS/SMB, IOPS, or `worker_failed` troubleshooting. |
| **CI** | `ci.yml:146-147` runs unit tests on tmpfs (PR #41). The only real-disk coverage is the release-only `storage-stall-amd64` profile (`qualify-stall.yml`, `tools/qualification/native-application/disk/stall.ts`). It is a **full stall of the backend volume only**: no slow-but-progressing profile and no agent-volume stall. `docs/plans/backlog.md:11` notes that arm64 has no storage-stall profile. |

