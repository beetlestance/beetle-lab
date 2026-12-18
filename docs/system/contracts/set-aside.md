# Set-aside attempts

When one attempt's stored records disagree with each other, the backend sets that attempt aside
instead of stopping ([decision 064](../../decisions/064-set-aside-inconsistent-attempt.md)). Copy
release, retirement, reclamation, deletion and settlement skip it; every other Run carries on. Real
storage faults still stop the backend, as the [metadata worker](storage.md#metadata-worker) describes.

## Integrity refusal

The per-attempt checks raise `AttemptIntegrityError` (`sqlite/attempt-set-aside/refusal.ts`) with a
closed reason. Its storage code stays `unavailable`, so a path that does not set attempts aside still
stops the backend exactly as before.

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
| `deletion`     | `beginOutputDeletion`                                                         | New, after the refusal rolled back |
| `settlement`   | `settleBackendOutput`, `readBackendSettlement`                                | New, after the refusal rolled back |

The marker is one `attempt_set_asides` row (migration 054; PostgreSQL baseline domain c): attempt
ID (key), Run, organisation and workspace, reason, lane and `set_aside_at`. Triggers refuse every
update and delete and any write inside a retention or settlement frame; no purge removes it. A second
refusal keeps the first row. The operation then refuses `attempt_set_aside`, which the metadata worker
passes on like any item refusal instead of failing. The worker logs
`{"component":"metadata","event":"attempt_set_aside",attemptId,runId,reason,lane}` once, when the
row is inserted.

## Skipping

- The copy-release, retirement and settlement scans exclude a marked attempt; reclamation skips its
  Run before reading facts; deletion facts (`captureFacts`) refuse it with `attempt_set_aside`, so
  retention preview counts it as unknown and never selects it.
- The lanes treat `attempt_set_aside` as an item refusal: copy release sets the item aside for the
  start, retirement and settlement quarantine the deletion (`deletion_set_aside`). The durable marker
  keeps a restart from offering it again.

## Run view

Run reads (`projectRuns`, one more statement per page) add `setAside` (`reason`, `lane`,
`setAsideAt`) when the Run's active attempt has a marker; the property is missing otherwise, and state,
outcome and results stay as recorded. HTTP maps the refusal to 409 `conflict`, so a manual delete of
a set-aside Run is refused. The result page shows the warning "This run was set aside" with the plain
reason, the lane, the time and the reason code (`SetAsideNotice`).

## Anchors

| Code                                                  | Reviewed       |
| ----------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/attempt-set-aside/` | `f1d3d34fc318` |
| `app/src/adapters/outbound/sqlite/migration054.ts`    | `df151700de1e` |
| `app/src/adapters/outbound/sqlite/run-projection.ts`  | `8029d50d7772` |
| `web/src/features/runs/result/SetAsideNotice.tsx`     | `69544d958a2e` |
