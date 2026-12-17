# Decision 065: A worker container rebuilds a stopped run's chart

Status: accepted on 18 December 2026; not built. It closes the open choice in the backlog's
"Stopped runs" row and the options of the [stopped archive](../evidence/stopped-archive-709c353d/README.md)
measurement. Current behaviour: `recoverStoppedObservation` in `agent/src/installation/stopped-history.ts`.

## Context

When a run stops early, the agent reads its partial metric archive (`metric-windows.ndjson`,
`metric-index.ndjson` and the two checkpoint slots), verifies every record and both SHA-256 extents,
encodes the chart history and hands it to the backend, which checks it before storing it. Near the
256 MiB archive bound an idle 1-CPU agent does this in 4.7–8.3 s, under 190 MiB RSS. With four
CPU-bound siblings in the agent container both reads missed the 30 s deadline, so the run kept no
stopped history, and each ~1 MiB record held the agent's event loop for 0.06–0.3 s. The agent's one
CPU also serves the output guard, whose scans already limit it to eight runs
([decision 063](063-eight-runs-per-agent.md)).

## Decision

- **The agent ships, it does not rebuild.** For a stopped run the agent delivers the raw partial
  metric files with the run's output. It no longer parses or verifies the archive to build a chart.
- **A worker container next to the backend rebuilds the chart.** It verifies the archive and builds
  the stopped run's chart history under its own queue, CPU and memory limits, so the work neither
  competes with the agent's guard nor blocks the backend's request handling.
- **Failure is recorded, not retried.** If the worker cannot rebuild the chart (archive invalid,
  limit or deadline exceeded), the stopped result keeps the reason. Nothing retries or resumes the
  work; a user who wants the measurement starts a new run, as for any retry
  ([decision 050](050-retry-is-a-new-run.md)).
- **No resume of the run itself.** A stopped, cancelled or failed run is never resumed: a gap inside
  a run would skew its timing and results.

## Rejected

- **Accept and document the deadline miss**: history from a large stopped run on a busy agent would
  still be lost without a reason.
- **Reserve agent CPU for the read and record a reason on failure**: chosen first on the same day,
  then superseded by this record; it still spends the agent's one CPU on chart work.
- **A byte- or CPU-scaled deadline, a later retry, cheaper verification, a second agent CPU**: each
  keeps the work on the agent, and a retry adds state for work that may fail the same way.

## Consequences

- A new container in the Compose topology with its own limits; the queue size, limits, the reason
  codes and how raw files reach the worker are set by the plan and its measurements.
- The agent's stopped-history read and its 30 s deadline go away once the worker is built.
- A release case for a near-256 MiB stopped archive becomes possible against the worker's limits
  instead of the agent's fixed 128 MiB pool.
