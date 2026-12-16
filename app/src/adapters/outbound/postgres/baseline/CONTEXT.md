# Postgres baseline, domain (c) (plan P4c)

Rules shared by all domains are in [../CONTEXT.md](../CONTEXT.md). Domain (c) is outputs, closures, output copy releases, output
deletion, settlement originals, history and search, and retention: 22 tables, 11 indexes and 159 triggers in `outputs.ts`,
`closures.ts`, `copy-releases.ts`, `deletions.ts`, `settlement.ts`, `history.ts` and `retention.ts`, plus 3 triggers on (a) tables
(folders/suites_history_delete, retention_batch_request). Domain (b) owns attempt_output_allocations and the export tables.

Cross-domain: `after-b.ts` adds the 11 FKs from (c) tables to (b) parents (allocations, execution_records, attempts, runs,
run_notes) and runs' history_summary_capture; `evidence-views.ts` creates the output_absence_evidence and output_finalization_evidence
views (boolean columns cast to 0/1 `::int`, as the application reads them). Both are in `crossDomainSql`, after (b)'s `after-c.ts`.

Originals: `originals.ts` writes the fences of every table that settlement purges (`purgedOriginal`, or
`originalFences` with only some retention events where a table writes its own insert fence, as
output_deletion_intents and output_deletion_files do).

Copy releases: `copy-releases.ts` is SQLite migration 051 (decision 057): output_copy_releases, `pending` then `cleaned`, inserted
only beside a finalization or absence receipt of the same attempt, Run and scope. No retention fences; settlement fences insert and
update, and `output_copy_release_retained` refuses a delete outside `purge:output_copy_releases` (the executor checks the key).

Phases: guards `cleanup_ack`, `stopped_history` and `source_stopped_history` (flag `insert`) join retention
and settlement. Callbacks that answered 0 with no frame open become `guardNotIn` (`IS NOT 1`) or `guardIn`
(`IS 1`) in `phases.ts`; for example `retention_insert_allowed('epoch')` is `reserve:epoch`,
`backend_settlement_delete(T)` is `purge:T` and `backend_settlement_insert` is `insert`.

Search: the folds folders/suites_history_insert/rename and run_notes_history_insert/update call the
`history_search_terms` callback and are not created. `../history-grams.ts` computes the same rows
(`runSearchTerms`, less terms holding a NUL, which the `length(term)=3` CHECK ignores); P5 writes them
on insert, and deletes then inserts them when the folded name or note changes.

Not faithful (c): `output_absence_digest` keeps only the SHA-256 of the bounded text (`absenceDigest`);
the application checks the canonical codec first (`admitAbsenceProof`). `valid_history_summary` keeps only
"valid JSON of at most 2,048 bytes"; `admitHistorySummary` checks the rest. `json_each` over a non-object
(`jsonMembers`) or non-array (`jsonElements`) yields no rows (SQLite visits array elements, object values or
the scalar). A JSON string or container compared with an integer column is NULL (SQLite applies numeric
affinity, or orders text after numbers). A guarded `CASE … ELSE x::json` inside a subquery still raises on
invalid JSON, because plpgsql binds NEW as constants and the planner folds the cast;
`beetle_json_keys_unique` (the one unique-keys check, `boundedUniqueJson`) therefore parses its text itself.

Tests: domain `c` of `dialect-equivalence.test.ts` runs on the (a) and (b) rows: 175 trigger cases (10 documented divergences) and 44
expression cases; `fixture-custody.ts` plants custody rows past their insert triggers. `postgres-history-grams.test.ts` checks the grams.
