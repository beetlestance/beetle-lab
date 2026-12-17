# Historical records and evidence

The working set no longer contains chronological rewrite task reports. Their
complete contents, failed trials and links are preserved at immutable revision
`4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc` before this cleanup. These records are historical evidence, not
current status; use the [backlog](../plans/backlog.md) for open work and supported limitations.

| Record                                                | Immutable source                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verification reports                                  | [Full directory](https://github.com/beetlestance/beetle-lab/tree/4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc/docs/verification)                                |
| Original work packages, estimates and execution plans | [Execution archive](https://github.com/beetlestance/beetle-lab/tree/4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc/docs/execution)                                |
| Retired live/restart smoke programs                   | [Native application tools](https://github.com/beetlestance/beetle-lab/tree/4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc/tools/qualification/native-application) |
| Previous closeout claims, including their limitations | [Historical closeout](https://github.com/beetlestance/beetle-lab/blob/4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc/docs/verification/qualification-closeout.md) |

## Current records

| Record                                                                     | Scope                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Acceptance ledger](acceptance-ledger.md)                                  | Acceptance IDs and the evidence for each; an inventory, not a release certificate                                                                                                                                                  |
| [Feature inventory](legacy-features.md)                                    | The 36 product IDs the rewrite must keep                                                                                                                                                                                           |
| [Audit corrections](audit-corrections.md)                                  | Local source evidence for the 17 November 2026 audit fixes                                                                                                                                                                         |
| [Release readiness at a646d39a](release-readiness-a646d39a.md)             | Corrections still awaiting release acceptance                                                                                                                                                                                      |
| [Row-validation audit](row-validation-audit.md)                            | How each metadata table is checked on read                                                                                                                                                                                         |
| [Conformance and source profiles at 8874589a](source-profiles-8874589a.md) | Hosted conformance, long-stream, memory, telemetry and storage-stall runs                                                                                                                                                          |
| [Hosted release acceptance at 4dac33c7](release-acceptance-4dac33c7.md)    | Conformance, long-stream, telemetry and stall passed; repeated-memory missed on warm-up latency                                                                                                                                    |
| [Repeated memory rerun at 4dac33c7](repeated-memory-4dac33c7.md)           | Latency met after the warm-up change; backend RSS +4.8 MiB against a zero-growth limit                                                                                                                                             |
| [Hosted release acceptance at 9fdb0336](release-acceptance-9fdb0336.md)    | All hosted source profiles passed, repeated-memory included (8 MiB growth limit)                                                                                                                                                   |
| [Published release 2.0.1](release-2.0.1.md)                                | Source and published-release profiles passed; images and `v2.0.1` published                                                                                                                                                        |
| [Data move at 8874589a](move-data-8874589a.md)                             | `setup move-data`, upgrade and deletion on a local test installation                                                                                                                                                               |
| [Slow storage at acfd88df](slow-storage-acfd88df.md)                       | Injected fsync latency and a throttled Docker Desktop disk against the Journal and metadata workers; the [harness](slow-storage-acfd88df/README.md) and raw results                                                                |
| [Slow-storage behaviour at acfd88df](slow-storage-behaviour-acfd88df.md)   | Methods, and each storage owner's behaviour and visibility before decisions 041 and 042                                                                                                                                            |
| [Postgres P1 spike at c1504d8a](postgres-spike-c1504d8a/README.md)         | Statements per metadata operation, a synchronous `pg` bridge at 0.2, 1 and 3 ms, memory and drivers; the [harness](postgres-spike-c1504d8a/harness/) and raw results                                                               |
| [Guard freshness at 7e3f0534](guard-freshness-7e3f0534/README.md)          | Output guard scan age with 2, 8 and 64 watches under thread-pool load, pools of 4, 8 and 16, on the host and in a 1-CPU container; the [harness](guard-freshness-7e3f0534/harness/) and raw results                                |
| [Telemetry noise at d20e2490](telemetry-noise-d20e2490.md)                 | Telemetry walls and agent CPU-seconds in 2.2.1 and 2.4.0; root cause (VM got less CPU) and the chosen host calibration (decision 062)                                                                                              |
| [Stopped archive at 709c353d](stopped-archive-709c353d/README.md)          | Stopped-history recovery of near-256 MiB archives in a 1-CPU, 256 MiB container: 5–10 s and under 190 MiB RSS when idle, `deadline` with four CPU-bound siblings; the [harness](stopped-archive-709c353d/harness/) and raw results |

## Selected hosted records

| Source   | Record and scope                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4fabd9fa | [Main CI 43921220533](https://github.com/beetlestance/beetle-lab/actions/runs/43921220533): exact-source standard CI; no automatic legacy publication.                                                                    |
| 0a59a1f5 | [Cutover CI 43917595258](https://github.com/beetlestance/beetle-lab/actions/runs/43917595258): 11 required gates; the merged 4fabd9fa tree is identical.                                                                  |
| cf44e96a | [Native long observation 43883876529](https://github.com/beetlestance/beetle-lab/actions/runs/43883876529): AMD64 long-stream/final-drain proof; successful live-read p95 was 193.16 ms, with unavailable reads retained. |
| b48936d8 | [AMD telemetry 43877241094](https://github.com/beetlestance/beetle-lab/actions/runs/43877241094): qualifying component assembly, not a production off-mode or backend HTTP benchmark.                                     |

Local/private reports are not published hosted artifacts. Their observations must
remain labelled local until the corresponding hosted requirement has actual proof.
Reusing any record requires matching relevant code, dependency/build/configuration
inputs and platform. Earlier failures are not relabelled by later passes.

For an offline full clone, historical files are also available with `git show`,
for example `git show 4fabd9fa:docs/verification/long-stream.md`. No second checked-out
copy is required.
