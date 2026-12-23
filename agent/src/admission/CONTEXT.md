# Admission contract

`index.ts` exposes policy/types; `Journal.admission` owns production persistence.
One worker transaction re-reads settings/observations, 100 projected candidates and
64 charged reservations globally; reservation/event/state commit atomically using
supervisor sourceOrdinal. Quota/ordinal/SQL faults roll back; pending=1024, pages=100.
FIFO permits small-job bypass for 30 s, then drains for the oldest feasible job;
unknown legacy age promotes immediately after revalidation. Cancel atomically
retires pending metadata and blocks first create/start grants; existing replay is
dispatchAllowed:false. Binding already-created ownership remains possible after cancel.

Explicit config owns pool, per-run/time ceilings, manifest minimum including timeout,
reserve/headroom, approved identities and finite observation TTL. Timeout never sums
across attempts. Lower pools preserve retained debt and drain. At most `maxConcurrent` charged at once, with no fixed cap below it; recovered charges count (decision 063). `cpu-estimate.ts`: CPU short in the pool, or one more 125 m guard watch past the agent's 1000 m, defers `cpu_unavailable` (decision 066). `capacity-policy.ts` decides live CPU/memory pool requests (baseline digest, versioned receipts ≤64, growth adopts at once, lowering waits until nothing is charged, the floor is the smallest engine run; contracts/resources.md#live-pool-policy). Required `DiskRetention`
adds retained output+staging, replay and temporary cleanup debt to logical fit/fairness; only active jobs own CPU/isolation.
Physical free disk covers active future writes, temporary cleanup promises and overhead.
`estimateStaging` pins complete setup charges/policy per reservation before I/O;
unknown policy rejects new admission. See ../../../../docs/decisions/006-agent-staging.md.
Profiles require cpu/memory/pids/timeout/output. Docker cannot supply timeout/output:
fresh supervisor guard assertions are mandatory. Output is a bounded-writer/stop
guard, not a filesystem quota; required `hard-output-quota` is unsupported.
No host capacities or sensor readings are inferred; unknown/stale stays unknown.
Trusted preflight pins config SHA256/schema/catalog before offer; full semantics run after admission.
Hashes are identity, not validation; `immutableOffer` is compatibility only.
Private ownership commands stay private; source labels are provenance, not authentication; physical PID capacity stays null.
Reopen clears samples, not ownership. One full composer owns guards; omission revokes readiness.

Claim create BEFORE backend create; bind exact token/spec/runtime; claim start(now)
BEFORE backend start. Sole start claim persists epoch1/token/time; replay never grants.
`settleLaunch` binds current epoch/token and exact ownership. Known completed means
definitive backend dispatch finished; retired means dispatch was never sent. Both
assert ALL current create/start actions quiesced and dispatch capability irrevocably
retired; trusted composition must establish this, not infer it from stopped samples.
Unknown remains charged and may advance to a strictly later definitive settlement.
Known settlement is immutable/idempotent; late unknown/stale identity cannot replace it.
Settlement closes future start claims, including epoch0 before any start. Release
references the persisted definitive settlement and requires stopped/absent runtime
AND finished/failed collection samples strictly AFTER settlement (ties reject).
Missing ID/uncertain action, ACK, wrapper events or timeout never authorize release.
Abort/release retain both original disk promises and permanently fence dispatch. No deletion.
