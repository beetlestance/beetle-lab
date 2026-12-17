# Output guard freshness with paced staging and collection at 921eedb0

Status: a local measurement on 17 December 2026 (20:33–21:05 IST) against source `921eedb0`, the
follow-up of [decision 063](../../decisions/063-eight-runs-per-agent.md). Synthetic data on one
laptop; nothing was pushed or run in the cloud.

**Answer.** Pacing fixes starvation, not CPU. With staging and collection limited to two of the four
default libuv threads (`agent/src/io-pacing/`), oversubscribed load no longer leaves 8 or 16 watches
without a fresh scan (unpaced: all of them never fresh), and 8 saturated watches improve from p99
0.71–0.72 s to 0.59 s. But at the agent's 1 CPU the gate (p99 ≤ 1 s) still fails at 8 watches
oversubscribed (1.41–1.42 s) and at 16 under either load (1.20–1.51 s); 32 under load and 64 saturated
still leave watches never fresh. No watch count above 8 passes, so `MAX_CONCURRENT_RUNS` stays 8.

## Gate and method

The gate and the harness are those of the [earlier measurement](../guard-freshness-7e3f0534/README.md):
the real `createOutputGuard` with its real scanner and default timing (two scans at a time, 250 ms
interval, 2 s TTL), full 256-entry trees, every watch registered at once on a running guard, 20 s
trials, scan age measured start to start. Changes in
[`harness/guard-pacing.ts`](harness/guard-pacing.ts):

- **Paced load.** In `paced` mode every open, read and write of the copy and read loops goes through
  the agent's own `ioPacer` (closes unpaced, as in the agent); `unpaced` is the earlier load.
  `saturate` is 2 copy and 2 read loops, `oversubscribe` 8 and 8, each 1 MiB page-cache I/O.
- **Watches.** 8, 16, 32 and 64. Watches register as `recovered`, because the guard refuses a ninth
  fresh watch (decision 063's backstop); recovered watches are scanned exactly like fresh ones.
- **Runs.** One process per mode of 12 trials (4 watch counts × `none`, `saturate`, `oversubscribe`),
  in the agent's shape: `--cpus=1 --memory=256m --pids-limit=64`, uid 1000, the pinned
  `node:24-alpine@sha256:c20202e3…` (Node 24.23.0), the default pool of four, the staging root on a
  Docker volume, bundled with esbuild and run by [`harness/container.sh`](harness/container.sh).
  Paced runs 2 and 3 and unpaced runs 2 and 3 ran alone. Runs 1 of each mode (20:33–20:42 IST)
  overlapped another task's 1-CPU busy-loop containers and page-cache drops in the same Docker VM;
  they are kept as `*-disturbed.json` and not used for the answer. One exploratory run at a pacing
  limit of 1 (`PACED_TASKS=1`) ran alone.

Docker Desktop 29.10.1, LinuxKit 7.0.14 arm64 on an Apple M4 Pro (14 cores, 24 GiB, macOS 27.0).

## Results

Scan age, start to start, in seconds (p50 / p99 / max), or the number of watches never measured
(the guard stops those `artifact_incomplete`). Raw trials: [`results/`](results/).

| Watches | Load          | Paced, run 2       | Paced, run 3       | Unpaced, run 2     | Unpaced, run 3     |
| ------- | ------------- | ------------------ | ------------------ | ------------------ | ------------------ |
| 8       | none          | 0.40 / 0.46 / 0.47 | 0.40 / 0.46 / 0.47 | 0.40 / 0.48 / 0.48 | 0.40 / 0.47 / 0.47 |
| 8       | saturate      | 0.42 / 0.59 / 0.59 | 0.40 / 0.59 / 0.59 | 0.53 / 0.71 / 0.72 | 0.52 / 0.72 / 0.77 |
| 8       | oversubscribe | 0.42 / 1.42 / 1.89 | 0.43 / 1.41 / 1.87 | 8 never fresh      | 8 never fresh      |
| 16      | none          | 0.52 / 0.58 / 0.61 | 0.52 / 0.85 / 0.88 | 0.52 / 0.57 / 0.76 | 0.54 / 0.59 / 0.84 |
| 16      | saturate      | 0.58 / 1.30 / 1.32 | 0.67 / 1.20 / 1.21 | 0.95 / 1.39 / 1.39 | 0.92 / 2.03 / 2.19 |
| 16      | oversubscribe | 0.72 / 1.46 / 1.52 | 0.70 / 1.51 / 1.59 | 16 never fresh     | 16 never fresh     |
| 32      | none          | 0.56 / 0.76 / 0.77 | 0.56 / 1.09 / 1.11 | 0.56 / 0.95 / 0.99 | 0.59 / 0.66 / 1.52 |
| 32      | saturate      | 0.99 / 1.61 / 1.62 | 1.00 / 1.88 / 1.89 | 6 never fresh      | 8 never fresh      |
| 32      | oversubscribe | 5 never fresh      | 2 never fresh      | 32 never fresh     | 32 never fresh     |
| 64      | none          | 1.14 / 1.23 / 1.24 | 1.13 / 1.18 / 1.19 | 1.13 / 1.18 / 1.19 | 1.15 / 1.24 / 1.25 |
| 64      | saturate      | 20 never fresh     | 24 never fresh     | 40 never fresh     | 36 never fresh     |
| 64      | oversubscribe | 2.48 / 4.08 / 4.17 | 2.25 / 4.25 / 5.42 | 64 never fresh     | 64 never fresh     |

**Pacing limit 1** (one run, exploration only): 8 watches 0.60 s saturated and 1.18 s oversubscribed;
16 watches 0.80 s and 1.01 s; 32 watches 1.42 s and 1.70 s; 64 saturated 6 never fresh (p99). Closer
to the gate but still over it at 8 oversubscribed, with less load throughput (below), so the limit
stays 2.

### Load throughput

The synthetic load's MiB/s (reads plus writes) under the same trials, runs 2 and 3. It is
page-cache memory copying, so it measures CPU spent on staging and collection, not disk speed.

| Watches | Load          | Paced      | Unpaced      | Pacing limit 1 |
| ------- | ------------- | ---------- | ------------ | -------------- |
| 8       | saturate      | 5443, 5033 | 10798, 11173 | 3841           |
| 8       | oversubscribe | 3059, 3323 | 4002, 3794   | 2679           |
| 16      | saturate      | 4239, 3190 | 9967, 9903   | 2763           |
| 32      | saturate      | 4927, 4420 | 8285, 9330   | 3174           |
| 64      | saturate      | 4220, 3406 | 7839, 9295   | 2674           |

Paced staging and collection still move 2.5–5.4 GiB/s of page-cache I/O on one CPU: about half of
the unpaced figure. That is the CPU handed back to the guard, and still well above what a disk or the
network delivers to real staging and collection, which are paced by both.

### Overshoot

Watch 0 grows at 12.5 MiB/s past its 8 MiB budget. Paced, all 24 trials stopped it with
`output_limit`, 0.7–12.2 MiB over (median 2.9 MiB) and 58–1,715 ms after the crossing (median 404 ms).
Unpaced, 8 of 24 never got a fresh scan and were stopped `artifact_incomplete` instead.

## What this does not show

- Real disks and real staging or collection: the load is page-cache copies, an upper bound on CPU.
- The real Stager and collectors under the pacer: their code paths are covered by
  `agent/test/io-pacing/` and the staging and collection suites, not measured here.
- An amd64 host or a Linux host outside Docker Desktop, or 2 CPUs with pacing.
