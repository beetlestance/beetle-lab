# Execution: cancellation grace, finalisation ACK and work units

Status: proposed on 16 December 2026. Covers three items of the backlog's Execution row (per-profile
cancellation grace, explicit finalisation ACK endpoints, checkpointed work units); the
[open questions](#open-questions) need a decision before E2 starts. Slice E1 is built on this branch.
Paths come from reading `6961d2b7`. Open PRs #101 (event custody) and #103 (decision 052, guard
stall grace) touch nearby files; nothing here edits them.

## Out of scope

- **Browser and mutation engine profiles** are roadmap phase R5, which the user has excluded for now.
  This plan only records what R5 will need from E5 and E6.
- **A process (non-Docker) backend** is outside the [roadmap](roadmap.md#accepted-direction):
  process-mode qualification is not a first-release target. In short, it would need: a second
  implementation of the supervisor's `BackendPort` (`agent/src/supervisor/types.ts`) beside
  `agent/src/backends/docker/`; runtime identity from PID plus start time instead of container ID
  and labels (decision 039's reaper and retirement rely on labels); CPU, memory and PID controls
  through a delegated cgroup v2 subtree, and network `none` / `target-egress` through namespaces;
  bind-free staging of `/beetle/input`, `/beetle/secrets` and `/beetle/output`; widening the
  manifest's `backends` (now `const: docker`); a doctor that refuses a profile when a hard control
  is missing (V17); a published, weaker measurement matrix; and new release profiles on both
  architectures. That is a plan of its own.

## What the code imposes

- **Grace is a literal in two places.** The agent grants 5000 ms from the first durable cancel:
  `AttemptTime.update` in `agent/src/supervisor/time.ts` computes
  `5000 - (clockHighWater - cancelRequestedAt)`, never resets it, and `LaunchActor.stopCancelled`
  (`agent/src/supervisor/actor.ts`, 400 lines, at the module limit) sends Docker `stop?t=` with the
  remaining seconds rounded up (`agent/src/backends/docker/backend.ts`), or `kill` once grace has
  elapsed or the stop is immediate (`output_limit`, `artifact_incomplete`, `clock_integrity`;
  `agent/src/journal/supervision.ts`). Inside the container the k6 wrapper has its own
  `GRACE_MS = 5000` TERM→KILL timer (`engines/k6/wrapper/process/actor.ts`) and, after measurement
  starts, a 1.5 s drain and a seal within 3.5 s of the interrupt ([engines](../system/contracts/engines.md)),
  which only fits because the container grace is 5 s. The journal stores `cancel_at` (Journal 004),
  not the grace. User pages say 5 s: `reference/limits.md`, `concepts/runs.mdx`,
  `reference/troubleshooting.md`.
- **The manifest has no grace field.** `contracts/runner/v1/engine-manifest.schema.json` is closed
  (`additionalProperties: false`). The manifest lives in the installed agent config
  (`agent/src/bootstrap/installed-config.ts`, written by `tools/install/starter/policy.ts`) and is
  staged read-only as `/beetle/input/manifest.json`. Validation identity pins `manifestId`, not the
  manifest's content. Upgrade and backup both require every attempt to be terminal
  ([recovery](../system/contracts/recovery.md)), so no attempt is cancelled across an upgrade.
- **Finalisation is not acknowledged to the agent.** The backend finalises alone
  (`app/src/adapters/outbound/sqlite/output-finalization/`, driven by
  `app/src/bootstrap/output-runtime/source-history.ts`) once the event cursor ACK
  (`POST /runner/v1/attempts/{id}/ack`, `ack.schema.json`: a cursor, never a result) reaches
  `finalAgentSeq`. The agent learns nothing more until a Run is deleted and the backend sends
  `output-retirement` then `output-settlement` ([retirement](../system/contracts/retirement.md)).
  `CleanupEvidence.applicationAcknowledged` (`agent/src/backends/docker/types.ts`) guards a
  `remove` that nothing calls: the decision 039 reaper removes containers after delivery closure.
  `agent/src/transport/CONTEXT.md` lists the explicit endpoints as separate work.
- **That leaves finished output on the agent until deletion.** Each admitted original keeps a disk
  hold (Journal 011, `agent/src/journal/disk-retention/`) that only settlement removes. Admission
  (`agent/src/admission/policy.ts`, `retention-policy.ts`) subtracts retained output and staging
  bytes from the pool and defers `output_unavailable`, or `retention_capacity` at 4096 holds. With
  the default manual retention, finished Runs alone eventually stop new Runs from starting.
- **No work-unit concept exists.** Three things are called checkpoints, and none resumes work: the
  control-intake checkpoint (offset, wrapper sequence and prefix hash of `control.ndjson`,
  `agent/src/journal/checkpoint.ts`); the stopped-run history checkpoint (two 4 KiB slots naming a
  verified metric-archive prefix, `engines/k6/wrapper/attempt/history-checkpoint.ts`, Journal 028–029),
  which keeps measurements from a killed run; and the recovery recollection of
  [decision 027](../decisions/027-conservative-collection-recovery.md), which reuses the original
  checkpoint to collect artefacts again without launching. Manifest `phases[].workUnits` and wrapper
  `progress` (`completedUnits`, `totalUnits`) are progress budgets only. Runs never replay
  ([decision 050](../decisions/050-retry-is-a-new-run.md): a retry is a new Run).
- **Contracts are full.** `execution-protocol.md`, `outputs-collection.md`, `outputs-settlement.md`
  and `retirement.md` are at the 220-line limit; new behaviour gets a new contract page linked from
  them. Latest migrations: Journal 031, metadata 048. Decision 052 is taken by #103.

## Options

- **Grace.** (a) Keep 5 s for every engine. (b) An optional manifest field, journaled at admission.
  (c) A per-Run setting: rejected, a job must not lengthen its own kill window.
- **Finalisation ACK.** (a) Record it only, as evidence: no consumer, since containers are already
  reaped. (b) Record it and let the agent reclaim that original's output and staging files, reusing
  the retirement chain, so finished Runs stop holding agent space. (c) No ACK, and tell users to turn
  on retention: leaves the 4096-hold ceiling in place.
- **Work units.** (a) Build the ledger now. (b) Fix the safety rules now, build with the first R5
  engine that has independent units. k6 has none: a partial load replayed is a different measurement.

**Recommended:** grace (b), built only when an engine needs it, with the seam (E1) now; ACK (b);
work units (b).

## Slices

### E1. Grace seam, internal (S, about 90 lines; built)

- `CANCEL_GRACE_MS` and a validated `graceMs` constructor option (1000–60000 ms, default 5000) on
  `AttemptTime`; behaviour unchanged, no caller passes it yet. Test: `agent/test/supervisor/grace.test.ts`.
- No persisted state, wire, contract or user-page change; the supervisor CONTEXT still reads "five-second
  grace". Evidence: fast lane only.

### E2. Finalisation ACK route, recorded only (M, about 1,000 lines; 1–2 agent-days, full CI)

- Contract: `POST /runner/v1/attempts/{id}/output-finalization` with `OutputFinalizationAck`
  (≤ 2048 bytes: scope, generation 1, the source closure `{sourceDigest, manifestDigest, finalAgentSeq}`
  or absence closure `{proofDigest, finalAgentSeq}`, and `finalizationDigest`, the SHA-256 of the
  canonical backend receipt) and a reply `recorded`, `reclaiming` or `reclaimed` (≤ 4096). Schemas in
  `contracts/runner/v1/`, digest rules in a new `contracts/src/output-finalization-ack/`. Idempotent;
  a different digest is 409; uses one of the two source credits, like retirement. Capability token
  `finalization-ack-v1` in Capabilities (additive).
- Agent: `agent/src/transport/finalization.ts`; Journal migration 032 adds
  `output_finalization_acks` (one immutable row per original, guarded by the delivery or absence
  closure), proposed to be funded from agent control v1's 26 624-byte slack so that no admission
  charge changes (E2 confirms the arithmetic in `agent/src/cleanup-control/limits.ts`).
- Backend: metadata migration 049 adds `agent_finalization_acks` (pending, acknowledged), inserted
  in the finalisation transaction; the same migration backfills a pending row for every finalised
  Run with no deletion intent. A fifth turn in `app/src/application/output-deletion-runtime`
  sends them (the output runtime already owns its two-child maximum).
- Tests: `agent/test/journal/upgrade-chain.test.ts` and `app/test/storage/upgrade-chain.test.ts` from
  the floor; route bounds, scope and replay in `agent/test/transport/`; a lost reply replays.
- Docs: new `docs/system/contracts/finalization-ack.md`; decision 053 (reserved via the coordinator).

### E3. Agent reclamation after the ACK (L, about 1,800 lines; 3–4 agent-days, full CI)

- A recorded ACK starts the existing chain (retirement intent → producer barrier → runtime absence →
  inventory → native removal → cleanup receipt) with purpose `finalised` instead of a deletion. The
  receipt moves the hold's output and staging bytes out of retained totals; the hold row, replay and
  cleanup bytes stay until settlement (Journal migration 033).
- A later `output-retirement` for that original answers `cleaned` from the stored receipt; settlement
  is unchanged. Performance purpose only; export output stays with the Exports row.
- Tests: hold accounting and admission (`agent/test/admission/`), kill at every chain step, a deletion
  arriving mid-reclaim, and the floor chain for 033.

### E4. Qualification (M, about 700 lines, plus release time)

- `repeated-memory`: an agent output pool smaller than the sum of its Runs' outputs never defers
  `output_unavailable` once Runs finalise. `stopped-runs`: the agent killed mid-reclaim, then the
  Run deleted. The upgrade lane from the floor backfills and reclaims existing finalised Runs.
- About 5 extra minutes per profile on amd64 and arm64; workflow edits through the coordinator.

### E5. Per-profile grace (M, about 600 lines; only with an engine that needs it)

- Optional manifest `cancellation: {graceMs}` (1000–60000); absent means 5000, so the k6 manifest and
  the installed config do not change (no state step). The catalogue snapshots it; Journal migration
  journals it with the reservation (existing rows get 5000), so recovery never takes a value from a
  changed config. The wrapper reads it from the staged manifest and keeps its own windows inside it.
- Tests: grace from the journal across restart, never reset; user pages say "5 s for k6". Evidence:
  `short-control` and `active-recovery` cancellation cases. Decision record required.

### E6. Work units (no code before R5)

Rules to carry into the R5 plan: an engine advertises `work-units-v1` and classifies each unit
`pure`, `idempotent` or `unsafe`; the agent journals completions in a bounded ledger sealed with the
result; only a new Run (decision 050) may skip completed `pure` or `idempotent` units, by explicit
user action; counters never permit replay. k6 never advertises it.

**Total:** E1 built; E2–E4 about 3,500 lines, roughly 6–9 agent-days and two full CI rounds plus one
release run; E5 about 600 lines when needed.

## Open questions

1. **Reclaim after finalisation (E3):** may the agent delete its copy once the backend has finalised?
   Recommended yes: the backend's published files are already the only ones read.
2. **Backfill:** reclaim Runs finalised before the upgrade? Recommended yes, in migration 049.
3. **Exports:** include standalone export output? Recommended no; it belongs to the Exports row.
4. **Grace now or with R5:** recommended with R5; E1 is enough until an engine needs another value.
5. **Grace bounds:** 1–60 s, outside the timeout budget (the reservation stays charged until exit)?
   Recommended yes.
6. **Work units before R5:** recommended no.
7. **Plan location:** `docs/plans/execution.md` as briefed; the plans README suggests `proposed/`.
