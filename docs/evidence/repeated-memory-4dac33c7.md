# Repeated memory rerun at 4dac33c7

Rerun of the hosted amd64 repeated-memory profile on the images of source CI run
48726112362 (`4dac33c7`), with harness `c5e43443`: the warm-up trial no longer counts
toward the 250 ms latency limit and still sets the memory baseline. Run 48738564054
(`ci.yml`, beetlestance/beetle-lab), 11 December 2026. The first attempt is in
[release acceptance at 4dac33c7](release-acceptance-4dac33c7.md).

| Trial       | p95    | Live p95 | Backend RSS | Agent RSS |
| ----------- | ------ | -------- | ----------- | --------- |
| 1 (warm-up) | 145 ms | 163 ms   | 156.2 MiB   | 139.7 MiB |
| 2           | 62 ms  | 69 ms    | 158.8 MiB   | 140.7 MiB |
| 3           | 77 ms  | 88 ms    | 160.6 MiB   | 135.1 MiB |
| 4           | 85 ms  | 124 ms   | 161.1 MiB   | 132.7 MiB |

Result: missed. Latency met the limit in every trial, including the warm-up. Agent RSS
fell 7.0 MiB; backend RSS grew 4.8 MiB against a growth limit of zero.

Across the three hosted runs of this profile the backend's warm-up-to-final change was
−4.6 MiB (first attempt) and +4.8 MiB (this run), and the agent's +2.3 MB (`8874589a`),
−5.0 MiB and −7.0 MiB: a spread of about ±5 MiB on a ~160 MiB summed RSS from four
finite trials. The profile cannot separate a slow leak from garbage-collection timing at
that size; the CONTEXT note already states that finite evidence does not establish leak
freedom.
