# Hosted release acceptance at 4dac33c7

Hosted source profiles for the integrated build `4dac33c7`, run on 11 December 2026
against the images retained by source CI run 48726112362 (`prepare_rewrite_delivery`,
nothing published). Run numbers are GitHub Actions runs of `ci.yml` in
beetlestance/beetle-lab. The build includes decisions 034–040, settings reads that do
not depend on live capacity, the agent-runtime restart, the closed row-validation paths
and the stopped-history fault tests.

| Profile (amd64)            | Run         | Result |
| -------------------------- | ----------- | ------ |
| Source CI, images retained | 48726112362 | passed |
| conformance                | 48727600763 | passed |
| long-stream                | 48727612725 | passed |
| telemetry                  | 48727636557 | passed |
| native filesystem stall    | 48727647371 | passed |
| repeated-memory            | 48727625342 | missed |

## Repeated memory

Four finite runs, each followed by 32 s idle; the gate is p95 at most 250 ms and no
resident-memory growth from the first trial to the last.

| Trial       | p95    | Live p95 | Backend RSS | Agent RSS |
| ----------- | ------ | -------- | ----------- | --------- |
| 1 (warm-up) | 216 ms | 304 ms   | 157.4 MiB   | 139.7 MiB |
| 2           | 61 ms  | 107 ms   | 159.7 MiB   | 136.2 MiB |
| 3           | 86 ms  | 124 ms   | 161.3 MiB   | 136.7 MiB |
| 4           | 116 ms | 164 ms   | 152.8 MiB   | 134.7 MiB |

Memory met its target: backend RSS fell 4.6 MiB and agent RSS 5.0 MiB. The miss is the
first trial's live p95 (304 ms), the same warm-up effect recorded at `8874589a` (314 ms,
run 48296304455); later trials stay well under the limit. Repeated-memory's latency
target remains marginal on hosted runners.

## Not covered

Arm64 hosted profiles, the published-release qualification profiles (they need a
published installer release) and publication itself.
