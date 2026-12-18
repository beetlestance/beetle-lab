# Output guard

The public contract is `index.ts`; the watch-service implementation is
`OutputGuardService` in `service.ts`. The composition root binds the actual
filesystem scanner through its constructor seam.

`bounds.ts` captures bounded data properties, copies scopes through the public
control protocol helper, and retains immutable RuntimePlan handles. `watch.ts`
owns each initial result, stop original and cached draining close.

The service owns two original scans and refuses a new registration once 64 exist
(`MAX_GUARD_WATCHES`, a backstop the launch path defers on; admission's CPU queue keeps new
work below it), so `recovered` work with a create claim always reattaches (decision 063). Scans are never paced:
staging and collection share two threads (`io-pacing/`), leaving the scans the other two. A completion
pump rotates over registrations without a pending queue; busy retries back off.
The independent watchdog uses registration time and the TTL until the first complete
sample. After it, a sample older than the TTL leaves the watch unmeasured but running:
only `stallGraceMs` (30 s) after the last fresh scan's start does it request
`artifact_incomplete` (decision 052). The next fresh sample still enforces both limits
before it renews. Unknown samples never renew freshness.
A well-formed sample budget that expires before scanner dispatch is `deadline`,
not malformed input: it grants no scan/freshness and leaves the same TTL in force.
`status().oldestScanAgeMs` is the stalest open watch's age since its last fresh scan start
(or registration), exported as `beetle.agent.guard.oldest_scan_age`; null with none.

Close fences callbacks and drains original scan/stop promises. Failed scanner
cleanup or stop rejection retains the registration and refuses clean shutdown.
Acknowledged stop intent and successful watch close do not certify runtime exit.

Focused checks: `npx --no-install vitest run agent/test/guard --maxWorkers=1`,
`npx --no-install eslint agent/src/guard agent/test/guard`, and
`npx --no-install tsc -p tsconfig.node.json --noEmit`.
See `docs/system/contracts/outputs-collection.md` for limits and qualification requirements.

Limits: per scan 256 entries, depth 8, 2048 filesystem calls, 512-byte relative paths
(`agent/src/staging/output-tree.ts`, `output-budget.ts`). Interval 250 ms (50–5000),
TTL 2000 ms (100–300000, above interval), stall grace 30000 ms (100–300000, at least the TTL),
sample timeout 1000 ms (100–30000).

Scan cost: each scan stats every entry (growth is measured every interval) but replays a directory's
listing while the directory is provably unchanged and quiet for 2 s (`staging/output-cache.ts`, listings
at most 2 s old, 64 output directories kept); this drops the per-entry directory read and second stat,
not any limit or the interval.
