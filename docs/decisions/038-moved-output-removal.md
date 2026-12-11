# Decision 038: Outputs copied by the data move may be removed

Status: accepted on 27 November 2026. Amends [decision 029](029-durable-staging-identity.md)
for backend output removal and completes [decision 037](037-installation-data-volume.md).

## Decision

A published output file that the settled data move copied into the volume may be
removed by its deletion intent, although its recorded identity no longer matches.

- **The fact.** On every ordinary setup, upgrade or origin run, setup projects the
  settled `move/record.json` into the backend data root as `data/backend/move.json`:
  `{version: 1, operationId, movedAt}`, owned by the runtime identity, mode 0600.
  `movedAt` is the record's settlement time. Before the move settles nothing is
  written; a home that never moved has no fact. The backend sees only
  `data/backend`, so it cannot read the record itself.
- **The bound.** The backend reads the fact once at start (malformed refuses start)
  and passes its nanosecond bound to the native output store.
- **Removal.** `prepareRemoval` and `remove` first try the strict recorded identity.
  On mismatch, and only with a fact, the file qualifies when its status change time
  is no later than `movedAt` and the durable proof of decision 029 holds: regular
  file, one link, the root's owner and device, mode 0600 and the sealed size and
  SHA-256. The file must not change during the proof.
- Without a fact, or for a file changed or created after the move, removal keeps the
  strict rule. Reads are unchanged. The recorded identity is never rewritten.

## Why

The move copies every file to a new inode under a new root, so every pre-move
output's recorded identity is dead. Explicit deletion of a pre-move run then refused
with `integrity` on every attempt, and the refusal stopped the whole deletion loop,
delivery and capacity (fixed separately: an item refusal now sets that one deletion
aside). Decision 029 said a restored copy gains no cleanup authority because
nothing proved where it came from. The settled move record is that proof for the
files it copied.

## Limits

The record keeps only the manifest digest, not the entry list, so membership is
proved by time and content, not by name: a file whose status last changed before
the move settled, holding exactly the sealed bytes. Anything else with that age and
those bytes would be an identical copy of the recorded output. Docker Desktop's
inode renumbering (decision 029) cannot recur inside the volume (decision 037).

## Alternatives

- Accept the durable proof for every removal: rejected. It drops the protection
  against replacements that decision 029 kept on purpose.
- Rewrite recorded identities during the move: rejected. The move must not write
  backend metadata, and a rewrite would hide a substitution.
- Store the full manifest in the record: possible later; the existing record cannot
  be changed after the move.

## Review triggers

Revisit if a second move or restore path appears, or if the record gains an entry list.
