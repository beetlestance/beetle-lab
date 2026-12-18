# Repeated-memory warm-up at 0624f344

Measured on 18 December 2026 for [decision 072](../../decisions/072-memory-baseline-after-warm-up.md).
Images: the qualified arm64 archives of CI run 50140084133 (commit 0624f344), on local Docker
Desktop, not hosted amd64. Each trial is the gate's own: 4 VUs × 100 iterations, 32 s post-idle,
median summed RSS over the final 8 s, no forced garbage collection. A local copy of the harness
ran 16 trials instead of 4 and read `process.memoryUsage()` between sampling windows.

## Hosted results that prompted it

Backend tail medians in MiB over trials 0–3 of release run 50143384994 (amd64):

| Version | Trials 0–3                    | Growth 0→3 | Growth 1→3 |
| ------- | ----------------------------- | ---------- | ---------- |
| 2.4.0   | 150.8 / 153.8 / 156.8 / 158.3 | 7.5        | 4.5        |
| 3.0.0   | 153.8 / 157.5 / 160.6 / 162.4 | 8.5        | 4.9        |

## Sixteen trials, no forced collection

Backend tail RSS in MiB, trials 0–15: 146.6, 156.3, 159.5, 161.1, 161.2, 162.4, 164.5, 164.4,
164.8, 165.4, 166.9, 167.1, 167.2, 167.5, 168.0, 167.9. Growth per trial falls from +2.4 MiB
(trials 1→3) to +0.74 (3→8), +0.44 (8→15) and +0.2 (11→15). Trial 0 alone ranged 143.9–153.9 MiB
across five runs; the 0→1 step was the largest in every run, up to 10 MiB.

## Sixteen trials, forced collection between trials

Live backend heap after collection, MiB: main 29.47 (t0), 31.27 (t3), 32.04 (t8), 32.36 (t15);
metadata worker 15.05, 16.47, 16.92, 17.07. Over the last seven trials the main heap grows about
30 KB per trial. Memory outside the JavaScript heaps stays about 70–73 MiB with no trend.

A heap snapshot diff of trials 3→15 grows 1,215 KiB, of which 1,076 KiB is compiled code; no Map,
Set, closure or string count grows with the run count. Every in-memory collection added since 2.4.0
is bounded. The growth is warm-up (compiled code and heap sizing), not retained run state.
