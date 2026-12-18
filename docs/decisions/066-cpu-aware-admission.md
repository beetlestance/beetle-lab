# Decision 066: Admission counts each run's estimated CPU

Status: accepted on 18 December 2026; built on 18 December 2026 (see Built below). It extends [decision 063](063-eight-runs-per-agent.md)
and its amendment, and [admission](../system/contracts/resources.md#one-capacity-authority).

## Context

Admission charges each run's CPU reservation against the runtime pool, but that reservation comes
from the organisation cap, the execution policy and the suite's last three runs
([decision 036](036-organisation-capacity.md)), not from what the run will do. The agent's own share
per run (an output guard watch, staging and collection on the agent service's one CPU) is not
counted at all; it is bounded only by the eight-run cap, because at one CPU the guard's scans are
CPU-bound ([guard pacing](../evidence/guard-pacing-921eedb0/README.md)). The targets under test run
elsewhere, so a run's cost is mostly its k6 process and the stack around it. The 3.0.0 qualification
overhead reports (runs 50078897681 and 50115989847; medians of product against bare k6 on the same
image and limits) put that stack cost at:

| Measure         | Product against bare k6                  |
| --------------- | ---------------------------------------- |
| Engine wall     | +5–7%                                    |
| Start to result | +5–8 s                                   |
| k6 CPU          | 4.5–5.6 against 2.3–2.8 CPU-s (about 2×) |
| k6 peak memory  | 95–96 against 18 MiB (about 5×)          |

## Decision

- **Estimate from the input.** Each run's CPU need is estimated from its input (VUs or arrival
  rate, duration and script) using the measured stack cost, not bare k6 figures, plus the guard's
  cost for one more watch.
- **Admit against the agent's CPUs.** A run whose estimate does not fit beside the runs already
  admitted waits in the queue until it does; it is never started short of CPU.
- **The wait is visible.** The queue shows that the run waits for CPU, distinct from waiting for a
  run slot (`concurrency`).
- **Eight stays the upper bound.** `MAX_CONCURRENT_RUNS` remains 8 until measurements back the
  estimate; raising it still needs cheaper guard scans.
- **A run that fails anyway fails with its reason.** On a shared host other tenants can still take
  CPU the agent reserved; such a run ends with the reason it failed and is not retried or resumed
  ([decision 050](050-retry-is-a-new-run.md)).

## Rejected

- **Count runs only**: eight light runs fit one CPU, eight heavy ones do not.
- **Bare k6 figures as the estimate**: they understate CPU by about half and memory by about 5×.
- **Retry a run starved of CPU**: a resumed or repeated run skews its results; a new run is the retry.

## Consequences

- The estimate model, its calibration runs and the queue reason's name are set by the plan.
- Under-estimates show up as runs failing for lack of CPU, which release measurements must check
  before the cap can move.

## Built, 18 December 2026

The [CPU estimate](../system/contracts/resources.md#one-capacity-authority) is the run's declared CPU limit
against the runtime pool plus 125 m per guard watch against the agent's 1000 m
(`agent/src/admission/cpu-estimate.ts`). VUs and arrival rate do not lower it until calibration runs
back a per-VU figure. A run short of either waits `cpu_unavailable`, shown in the run queue
(metadata migration 055). At one agent CPU eight watches fit exactly, so the cap binds first.
