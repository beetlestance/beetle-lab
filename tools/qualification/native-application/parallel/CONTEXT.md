# Native shared-pool admission qualification

run.ts BUNDLE NEW_ABSOLUTE_OUTPUT [CONTEXT] [shared|isolated].
Qualified source archive only. Decision 036: the CPU/memory share is measured;
PID 256 and concurrency 2 stay fixed. Each organisation's cap is set to half the
share, so a first run (no history) holds exactly that cap, stored on the run.
Each suite targets its own alias of the one synthetic target (no same_target hold).
Shared: the third run's advisory reason stays null (not target, cap or isolation;
the advisory omits occupancy). Isolated: the second run reports isolated. Failures keep only a fixed parallel source location,
plus a settlement timeout's closed run/queue enums (conformance/stalled.ts).
Fresh project/profile; at most two retained executions. Shared adds a third
queued request then cancels it before any third target request/container.
Two organisations retain distinct suite/config/run identities. Same public SDK.
Require simultaneous physical work for shared mode, or queued second run until
isolated original stops; exact 40 requests each, once-only readiness. No mutation retries.
Outer 600 s; explicit1024-request fixture allowance. Bounded public polls and target counts; no user installation or real targets.
Independent cold/cleanup.ts must follow normal teardown. Evidence private.
Does not establish all crash races, actual RSS or idle/thermal sensor readiness.
