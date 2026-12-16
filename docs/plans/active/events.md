# Blocked and partial event custody

Status: accepted on 16 December 2026 with [decision 055](../../decisions/055-blocked-event-log-closure.md). Closed
the former backlog row **Events**. Built on `plan/events` from `0b05678a` (which merges PR #101, the finalized-cursor change).
The contract is [event recovery](../../system/contracts/event-recovery.md).

## Decisions taken

1. **All four problems close automatically.** There is no operator API and no web action. `quota_exhausted`,
   `cursor_expired`, `replay_conflict` and `missing_receipt` each close once the final sequence is known, and the
   activity log ends `partial`.
2. **Fault reasons are logged.** Closing a `cursor_expired`, `replay_conflict` or `missing_receipt` log writes one
   structured line, `{"component":"metadata","event":"event_log_closed","reason":…}`, with no raw text.
3. **A closure authorises the discard ACK** through its final sequence, so the agent can prune its spool.
   `missing_receipt` needs none: the agent has no attempt.
4. **No rebuild of `partial`.** A gap stays a gap; the timeline ends at the stored prefix.
5. **Web:** "Activity log partial" is shown read-only where the timeline already shows coverage.
6. **Numbers:** decision 055 and metadata migration 049. No Journal migration.

## What was built

### 0. Baseline (`1a9c66a2`)

Eight tests pinned that a blocked log kept a Run `finalizing` for ever. They now assert the new behaviour.

### 1. Closure custody, automatic closure and discard ACK

- Migration 049 creates `event_closures`: one immutable row per attempt with `reason`, `durable_through`,
  `closed_through` and `ack_confirmed_through`. Its insert trigger requires a blocked cursor with the same reason,
  stored rows equal to `durable_through`, and a source or absence row whose final sequence is `closed_through`.
  Only the ACK may rise, and only before finalization. Rows leave only through settlement.
- The migration rebuilds `output_finalization_evidence` and `output_absence_evidence` from the 042 and 041
  projections with `closedEventsReady`. The retirement request and settlement accept the stored prefix.
- `EventCustodyStore.close` and `confirmClosure` (port, worker operations, wire capture). `finalizedState` in
  `event-custody/rows.ts` accepts a settled closure.
- `runner/events/closure.ts`: a blocked turn closes the log, sends the discard ACK and confirms it. A negative
  or uncertain ACK reply records nothing and retries on the next turn.

### 2. Projection and web

- `listRunEvents` reads a closed log as `coverage: partial`; the client check in `run-event-ownership.ts` accepts
  a blocked page with `partial` coverage. No schema change, so no regenerated contract.
- The timeline prints `Activity log partial: <reason>.` The visual world has no blocked Run, so no baseline moved.

### 3. Docs

Decision 055, `event-recovery.md`, pointers from `run-delivery.md`, `outputs-settlement.md` and `retirement.md`,
`storage.md` at schema 49, component CONTEXT files and a CHANGELOG section under Unreleased.

## Not built, by decision: an attempt the agent lost before output collection

A `missing_receipt` closure needs the final sequence from a source or absence proof. If the agent answers 404
`attempt_not_found` before output collection, no proof can arrive and the Run stays `finalizing`. Ending it
`errored` with reason `execution_lost` (an existing value, so no new public enum) needs:

- a backend-only loss receipt that clears `event_pending` and projects the Run as errored;
- releasing the execution charge and the output allocation, which contradicts the delivery rule that an
  acknowledged 404 stays charged (`runner/delivery/CONTEXT.md`, run lifecycle);
- a deletion and settlement branch with no agent retirement, since the agent cannot clean up what it lost.

Releasing capacity after a 404 is a safety decision: an orphaned container may still be running, and no agent
signal proves an attempt is gone. The case is reachable only through Journal corruption (a replaced journal answers
409 `authority_mismatch`; a restore returns metadata and Journal together), so on 16 December 2026 it was decided to
leave it: the Run stays `finalizing` with its charge held ([decision 055](../../decisions/055-blocked-event-log-closure.md)).

## Qualification

No release profile can provoke these problems without fault injection, which release images must not carry.
Evidence is integration-level only: closure, discard ACK, finalization, retirement and settlement tests for all four
problems with synthetic data, and the migration-049 chain from the upgrade floor. A real agent journal pruning
after the discard ACK is not tested.
