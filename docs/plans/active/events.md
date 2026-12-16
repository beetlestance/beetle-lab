# Blocked and partial event custody

Status: proposed on 16 December 2026, awaiting the [open questions](#open-questions) and a new decision record
(052, reserved through the coordinator). Covers the backlog row **Events**. Paths come from reading `6961d2b7`
and the open PR #101 (`investigate/arm64-dispatch-502`). Slice 0 is built on `plan/events`.

## What the code imposes

- **Four problems, one column.** `EventProblem` (`app/src/ports/events.ts`) is `cursor_expired`, `quota_exhausted`,
  `missing_receipt` or `replay_conflict`, stored once in `event_cursors.blocked_reason` (migration 007). Triggers make
  it, `retained_start_seq` and `coverage='partial'` immutable once set; a table `CHECK` ties `partial` to
  `cursor_expired` only, and `event_count=durable_through` forces events contiguous from sequence 1.
- **Where each is recorded.** `quota_exhausted` and `replay_conflict` come from `EventCustody.append`
  (`sqlite/event-custody/index.ts`): over 65536 rows or the remaining allowance
  (`output-payloads/quota.ts`, which only shrinks as body and artefact bytes grow), or an equal sequence with
  different canonical JSON. `cursor_expired` and `missing_receipt` come from matched agent replies in
  `runner/events/replies.ts`: 409 with `cursorRecovery`, or 404 `attempt_not_found` on GET or ACK. The agent prunes
  only through its acknowledged sequence (`agent/src/journal/replay.ts`), so a real gap means backend metadata lost
  events it had acknowledged; `expiryCoverage` ignores a gap that local `durableThrough` already covers.
- **Where `partial` and the block are shown.** `listRunEvents` projects `coverage`, `blockedReason` and
  `retainedStartSeq` (`sqlite/run-events/index.ts`, `contracts/api/v2/run-events.schema.json`); the stream's `end`
  frame carries `coverage` (`inbound/http/run-event-stream/pump.ts`); the web timeline prints "Delivery blocked: …"
  or "Partial event coverage." (`web/src/features/runs/timeline/index.tsx`). Nothing else reports it.
- **What blocks.** `collectEvents` (`runner/events/index.ts`) returns at once on a blocked cursor: no GET, no ACK.
  `finalEventsReady` (`sqlite/output-finalization/facts.ts`) requires contiguous, unblocked events fully ACKed through
  `finalAgentSeq`; it feeds the views `output_finalization_evidence` (last rebuilt by migration 042),
  `output_absence_evidence` (041) and the retirement request (`output-deletion/retirement-request.ts`). Both closures
  answer pending `events` for ever, `event_pending` stays 1 (only a finalization receipt may clear it), and the Run
  stays `finalizing`: delete and retry answer 409 `active`, the allocation stays charged, the cursor stays in every
  event scan page and the agent keeps the unacknowledged spool. Slice 0 pins this for all four problems.
- **PR #101.** `closedCursor` and `finalizedState` (`event-custody/rows.ts`) read a finalized binding and fail
  `unavailable` unless it is contiguous, unblocked and fully ACKed. Any closure that finalizes a blocked cursor must
  relax that check, so slice 2 edits `rows.ts` and `index.ts` and starts only after #101 merges.
- **Room.** Migrations end at 048. `run-delivery.md` has 53 lines left; `public-api.md`, `outputs-settlement.md` and
  `storage.md` are at the 220-line limit, so new rules go in a new `docs/system/contracts/event-recovery.md`.

## Options

1. **Status quo, documented.** A blocked Run never ends. Rejected: nothing an operator can do through the API.
2. **Automatic closure for every problem.** Simple, but `replay_conflict` and `cursor_expired` signal divergence
   or lost metadata that someone should see before the Run is sealed, which decision 027's conservatism argues against.
3. **Explicit closure authority (recommended).** A persisted, immutable closure that lets finalization proceed
   with a shortened, honestly labelled event record. Deterministic `quota_exhausted` closes itself once the final
   sequence is known; the others need one API call. Results are unaffected: they come from the verified source.
4. **Rebuild past a gap.** Resume ingest at `retainedStartSeq` so the timeline after a `cursor_expired` gap fills in.
   Needs a table rebuild of `event_cursors` and `run_events`, a gap in public sequences, and changes to client
   contiguity checks (`run-event-ownership.ts`, the web projection, stream ids that "neither skip nor repeat"). XL.

## Recommended design

- New table `event_closures` (one row per attempt, immutable): binding, `reason` (the stored blocked reason),
  `authority` (`automatic` or `operator`), `durable_through` at closure, `closed_through` (= `finalAgentSeq`) and
  `ack_confirmed_through`. Insert requires a blocked cursor with the same reason and an adopted source or absence
  proof, so the final sequence is known.
- **Discard ACK.** The closure row is the committed authority to ACK `closed_through` to the agent although events
  above `durable_through` were never stored, so the agent can prune its spool. `missing_receipt` needs no ACK (the
  agent has no attempt). This is a contract change to "only a committed prefix authorises ACK".
- `finalEventsReady` accepts either today's predicate or: a matching closure, stored rows still exactly
  `durable_through` contiguous, and closure ACK confirmed through `finalAgentSeq` (or the reason is
  `missing_receipt`). Run state, outcome and refund rules are unchanged; retained event bytes are what was stored.
- Public projection: `coverage` reads `partial` whenever a closure exists (no enum change); `listRunEvents` gains an
  optional `closure` object (`reason`, `authority`, `closedThrough`). The web timeline says "Event record closed
  at sequence N: <reason>".
- `missing_receipt` alone does not end a Run whose agent lost the attempt before collection: no source or absence
  proof can arrive. That belongs to the backlog row **Outputs** (closure without exit evidence) and is out of scope.

## Slices

Each slice leaves an installation that never hits a problem byte-for-byte as now. CI is about 12 minutes a PR;
the release run 35 to 70 minutes.

### 0. Baseline (built, S)

- `app/test/output-finalization/blocked-events.test.ts`: for each problem, with source adopted, execution released
  and (where possible) events durable and ACKed, finalization stays pending `events`, `event_pending` stays 1, the
  Run stays nonterminal, the cursor stays in discovery, and the first problem stands. No state or contract change.
  Later slices invert these expectations. Agent: done. CI: the normal lane.

### 1. Decision 052 and the contract page (S, docs only)

- Record options 2 to 4, the discard ACK, the authority split and the `missing_receipt` boundary. New
  `event-recovery.md`; one-line pointers from `run-delivery.md` (Problems) and `outputs-settlement.md`. No code.
  Agent: half a day. CI: the docs lane.

### 2. Closure custody, not wired (L, about 1,500 lines, after #101)

- Persisted state: migration 049 creates `event_closures` with insert, immutability and retention triggers, and
  drops and recreates `output_finalization_evidence` and `output_absence_evidence` from the 042 and 041
  projections with the closure-aware `finalEventsReady`. Test from the floor: extend
  `app/test/storage/upgrade-chain.test.ts`, plus `app/test/storage/event-closure-migration.test.ts` proving a
  blocked cursor written at 048 closes after 049 and a clean one finalizes exactly as before.
- Code: `EventCustodyStore.close` and `confirmClosureAck` (port, worker `eventClose`, wire bounds 4096 bytes);
  `facts.ts`, `retirement-request.ts`; `rows.ts` `finalizedState` and `index.ts` `confirmAck` accept a closed
  binding. Contract: internal port only.
- Tests: closure refusals (no block, reason mismatch, unknown final sequence, rows changed), finalization and
  absence through a closure, retirement, the #101 race on a closed cursor, corrupt-row fixtures. Agent: 2 days.

### 3. Automatic `quota_exhausted` closure and discard ACK (M, about 900 lines)

- `runner/events/index.ts`: a blocked turn with a closure, or with `quota_exhausted` and a known final sequence,
  records the closure, ACKs `closed_through` and confirms it. No migration. Contract: `event-recovery.md` and the
  run-delivery Problems rule. Operator surface: the block and closure are visible through `listRunEvents`.
- Tests: `app/test/event-delivery/closure.test.ts` (stop, lost ACK reply, replay), `app/test/event-agent/`
  with a real agent journal pruning after the discard ACK. Agent: 1.5 days.

### 4. Operator closure API (L, about 1,500 lines)

- `POST /api/v2/organizations/{organizationId}/workspaces/{workspaceId}/runs/{runId}/events/closure`
  (`closeRunEvents`), body `{expectedVersion, reason}`; replays an equal closure; 409 `conflict` with reasons
  `not_blocked`, `reason_mismatch`, `events_not_final`; no new error code. Allowed for `replay_conflict`,
  `cursor_expired` and `missing_receipt`. Session guard and CSRF as every mutation. `RunEventPage.closure` lands
  in `run-events.schema.json` and the generated client. The operator surface is this route alone: no Docker or
  container-client command (`app/src/client/cli` stays as it is). The web shows the closure read-only.
- Tests: route, refusals, schema drift (`check:api`), web timeline copy. Agent: 2 days.

### 5. Qualification and close-out (M)

- No release profile can provoke these problems without fault injection, which release images must not carry.
  Evidence: the `event-agent` integration lane for all four problems, the migration-049 chain from the floor, and
  the existing upgrade profile on the next release run. Update `capabilities.md`, the API reference, the site guide
  and `CHANGELOG.md`; remove the backlog row; delete this plan. Agent: 1 day plus one release run.

**Honest total:** five PRs after slice 0, about 4,500 lines with tests, 7 to 8 agent days, one release run.
Option 4 would add an XL table rebuild and a public sequence-gap contract, so it is not in these slices.

## Open questions

1. **Authority split:** automatic for `quota_exhausted`, API call for the others? Recommended: yes; quota can never
   unblock because the allowance only shrinks.
2. **Discard ACK:** may a closure ACK events that were never stored so the agent prunes its spool? Recommended:
   yes, bound to the closure row; otherwise the spool stays until Run deletion, which a blocked Run never reaches.
3. **Rebuilding `partial`:** build option 4, or let closure cover `cursor_expired` too, with the timeline ending at
   the gap? Recommended: closure only, and reword the backlog row; a real gap needs lost backend metadata.
4. **`missing_receipt` before collection:** leave to the Outputs row? Recommended: yes.
5. **Web action:** the API route only in slice 4, a button later? Recommended: yes, matching the API-only direction.
