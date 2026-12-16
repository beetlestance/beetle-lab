# Postgres baseline, domain (c) (plan P4c)

Rules shared with domains (a) and (b) are in [../CONTEXT.md](../CONTEXT.md). Domain (c) is outputs,
closures, output deletion, settlement originals, history and search, and retention: 21 tables, 11
indexes and 154 triggers in `outputs.ts`, `closures.ts`, `deletions.ts`, `settlement.ts`, `history.ts`
and `retention.ts`, plus 3 triggers on (a) tables (folders/suites_history_delete, retention_batch_request).
P4b's domain (b) owns attempt_output_allocations and the export tables.

Held back: `domainCAfterB` (`after-b.ts`, `evidence-views.ts`) needs P4b's tables and is not in
`baselineSql()`. It holds the 10 FKs from (c) tables to (b) parents (allocations, execution_records,
attempts, runs, run_notes), runs' history_summary_capture and the output_absence_evidence and
output_finalization_evidence views (boolean columns cast to 0/1 `::int`, as the application reads them).
Apply it after the (c) files and P4b's `domainBAfterCSql`. Applied together to P4b's tree with this
branch's files, the merged schema has every SQLite table, view, index and trigger except the six folds.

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
"valid JSON of at most 2,048 bytes"; `admitHistorySummary` checks the rest. Two `json_extract` results
compare through `jsonKey`: numbers by value, `true`/`false` as 1/0, a container by its stored text (SQLite
minifies it). `json_each` over a non-object (`jsonMembers`) or non-array (`jsonElements`) yields no rows
(SQLite visits array elements, object values or the scalar). A JSON string or container compared with an
integer column is NULL (SQLite applies numeric affinity, or orders text after numbers). `COLLATE NOCASE`
folds ASCII only (`asciiLower`); P4b's `equalsNoCase` uses `lower()`, which folds Unicode too.
A guarded `CASE … ELSE x::json` inside a subquery still raises on invalid JSON, because plpgsql binds NEW
as constants and the planner folds the cast; `beetle_json_keys_unique` therefore parses its text itself.

Tests: domain `c` of `dialect-equivalence.test.ts` (57 trigger and 35 expression cases, 8 documented
divergences) and `postgres-history-grams.test.ts`. `pendingAfterB` in `trigger-cases-c.ts` lists the 61
triggers whose cases need P4b's rows; the shape test omits the held-back FKs until then.
