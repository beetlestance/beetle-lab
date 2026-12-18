# Decision 064: One inconsistent attempt is set aside, not a backend stop

Status: accepted on 18 December 2026; retention Apply sets attempts aside since 18 December 2026.
Behaviour: [set-aside attempts](../system/contracts/set-aside.md), with the
[copy release](../system/contracts/copy-release.md#lane) and [retirement](../system/contracts/retirement.md) lanes.

## Context

Copy release, retirement, reclamation and settlement re-check an attempt's stored records before
they act: retained events against the event cursor, the stored output or absence proof against its
receipt, the charged bytes against custody, a copy-release row or deletion progress against the Run.
A mismatch raised `unavailable`, which the metadata worker treats as a storage failure: the backend
exits and Docker Compose restarts it. Since decision 057 every finalised Run is offered for copy
release, so one damaged attempt made the backend stop about a second after every start.

## Decision

- **Set the attempt aside.** A per-attempt integrity refusal raises `AttemptIntegrityError`, never a
  plain `unavailable`. The operation records one `attempt_set_asides` row (attempt, Run, scope, a
  closed reason, the lane that found it, the time) and refuses with the new storage code
  `attempt_set_aside`, which does not stop the worker. Copy release and retirement check before
  they write, so they record the row in the same transaction; reclamation records it in its own
  turn; deletion and settlement, whose refused work rolls back, record it in a new transaction.
- **Skip it everywhere.** The copy-release, retirement and settlement scans exclude a set-aside
  attempt, reclamation skips its Run, and each lane sets the item aside for the rest of its start.
  A restart therefore does not loop: the marker is durable.
- **Show it.** `Run.setAside` carries `reason`, `lane` and `setAsideAt` (closed enums); the result
  page says plainly that the run was set aside and why. Deleting it answers 409 `conflict`.
- **Logged once.** `{"event":"attempt_set_aside",attemptId,runId,reason,lane}` when the row is
  inserted; a second refusal keeps the first row.
- **Real failures still stop.** Connection loss, disk and I/O errors, unclassified SQLSTATEs, a
  broken Postgres bridge and any other stored-state refusal keep `unavailable` and stop the backend
  exactly as before. A path that does not set attempts aside still stops on the new error, whose
  code stays `unavailable`. Retention Apply sets aside under the `deletion` lane: it begins its
  candidates' deletions from the same facts, and one bad candidate refuses the whole Apply.

## Alternatives considered

- **Downgrade `unavailable` to an item refusal in the lanes**: rejected. A lost connection or a
  disk error would then be skipped as one bad item; only an explicit error can tell them apart.
- **Keep the in-memory set-aside only**: rejected. The backend still dies first, and after the
  restart the same attempt stops it again.
- **Repair or delete the attempt automatically**: rejected. The records disagree; nothing proves
  which side is right, and deleting would lose evidence and the agent's copy.
- **Mark the Run errored**: rejected. The test itself ran and its result stands; only its storage
  bookkeeping is inconsistent, so the state and outcome stay as recorded.

## Consequences

- Metadata migration 054 adds `attempt_set_asides` (immutable, never deleted, fenced from retention
  and settlement frames), mirrored in the PostgreSQL baseline (schema 54, domain c).
- A set-aside Run keeps its outputs, agent copy and charge, cannot be deleted, and so keeps a
  retired workspace from finishing its reclamation until the marker is cleared.
- Amended 18 December 2026 (maintainer's choice): the marker can be cleared only through the
  owner-only `clearRunSetAside` HTTP operation, which re-runs every check in one transaction and,
  if they pass, deletes the marker beside a permanent `attempt_set_aside_clearances` audit row
  (migration 057, baseline schema 57). Lanes that skipped it in a running process resume after a
  restart.
- The Run projection reads one more statement per page (five per ≤ 256 Runs).
