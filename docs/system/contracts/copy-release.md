# Copy release

Once the backend has finalised a performance Run's output, it tells the agent so, and the agent
deletes its staging and output copy ([decision 057](../../decisions.md#057-the-backend-releases-the-agents-copy-once-finalised)).
The release reuses the existing [retirement](retirement.md) request: no new route, no protocol
field and no Journal migration. Settlement, deletion and tombstones are in
[outputs settlement](outputs-settlement.md).

## Eligibility

A Run's attempt is released when all of these hold, read in one metadata transaction:

| Fact                                                                      | Source                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| A finalisation receipt (source or absence) for the attempt                | `execution_output_finalizations` or `..._absence_finalizations` |
| The execution record is closed: `execution_charged=0`, `event_pending=0`  | `execution_records`                                             |
| It is a performance order (export output is excluded)                     | `execution_orders`                                              |
| A cleanup control row exists and the Run's active attempt is this attempt | `backend_cleanup_controls`, `runs`                              |
| No deletion intent exists and no release for the attempt is cleaned       | `output_deletion_intents`, `output_copy_releases`               |
| The attempt was not set aside (decision 064)                              | `attempt_set_asides`                                            |
| No [chart job](chart-worker.md) for the attempt is queued or running      | `execution_stopped_chart_jobs`                                  |

Runs finalised before the upgrade qualify the same way; the scanner finds them, so the migration
backfills nothing.

## Release identity

The request's `deletionId` is the release ID: SHA-256 of
`beetle-lab.output-copy-release.v1\n` followed by the attempt ID, as a version-4 UUID (nibble 12
is `4`, the variant nibble is `8`–`b`). It is a pure function of the attempt
(`app/src/domain/copy-release/`), so a restart or a replay sends the same request.

## Lane

`CopyReleases` is the fifth serial turn of the output-deletion runtime; it exists only when
retirement is wired.

1. Discover up to 32 eligible attempts per page, keyset by attempt ID.
2. `getOutputCopyReleaseRequest` inserts a `pending` row before the request leaves, then derives
   the exact `RetirementRequest` (scope, run version, facts, retained events) as deletion does.
3. Send it with `POST /runner/v1/attempts/{id}/output-retirement`.
4. A `cleaned` reply is validated as an `OutputRetirementReply` and moves the row to `cleaned`
   once; a replay of the same reply is a no-op.

| Outcome                                                       | Lane                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| `pending` reply, or a transport failure                       | Back off 1 s, doubling to 30 s; the item stays eligible     |
| `conflict`, `not_found`, `capacity_unavailable` from metadata | Set aside for this start (≤ 1024), `copy_release_set_aside` |
| Agent refusal                                                 | Set aside for this start, reason `agent_refused`            |
| `attempt_set_aside` from metadata (inconsistent records)      | Marker recorded, set aside for good; the scan skips it      |
| Empty pass                                                    | Idle 30 s                                                   |

## Deletion after release

The release row binds the request a later deletion sends. When a row exists, the deletion's
retirement request carries the release ID, so the agent sees an exact replay and answers with its
stored cleaned ACK; ACK, settlement and reply validators accept either the deletion's own ID or
the release ID. The backend tombstone keeps the deletion's own ID. A deletion that begins before
any release keeps its own ID, and the scanner then skips the Run. Settlement purges the release
row with the Run (`output_copy_releases`, ≤ 1 row per attempt).

## Storage

Metadata migration 051 creates `output_copy_releases`: `attempt_id`
key, unique `run_id` and `release_id`, scope, and `state` `pending` or `cleaned`. Triggers
require a matching finalisation on insert, keep identity immutable, allow only
`pending` → `cleaned`, refuse writes while settlement is active and refuse deletes except the
settlement purge. Rows are uncharged; the 4096-byte cleanup-control slack funds them.

## Limits

Once the agent commits the cleanup receipt (Journal 020), admission stops fitting that hold's
output and staging bytes (`agent/src/journal/disk-retention/facts.ts`), so finished Runs no longer
fill the agent pool. Until deletion, the Run's backend rows and the agent's hold row stay, so they
still count toward the agent's 4096-hold ceiling.

## Anchors

| Code                                                           | Reviewed       |
| -------------------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/output-copy-release/`        | `pending`      |
| `app/src/application/output-deletion-runtime/copy-releases.ts` | `4ccf02c7ce61` |
| `app/src/domain/copy-release/`                                 | `7abb41a0a35d` |
| `agent/src/journal/disk-retention/facts.ts`                    | `pending`      |
