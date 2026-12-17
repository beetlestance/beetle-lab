# Output guard freshness at 7e3f0534

Status: a local measurement on 17 December 2026 (15:07–15:41 IST) against source `7e3f0534`, for R5 of the
[Resources plan](../../plans/active/resources.md#pace-staging-and-collection-for-guard-scans-r5-follow-up). Synthetic
data on one laptop; nothing was pushed or run in the cloud.

**Answer.** The gate is crossed. In a container limited like the agent service (1 CPU), p99 scan age
at the installed two concurrent scans is 1.2–1.8 s with 8 watches and 0.7–1.8 s with 2 once staging
copies and collection reads keep the default four libuv threads busy; under heavier load, or with 64
watches under any load, most watches never get a fresh scan and the guard stops them with
`artifact_incomplete`. 64 full trees alone take 1.5–1.9 s. Neither step the plan lists fixes this. A
larger thread pool helps only with spare CPU (the unconstrained macOS host, where pool 16 brings 64
saturated watches from 1.61 s to 0.82 s) and changes nothing at 1 CPU. The reserved slot, staging and
collection capped below the pool, is what pool 8 under the 4-task saturating load stands in for, and
that still measures 0.7–1.8 s. So no lane was built: the limit at 1 CPU is CPU. The choices left (a
second CPU for the agent, paced staging and collection, cheaper scans) are in the plan.

**Follow-up, 2 CPUs.** The same container with `--cpus=2` (below) does not fix it: 64 saturated
watches still leave 24–50 never fresh, and any oversubscribed load still starves even 2 watches at pools 4
and 8. Up to 8 watches under ordinary load stay near the gate (p99 0.70–2.02 s, most at or under 1.23 s).
[Decision 063](../../decisions/063-eight-runs-per-agent.md) therefore caps an agent at 8 concurrent runs.

## Gate

From the plan: build a lane only if p99 scan age, measured start to start per watch, exceeds 1 s (half
the 2 s TTL) at the installed `maxConcurrent`. The guard's defaults are fixed in
`agent/src/guard/`: two scans at a time, at most 64 watches, a 250 ms interval, a 2 s TTL before a
watch's first fresh scan and 30 s of stall grace after it (decision 052).

## Method

[`harness/guard-freshness.ts`](harness/guard-freshness.ts) runs the real `createOutputGuard` with its
real bounded scanner and default timing, over a staging root verified by the real
`verifyInstallation` (a fake read-only Docker inspection answers it) and plans from `prepareRuntime`.

- **Watches.** 2, 8 and 64, each over a full 256-entry tree (one directory, 15 subdirectories, 240 files:
  the scan limit), built before the load starts. The guard starts and then every watch registers at once.
- **Load.** In the same process, as in the agent: `none`; `saturate`, 2 copy loops and 2 random-read loops
  of 1 MiB thread-pool reads and writes over a 64 MiB file (one task per thread of the default pool);
  `oversubscribe`, 8 and 8. The file stays in the page cache, so the loops are memory and CPU bound: an
  upper bound on what real staging and collection, paced by disk and network, cost.
- **Readings.** `lastKnownAt` of each watch polled every 5 ms for 20 s: first fresh scan after
  registration, the interval between fresh scan starts (the gate's scan age, p50 / p99 / max), and
  watches that never got a fresh scan (the guard stops those with `artifact_incomplete` once the TTL
  passes). With 2 watches a trial has about 40 intervals, so its p99 is close to its maximum.
- **Overshoot.** Watch 0 has an 8 MiB budget; after half the trial it grows by 256 KiB every 20 ms until
  the guard requests a stop. Recorded: bytes over the budget at the request, and time from crossing it.
- **Runs.** Each pool size is one process of nine 20 s trials (3 watch counts × 3 loads), at
  `UV_THREADPOOL_SIZE` unset (4), 8 and 16:
  1. macOS host, unconstrained: `node --import tsx harness/guard-freshness.ts out.json 20` from the repo
     root. A `tsc` run overlapped pool 4 for a few seconds.
  2. Linux container shaped like the agent service in `compose.rewrite.yml` (`--cpus=1 --memory=256m
--pids-limit=64`, uid 1000), the staging root on a Docker volume, the harness bundled with
     esbuild and run by [`harness/container.sh`](harness/container.sh). Run twice; the first run
     overlapped focused tests on the host for its pool-4 trials, the second ran alone.

## Environment

| Item      | Value                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| Machine   | Apple M4 Pro, 14 cores, 24 GiB, macOS 27.0                                                                        |
| Host run  | Node 26.7.0, APFS                                                                                                 |
| Container | Docker Desktop 29.10.1, LinuxKit 7.0.14 arm64, 10 CPUs; the agent's pinned `node:24-alpine` (Node 24.23.0), 1 CPU |

## Results

Scan age, start to start, in seconds (p50 / p99 / max), or the number of watches never measured.
Raw trials: [`results/`](results/).

### Container, 1 CPU (the agent's limit)

| Watches | Load          | Run 1, pool 4      | Run 2, pool 4      | Run 1, pool 8      | Run 2, pool 8      | Run 1, pool 16     | Run 2, pool 16     |
| ------- | ------------- | ------------------ | ------------------ | ------------------ | ------------------ | ------------------ | ------------------ |
| 2       | none          | 0.31 / 0.56 / 0.56 | 0.29 / 0.56 / 0.56 | 0.30 / 0.56 / 0.56 | 0.31 / 0.56 / 0.56 | 0.31 / 0.74 / 0.74 | 0.31 / 0.56 / 0.56 |
| 2       | saturate      | 0.40 / 1.71 / 1.71 | 0.40 / 0.77 / 0.77 | 0.50 / 1.00 / 1.00 | 0.40 / 0.71 / 0.71 | 0.55 / 1.80 / 1.80 | 0.50 / 1.00 / 1.00 |
| 2       | oversubscribe | 2 never fresh      | 2 never fresh      | 2 never fresh      | 2 never fresh      | 2 never fresh      | 2 never fresh      |
| 8       | none          | 0.40 / 0.54 / 0.54 | 0.40 / 0.46 / 0.47 | 0.41 / 0.50 / 0.68 | 0.42 / 0.48 / 0.48 | 0.42 / 1.44 / 1.84 | 0.41 / 0.46 / 0.46 |
| 8       | saturate      | 0.62 / 1.40 / 1.50 | 0.70 / 1.22 / 1.29 | 0.89 / 1.77 / 1.77 | 1.00 / 1.47 / 1.55 | 0.91 / 1.47 / 1.60 | 0.81 / 1.51 / 1.57 |
| 8       | oversubscribe | 8 never fresh      | 8 never fresh      | 8 never fresh      | 8 never fresh      | 6 never fresh      | 8 never fresh      |
| 64      | none          | 1.42 / 1.61 / 1.65 | 1.20 / 1.61 / 1.65 | 1.42 / 1.63 / 1.65 | 1.36 / 1.69 / 1.76 | 1.40 / 1.89 / 1.90 | 1.30 / 1.52 / 1.57 |
| 64      | saturate      | 50 never fresh     | 42 never fresh     | 50 never fresh     | 52 never fresh     | 52 never fresh     | 52 never fresh     |
| 64      | oversubscribe | 64 never fresh     | 64 never fresh     | 64 never fresh     | 64 never fresh     | 64 never fresh     | 64 never fresh     |

### Container, 2 CPUs

`--cpus=2`, otherwise as above (256 MiB, pids 64, the pinned image), on 17 December 2026. Run 2 at pool
16 was not recorded.

| Watches | Load          | Run 1, pool 4      | Run 2, pool 4      | Run 1, pool 8      | Run 2, pool 8      | Run 1, pool 16     |
| ------- | ------------- | ------------------ | ------------------ | ------------------ | ------------------ | ------------------ |
| 2       | none          | 0.33 / 0.57 / 0.57 | 0.30 / 0.56 / 0.56 | 0.29 / 0.55 / 0.55 | 0.30 / 0.59 / 0.59 | 0.29 / 0.55 / 0.55 |
| 2       | saturate      | 0.36 / 1.19 / 1.19 | 0.47 / 0.81 / 0.81 | 0.41 / 0.73 / 0.73 | 0.39 / 0.91 / 0.91 | 0.37 / 0.60 / 0.60 |
| 2       | oversubscribe | 2 never fresh      | 2 never fresh      | 2 never fresh      | 2 never fresh      | 0.55 / 4.59 / 4.59 |
| 8       | none          | 0.40 / 0.59 / 0.59 | 0.38 / 0.42 / 0.42 | 0.37 / 0.42 / 0.42 | 0.42 / 0.55 / 0.55 | 0.38 / 0.41 / 0.42 |
| 8       | saturate      | 0.53 / 2.02 / 2.17 | 0.46 / 0.70 / 0.73 | 0.48 / 0.86 / 0.90 | 0.47 / 1.23 / 1.28 | 0.40 / 0.73 / 0.77 |
| 8       | oversubscribe | 8 never fresh      | 8 never fresh      | 8 never fresh      | 8 never fresh      | 8 never fresh      |
| 64      | none          | 0.94 / 1.39 / 1.44 | 0.99 / 1.96 / 1.99 | 1.02 / 1.19 / 1.20 | 1.00 / 1.08 / 1.09 | 1.01 / 1.19 / 1.20 |
| 64      | saturate      | 34 never fresh     | 50 never fresh     | 48 never fresh     | 42 never fresh     | 24 never fresh     |
| 64      | oversubscribe | 64 never fresh     | 64 never fresh     | 64 never fresh     | 64 never fresh     | 50 never fresh     |

A second CPU brings 64 idle watches from about 1.3 s to about 1.0 s between scans (p50), but under load
scans still queue behind the thread-pool tasks of staging and collection, so CPU alone is not the limit.

### macOS host, unconstrained

| Watches | Load          | Pool 4             | Pool 8             | Pool 16            |
| ------- | ------------- | ------------------ | ------------------ | ------------------ |
| 2       | none          | 0.28 / 0.54 / 0.54 | 0.28 / 0.54 / 0.54 | 0.27 / 0.53 / 0.53 |
| 2       | saturate      | 0.54 / 0.56 / 0.56 | 0.52 / 0.54 / 0.54 | 0.52 / 0.54 / 0.54 |
| 2       | oversubscribe | 2 never fresh      | 2 never fresh      | 0.54 / 1.81 / 1.81 |
| 8       | none          | 0.31 / 0.34 / 0.34 | 0.30 / 0.34 / 0.34 | 0.33 / 0.39 / 0.42 |
| 8       | saturate      | 0.40 / 0.53 / 0.54 | 0.33 / 0.49 / 0.59 | 0.33 / 0.37 / 0.38 |
| 8       | oversubscribe | 8 never fresh      | 8 never fresh      | 0.43 / 0.91 / 1.08 |
| 64      | none          | 0.49 / 1.00 / 1.08 | 0.46 / 0.61 / 0.62 | 0.55 / 0.63 / 0.64 |
| 64      | saturate      | 1.42 / 1.61 / 1.64 | 0.67 / 1.15 / 1.17 | 0.69 / 0.82 / 0.82 |
| 64      | oversubscribe | 60 never fresh     | 64 never fresh     | 1.22 / 2.68 / 3.88 |

### Overshoot

Watch 0 grows at 12.5 MiB/s past its 8 MiB budget. Where it had been measured, the stop request came
42–1,827 ms after the crossing, 0.4–14.2 MiB over (median 2.4 MiB and 230 ms on the host, 2.5 MiB and 370 ms
in the container); the worst cases are the oversubscribed trials. In the 23 trials where watch 0 never
got a fresh scan it was stopped with `artifact_incomplete`, not `output_limit`.

## What this does not show

- Real disks and real staging or collection pacing: the load is page-cache copies, so these are upper bounds
  for CPU use and lower bounds for disk latency.
- An amd64 host or a Linux host outside Docker Desktop.
- Whether 64 concurrent runs with full output trees on one 1-CPU agent is a configuration anyone runs.
