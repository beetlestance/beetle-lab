# SQLite row-validation audit

A static reading of every metadata-database table at `66f47ab7`, with the
highest-risk gaps then fixed in source. It classifies each table by its weakest
production read path: a row read back from SQLite is either checked (type,
bound, identity and scope where relevant) before use, used only as a count or
existence probe, or cast without a check. SQL inside triggers, views and
`EXISTS` clauses returns no rows to application code and is not counted.

## Inventory

54 live tables and 3 views. `receipts_v1` and `input_blobs_v2` are renamed and
dropped inside their own migrations (002, 003). `recovery_control` and
`lease_state` live in separate SQLite files and are out of scope.

| Classification at `66f47ab7` | Tables |
| --- | --- |
| Checked on every read path (31) | organizations, folders, suite_revisions, suite_revision_run_counts, input_blobs, input_shapes, input_usage_counts, revision_input_pins, local_browser_session, dispatch_outbox, history_name_grams, history_name_progress, history_note_grams, run_notes, run_events, event_cursors, execution_output_payloads, execution_output_slots, execution_output_sources, execution_output_finalizations, execution_output_absences, execution_stopped_history, execution_source_stopped_history, output_deletion_files, export_sources, export_originals, export_artifacts, backend_output_cleanup_acks, backend_retired_runs, retention_storage, retention_workspace_epochs |
| Checked main path, one partial or unchecked path (17) | workspaces, settings, receipts, suites, runs, attempts, execution_intents, execution_records, attempt_output_allocations, execution_orders, run_pins, output_deletion_intents, execution_output_absence_finalizations, export_jobs, retention_snapshots, retention_progress, backend_replay_storage |
| Counts or existence only (3) | installation_storage_usage, export_absences, backend_cleanup_controls |
| Unchecked only (1) | attempt_targets |
| Read only by triggers (2) | namespace_deletions, export_input_pins |
| Views | output_finalization_evidence and output_absence_evidence checked inline; execution_output_charges counts only |

## Fixed after the audit

Paths are under `app/src/adapters/outbound/sqlite/`.

| Risk | Path | Now |
| --- | --- | --- |
| Admission, capacity | `dispatch-candidates.ts` pending, charged, run-capacity and original facts (7 joined tables, including `attempt_targets.target`) | `dispatch-fact.ts` checks every cell's type and bound; absent LEFT JOIN columns stay NULL |
| Admission | `export-jobs/claims.ts` claim and scan, `export-jobs/resources.ts` | `captureExportResource` checks queue order, profile, digest, sizes and mode; scan ids are UUIDs |
| Capacity, deletion | `output-deletion/index.ts` cleanup control reservation | Intent ids are UUIDs and must equal the key that selected the row |
| Deletion | `retention-selection/rows.ts` snapshot body | Parse failure is `unavailable`; the body's scope must be the row's workspace before Apply uses it |
| Deletion | `retention-selection/rows.ts` and `retention-manual/index.ts` run headers | `captureHeader` checks id, version, state, outcome and request time; the request time must match the validated run |

Tests: `app/test/storage/dispatch-rows.test.ts` and `app/test/storage/row-audit.test.ts`.

## Remaining partial paths

Lower risk; each is guarded downstream, by a schema CHECK or only reaches display.

| Area | Path | Gap |
| --- | --- | --- |
| Replay integrity | `store.ts:155` | A stored receipt is replayed after digest and size checks only (cancelRun is captured). Checking it against the command's API reply schema refused valid replays in 25 test files, so stored replies are not uniformly that shape; a per-operation capture is needed |
| Deletion | `retention-accounting/facts.ts:43-52` | Settings pin id and version unchecked until copied into a snapshot; JSON.parse not wrapped |
| Deletion | `namespace-deletion/marker.ts:51-52` | Settings id checked only as a string |
| Deletion | `output-deletion/settlement.ts:15,41-42`, `retirement-request.ts:26` | Summary fields are casts; identity, digest, bytes and counts are cross-checked |
| Deletion | `retired-reclaim/candidates.ts:42,50`, `retirement-scan.ts:49`, `settlement-scan.ts:45` | Ids checked as strings before a cursor; the run is re-read through `captureRunRow` |
| Deletion | `backend-settlement/facts.ts:124-126` | `queue_order` type unchecked; schema CHECK bounds it |
| Deletion | `retention-progress/observe.ts:116,152` | `issue_json` unchecked and unbounded in SQL; used only in an equality binding |
| Capacity | `output-reservations.ts:30`, `retention-accounting/expiry.ts:18`, `backend-settlement-guard/index.ts:77-82`, `run-usage.ts:28` | Byte cells checked as numbers, not safe non-negative integers |
| Integrity | `output-absence/index.ts:142-158` | Replay does not compare stored binding columns with the request |
| Reporting | `installation-status/index.ts:74-75,156` | Charged runs cast; totals checked and the reply validated downstream |
| Security | `local-session/index.ts:56` | `session_json` has no SQL size bound before parsing; validated after |
| Display | `workspace-summaries.ts:55`, `overview.ts`, `namespace-deletion/blockers.ts`, `run-pins/state.ts:12` | Raw casts; reply shape checked in the application layer |

## Malformed-row test gaps

Families with a validator but no test that corrupts a stored row and reads it
back: run_notes, run_pins, revision_input_pins, local_browser_session, suite-list
keys, execution_output_slots, absences and absence finalizations, both
stopped-history tables, output_deletion_intents and output_deletion_files,
backend_output_cleanup_acks, backend_replay_storage, retention_storage,
export_absences, export_artifacts and retention_snapshots body_json. Some
validators fail closed with a parse or rule error instead of
`StorageError('unavailable')`, for example `output-payloads/values.ts:21` and
`output-custody/source.ts:88-89`.
