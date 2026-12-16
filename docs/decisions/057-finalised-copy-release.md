# Decision 057: The backend releases the agent's copy once finalised

Status: accepted on 16 December 2026.
Behaviour: [copy release](../system/contracts/copy-release.md).

## Decision

- **Explicit acknowledgement.** After a performance Run's output is finalised (source or absence
  receipt, execution closed) and no deletion has begun, the backend sends the agent the existing
  output-retirement request. The agent's existing retirement pipeline then deletes its staging and
  output copy.
- **Deterministic ID.** The request's `deletionId` is a UUID derived from the attempt ID, so
  restarts and replays send the same request.
- **One release, one deletion.** A pending release row is written before the request leaves. A
  later deletion reuses the release ID for its retirement, so the agent sees an exact replay.
  The backend tombstone keeps the deletion's own ID.
- **Old Runs too.** Runs finalised before the upgrade are released by the same scanner; nothing
  is backfilled. Export output is excluded.

## Why

Until now the agent kept every finalised copy until a user or retention deleted the Run, so a
busy installation filled agent disk with output the backend already held. The retirement
request already proves finalisation and is idempotent at the agent, so reusing it needs no agent
or protocol change.

## Alternatives

- **A new runner route for release**: rejected. It would duplicate retirement's validation,
  replay and ACK storage, and need agent and contract changes.
- **Journal tables for released copies**: rejected. The agent already records retirement; a
  second ledger would need its own migrations and recovery.
- **Release inside deletion only**: rejected. It frees disk only when a Run is deleted.

## Limits

- Release frees agent disk, and admission stops fitting a hold's output and staging bytes once
  its cleanup receipt commits (a read-time figure, like the sealed-source figure before it). The
  hold row stays until deletion, so finalised Runs still count toward the 4096-hold ceiling.
- Grace periods and work units wait for R5.

## Consequences

- Metadata gains `output_copy_releases` (migration 051), uncharged and
  purged with the Run at settlement.
- ACK and settlement validators accept two IDs for one deletion: its own and the release ID.
