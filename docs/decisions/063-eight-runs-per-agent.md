# Decision 063: An agent runs at most eight tests at once

Status: accepted on 17 December 2026. It closes the R5 follow-up of the
Resources plan (`docs/plans/active/resources.md`, retired; in Git history at `e0b660ac`; what
remains is in the [backlog](../plans/backlog.md#open-work)) and amends the live output guard of the
[outputs collection](../system/contracts/outputs-collection.md#live-output-guard) contract and
[admission](../system/contracts/resources.md#one-capacity-authority). Behaviour:
`agent/src/admission/policy.ts`, `agent/src/guard/service.ts`, `agent/src/installation/guard.ts`.

## Context

Every running test holds one output guard watch. The guard scans each watch every 250 ms, two scans
at a time; a watch that gets no fresh scan within 2 s of registering is stopped `artifact_incomplete`,
and after its first one it survives 30 s of stale scans (decision 052). Admission allowed up to 64
runs (`maxConcurrent` ≤ 64) and the guard 64 watches. The
[measurement](../evidence/guard-freshness-7e3f0534/README.md) shows what that costs at the agent's
`cpus: 1` with the default four-thread pool. Scan age, start to start, p99 in seconds over two runs,
or watches never scanned (so wrongly stopped):

| Watches | Load          | 1 CPU          | 2 CPUs         |
| ------- | ------------- | -------------- | -------------- |
| 2       | saturate      | 0.77–1.71      | 0.81–1.19      |
| 2       | oversubscribe | 2 never fresh  | 2 never fresh  |
| 8       | none          | 0.46–0.54      | 0.42–0.59      |
| 8       | saturate      | 1.22–1.40      | 0.70–2.02      |
| 8       | oversubscribe | 8 never fresh  | 8 never fresh  |
| 64      | none          | 1.61           | 1.39–1.96      |
| 64      | saturate      | 42–50 of 64    | 34–50 of 64    |
| 64      | oversubscribe | 64 never fresh | 64 never fresh |

Across pools 4, 8 and 16 the 2-CPU runs give 8 saturated watches 0.70–2.02 s (most at or under
1.23 s) and 64 saturated watches 24–50 never fresh. 64 full-tree scans cost about 1 s even with no
other load, and when staging and collection oversubscribe the thread pool, scans queue behind them.

## Decision

- **Eight runs at once per agent**, whatever `maxConcurrent` allows (`MAX_CONCURRENT_RUNS`).
  Admission counts every charged reservation, so a ninth run defers with the existing `concurrency`
  reason before staging and is admitted when one of the eight finishes. Nothing starts and then fails.
- **The agent reports what it enforces**: `CapacityObservation.maxConcurrent` is min(configured, 8),
  so the backend does not offer runs that would only wait. The setting's bound (1–64) is unchanged.
- **Recovered work always reattaches.** Work holding a create claim registers as `recovered` and the
  guard takes it up to 64, the most charged runs an earlier version could leave. Those charges count,
  so new launches wait until fewer than eight are running.
- **The guard keeps a backstop.** It refuses a new (unclaimed) watch once eight are registered. Only a
  watch still closing after its run's release can reach it; the launch then defers `concurrency`,
  unstarted and still charged, and retries on the next pass instead of being stopped.

The reason is `concurrency`, not `runtime_busy`: `runtime_busy` is the idle-sensor deferral the
backend shows as `host_busy`, which would blame the host. `concurrency` is the existing reason for a
full run count and reads as `budget_unavailable` in the run queue.

## Rejected

- **Two CPUs for the agent service**: measured; it fixes neither 64 watches under load nor any
  oversubscribed case, and adds a CPU to every installation.
- **Cheaper scans** (fewer full trees per interval): deferred. Under decision 061's draft the ECS and
  Kubernetes providers will rely on platform storage limits, so this would help only the Docker provider.
- **A larger thread pool or a reserved scan slot**: measured under R5; no change at 1 CPU.
- **Keep 64 and document the risk**: a watch never scanned is stopped `artifact_incomplete`, so a busy
  agent would fail runs that did nothing wrong.
- **`runtime_busy` as the reason**: misattributes the wait to the host (above).

## Consequences

- User-visible: one agent runs at most 8 tests at once; others wait in the queue, shown as waiting
  for a run slot, instead of risking a wrongful `artifact_incomplete` stop. An installation with
  `maxConcurrent` above 8 keeps its setting; 8 is effective and shown as such.
- An installation upgraded with more than eight runs in flight finishes them all; new runs wait.
- Oversubscribed staging and collection could starve even two watches; the amendment paces them.

## Amendment, 17 December 2026: paced staging and collection; the cap stays 8

Staging and collection file operations now share two of libuv's four threads (`agent/src/io-pacing/`,
`PACED_IO_TASKS`); the guard's scans and every close are unpaced, so a scan waits behind at most two of
them. A permit returns when its operation settles or its owner stops. Measured at 1 CPU
([evidence](../evidence/guard-pacing-921eedb0/README.md)): oversubscribed load no longer starves 8 or 16
watches (before: all never fresh), but p99 scan age still exceeds the 1 s gate at 8 watches
oversubscribed (1.41–1.42 s) and at 16 under load (1.20–1.51 s); 32 oversubscribed and 64 saturated leave some never fresh.
At one CPU the limit is CPU, as R5 found: `MAX_CONCURRENT_RUNS` stays 8; cheaper scans come next.
