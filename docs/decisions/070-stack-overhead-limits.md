# Decision 070: Limits for the stack's overhead against bare k6

Status: accepted on 18 December 2026; built for 3.1.0 as a report-only verdict (the job fails on
a limit not met; delivery does not wait for it). It sets the target the
`qualification/overhead` job ([harness](../../tools/qualification/native-application/overhead/CONTEXT.md),
[verification](../engineering/verification.md#resource-qualification)) has run without.

## Context

`qualification/overhead` runs the same exported script through the product and through stock k6 on
the same engine image and limits, in six ABBA pairs per architecture, and reports the medians of the
pairs. It has no target. The 3.0.0 release measured it for the first time (qualification runs
50078897681 and 50115989847), product against bare:

| Measure                         | 3.0.0 medians                 | Limit           |
| ------------------------------- | ----------------------------- | --------------- |
| Engine wall (duration)          | +5–7%                         | at most +10%    |
| Start to result (turnaround)    | +5–8 s                        | at most +10 s   |
| k6 CPU                          | 4.5–5.6 against 2.3–2.8 CPU-s | at most 2.3×    |
| k6 peak memory (product engine) | 95–96 against 18 MiB          | at most 128 MiB |

## Decision

- **The four limits above apply to the medians** the harness already computes; each is a pass or
  fail on its own, per architecture.
- **The 3.0.0 runs are the baseline.** Their reports are kept as the reference the limits were set
  from, and later reports show the change against them.
- **Report-only for one release, then required.** The next release reports pass or fail without
  blocking delivery; from the release after it, a failed limit fails the job and delivery waits for
  it, as for `telemetry`.

## Rejected

- **No target** (today): a regression in the stack's cost would ship unnoticed.
- **Required at once**: one more release of data shows whether the limits hold on hosted runners
  before they can block a release.
- **Limits tight to the 3.0.0 figures**: hosted-runner noise would fail releases that did not
  regress; the margins allow for it.

## Consequences

- The harness reports `target` and a verdict instead of null; the public report gains the limits.
- [Verification](../engineering/verification.md) and the release job list change when it becomes
  required.
- Latency percentiles, arrival-rate, long and parallel runs stay unmeasured.
