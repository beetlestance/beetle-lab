# Runtime reaper
Entry: index.ts. Started by bootstrap after the scheduler; never in reconcile mode.
Every 60 s (≤16 attempts, 30 s budget) lists this installation's exited/created
containers and live-mailbox volumes; labels only nominate an attempt.
Removal needs Journal facts: admission released and settled with the same intent,
delivery or absence closure, a released reservation with runtimeId/specDigest, no
Supervisor actor and the shared cleanup lease. Deletion is `removeRetained`
(force=false, exact labels, in-use volumes refused). Output files are untouched.
Failures are counted and retried next pass. Owning decision: docs/decisions/039.
Focused checks: agent/test/runtime-reaper and backends/docker/retained.
