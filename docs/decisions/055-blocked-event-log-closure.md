# Decision 055: A blocked event log closes on its own

Status: accepted on 16 December 2026. The user chose automatic closure for every blocked
problem and no operator route. It amends the event problem rules of
[run delivery](../system/contracts/run-delivery.md#event-custody) and finalisation step 4 of
[outputs settlement](../system/contracts/outputs-settlement.md#source-backed-finalisation).
Behaviour: [event recovery](../system/contracts/event-recovery.md). Plan:
[events](../plans/active/events.md).

## What existed

A run's event log stopped for good at its first problem: `quota_exhausted` (65,536 rows, or
the event share of the output budget), `replay_conflict` (a different event at a stored
sequence), `cursor_expired` (the agent had pruned events the backend no longer held) or
`missing_receipt` (the agent answered 404 for the attempt). Finalisation needed a contiguous,
unblocked, fully acknowledged log, so the Run stayed `finalizing` for ever: delete and retry
answered 409 `active`, the output budget stayed charged and the agent kept its spool.

## Decision

- **Close, never reopen.** Once the final agent sequence is known (an adopted output source or
  absence proof), the delivery loop records an immutable closure (migration 049,
  `event_closures`): the blocked reason, the stored prefix and the final sequence. Nothing is
  rebuilt past a gap; events after the prefix are discarded, never stored.
- **Discard ACK.** The closure is the committed authority to acknowledge the final sequence to
  the agent, so it prunes events the backend never stored. `missing_receipt` needs none: the
  agent has no attempt.
- **Finalisation.** A matching closure with a confirmed discard ACK (or `missing_receipt`)
  satisfies the event prerequisite of source and absence finalisation, retirement and
  settlement. State, outcome and refund rules are unchanged; retained event bytes are what was
  stored. Deletion then works as for any terminal Run.
- **Visible.** `listRunEvents` and the stream's `end` frame read `coverage` `partial` for a
  closed log and keep `blockedReason`; the web timeline says "Activity log partial". Closing a
  `cursor_expired`, `replay_conflict` or `missing_receipt` log writes one fixed line,
  `{"component":"metadata","event":"event_log_closed","reason":…}`, with no raw text.

## Why

Results come from the verified output source, never from events, so a shortened activity log
cannot change a verdict. `quota_exhausted` can never clear: the allowance only shrinks. The
other three arise only from faults (a restore never replaces a serving installation,
[decision 016](016-historical-restore.md), and backups capture metadata and Journal together),
so waiting changes nothing and an operator route would only add a step to reach the same end.

## Alternatives

- **Operator closure API:** rejected by the user; every case ends the same way.
- **Rebuild past a `cursor_expired` gap:** rejected. It needs a table rebuild and a public
  contract with gaps in event sequences, to fill in a timeline whose results are already safe.
- **Close before the final sequence is known:** rejected. The discard ACK needs an exact end,
  and the closure must not race events the agent is still writing.

## Consequences

A closed Run's activity log is shorter than the run, and says so. A discard ACK that the agent
refuses or never answers is retried on later turns; until it is confirmed the Run stays
`finalizing`.
An agent that answers the discard ACK with 404 leaves the Run there too.

Not covered, by decision (16 December 2026): `missing_receipt` before output collection. No source
or absence proof arrives, so there is no final sequence to close at and the Run stays `finalizing`
with its charge held. Every attempt route checks the journal authority first, so a replaced or new
journal answers 409 `authority_mismatch`, never 404, and a restore brings metadata and Journal back
together (decision 016). A matched `attempt_not_found` before collection therefore means a journal
that lost rows but kept its identity: corruption. Ending such a Run `errored` would either release
capacity after a 404, which delivery forbids because a container may still run, or hold the charge
for ever with a deletion that never settles; no agent signal proves the attempt is gone. The Run
stays `finalizing`, which fails safe.
