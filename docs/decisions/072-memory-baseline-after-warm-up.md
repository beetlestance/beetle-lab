# Decision 072: The repeated-memory baseline is trial 1

Status: accepted on 18 December 2026. It amends the `repeated-memory` release profile
(`tools/qualification/native-application/bounded-load/memory.ts`, its
[CONTEXT](../../tools/qualification/native-application/bounded-load/CONTEXT.md)) and applies to
`repeated-memory-postgres`, which shares it.

## Context

The profile runs four identical trials and compared the backend's and agent's final 8-second median
summed RSS in trial 0 with trial 3, allowing 8 MiB of growth. Trial 0 is already the warm-up for
latency: it meets unoptimised code and cold caches. 2.4.0 passed with 7.5 MiB; 3.0.0 measured
8.5 MiB on amd64 and missed on each architecture once. Sixteen local trials
([evidence](../evidence/memory-warmup-0624f344/README.md)) show the growth shrinking every trial
(+2.4 MiB per trial early, +0.2 late), a flat live heap after forced collection, and compiled code
as almost all the heap growth. Trial 0 → 1 is the largest step in every run.

## Decision

Growth is measured from trial 1 to trial 3. Trial 0 is held to neither the latency limit nor the
memory baseline. The 8 MiB limit, the no-forced-collection rule, the largest-process ceiling and
the container ceilings are unchanged. The result names `growthScope: 'trial-1-to-trial-3'`.

## Rejected

- **Raise the limit.** It would hide a slow real leak as well as warm-up.
- **Six to eight trials gated on the late slope.** Separates leak from warm-up best but adds about
  ten minutes to every release; kept as the next step if trial 1 proves noisy too.
- **Rerun until it passes.** Picks a lucky run and proves nothing.

## Consequences

Two trials of growth are measured instead of three, so a leak must grow faster to fail: 8 MiB over
two runs rather than three. Finite trials still do not establish leak freedom.
