# Decision 036: Organisation capacity replaces per-run budgets

Status: accepted. Recorded on 25 November 2026. Amends
[resources](../system/contracts/resources.md), [installation](../system/contracts/installation.md)
(starter policy) and the settings inheritance in
[Organisations and workspaces](../../site/src/content/docs/concepts/workspaces.md).

## Decision

Capacity is set the way Docker sets it: one machine share, divided into organisation
caps. Nobody sets a CPU or memory budget for a workspace, suite or run.

| Level                          | Configured                                 | Default                                                                                                 |
| ------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Installation                   | Machine share Beetle may use (CPU, memory) | The measured Docker capacity minus the control reserve and headroom (today's informational `poolLimit`) |
| Organisation                   | CPU cap, memory cap                        | Equal to the installation share; editable, never above it                                               |
| Workspace, suite revision, run | Nothing for CPU or memory                  | —                                                                                                       |

The run's `executionPolicy` (`parallel` or `isolated`) is unchanged and stays the only
choice a run makes about sharing.

### Per-run caps are computed, not configured

Every run still gets hard Docker limits, because a runaway k6 (the VU growth that ended
Pratilipi run d53344ee) must not take memory from other runs. Beetle computes them when
it accepts the run and stores them on the run as today:

- **Isolated:** the whole organisation cap. It still waits until nothing is charged, as
  today.
- **Parallel, with history:** sized from the same suite's last three completed runs, using
  the measured k6 CPU rate and peak memory already recorded since commit 014aeeef:
  memory = 1.5 × highest peak, CPU = 1.25 × highest active rate, then rounded up to 250
  millicores and 64 MiB, within the organisation cap.
- **Parallel, no usable history** (first run, or the last run was flagged short of CPU or
  out of memory): the whole organisation cap, still started as a parallel run.

### When parallel runs may start together

A parallel run starts only when all of these hold; otherwise it waits with a named reason:

1. Its computed caps fit in the organisation cap beside that organisation's charged runs.
2. They fit in the installation share beside all charged runs (today's admission rule).
3. No charged run aims at the same target host and port. Two runs against one service
   skew each other at the service even when k6 has room, so this is never allowed.
4. No isolated run is charged (unchanged).

### What stays

- Time limit, processes and output per run remain installation safety limits, not
  inherited settings. The time limit defaults to the load plan's length plus a fixed
  margin, within the installation maximum.
- Retention keeps its installation → organisation → workspace inheritance.
- Each accepted run stores the caps it actually got, so results and comparisons stay
  honest about what k6 had.

## Why

- Per-run budgets ask for numbers users cannot know. Pratilipi needed 2 CPUs, learnt
  from a failed run, then fixed by a ceiling-then-override edit at two levels.
- The service under test is outside Beetle's control, so a precise k6 budget adds little.
  What matters is that k6 has enough and runs do not disturb each other.

## Consequences

- Settings API: the default budget fields and per-run ceilings are removed from every
  level; organisations gain `capacity.cpuMillis` and `capacity.memoryBytes`; the
  installation gains the machine share (detected, editable). Refused values follow the
  existing rule: out of range is refused, never clamped.
- Run request: `budget` is optional; its CPU and memory are accepted for older clients but
  ignored, and the run stores the computed caps. Its other limits apply until they move.
- Migration: queued or finished runs keep their stored budgets. A fresh install measures
  the share; an existing one applies it with the offline `--share auto` capacity change,
  which also lowers the engine minimum budget to one step (250 m, 64 MiB).
- The agent-offer budget field stays, filled with the computed caps; agent admission and
  Docker limits are unchanged. The skill drops budget guidance.

Not decided: the 1.5 and 1.25 factors (to check against existing history) and splitting
an organisation's cap between workspaces.
