# Event recovery

How a run's blocked event log closes so the Run can end
([decision 055](../../decisions.md#055-a-blocked-event-log-closes-on-its-own)). Ingest, ACK and the four
problems themselves are in [run delivery](run-delivery.md#event-custody); finalisation is in
[outputs settlement](outputs-settlement.md#source-backed-finalisation).

## Closure

| Step       | Rule                                                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| When       | A delivery turn that loads a blocked cursor asks the store to close it (`EventCustodyStore.close`, worker `eventClose`). It closes only once the final agent sequence is known: the adopted output source's or absence proof's `finalAgentSeq`. Before that, `closure` is null and the turn ends |
| What       | One immutable `event_closures` row (migration 049): attempt, the cursor's `blocked_reason`, its `durable_through` and `event_count` as the stored prefix, `closed_through` = `finalAgentSeq` ≥ the prefix, and `ack_confirmed_through` (0, or exactly `closed_through`)                          |
| Guards     | Insert needs a blocked cursor with the same reason and prefix, a pending event obligation and a source or proof at that final sequence. Only `ack_confirmed_through` may change, once, and never after finalisation. Delete only by the settlement purge of that Run                             |
| Never      | No closure for a clean log; no rows are written, rebuilt or deleted in `run_events`; the cursor's evidence (reason, coverage, retained start) does not change; a closure is never reopened                                                                                                       |
| Idempotent | Closing again, or after finalisation, returns the same closure                                                                                                                                                                                                                                   |

## Discard ACK

- After closure the turn sends one ACK through `closed_through` (`throughSeq`), so the agent
  prunes its spool, including events the backend never stored. The closure row is the
  committed authority for it.
- A receipt for the exact attempt with `acknowledgedSeq` ≥ `closed_through` is stored by
  `confirmClosure` (worker `eventConfirmClosure`); a short or foreign receipt is refused as
  invalid input.
- A negative or uncertain ACK reply records nothing new: the first problem stands and a later
  turn retries. A positive ACK keeps confirmation custody after stop, as an ordinary ACK does.
- `missing_receipt` sends no ACK and keeps `ack_confirmed_through` 0: the agent has no attempt.

## Finalisation, retirement and settlement

The event prerequisite (`closedEventsReady`, `output-finalization/facts.ts`) is either the
contiguous predicate or a closure at `finalAgentSeq` whose reason and prefix still match the
cursor, whose stored rows end exactly at the prefix with matching cumulative bytes, and whose
discard ACK is confirmed (unless `missing_receipt`). Migration 049 rebuilds
`output_finalization_evidence` and `output_absence_evidence` with it; the retirement request
and settlement count the stored prefix instead of `finalAgentSeq`, and settlement purges the
closure with the Run. Run state, outcome, reason and refunds follow the existing tables.

## What is visible

- `listRunEvents` and the stream's `end` frame read `coverage` `partial` for a closed log, with
  its `blockedReason` and `retainedStartSeq` (null unless `cursor_expired`). The client check
  (`run-event-ownership.ts`) accepts any blocked log as `contiguous` or `partial` without a
  retained start; `cursor_expired` keeps its own rule.
- The web timeline shows "Activity log partial: …" for a partial log, and "Delivery blocked:
  …" while a blocked log waits for its final sequence. There is no action to take.
- Closing a `cursor_expired`, `replay_conflict` or `missing_receipt` log writes one metadata
  line, `{"component":"metadata","event":"event_log_closed","reason":"…"}`; a quota closure
  writes none. A failing log sink never changes custody.

## Not qualified

No release profile can make an agent prune unacknowledged events, replay a different event
or forget an attempt without fault injection, which release images must not carry. The
evidence is the storage, delivery and settlement tests named in the anchors.

## Related

- [Run delivery](run-delivery.md), [Outputs settlement](outputs-settlement.md),
  [Run event stream](run-event-stream.md), [Storage](storage.md)

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/event-custody/`    | `e46c0213362e` |
| `app/src/adapters/outbound/sqlite/migration049.ts`   | `42ded591d461` |
| `app/src/adapters/outbound/runner/events/closure.ts` | `68ff675ee6a4` |
| `contracts/src/api/client/run-event-ownership.ts`    | `9b47c26ebfd5` |
