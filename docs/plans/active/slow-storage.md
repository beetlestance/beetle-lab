# Slow and stalling storage

Status: approved 12 December 2026; implementation in progress. See [Decisions](#decisions).
The investigation was based on `acfd88df` and changed no product behaviour. The measurements were taken on
12 December 2026 between 19:12 and 19:36 IST, on a macOS host with Docker Desktop
(linuxkit VM, `/dev/vda`). Node was v26.7.0 on the host and v24.23.0 in the image.
The harness, raw results and replay script are in
[`slow-storage-harness/`](slow-storage-harness/).

## Summary

1. **The 5 s watchdog already tells "slow" from "stalled" across operations, but not
   within one operation.** The timer measures the time since the last completed reply, not
   the queue latency:
   - 31 queued durable writes at **1.5 s per fsync** took 51 s, and none failed.
   - One operation can issue up to **3 fsyncs**: the first write after an open (WAL
     restart) and the WAL auto-checkpoint. With the injected fsync latency, a single
     cancel passed at 1 s per fsync (3.08 s) and failed at 2 s per fsync
     (`progress_timeout`).
   - So the steady-state trip point is about **1.7 s per fsync**. A disk that slow is
     broken in practice, so the steady-state watchdog is about right.
2. **Startup is the weak point, and it is a restart-loop risk.** The 5 s startup timeout
   also covers worker boot and every schema migration.
   - A fresh metadata database takes **58 fsyncs**. In the injector, `startup_timeout`
     fires at about 86 ms per fsync, a latency that ordinary cheap or network disks reach.
   - In a real Docker Desktop container limited to **20 write IOPS**, a fresh metadata
     startup took **6.1 s** (`startup_timeout`), while ordinary writes took 93 ms.
   - Even unthrottled Docker Desktop measured 0.7 to 3.4 s, which is up to 68 % of the
     budget.
   - Metadata migrations commit one at a time, so restarts eventually converge: 3
     attempts at 200 ms per fsync, and about 16 restarts at 1 s per fsync (3 migrations
     per attempt, measured).
   - **Journal migrations run in one transaction.** A future migration that takes more
     than 5 s on a given disk can never commit. That would be a permanent agent restart
     loop. This follows from the code; I did not reproduce it with a large journal.
3. **A true stall fails closed correctly, but the process cannot exit until I/O
   returns.**
   - The watchdog fired at 5.0 s. The "failed" write had in fact committed, and reopening
     showed it.
   - Neither `worker.terminate()` nor `process.exit(1)` returns while a worker thread is
     blocked in fsync. Both were measured: the process exited only when the stall was
     released.
   - The container therefore stays "running (unhealthy)", and `unless-stopped` never
     restarts it during the stall. CI's device-mapper stall profile shows the same thing:
     "the backend exited 1 only after the device resumed".
   - This is inherent (a process in kernel D-state), but the operator is told nothing
     specific about it.
4. **Storage outside SQLite has no consistent stall behaviour** (from reading the code;
   not reproduced):
   - A stalled output publication or staging operation hangs silently and holds its slot
     for good.
   - A stalled output deletion makes the backend exit after about 30 s.
   - A slow history-index turn fails the indexer permanently, without a restart.
5. **Operators get no latency signal at any point.** There is no slow-operation log, no
   latency in `/healthz` or the installation status, no storage preflight in setup, and
   no storage-speed guidance in the docs site. The first signal is
   `{"event":"worker_failed","reason":"progress_timeout"}`, followed by a restart.
6. **Refuted: a blocked main thread does not trip the watchdog.** A 6 s main-thread
   block while the worker replied at once caused no false `progress_timeout`.

**The decision record** the CI investigator cited is
[decision 037](../../decisions/037-installation-data-volume.md), under Alternatives: "Raise
the 5 s progress timeout: rejected. It hides a stall instead of removing it." It concerns
the **progress** timeout. No record discusses the startup timeout or migrations.

## Ranked recommendations

Each recommendation lists the change, its risk and the tests it needs. ⚠ marks a
recommendation that touches decision 037 and needs a user decision.

| # | Change | User impact | Risk | Tests |
| --- | --- | --- | --- | --- |
| 1 | **Make startup progress-based, not a fixed 5 s.** The worker posts a `progress` message after each migration step and after open. The 5 s startup timer renews on each message, so it means "5 s without progress", as the run-time watchdog does. Run Journal migrations one step per transaction (each step still atomic and ordered), or at least renew between statements. | High: fresh installs and upgrades on slow or VM disks crash-loop today, and a Journal upgrade can loop forever | Medium. Per-step Journal migrations change crash-atomicity between steps, so every intermediate version must be a valid reopen point, as metadata already is. ⚠ This keeps 037's "5 s without progress" rule but stops treating a long migration as a stall. | Injected latency: fresh and upgrade open at 200 ms and 1 s per fsync succeeds in one attempt. Kill mid-migration, then reopen: the version is monotonic and the data intact. Existing `startup_timeout` tests still fail a worker that sends nothing. |
| 2 | **Measure and report storage latency** (no change to failure behaviour). Each worker times each operation and keeps a rolling p50/p99/max plus the slowest operation kind. It logs `{"event":"storage_slow","component","operation","ms","p99Ms"}` when an operation passes 1 s (rate-limited). `worker_failed` gains `lastCompletedAgoMs` and `p99Ms`. `/healthz` stays 200/503 but adds `storage: {p99Ms}`, and `getInstallationStatus` gains `storageLatency`. The Engines/Installation status UI shows "Storage is slow (p99 N ms)". | High for diagnosis: turns "Journal unavailable, restarting" into "storage slow: p99 2300 ms" before the failure | Low. Diagnostics only. Keep the bounded, redacted log style. | Unit: injected-delay worker produces `storage_slow` and the p99 fields. Contract test for the new status fields. Log-redaction tests extended. |
| 3 | **Document storage requirements and failure signals.** Install page: local SSD-class storage. Docker Desktop: keep the named volume (decision 037). Avoid NFS/SMB/sshfs for the data volume. Burst-credit VPS disks can fall to tens of IOPS. Troubleshooting: what `worker_failed` with `startup_timeout` or `progress_timeout` means, why the container can sit "unhealthy" without restarting during a stall, and how to measure a disk (recommendation 4). | Medium-high, cheap | Very low | `check:site-docs` |
| 4 | **Storage preflight in `setup`.** Run about 30 `synchronous=FULL` SQLite commits on the data volume and report p50/p99. Warn above about 100 ms p99. Refuse only above the budget a fresh start needs (about 5 s ÷ 58 fsyncs ≈ 86 ms per fsync without recommendation 1). Also expose it as `setup check-storage`. | Medium: catches bad disks at install time, not mid-run | Low-medium. False warnings on noisy hosts, so warn rather than refuse unless the user decides otherwise. | Installer unit test with an injected slow probe. The native qualification throttled profile (below) asserts the warning. |
| 5 | **Treat the per-operation fsync burst explicitly.** Keep 5 s as the stall bound, but either (a) issue `PRAGMA wal_checkpoint(PASSIVE)` from an idle tick so commits don't checkpoint inline, or (b) start each operation's 5 s from its dispatch rather than from the previous completion. That raises the trip point from about 1.7 s to about 5 s per fsync without "raising the timeout". | Low-medium: only matters on disks that are already very slow | ⚠ Arguably a softer watchdog, against the spirit of 037. Option (a) changes when durability work happens, but not whether. | Injected 2 s/fsync single-operation test passes. The 6 s stall still fails at 5 s. Checkpoint test confirms the WAL is bounded. |
| 6 | **Consistent stall handling for file I/O outside SQLite.** Output publication, agent staging, collection reads and the history index each get a no-progress bound. On expiry they fence and report `storage_stalled` through `/healthz` (503, fixed reason), as capability health already does, instead of hanging silently or failing permanently. Decide whether the result is an exit (like metadata) or a health report. Note that an exit cannot finish during a real stall anyway (finding 3). | Medium: today a stall can stop runs or publication with no signal | Medium. New failure paths in custody code. Unknown-outcome rules must hold. | A fault seam per owner: a stalled native op fails health within the bound, and recovery after release finds no duplicate or lost output. |
| 7 | **Test slow storage on purpose.** (a) A unit lane that runs the storage-heavy test files (journal, metadata, staging, output-transfer, admission) under an `LD_PRELOAD` fsync-delay shim, the Linux twin of `slow-storage-harness/slowfs.c`, at about 50 ms/fsync. It asserts no failures, so CI covers slow-but-progressing storage instead of only the RAM disk from PR #41. (b) A native qualification profile using device-mapper `delay` (slow but progressing) next to the existing `dm suspend` stall profile. It covers fresh install, upgrade and a short run, and also stalls the **agent's** volume (today only the backend's is stalled). | Indirect but durable: stops regressions like the 2.1.0 flakes from being hidden by the RAM disk | Low. CI minutes: the unit lane is one extra shard; the native profile is about 15 min and can run at release only, like `storage-stall-amd64`. | These are the tests. |

## Decisions

Decided on 12 December 2026. Numbers refer to the recommendations above.

| # | Decision | Work |
| --- | --- | --- |
| 1 | **Adopted; implemented in #50** ([decision 041](../../decisions/041-startup-progress.md)): progress-based startup, one transaction per Journal migration step. Startup and migrations use "5 s without progress" instead of a fixed 5 s total. Journal migrations run one transaction per step. This must ship before any future Journal migration. It keeps decision 037's stall rule; 037 covered only the running timer. | Journal and metadata workers report progress during open and migration; per-step Journal migrations; the startup failure message names storage when the cause is a timeout. A decision record amends 037. |
| 2 | **Adopted; implemented in #49.** | `storage_slow` log, latency in `/healthz` and installation status, "Storage is slow (p99 N ms)" in the app. No change to failure behaviour. Shipped as `storageLatency: {p99Ms}` beside the unchanged `storage` string in `/healthz`, and `storageLatency.metadata` (backend only) in installation status; the Journal's latency stays in agent logs and `/healthz` ([storage](../../system/contracts/storage.md)). Decided on 12 December 2026: Journal latency stays in the agent's logs and `/healthz` only, and is not added to installation status or the UI. The backend and the agent share one host and its storage, so the backend's latency already shows a slow disk. Adding the Journal figure would need a new field in the runner capabilities frame, which the backend validates with `additionalProperties: false`, so a newer agent would be refused by an older backend during a mixed-version upgrade. If it is ever added, ship it over two releases: the backend accepts the field first, then the agent sends it. |
| 3, 4 | **Adopted, warn only; implemented in #46 and #51.** Publish a minimum storage requirement. Setup measures the data volume and warns below it; it never refuses, because laptop disks vary too much for a hard limit. | Docs site install and troubleshooting pages; setup storage probe and `setup check-storage`. |
| 5 | **Not adopted.** The per-operation bound stays as it is, including the 3-fsync burst. | None. |
| 6 | **Report through health, do not exit; implemented in #52.** Stalls in file I/O outside the databases get a no-progress limit and report `storage_stalled` through `/healthz`. An exit cannot complete during a real stall anyway (finding 3). Shipped as `stall: storage_stalled` in both `/healthz` replies with `storage_stalled`/`storage_stall_cleared` logs ([storage](../../system/contracts/storage.md)); upload staging is included. | Output publication, agent staging, collection reads, output deletion and the history index. |
| 7 | **Adopted; implemented in #47.** A unit-test lane with about 50 ms injected per fsync on every PR, and a device-delay qualification profile at release. | CI lane with an fsync-delay shim; dm `delay` native profile that also stalls the agent volume. |

## Evidence

- [Methods, per-component behaviour and visibility today](slow-storage-behaviour.md)
- [Measurements and whether 5 s is the right design](slow-storage-measurements.md)

## Harness

The harness files are in [`slow-storage-harness/`](slow-storage-harness/):

| File | Purpose |
| --- | --- |
| `slowfs.c` | Build with `clang -dynamiclib -O2 -o slowfs.dylib slowfs.c` |
| `journal-slow-storage.experiment.test.ts` | Copy to `agent/test/journal/` |
| `metadata-slow-storage.experiment.test.ts` | Copy to `app/test/storage/` |
| `capture.experiment.test.ts` | Copy to `agent/test/journal/`; needs `CAPTURE_DIR` |
| `replay.mjs`, `bench.js` | Container replay and raw latency probe |
| `results/` | Raw JSONL |

To run an experiment:

```sh
SLOWFS_MATCH=beetle-events- SLOWFS_MS=0 SLOWFS_LOG=/abs/j.log SLOWFS_OUT=/abs/out.jsonl \
  DYLD_INSERT_LIBRARIES=/abs/slowfs.dylib node node_modules/vitest/vitest.mjs run <file>
```

These files are drafts, kept outside the test tree so that CI does not pick them up. If
`check:docs` objects to non-Markdown files under `docs/plans`, move them before
committing.
