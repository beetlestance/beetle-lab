# Run delivery

The backend metadata worker (`app/src/adapters/outbound/sqlite/dispatch-*.ts`,
`event-custody/`) owns claims, charges and durable event custody; the delivery
runtime (`app/src/adapters/outbound/runner/delivery/`) carries one original Offer or
event batch at a time to the agent over the shared runner gateway; the agent
scheduler and the backend capacity poller run beside it. Run states, intake,
observation and cancellation are in [run lifecycle](run-lifecycle.md).

## Dispatch storage

`DispatchStore` (`app/src/ports/dispatch.ts`) is installation-private: `scan`,
`readOffer`, `claim`, `observe`. `DispatchKey` is the run ID plus the five-field
attempt identity with generation 1. Each method is its own worker transaction.

| Rule        | Behaviour                                                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Discovery   | Lanes `queued` and `reconcile`; cursors bind installation, lane and a captured upper order, so arrivals wait for the next pass and blocked prefixes are revisited. Order is the immutable queue order, never `requestedAt`. Discovery grants no authority.                                                                     |
| Offer read  | Returns the stored parsed Offer; it must equal its canonical round trip and exact key. Shares the worker's two large-original slots with suite reads.                                                                                                                                                                          |
| Claim       | `claimed` or `replay` permits a PUT of that same original; `acknowledged` forbids PUT; `blocked` carries a typed `DispatchBlockReason`.                                                                                                                                                                                        |
| First claim | Atomically inserts the execution record with the journal authority UUID from the current capacity observation, reserves run output, sets `possible_delivery=1` with immutable `first_delivery_at`, and moves the run to `dispatching`. Persisted before any PUT. The capacity lease is rechecked before commit.                |
| Replay      | Once delivery is possible, replay keeps the original charge and Offer and bypasses new-work policy.                                                                                                                                                                                                                            |
| Uncertainty | Lost reply, timeout, 404, 429 or profile drift never proves absence and never frees charge. `possible_delivery` never returns to 0; an outbox row with a possible delivery is deleted only after a matched observation stores generation 1, a stored generation never rewinds, and active runs and attempts cannot be deleted. |
| Legacy      | Records without a journal authority or execution intent block all fresh claims with `ownership_unknown`; nothing adopts or recreates them.                                                                                                                                                                                     |

| Limit                       | Value                                                          |
| --------------------------- | -------------------------------------------------------------- |
| Scan page                   | 1 to 32 items, reply at most 64 KiB, cursor at most 1024 bytes |
| Offer read reply            | 2 MiB Offer plus 64 KiB envelope                               |
| Claim request and reply     | 64 KiB                                                         |
| Observe request / reply     | 75776 bytes (snapshot 73728 + 2048) / 1 MiB                    |
| Active execution charges    | 64                                                             |
| Pending rows read per claim | 4096                                                           |

The run-queue advisory reuses individual-fit and active isolation checks without claiming,
scanning pending work or predicting fairness. A null reason does not grant admission.
Once dispatched, the agent scheduler records each deferral in memory (`AdmissionWaits`, ≤ 1024 attempts)
and the snapshot carries it as advisory `admissionWait`; the queue reads it from the persisted header.

### Capacity and isolation at claim

- Ceilings are `min(installation policy, runtime observation)`; the registry
  binding must match the original exactly. Accepted defaults are not re-resolved.
- Logical CPU, memory, PID, output, staging cost and one concurrency unit are
  charged once at first claim. At most 64 active charges; inconsistent sums fail.
  The agent reports `maxConcurrent` as configured; below it the CPU queue decides,
  and a run that does not fit waits ([decision 063](../../decisions.md#063-the-cpu-queue-not-a-fixed-count-limits-an-agents-runs)).
- Lowered limits drain existing work; they never kill it. Unknown capacity blocks
  new claims, never observation or replay.
- Isolation is installation-wide across organisations and export jobs. An active
  isolated charge blocks every other claim; an isolated claim needs zero active
  charges. The oldest individually feasible queued isolated intent blocks younger
  parallel claims (`isolated_predecessor`); infeasible intents set no barrier. An
  intent is individually feasible when its profile is available and it fits the
  per-run ceilings, the total pool, the staging limits and current shared storage;
  active charges, concurrency and isolation locks are ignored for this test. Runtime
  ceilings are totals before reservations, so the claim subtracts active charges
  from them exactly once.
- Decision 036: a claim also waits while a charged run aims at the same target
  scheme, host and port (`same_target`), or while its organisation's charged CPU or
  memory plus its own would exceed the organisation cap (`organization_capacity`).
- The claim reads at most 4096 pending rows; overflow fails rather than truncates.
- A queued claim requires `cancellationRequested=false`; claim and cancellation
  serialise through the same SQLite worker.

## Delivery runtime

`startDeliveryRuntime` (`ports/delivery.ts`): one non-overlapping timer, default
250 ms (25 to 60000 ms). Each turn rotates queued, reconcile, events; scans at most
32 items, selects the first ready one and holds at most one original Offer or event
batch. No per-run timer, Offer backlog or automatic second attempt.

For a selected key: read Offer, claim, build the client from the stored journal
authority, then:

| Claim                | Action                                                                             |
| -------------------- | ---------------------------------------------------------------------------------- |
| `claimed`, no cancel | PUT the original Offer                                                             |
| `replay`             | GET snapshot first; only a validated scoped `attempt_not_found` 404 permits re-PUT |
| `acknowledged`       | GET snapshot only; a missing receipt never re-PUTs                                 |
| Any, cancel intent   | Never PUT; on scoped absence of an unacknowledged original, send `cancelOriginal`  |

The current scoped Run is read before PUT; `finished`, `errored` or an
active-attempt mismatch stops the action, while `cancelled` or cancel intent selects
`cancelOriginal`. That read does not serialise a later cancellation commit. After a
positive snapshot of a run with cancel intent, the runtime sends the ordinary
generation-1 cancel and observes its reply. An observation that releases the execution
charge ends the action without that Run read: there is nothing to cancel, and finalization
and deletion may commit first. A charged attempt stays in the reconcile lane.
Every positive snapshot goes to `observe`. Remote failures retain charge and advance
fairness; local validation or storage failures stop scheduling and call `onFailure`
once (`app/test/delivery/failures.test.ts`, `fairness.test.ts`), except a `queue_full`
refusal of any metadata call: the turn is skipped and retried
([turn failure review](#turn-failure-review)). The failure's fixed codes reach the
`agent_runtime_failed` log line ([storage](storage.md)).

## Event custody

`EventCustodyStore` (`app/src/ports/events.ts`): `scan`, `load`, `ingest`,
`confirmAck`, `recordProblem`. The binding is the exact `DispatchKey` plus stored
journal authority; acknowledged generation 1 and an output allocation are required.

- Discovery keeps acknowledged originals after charge release, terminal Run or
  outbox removal until output finalization or absence closure clears the obligation
  (`event_pending`, index `execution_event_pending`). Unbound legacy records appear
  as `unbound`, never with invented bindings. Paging is keyset with a captured upper
  position. Output adoption discovery (`output-custody/scan.ts`) uses the same
  obligation, index and keyset on its own `outputs` cursor lane; migration 009's
  `output_pending` is constantly 1 and its index serves no scan.
- One event turn selects one attempt: load state, confirm any outstanding ACK,
  GET from `durableThrough`, validate, ingest, then ACK only the committed prefix.
- Batches hold at most 100 events and 262144 bytes, each event at most 66048
  bytes; state replies at most 4096 bytes; scan pages as for dispatch. Event
  batches share the worker's two large-original slots; post-run producers hold one at most.
- `prepareEventBatch` (`app/src/domain/events/`) requires strictly consecutive
  sequences from `after + 1`, matching nested identities and
  `retainedStartSeq ≤ after + 1`.
- One immediate transaction rejects `after > durableThrough`, accepts equal
  duplicates at no charge, rejects conflicting duplicates with no change, appends
  the contiguous suffix and advances `durableThrough`. Only a committed result
  authorises a remote ACK up to `ackThrough`.
- `requestedThrough ≤ acknowledgedSeq ≤ durableThrough`;
  `0 ≤ ackConfirmedThrough ≤ durableThrough`, monotonic and idempotent. A lost
  ACK reply retries the stored prefix under the same authority. After a lost ingest
  reply the runtime reloads durable state before any ACK. An ACK never refunds event
  bytes.
- Each unique row charges UTF-8 bytes + 128 against the run's output payload
  allowance, capped at `min(maximum_payload_bytes, 64 MiB)` and 65536 rows.
- Problems: `cursor_expired`, `quota_exhausted`, `missing_receipt`,
  `replay_conflict`, each from a matched reply, never a generic 404. Expiry already
  covered by local `durableThrough` changes nothing; a real gap sets coverage
  `partial` permanently. Blocked attempts skip ingestion; no deletion, retry,
  release or invented stop follows. The first recorded problem stands; later
  identical problems change no counter or evidence. A problem for an exact finalized
  binding returns its final cursor and records nothing: the agent may forget or prune
  the attempt once its copy is released. Once the final sequence is
  known the log closes and the Run can end ([event recovery](event-recovery.md)).
- Snapshot `lastSeq`, Offer ACK and terminal Run never imply event durability; events
  never change Run state, outcome or allocation.

## Turn failure review

Each delivery metadata call is one worker transaction, so a call that fails commits
nothing. Retrying the turn is safe when a later turn repeats the remote effect already
issued without duplicating or losing state:

| Call                         | Already issued in the turn                      | A later turn                                                                                                                                                                   |
| ---------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scan` (dispatch, events)    | nothing                                         | Rescans; the lane cursor advances only after a valid page.                                                                                                                     |
| `readOffer`, `load`, `close` | nothing                                         | Repeats the read or idempotent closure.                                                                                                                                        |
| `claim`                      | nothing                                         | Reauthorises; a first claim committed whole or not at all.                                                                                                                     |
| `getRun`                     | nothing new (any PUT or GET was observed)       | Rereads before any PUT or cancel.                                                                                                                                              |
| `observe`                    | a positive PUT, `cancelOriginal`, GET or cancel | The claim, persisted before any PUT, is now `replay` or `acknowledged`: the reconcile lane GETs and observes the snapshot; a cancel is resent as the same generation-1 cancel. |
| `ingest`                     | a GET (read-only on the agent)                  | GETs from the same `durableThrough`; nothing was ACKed.                                                                                                                        |
| `confirmAck`                 | an ACK of a committed prefix                    | Sees `ackConfirmedThrough < durableThrough` and re-ACKs that prefix (monotonic).                                                                                               |
| `recordProblem`              | a GET with matched negative evidence            | GETs again and records it.                                                                                                                                                     |
| `confirmClosure`             | a discard ACK through `closedThrough`           | Finds the closure unconfirmed and resends the same discard ACK.                                                                                                                |

Every call is therefore retry-safe after a failure that committed nothing; each class decides whether a retry can succeed:

| Failure                                  | Handling                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queue_full`                             | Skipped and retried for every call (`busy.test.ts`, `busy-calls.test.ts`), as [storage](storage.md) asks of producers. A full mailbox or large-original slot refuses before sending; the worker's read-only refusal of more than 4096 pending facts rolls back, and while it persists fresh dispatch stalls but the reconcile and event lanes still turn. |
| `unavailable`                            | Fail-stop. Any `unavailable` reply or reply-capture failure fails the metadata client for good (`metadata-worker.ts`): every later call is refused and the client starts the storage exit itself. A delivery retry cannot succeed; the restart is the recovery. On PostgreSQL a lost connection or a serialization failure is `unavailable` too.          |
| `owned`, `closed`                        | Fail-stop. SQLite holds an exclusive lock from startup and PostgreSQL turns a refused reconnect into `unavailable`, so `owned` cannot occur; metadata closes only after delivery drains.                                                                                                                                                                  |
| `not_found`, `invalid_input`, `conflict` | Fail-stop. The binding came from the store's own scan; execution records are never deleted, their identity and journal authority are immutable, and only finalization clears `event_pending`, which the store already answers with the final cursor. A refusal is inconsistent stored state or a delivery bug, and a retry repeats it.                    |
| Reply, identity and batch checks         | Fail-stop. The transport has already validated schema and attempt identity; what remains is a store fault or an agent protocol violation (an ACK outside `requested..durable`, events past a final sequence), which a retry repeats. Quarantining one attempt instead would need a new blocked reason and a migration.                                    |

## Agent scheduling and capacity polling

| Loop                                                    | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent scheduler (`agent/src/scheduler/`)                | One pass at a time, first lane rotating charged, delivery, queued. At most 64 outstanding `drive` calls, one per scoped generation; aborted calls keep their slot until settled. Charged page 100 rows, at most 64 identities; delivery and queued pages `min(32, free slots)` with independent cursors. Interval 250 ms (50 to 5000); operation budget 30 s (100 ms to 300 s). Grants no launch or release authority; close drains originals only. A charged page with a continuation, or any malformed page, fails that pass before later lanes and does not advance its cursor. Status is running or closed, the outstanding count and a last-error category (`scan`, `drive`, `clock`).                                                                                                                                                                     |
| Capacity poller (`app/src/bootstrap/runtime-poller.ts`) | One iteration at a time, interval 250 ms (25 to 60000). Copies at most 64 KiB. After a null or refused observation, publishes null once if the last fact was accepted. Status is published, unknown, failed or closed; published is not permission to dispatch. Unexpected errors fence ticks. Only `invalid_input` or `invalid_value` on a non-null observation is a refusal. A full metadata mailbox (`queue_full`) is `busy`: nothing was published, the tick is skipped and the stored fact expires by itself. Any other error, or a refused null, is a failure (the backend then exits; see [storage](storage.md)); its failed status carries only the error's fixed codes, and a failed revocation is never reported as revoked. A reply after close neither publishes nor schedules. Status holds no credential, path, exception text or measured value. |

## Shutdown and failure ordering

- Capacity poller and delivery runtime share one runner gateway (`agent-owners.ts`).
- A fatal capacity error stops delivery synchronously; a delivery failure fences
  positive publication, drains the poller, then publishes null once.
- `close` on either loop stops new network mutation, aborts as a hint and awaits
  every original call and received positive observation, ingest or ACK
  confirmation. No PUT, cancel or ACK is issued after close.
- Bootstrap drains both loops, then the gateway, then metadata. `onFailure` must
  never await the runtime's own close.

## Related

- [Run lifecycle](run-lifecycle.md)
- [Decision 018: Docker host trust boundary](../../decisions.md#018-the-agent-is-trusted-with-docker-host-control)
- [Change capacity guide](../../../site/src/content/docs/guides/change-capacity.md)
- [System overview](../overview.md)

## Anchors

| Code                                                  | Reviewed       |
| ----------------------------------------------------- | -------------- |
| `app/src/ports/dispatch.ts`                           | `ee1cbb6ad7dd` |
| `app/src/ports/events.ts`                             | `2d1617cf41e5` |
| `app/src/adapters/outbound/sqlite/dispatch-claims.ts` | `35a7b0d1d1b8` |
| `app/src/adapters/outbound/runner/delivery/`          | `41f1383ec12d` |
| `agent/src/scheduler/`                                | `23f750075f72` |
| `app/src/bootstrap/runtime-poller.ts`                 | `9a32bda9fa24` |
