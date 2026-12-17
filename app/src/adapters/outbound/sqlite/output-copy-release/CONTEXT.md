# Output copy release metadata

Contract: docs/system/contracts/copy-release.md; decision 057.
Entry: copyReleaseCalls through Metadata.outputDeletions (worker operations in wire.ts).

scanCopyReleases pages <=32 eligible attempts by attempt ID: finalised, closed, performance,
cleanup control, active attempt, no deletion intent, no cleaned release, not set aside (decision 064).
copyReleaseRequest writes the pending row before deriving the exact retirement request
(../output-deletion/retirement-request.ts helpers). recordCopyRelease accepts only a validated
cleaned reply and moves pending -> cleaned once. Retained events or the release row disagreeing with
the Run raise AttemptIntegrityError (`event_history_mismatch`, `copy_release_mismatch`); the caller
records the set-aside marker in the same transaction (../attempt-set-aside/).

rows.ts is shared with output-deletion: releasedDeletionId makes a later deletion reuse the
release ID; agentDeletionId accepts either ID in ACK/settlement checks.
Migration 051 guards rows; settlement purge removes them (purge-order.ts).
Tests: app/test/output-copy-release.
