# Slow storage at acfd88df: measurements and the 5 s design

Measured on 12 December 2026, between 19:12 and 19:36 IST, at `acfd88df`, before any
change it led to: a macOS host with Docker Desktop (linuxkit VM, `/dev/vda`), Node v26.7.0
on the host and v24.23.0 in the image. Methods and the per-component behaviour at that
commit are in [behaviour](slow-storage-behaviour-acfd88df.md); the harness, raw results
and replay script are in [`slow-storage-acfd88df/`](slow-storage-acfd88df/README.md). The
decisions it led to are [041](../decisions/041-startup-progress.md) and
[042](../decisions/042-slow-and-stalling-storage.md).

### 2. Measurements

**Injected fsync latency, real Journal worker** (`results/journal-injected.jsonl`):

| fsync delay | fresh open         | first offer | cancel   | reopen (clean) |
| ----------- | ------------------ | ----------- | -------- | -------------- |
| 0 ms        | 138 ms / 12 fsyncs | 83 ms / 1   | 2 ms / 1 | 194 ms / 0     |
| 50 ms       | 825 ms             | 118 ms      | 55 ms    | 74 ms          |
| 200 ms      | 2635 ms            | 280 ms      | 213 ms   | 67 ms          |

Single operation after reopen (3 fsyncs: WAL restart and commit):

| fsync delay | result                                                                     |
| ----------- | -------------------------------------------------------------------------- |
| 1000 ms     | ok in 3076 ms                                                              |
| 2000 ms     | `progress_timeout` at 5004 ms; the write had committed (true after reopen) |
| 3000 ms     | `progress_timeout` at 5002 ms; committed                                   |
| 6000 ms     | `progress_timeout` at 5003 ms; committed                                   |

Sustained slowdown, with 31 durable cancels queued at once (queue limit 32):

| fsync delay | total  | p50 latency | p99 latency | failures |
| ----------- | ------ | ----------- | ----------- | -------- |
| 5 ms        | 612 ms | 385 ms      | 611 ms      | 0        |
| 25 ms       | 1.3 s  | 672 ms      | 1.3 s       | 0        |
| 100 ms      | 4.1 s  | 2.3 s       | 4.1 s       | 0        |
| 400 ms      | 14.5 s | 7.5 s       | 14.5 s      | 0        |
| 1500 ms     | 50.8 s | 27.3 s      | 50.8 s      | 0        |

The watchdog never fires under a sustained slowdown, but callers wait a long time. Other
deadlines wait on Journal replies, such as the backend's 5 s runner calls
(`app/src/adapters/outbound/runner/lifetime.ts:20`). At about 100 ms per fsync with a
full queue, those will degrade first (deferred or unknown outcomes). I did not test this
end to end.

Other Journal results:

- **Fsync burst:** over 400 offers, the worst single operation issued 3 fsyncs (the WAL
  auto-checkpoint).
- **Stall:** `progress_timeout` at 5005 ms. `abort()` did not finish while stalled; it
  finished 8.05 s later, after release. The committed write was present on reopen.
- **Exit while stalled** (plain Node + `node:sqlite` worker): `process.exit(1)` was called
  1 s into the stall, and the process exited only when the stall was released.
- **Main-thread block of 6 s** with a fast disk: the operation succeeded, with no false
  timeout.
- **Fresh-install restart loop:**

  | fsync delay | attempts                                                      |
  | ----------- | ------------------------------------------------------------- |
  | 300 ms      | 1 (3.8 s)                                                     |
  | 500 ms      | 2. The first committed `user_version` 31 but still timed out. |
  | 1000 ms     | 2. The first rolled back to `user_version` 0.                 |

**Injected fsync latency, real metadata worker** (`results/metadata-injected.jsonl`):

- Fresh open, 0 ms delay: 621 ms, **58 fsyncs**. The first two namespace writes used 2
  fsyncs, then a folder used 1.
- Fresh open at 200, 1000, 2000 and 3000 ms delay: all `startup_timeout`. The rejection
  arrived 5.6 to 24 s later, because termination waits for the in-flight fsync.
- Restart loop at 200 ms: failed, failed, then ok (4.4 s). Reopening the installed
  database took 171 ms (2 fsyncs), and the first writes after reopen took 866 ms
  (4 fsyncs).
- Restart loop at 1000 ms: `user_version` went 0, 3, 6 … 21 over 8 attempts, about 3
  migrations and 7.5 s per attempt. That is about 16 restarts to reach 47.

**Real throttled device, Docker Desktop VM** (`results/docker-throttled.jsonl`; `--cpus 1`):

| Throttle      | Metadata fresh startup        | Journal fresh startup        | Journal: 31 queued writes         | Steady op p50 / max          |
| ------------- | ----------------------------- | ---------------------------- | --------------------------------- | ---------------------------- |
| none          | 716 to 3391 ms                | 1209 to 2031 ms              | 224 to 387 ms                     | J 7 to 11 ms; M 19 to 375 ms |
| 1 MB/s write  | 2521 ms                       | 565 ms                       | 498 ms                            | J 3 / 153 ms                 |
| 20 write IOPS | **6140 ms, startup_timeout**  | 717 ms                       | 3.1 s, max gap 112 ms             | J 101 / 200 ms; M 93 ms      |
| 5 write IOPS  | **24038 ms, startup_timeout** | 2675 ms                      | 13.1 s, max gap 436 ms            | J 424 / 638 ms; M 483 ms     |
| 2 write IOPS  | **58640 ms, startup_timeout** | **6879 ms, startup_timeout** | 34.2 s, max gap 1.4 s, no failure | J 1026 / 1527 ms; M 1062 ms  |

Raw SQLite commit (16 KiB, `synchronous=FULL`) and 64 KiB fsync, from
`slow-storage-acfd88df/bench.js`:

| Throttle | Commit p50 / p99           | fsync p50 / max            |
| -------- | -------------------------- | -------------------------- |
| baseline | 2.4 to 3.3 / 6.8 to 227 ms | 1.8 to 5.5 / 2.9 to 234 ms |
| 1 MB/s   | 5.5 / 355 ms               | 61 / 292 ms                |
| 256 KB/s | 116 / 596 ms               | 302 / 934 ms               |
| 20 IOPS  | 97 / 584 ms                | 12 / 221 ms                |
| 4 IOPS   | 536 / 1147 ms              | 269 / 386 ms               |

Reading: an IOPS-starved disk (a burst-exhausted cloud volume, or an HDD-backed VPS) keeps
running steady-state work, but **cannot start a fresh installation**. The Journal
progress watchdog was never reached by throttling alone, even at 2 IOPS. Only the startup
timeout was.

### 3. Is 5 s the right design?

- **What SQLite and the OS guarantee.**
  - With `journal_mode=WAL` and `synchronous=FULL`, a commit is durable once its WAL
    fsync returns. A crash at any point leaves the last committed state; recovery is a
    WAL replay on open.
  - Neither SQLite nor POSIX bounds how long fsync takes. Linux fsync has no timeout
    (hard NFS mounts retry indefinitely; the hung-task warning is at 120 s), and a thread
    blocked in it cannot be cancelled.
  - So the watchdog is a **liveness** rule, not a safety one. Integrity does not depend
    on it, and the experiments confirm that.
  - The fail-closed handling is right: unknown outcomes are never retried and are
    resolved on reopen.
- **Slow but progressing vs. stalled.**
  - At run time the current design already separates the two between operations (the
    sustained table).
  - It cannot separate them inside one operation (3-fsync burst) or during startup.
    Startup is a long operation by nature, with tens of fsyncs and work proportional to
    the data being migrated.
  - So the 5 s _stall_ bound is defensible, but **5 s of total startup is not a stall
    bound**. It is a throughput requirement (≈ 86 ms per fsync for a fresh metadata
    database) that nobody chose on purpose.
- **Restart loop on a persistently slow disk.**
  - Docker restarts `unless-stopped` containers with exponential back-off, which resets
    after a container runs 10 s. That is Docker's documented behaviour, not measured here.
  - Metadata startup converges, because each migration commits separately.
  - At run time, a disk where any 3-fsync operation exceeds 5 s (≈ 1.7 s/fsync) loops
    indefinitely. That is acceptable; such a disk cannot run tests anyway.
  - A Journal upgrade migration that needs more than 5 s on the user's disk would loop
    indefinitely, because it is one transaction and is rolled back each time.
- **Bounded recovery after restart.**
  - Data recovery is bounded by WAL replay, at most the auto-checkpoint size of about
    4 MiB, plus the application's journal recovery. The latter is conservative by design
    (decisions 023, 027).
  - During a stall, however, the restart cannot begin until I/O returns. The bound is the
    stall itself, and the container shows "unhealthy" with no reason in the meantime.
