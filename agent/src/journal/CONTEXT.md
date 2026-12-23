# Agent journal boundary

`index.ts` exposes the bounded worker protocol. `storage-latency.ts` keeps rolling p50/p99/max (diagnostics only: `storage_slow` over 1 s, latency fields on `worker_failed`, `/healthz`). `AdmissionStore` runs policy and
ownership changes inside one immediate transaction; no external I/O occurs there.
Disk hold insertion, immutable original metadata, 512-byte quota charge and compact
counters commit with the reservation and admitted event. Replay adds no charge.
Release moves output AND staging to retained counters once; only settlement (022) removes holds.
Admission fits delivered output as sealed bytes + late history; a receipted (020) copy release fits 0.
Every live quota includes spool, snapshot, checkpoint, hold, collection, source and delivery
charges. ACK/prune releases event bytes only. Native free disk is independent.

Migrations commit one step each and post `progress`; startup fails after 5 s without it (decision 041),
and a running worker after 30 s without a completed reply while work waits (decision 085).
Migration 011 preserves bounded original scheduling records and active/released ownership.
Unsafe identity/staging/totals/debt fail their step atomically; never enlarge quotas or infer absent bytes.
Admission reads scalar counters,64 active and100 queue candidates; SQL hold guards stay bounded; readiness is process-local; cold inspection: absence-closed = terminal.

Contract: [disk retention](../../../docs/system/contracts/outputs-collection.md#storage-accounting).
Scoped proof: `vitest run agent/test/disk-retention agent/test/admission --maxWorkers=1`.

Migration 012 adds immutable collection intents and verified sources with bounded
native/worker JSON reads. Six private source operations share the two large credits.
Per-open epochs fence first failed closure; exact terminal failed replay survives
reopen. Finished release requires its stored source receipt and original evidence.
The controller still owns native file facts and uninterrupted collection lifetime.
Contract: docs/system/contracts/outputs-collection.md.
Focused proof: `vitest run agent/test/source-journal --maxWorkers=1`.

Migration 013 adds exact immutable source-backed delivery closures and indexed debt.
Close/read share the source originals/credits; only the worker captures last_seq.
Existing source/release owners validate authority; native guards fence late events,
high-water changes and charge forgery. ACK/prune never refund closure metadata.
Delivery discovery captures a finite upper ID and reads indexed released markers,
never source/Offer history. Producer quiescence and scheduler fairness remain callers'
responsibility. Contract: docs/system/contracts/outputs-settlement.md; proof:
`vitest run agent/test/output-delivery --maxWorkers=1`.

Schema 021 retains exact runtime/mailbox association before container DELETE, in a
named2048-byte cell inside unchanged C1 capacity; opaque Docker observations and joined
failed termination are not IO proof. Contract: docs/system/contracts/execution-protocol.md.
Schema 027 task `reconciliation_json` (decision 030): no clear/other retirement/post-plan write. Schema 031 `admission_settings.capacity_policy_json` (`capacity-policy.ts`): configure reapplies an adopted live pool over an unchanged baseline; `capacityPolicy` decides/adopts in one transaction.
