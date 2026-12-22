# Set-aside attempts

When one attempt's stored records disagree with each other, the backend sets that attempt aside
instead of stopping ([decision 064](../../decisions.md#064-one-inconsistent-attempt-is-set-aside-not-a-backend-stop)). Copy
release, retirement, reclamation, deletion, retention Apply and settlement skip it; every other Run carries on. Real
storage faults still stop the backend, as the [metadata worker](storage.md#metadata-worker) describes.

## Integrity refusal

The per-attempt checks raise `AttemptIntegrityError` (`sqlite/attempt-set-aside/refusal.ts`) with a
closed reason. Its storage code stays `unavailable`, so a path that does not set attempts aside still
stops the backend exactly as before. Every path that reads deletion facts now sets attempts aside;
retention preview counts a refused Run as unknown and never selects it.

| Reason                   | Check that failed                                                           |
| ------------------------ | --------------------------------------------------------------------------- |
| `event_history_mismatch` | Retained events against the event cursor and closure (`retainedEvents`)     |
| `copy_release_mismatch`  | The copy-release row against the Run, scope and release ID                  |
| `output_mismatch`        | The adopted source output against its finalisation receipt                  |
| `absence_mismatch`       | The absence proof against its receipt                                       |
| `charge_mismatch`        | Charged bytes against manifest, events, artefacts and stopped history       |
| `deletion_mismatch`      | Deletion intent closure, attempt, file count or file receipts against facts |

## Marker

| Lane           | Operations                                                                    | Transaction                        |
| -------------- | ----------------------------------------------------------------------------- | ---------------------------------- |
| `copy_release` | `getOutputCopyReleaseRequest`, `recordOutputCopyRelease`                      | Same; the check precedes writes    |
| `retirement`   | `getOutputRetirementRequest`, `recordOutputCleanupAck`, `getOutputCleanupAck` | Same; the check precedes writes    |
| `reclaim`      | `reclaimRetiredOutputs`                                                       | Same turn; nothing begun for it    |
| `deletion`     | `beginOutputDeletion`, `applyWorkspaceRetention`                              | New, after the refusal rolled back |
| `settlement`   | `settleBackendOutput`, `readBackendSettlement`                                | New, after the refusal rolled back |

The marker is one `attempt_set_asides` row (migration 054; PostgreSQL baseline domain c): attempt
ID (key), Run, organisation and workspace, reason, lane and `set_aside_at`. Triggers refuse every
update and delete and any write inside a retention or settlement frame; no purge removes it. A second
refusal keeps the first row. The operation then refuses `attempt_set_aside`, which the metadata worker
passes on like any item refusal instead of failing. The worker logs
`{"component":"metadata","event":"attempt_set_aside",attemptId,runId,reason,lane}` once, when the
row is inserted.

A retention Apply begins one deletion per candidate from the same facts as `beginOutputDeletion`, so
its marker names the `deletion` lane. One bad candidate refuses the whole Apply with
`attempt_set_aside` (HTTP 409 `conflict`) and nothing of it is admitted; a fresh preview leaves the
set-aside Run out.

## Skipping

- The copy-release, retirement and settlement scans exclude a marked attempt; reclamation skips its
  Run before reading facts; deletion facts (`captureFacts`) refuse it with `attempt_set_aside`, so
  retention preview counts it as unknown and never selects it, and an Apply of an older preview
  that still lists it refuses with `attempt_set_aside` before any write.
- The lanes treat `attempt_set_aside` as an item refusal: copy release sets the item aside for the
  start, retirement and settlement quarantine the deletion (`deletion_set_aside`). The durable marker
  keeps a restart from offering it again.

## Run view

Run reads (`projectRuns`, one more statement per page) add `setAside` (`reason`, `lane`,
`setAsideAt`) when the Run's active attempt has a marker; the property is missing otherwise, and state,
outcome and results stay as recorded. HTTP maps the refusal to 409 `conflict`, so a manual delete of
a set-aside Run is refused. The result page shows the warning "This run was set aside" with the plain
reason, the lane, the time and the reason code (`SetAsideNotice`).

## Clearing

`POST …/runs/{runId}/set-aside-clearance` (`clearRunSetAside`, body `scope`, `requestId`,
`attemptId`) is the only way to clear a marker. It needs the owner's browser session and CSRF; the
bearer token is refused (not on the decision 059 and 077 allow-list) and the upgrade fence refuses it.
One metadata transaction (`sqlite/set-aside-clearance/`) checks the Run is visible and ended
(`run_active` otherwise) and that `attemptId` is its active attempt (`not_found` otherwise), then:

1. With no marker it answers 409 `conflict`, reason `not_set_aside`.
2. It inserts the `attempt_set_aside_clearances` row naming the marker exactly (attempt, Run, scope,
   reason, lane, `set_aside_at`), `cleared_at` and `actor` `owner_session`, and deletes the marker.
3. It re-runs every lane's check whatever lane recorded it: deletion facts with the full stopped
   history, retained events against the closure, the copy-release row, and a deletion intent against
   the facts (and its file receipts once its files are absent).
4. If one still fails, the transaction rolls back and the answer is 409 with that check's reason.

Migration 057 (PostgreSQL baseline schema 57, migration step 57) is the repair frame: a clearance
needs its exact marker, and the marker's delete trigger refuses unless that clearance exists. A
clearance is immutable and never deleted; neither table is written in a retention or settlement
frame. A replay of the same `requestId` returns the recorded clearance. On success the worker logs
`{"component":"metadata","event":"attempt_set_aside_cleared",attemptId,runId,reason,lane}`. The
result page's banner offers the owner "Check again and clear…" with a confirmation and shows a
refusal's reason.

The clearance takes effect at once, with no restart. Reclaim and retention read the marker from the
database each scan. After a cleared outcome (a replay included) the HTTP route notifies an
in-process signal that the output-deletion runtime subscribes to: copy release forgets the attempt
in its in-memory set and ends its idle wait, and retirement and settlement release the Run's
deletions that `attempt_set_aside` put in quarantine, so the next scan offers them again. A
deletion quarantined for a file refusal or a settlement conflict stays aside until restart.

## Anchors

| Code                                                    | Reviewed       |
| ------------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/attempt-set-aside/`   | `bfe3a98c417b` |
| `app/src/adapters/outbound/sqlite/migration054.ts`      | `df151700de1e` |
| `app/src/adapters/outbound/sqlite/set-aside-clearance/` | `de7859f74ea6` |
| `app/src/adapters/outbound/sqlite/migration057.ts`      | `90ba06f4131e` |
| `app/src/adapters/outbound/sqlite/run-projection.ts`    | `8029d50d7772` |
| `web/src/features/runs/result/SetAsideNotice.tsx`       | `f7ce8d740684` |
