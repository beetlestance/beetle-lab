# Stack overhead against bare k6

Report-only release measurement: how much slower and costlier one run is through the
product (public API, agent supervision, wrapper, live metrics, telemetry, collection)
than the same script run by stock k6, judged against decision 070's limits (`limits.ts`).

`run.ts BUNDLE OUTPUT [CONTEXT]` installs the packaged images with Compose
(`load/candidate.ts`), swaps the target for a fixed 10 ms responder (`target.ts`), saves
telemetry's fixture (4 VUs x 1000 iterations, one readiness request) and exports it
through the product's own standalone export (`session.ts`). Then 14 trials on one host
(`aggregate.ts` `modes`): a product and a bare warm-up, then six ABBA pairs.

- Product (`product.ts`): `createRun` with the installed defaults; the new engine container
  is found by installation label and inspected before the reaper can remove it.
- Bare (`bare.ts`): `docker run` of the same engine image ID with `k6 run -` on the
  exported script, the first product run's CPU/memory/swap/PID limits, the target network,
  user 1000, read-only root and no capabilities. The summary file goes to a tmpfs.
- Every trial must send exactly 1 readiness and 4000 work requests, exit 0, and keep the
  same image, network and limits; any difference fails the whole measurement.

Metrics per trial: engine wall (Docker `StartedAt` to `FinishedAt`), turnaround (create to
settled run, or `docker run` to exit), engine CPU and peak memory, and the summed CPU of
frontend, backend and agent over the trial window (`usage.ts`, one-shot Docker stats each
second, outside the containers). Engine CPU is the largest cumulative reading, so it
misses up to the last second; unknown samples stay null.

Aggregate: per pair `product/bare - 1`, `product - bare` and the product value; the median
over six pairs, with min and max, so one noisy pair cannot move it (telemetry's sum-ratio kept
for comparison); warm-ups excluded. The idle stack during bare trials is `short-control`'s cost.
Limits (decision 070, per median and architecture; equal meets): engine wall ≤ +10%,
turnaround ≤ +10 s, engine CPU ≤ 2.3×, product engine peak memory ≤ 128 MiB; a null median is
`unknown`, never met. `target` holds limits and 3.0.0 baseline; `verdict` each median and `notMet`.

`public.ts` revalidates the private outcome, recomputes the aggregate and writes the closed
`beetle-stack-overhead` report (version 2): `passed`, `checks-failed` (facts and `limitsNotMet`
published, exit 1) or `failed` (a fixed code only). `cleanup.ts` removes labelled bare
containers, then runs `cold/cleanup.ts`. CI: `qualification/overhead` (`qualify-overhead.yml`,
amd64/arm64), report-only for 3.1.0 (delivery does not need it); required from the release after
one passing release. Not measured: latency percentiles, arrival-rate, longer or parallel runs.
