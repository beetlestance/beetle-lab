# Bounded cardinality and repeated memory

Four sequential 4VU x100 iterations,150 ms waits,three reused live-reader sessions.
Each 8 MiB output budget fits the unchanged stock pool with history retained.
Synthetic boundedURL target:400work requests pertrial,unexpected routes refuse.
Final artifacts retain existing digest/extent/read caps and numeric oracles.
Each trial observes fixed 32 s post-idle using four 8 s idle windows. Final 8 s median
summed processRSS compares trial1 to trial3 for backend/agent (decision 072): growth <= 8 MiB (hosted runs swing about ±5 MiB from GC timing).
Every loaded API p95 after the warm-up trial <=250 ms; the warm-up trial meets a cold stack and is held to neither (decision 072). Target misses remain failed with measured facts.
Control container IDs/start times/restart counts and installation settings stay
unchanged. No forcedGC,restarts,purge or pool increase. Ledger verifies four held
8 MiB output plus 64 KiB cleanup allocations and released execution before normal cleanup. Summed RSS can
count shared pages repeatedly, so it has only a wire bound (../rss/CONTEXT.md), not the 256 MiB
ceiling; the largest process and cgroup usage carry the ceiling. Finite evidence does not establish leak freedom.
`repeated-memory` reuses qualified archives on hosted amd64 and arm64, with distinct
harness/runtimeSHAs and independently checked cleanup. No runtime image changes.
Outer 600 s,each run<=60 s,RSSobserver existing 120 s/128point bound unchanged.
Copy release (decision 057): each createRun samples its queue (no `output_unavailable` wait),
then custody settles and checks every run's release offline (../copy-release/CONTEXT.md).
Phases end memory-facts -> custody -> copy-release -> memory-target (memory-facts revalidates the trials); a pass is published only in `memory-target`
(conformance/outcome.ts), and a failure names its phase plus closed copy-release counts. A trial error
without a completed trial, or any later error, publishes its parity source site (`failure ??=`);
an observer error after a completed trial stays the reported one.
`repeated-memory-postgres` (plan P7, report only in release.yml): the same run with a fourth argument
`postgres`; the backend's metadata is in a task-owned PostgreSQL container (../external-postgres/metadata.ts)
and custody and copy release read the backend's rows there.
