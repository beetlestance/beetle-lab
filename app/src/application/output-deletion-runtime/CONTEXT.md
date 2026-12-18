# Backend deletion and retirement driver

One sequential child alternates committed file progress and exact producer retirement.
Shares installed native files, metadata and actual gateway; no new pool or refunds.
Explicit fileOnly is isolated embedding; production requires real retirement wiring.
Before effects reserveControl must positively admit the original. Known capacity
refusal advances/defer. File discovery owns one intent/ordinal. Retirement discovery
buffers<=32 physical candidates with independent installation/upper/after cursor;
ACK-only pages advance and completed horizons wrap. Pending/transient replies defer;
cleaned persists the exact immutable ACK. Item refusals (file integrity/custody,
settlement conflict, `attempt_set_aside` from retirement or settlement, decision 064) set one
deletion aside until restart (a set-aside clearance signal releases attempt_set_aside ones). Others fence+notify.
Each turn's 30 s bound (`stallMs`) counts time since its last progress and includes
discovery; a turn past it is restarted from metadata, never failed (decision 042). An external store's
`unavailable` (decision 044) is not a failure either: the file keeps its phase, file turns back off
1 s doubling to 30 s, and absence is recorded only from a receipt proven by HEAD 404. Actual native result+settled,
gateway and metadata carrier originals remain owned through close. Failed worker
termination keeps deletion calls pending and prevents parent namespace release.
No retention selector, user intent creation, tombstone or public API.
Contract:docs/system/contracts/outputs-settlement.md.
Checks:vitest run app/test/output-deletion-runtime app/test/output-deletion/retirement-scan
(`object-store.test.ts` drives the S3 adapter against the in-process fake store).

C5 settlement adds a third serial turn, explicit Root capabilities and separate bounded
physical discovery. Agent delivery uncertainty keeps backend debt; unsent never calls
agent. Released and rejected absences qualify for both lanes (sqlite/output-deletion/readiness.ts).
Contract: docs/system/contracts/outputs-settlement.md. Actual native chain qualification is
separate from scoped gateway/driver tests.

B5 reclaims.ts adds a fourth turn only beside settlement: it asks metadata to begin <=32
retired-workspace intents per page, keeps the cursor in memory and idles 30 s after an
empty pass. File, retirement and settlement turns then free bytes (decisions 034, 056).
Checks: vitest run app/test/output-deletion-runtime/reclaim.test.ts app/test/retired-reclaim.

E2 copy-releases.ts adds a fifth turn when copyRelease is wired (requires retirement): it
releases finalised Runs' agent copies through the retirement request (decision 057). Pending and
transport failures back off 1 s doubling to 30 s, each wait logged as `copy_release_retry` with
its outcome (`pending`, `transport`, `timeout` or the agent's protocol reason); item refusals are set aside for the start
(<=1024); an empty pass idles 30 s. Contract: docs/system/contracts/copy-release.md.
Checks: vitest run app/test/output-deletion-runtime/copy-release.test.ts app/test/output-copy-release.
