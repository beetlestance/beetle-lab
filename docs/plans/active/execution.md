# Execution: cancellation grace, finalisation ACK and work units

Status: accepted on 16 December 2026. Covers three items of the backlog's Execution row (per-profile
cancellation grace, explicit finalisation ACK, checkpointed work units). E1–E4 are built on branch
`plan/execution`; E5 and E6 wait for roadmap phase R5. Paths come from reading `6961d2b7`.

## Decisions

The user approved these on 16 December 2026:

1. The agent deletes its staging and output copy of a Run once the backend has finalised it.
2. Runs finalised before the upgrade are released too.
3. Standalone export output is not included; it stays with the backlog's Exports row.
4. Per-profile grace (E5) and work units (E6) wait for R5.
5. Grace bounds are 1–60 s, outside the timeout budget.
6. A force-killed installation ends its runs cancelled or errored; nothing resumes on its own, and a
   rerun is a new Run ([decision 050](../../decisions/050-retry-is-a-new-run.md)).

## Out of scope

- **Browser and mutation engine profiles** are R5, which the user has excluded for now.
- **A process (non-Docker) backend** is outside the [roadmap](../roadmap.md#accepted-direction):
  process-mode qualification is not a first-release target. It would need a second `BackendPort`
  (`agent/src/supervisor/types.ts`) beside `agent/src/backends/docker/`, runtime identity from PID
  plus start time instead of container ID and labels, CPU, memory and PID controls through a
  delegated cgroup v2 subtree, network isolation through namespaces, bind-free staging of the three
  `/beetle` mounts, a wider manifest `backends` field, a doctor that refuses a profile missing a hard
  control (V17), a published weaker measurement matrix and release profiles on both architectures.

## Slices

### E1. Grace seam (built)

`CANCEL_GRACE_MS` and a validated `graceMs` option (1000–60000 ms, default 5000) on `AttemptTime`
(`agent/src/supervisor/time.ts`); no behaviour change.

### E2. Finalisation ACK as a copy release (built)

Built per [decision 057](../../decisions/057-finalised-copy-release.md) and the
[copy release](../../system/contracts/copy-release.md) contract. It differs from the proposal: the
acknowledgement reuses the existing `output-retirement` request under a deterministic release ID,
so there is no new route, no protocol field and no Journal migration (Journal 032 and 033 are
unused). Metadata migration 051 (after Events' 049 and Namespaces' 050) adds `output_copy_releases`.
Runs finalised before the upgrade are found by the release scanner.

### E3. Agent accounting (built)

Admission no longer fits the output and staging bytes of a hold whose cleanup receipt committed
(`agent/src/journal/disk-retention/facts.ts`).

### E4. Qualification (harness built, not yet run)

`tools/qualification/native-application/copy-release/`, used by `repeated-memory`
(`bounded-load/run.ts`), `stopped-runs` (`stopped/execute.ts`, agent killed mid-release, then the
Run deleted) and the CI upgrade passes (`compose/upgrade.ts`). Open: `repeated-memory` keeps the
stock 128 MiB agent pool, so a pool smaller than its runs' outputs needs an approved profile change.
The checks add about 2–3 minutes to `stopped-runs` and up to about 100 s per upgrade pass; the
workflow limits allow for both (`qualify-stopped.yml`: check 28 minutes, job 38; `ci/native-container`:
32 minutes).

### Remaining

- **The 4096-hold ceiling.** A released Run keeps its agent hold row until deletion, so 4096
  undeleted finished Runs still stop admission. Removing the row early needs a Journal migration
  and a change to agent settlement; plan it only if an installation reaches it.
- **E5. Per-profile grace (with R5):** an optional manifest field `cancellation.graceMs`, journaled
  at admission so recovery never reads a changed config; the k6 manifest omits it. Needs a decision.
- **E6. Work units (with R5):** an engine advertises `work-units-v1` and classes each unit `pure`,
  `idempotent` or `unsafe`; the agent journals completions in a bounded ledger sealed with the
  result; only a new Run, by explicit user action, may skip completed `pure` or `idempotent` units.
  k6 never advertises it.
