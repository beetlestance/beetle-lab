# Stopped-run recovery at the 256 MiB archive bound, at 709c353d

Status: a local measurement on 17 December 2026 (20:22–20:41 IST) against source `709c353d` (release
3.0.0), for the "Stopped runs" row of the [backlog](../../plans/backlog.md). The data is synthetic and was
measured on one laptop. Nothing was pushed or run in the cloud.

**Answer.** On an otherwise idle agent limited to 1 CPU and 256 MiB, the stopped-history recovery read
handles an archive near the 256 MiB bound: 4.7–8.3 s, which is 16–28% of its 30 s deadline (up to 10.4 s with heap ballast). It stays well
inside memory: peak process RSS was 87–152 MiB from a 61–63 MiB start, and 144–179 MiB from a 105 MiB start
with heap ballast. No run was OOM-killed. The read is CPU-bound (CPU time ≈ wall time) because it verifies
every record and both SHA-256 extents however few windows it keeps. The backend's side is small and does
not depend on archive size: 62–187 ms to check a 0.64–0.82 MB history (up to 405 ms when sharing the CPU).

**Finding.** The deadline can be hit when other work in the agent competes for its one CPU. With three
busy sibling processes, the largest-record archive finished at 28.6–30.5 s. With four, both reads failed
with `deadline` at 30.0 s, so the run keeps no stopped history. That failure is graceful: checkpoint
evidence is optional, and `recoverStoppedObservation` returns no observation for any failure except
`busy`. The cost is that history from a large stopped run on a busy agent is lost. Separately, each
~1 MiB record is parsed and checked in a single event-loop turn of 56–74 ms (idle), 97–106 ms (with
ballast) and up to ~300 ms (contended). That turn delays any other agent work queued behind it. The
options are listed [below](#options); this record proposes no change.

**Release profile.** No large-archive case was added to `stopped-runs`; the reasons are
[below](#why-no-release-profile-case).

## Method

The harness in [`harness/`](harness/) runs the agent's real read path once its custody checks have been
proven, on a synthetic output root laid out exactly as the engine leaves one:

- [`archive.ts`](harness/archive.ts) streams `metric-windows.ndjson` and `metric-index.ndjson` to disk
  (mode 0600, root 0700) and writes both checkpoint slots with the contract codec
  (`encodeK6HistoryCheckpoint`): the newest slot covers every window and the older one covers one window
  fewer. Windows follow the metric contract: 1 s each, with trend series carrying real exponential
  distributions from `DurationHistogram` (400 samples, up to 64 buckets), plus counter, rate and gauge
  series. The subset selects 20 series (the contract maximum, or every series if a window has fewer) and
  excludes the rest.
- [`recovery.ts`](harness/recovery.ts) runs in a fresh process and repeats two steps:
  - **Agent:** `readStoppedHistory` with the admitted cap set to 256 MiB, then
    `encodeLiveMetricHistory`, as `recoverStoppedObservation` does (agent/src/installation/stopped-history.ts).
  - **Backend:** `captureStoredStoppedObservation`, the check the backend makes before it stores the row.

  Each step records wall time, process CPU, peak RSS / heap / external memory from a 10 ms sampler,
  event-loop delay, and the cgroup's `memory.peak` and `oom_kill`. `--expose-gc` collects before each
  step, so its baseline is settled.

- [`run.sh`](harness/run.sh) bundles both with esbuild and writes each archive on a task-owned Docker
  volume. It then measures in a container shaped like the agent service in `compose.rewrite.yml`
  (`--cpus=1 --memory=256m --pids-limit=64`, uid 1000) on the agent's pinned `node:24-alpine` image.
  `COLD=1` drops the Docker VM's page cache before each shape, so the first repeat reads from disk.

Every read here succeeded except the four-contender runs. A successful read had verified both extents'
SHA-256 and every record, so each generated archive is one the agent accepts.

**Shapes.**

| Shape         | Windows | Series / window | Data + index                             | Largest record | Why                                                        |
| ------------- | ------- | --------------- | ---------------------------------------- | -------------- | ---------------------------------------------------------- |
| `short`       | 1,432   | 24              | 7.9 MiB                                  | 5.6 KiB        | Like the release profile's 8 MiB runs, for scale           |
| `max-windows` | 65,536  | 16              | 246.3 MiB (240.3 + 5.9)                  | 3.8 KiB        | The window cap: the most records and index rows at 256 MiB |
| `max-record`  | 275     | 4,096           | 252.7 MiB (252.7 + 0.02), plus two slots | 945 KiB        | Records near the 1 MiB record bound and the series cap     |

**Runs.**

| Results directory                                                                        | Shapes     | What changes                                                                                    |
| ---------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| [`container-run1`](results/container-run1/), [`container-run2`](results/container-run2/) | all three  | Plain: 3 repeats each, the first one cold. Run 1's harness did not yet record ballast fields    |
| [`container-ballast75`](results/container-ballast75/)                                    | both large | `BALLAST_MIB=75`: about 75 MiB of retained small heap strings, so the process starts at 105 MiB |
| `container-ballast75-contend1` … `contend4`                                              | large      | Ballast plus `CONTEND=1…4` busy-loop child processes in the same 1-CPU container                |
| [`container-final-harness`](results/container-final-harness/)                            | `short`    | A check that the committed harness (refactored for lint after the runs) still runs              |

## Environment

| Item      | Value                                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------------------------- |
| Machine   | Apple M4 Pro, 14 cores, 24 GiB, macOS 27.0                                                                            |
| Container | Docker Desktop 29.10.1, LinuxKit 7.0.14 arm64, 10 CPUs; the agent's pinned `node:24-alpine` (Node 24.23.0), cgroup v2 |
| Limits    | `cpu.max` 100000 100000 (1 CPU), `memory.max` 268435456 (256 MiB), pids 64, uid 1000; archives on a Docker volume     |

## Results

Each cell gives the range over the repeats (3 per cell, 2 for `contend4`). "Agent" covers the read plus
the history encoding; "backend" covers the stored-observation check. Raw readings are in
[`results/`](results/).

### Idle agent (1 CPU, 256 MiB)

| Shape         | Run        | Agent wall   | Agent CPU    | RSS start → peak    | Peak heap | Loop delay max | Backend wall | History              |
| ------------- | ---------- | ------------ | ------------ | ------------------- | --------- | -------------- | ------------ | -------------------- |
| `short`       | run 1      | 0.90–1.20 s  | 0.90–1.22 s  | 62.8 → 93.6–116.4   | 19–44 MiB | 28–48 ms       | 120–178 ms   | 0.82 MB, 120 samples |
| `short`       | run 2      | 1.21–1.68 s  | 1.21–1.72 s  | 61.1 → 97.4–104.1   | 20–24 MiB | 36–48 ms       | 170–187 ms   | 0.82 MB, 120 samples |
| `max-windows` | run 1      | 4.72–5.27 s  | 4.70–5.30 s  | 62.8 → 98.1–133.6   | 20–21 MiB | 30–42 ms       | 62–108 ms    | 0.64 MB, 116 samples |
| `max-windows` | run 2      | 5.76–6.74 s  | 5.73–6.76 s  | 63.1 → 87.4–112.4   | 17–23 MiB | 22–53 ms       | 103–133 ms   | 0.64 MB, 116 samples |
| `max-windows` | ballast 75 | 4.89–5.49 s  | 4.86–5.47 s  | 105.7 → 144.4–152.3 | 64–66 MiB | 45–65 ms       | 63–131 ms    | 0.64 MB, 116 samples |
| `max-record`  | run 1      | 7.33–7.76 s  | 7.34–7.79 s  | 61.1 → 140.0–151.8  | 29–30 MiB | 56–74 ms       | 111–124 ms   | 0.81 MB, 119 samples |
| `max-record`  | run 2      | 7.11–8.32 s  | 7.11–8.32 s  | 61.3 → 134.2–148.6  | 29–37 MiB | 60–73 ms       | 108–131 ms   | 0.81 MB, 119 samples |
| `max-record`  | ballast 75 | 9.53–10.41 s | 9.52–10.37 s | 105.5 → 170.7–178.6 | 103 MiB   | 97–106 ms      | 136–163 ms   | 0.81 MB, 119 samples |

RSS is in MiB. The start is the first repeat's settled baseline. The peak is the highest of any repeat:
V8 keeps most of the first read's growth, so later repeats start higher and grow less. The cgroup's
`memory.peak` reached 256 MiB in every large-shape run. That figure is page cache from reading the archive,
which the kernel reclaims. `oom_kill` stayed 0 throughout. The first (cold) repeat was not reliably slower:
the read is CPU-bound, not disk-bound, on this storage.

### Agent sharing its CPU (ballast 75 MiB, N busy siblings)

| Shape         | Siblings | Agent wall    | Agent CPU     | Peak RSS    | Loop delay max | Outcome                                                  |
| ------------- | -------- | ------------- | ------------- | ----------- | -------------- | -------------------------------------------------------- |
| `max-windows` | 1        | 10.30–11.11 s | 5.16–5.71 s   | 143.2–151.0 | 62–79 ms       | history recovered                                        |
| `max-windows` | 2        | 16.99–17.31 s | 5.59–5.86 s   | 138.7–147.1 | 80–87 ms       | history recovered                                        |
| `max-record`  | 1        | 16.70–18.33 s | 10.14–10.97 s | 169.9–188.6 | 173–176 ms     | history recovered                                        |
| `max-record`  | 2        | 23.82–25.11 s | 10.22–10.76 s | 170.3–175.3 | 197–200 ms     | history recovered                                        |
| `max-record`  | 3        | 28.59–30.49 s | 9.46–10.33 s  | 170.6–176.0 | 202–295 ms     | recovered; the read ended inside 30 s, encoding after it |
| `max-record`  | 4        | 30.00–30.09 s | 7.53–7.54 s   | 167.1–167.8 | 295–300 ms     | `deadline` both repeats: no history                      |

### Where the time goes

A host CPU profile of the `short` read (`node --cpu-prof`, not kept) put about 30% of the time in
`TextEncoder.encode`, called by canonical JSON's per-fragment byte counting (contracts/src/json.ts) while
samples are sized and the history is encoded. Distribution validation (`counterAt`, `counts`) and window
capture made up most of the rest. In the large shapes the per-record work dominates: JSON parse,
`captureMetricWindow` and SHA-256 for every one of up to 65,536 windows. That is why the read costs about
25–50 MiB of archive per CPU-second, whatever the number of retained samples.

## Interpretation

- **(a) Near-max stopped archive.** On an idle agent the read recovers history within every code bound:
  under 2 MiB, at most 900 windows, and inside the 30 s deadline with at least 2.8× margin (3.6× without
  ballast). Read CPU was 4.7–10.4 s, well below the profile's 30 s `readCpuNanos` ceiling.
- **(b) Cost of the recovery read.** On the agent it is 5–10 CPU-seconds, about 40–85 MiB of RSS growth
  over the starting size, and event-loop turns of up to ~0.1 s while idle. On the backend it is 0.1–0.2 s
  and a few MiB, independent of the archive. Only one stopped read runs at a time: `withStoppedHistoryOwner`
  serializes them per journal, and the native range credit excludes overlapping cleanup.
- **Memory against the real agent.** The packaged agent's RSS was 133–141 MiB under the repeated-memory
  profile ([repeated memory at 4dac33c7](../repeated-memory-4dac33c7.md)). Adding the 65–83 MiB growth
  measured from the ballast start gives an estimated 200–225 MiB peak for a near-max recovery. That is
  under 256 MiB, but it is an estimate, not a measurement of the packaged agent.

## Options

These were not built. They are listed for a decision.

1. **Accept and document.** On a busy agent, stopped history for a near-max archive is best-effort: it is
   absent, never wrong. Writing that down in the active-history contract needs no code.
2. **Give the stopped read its own budget.** Scale the deadline with the prefix bytes it must verify, or
   bound it by CPU time rather than wall time. Either is a contract change: active-history.md sets one
   30 s deadline for the whole read.
3. **Retry once, later.** Retry a `deadline` failure when the agent is quieter, or admit the recovery like
   a `preferIdle` run. Today any failure except `busy` ends recovery for that run.
4. **Make verification cheaper.** Count canonical JSON bytes without one `TextEncoder` allocation per
   fragment, or validate unselected windows more cheaply while still hashing them. The contract today
   verifies all records, so the second needs a contract decision.
5. **A second agent CPU.** The same option as in [guard freshness](../guard-freshness-7e3f0534/README.md).

## Why no release-profile case

- **The pool.** `stopped-runs` keeps the stock 128 MiB agent pool and never raises it (`stoppedBudget` in
  tools/qualification/native-application/stopped/config.ts). A 256 MiB archive needs an output budget, and
  so a pool, of at least 256 MiB: an approved profile change like the one the "Copy release" row waits on.
- **Time.** Windows are 1 s each. With ordinary ~4 KiB windows, the archive reaches 256 MiB only at the
  65,536-window cap, after about 18 hours. Reaching it inside the profile's 28-minute check needs a script
  emitting about 4,096 distinct series for about 4.5 minutes. That is a different workload from the
  profile's nine short runs.
- **What it would add.** This harness already runs the agent's own read and encoder on the bound. A
  packaged case would add custody checks and transport, whose cost does not depend on archive size. It
  would also, by the finding above, pass or fail depending on the runner's spare CPU.

## What this does not show

- **The packaged agent and backend under a real 256 MiB k6 run.** These archives are synthetic, written
  with the contract codecs and accepted by the real reader. The engine never wrote them.
- **Real contention.** The busy siblings are pure CPU loops. Real agent work (supervision, guard scans,
  staging, live reads) is mixed CPU and I/O. With 1, 2, 3 and 4 siblings the read got about 50–60%, 33–43%,
  34% and 25% of the CPU.
- **amd64, a Linux host outside Docker Desktop, slow disks, or a target prefix** (at most 1 MiB; none was
  generated).
- **A clean machine.** From 20:31 IST onward another task's 1-CPU measurement container was running in the
  same Docker VM. The contention runs overlapped it. The `COLD=1` page-cache drops at about 20:31, 20:33,
  20:35 and 20:37 IST affected the whole VM, so that measurement too.
