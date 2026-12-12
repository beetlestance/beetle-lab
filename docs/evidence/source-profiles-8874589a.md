# Conformance and source profiles at 8874589a

Hosted records for build `8874589a` (source CI run 48291382699), moved here from the
backlog when the work closed. Run numbers are GitHub Actions runs of `ci.yml` in
beetlestance/beetle-lab.

## Conformance

The intermittent `engine-executors` failures came from scenario ends with
`gracefulStop: 0s`. The runtime aborted the test (k6 exit 108, fixed in `46339838`) and
then counted a request cut off at the end as an attempt with an unknown check
(inconclusive, fixed in `8874589a`).

| Build                   | Runs                                  | Result                                                                                                  |
| ----------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `04604f95`              | 48286274325                           | passed                                                                                                  |
| `8874589a`              | 48296297980, 48478702846, 48481047308 | passed                                                                                                  |
| `8874589a`, local arm64 | 10 executors runs                     | 9 passed; the tenth stopped on a 3-second harness read timeout while polling the run, not on the engine |

## Source profiles (hosted AMD64)

| Profile                                     | Run         | Result                                                                                           |
| ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------ |
| long-stream                                 | 48301001636 | passed                                                                                           |
| repeated-memory                             | 48299040559 | passed                                                                                           |
| repeated-memory                             | 48296304455 | missed: warm-up p95 314 ms over 250 ms, agent RSS +2.3 MB over zero                              |
| telemetry                                   | 48296317888 | passed                                                                                           |
| telemetry, harness `1b819566`               | 48287986837 | failed on the numeric-final version 4 assertion (`bounded-load/numeric.ts`); `eb802e24` fixed it |
| native filesystem stall, harness `56892373` | 48491951390 | passed                                                                                           |

The harnesses needed fixes for decision 036 (pool from the measured share) and
numeric-final version 5. Repeated-memory's target is marginal on hosted runners.

In the stall profile (`disk/stall.ts`, a suspended device-mapper data volume) the stalled
write failed, the metadata worker reported `progress_timeout` while suspended, the
backend exited 1 only after the device resumed, and the replayed request created exactly
one workspace.

## Not covered

Release acceptance on the integrated build, and amd64 native runs of the stall profile
beyond the hosted runner above.
