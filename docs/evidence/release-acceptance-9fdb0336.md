# Hosted release acceptance at 9fdb0336

Hosted source profiles for `9fdb0336`, run on 11 December 2026 against the images
retained by source CI run 48740709063 (`prepare_rewrite_delivery`, nothing published).
Run numbers are GitHub Actions runs of `ci.yml` in beetlestance/beetle-lab. The build is
`4dac33c7` plus the repeated-memory harness changes: the warm-up trial sets the memory
baseline but not the latency result (`c5e43443`), and backend and agent RSS may each grow
at most 8 MiB from the warm-up to the fourth trial. The source runs cited by the
[`4dac33c7` records](release-acceptance-4dac33c7.md) were deleted; this record replaces
them.

| Profile                                   | Run         | Result |
| ----------------------------------------- | ----------- | ------ |
| Source CI, images retained (amd64, arm64) | 48740709063 | passed |
| conformance (amd64)                       | 48742227958 | passed |
| long-stream (amd64)                       | 48742241830 | passed |
| repeated-memory (amd64)                   | 48742254442 | passed |
| telemetry (amd64)                         | 48742268080 | passed |
| native filesystem stall (amd64)           | 48742281484 | passed |
| short-control (amd64 and arm64)           | 48742294674 | passed |

## Repeated memory

Four finite runs, each followed by 32 s idle. Limits: p95 and live p95 at most 250 ms in
trials 2–4; RSS growth from trial 1 to trial 4 at most 8 MiB per process. RSS is the
median of the last eight samples.

| Trial       | p95   | Live p95 | Backend RSS | Agent RSS |
| ----------- | ----- | -------- | ----------- | --------- |
| 1 (warm-up) | 60 ms | 137 ms   | 156.0 MiB   | 138.6 MiB |
| 2           | 42 ms | 43 ms    | 158.2 MiB   | 140.4 MiB |
| 3           | 36 ms | 48 ms    | 149.7 MiB   | 134.7 MiB |
| 4           | 44 ms | 51 ms    | 151.1 MiB   | 132.9 MiB |

Backend RSS fell 4.9 MiB and agent RSS 5.7 MiB. Every trial, the warm-up included, met
the latency limit. Four finite trials do not establish leak freedom.

## Not covered

The other source profiles on arm64 (only short-control exists there), the
published-release qualification profiles (they need a published installer release) and
publication itself.
