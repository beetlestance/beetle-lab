# Postgres metadata dialect (plan P4)

Not wired: nothing opens Postgres yet (the worker is P5). `dialect*.ts` hold pure SQL helpers; `baseline/`
creates metadata schema 51 (`POSTGRES_BASELINE_SCHEMA_VERSION` = `METADATA_SCHEMA_VERSION`) in one script.

Baseline: `baseline/index.ts` joins `common.ts` (`beetle_meta`, `beetle_guard`, `beetle_abort`, refusal
functions) with three domains, then `crossDomainSql`. (a) namespaces, installation rows, suites and inputs:
15 tables, 19 indexes. (b) runs, dispatch, execution, events and exports: 19 tables, 32 indexes. (c)
outputs, output copy releases, settlement, retention, history and search: 22 tables, 11 indexes ([baseline/CONTEXT.md](baseline/CONTEXT.md)).
`crossDomainSql` holds what reads across domains: (b) triggers on (c) tables (`after-c.ts`), the FKs from (c)
to (b) and runs' history_summary_capture (`after-b.ts`), and the two evidence views. The result has every
SQLite table, index and view and 516 of its 522 triggers; `deferredTriggers` lists the 6 gram folds the
application writes instead (`history-grams.ts`).

Mapping: INTEGER is `bigint` (flags stay 0/1), TEXT `text`, BLOB `bytea`; `typeof(x)='integer'` becomes
the column type; `length(CAST(x AS BLOB))` is `octet_length`; `GLOB` a regex (`globMatch`); `json_extract`
reads through `json`, not `jsonb`, so `1.0` stays real; `IS`/`IS NOT` are `IS [NOT] DISTINCT FROM`;
`char(1)` is `chr(1)`; `INDEXED BY` and `WITHOUT ROWID` drop; forward foreign keys are added by `ALTER TABLE`;
`offset` is reserved and quoted. `RAISE(ABORT, m)` is SQLSTATE 23000 with message m, so P5 maps it to
`conflict` as SQLite's 1811. A SQLite WHEN without a subquery becomes the trigger's own WHEN.

Guards: `retention_metadata_active()` and `backend_settlement_active()` read P3's flag,
`current_setting('beetle.<guard>', true)`. Callbacks that compared the exact row with the prepared frame
become phase checks (`guardOutside`, `guardNotIn`); the executors check the row first.

Not faithful: two triggers refusing one write report the first in name order (SQLite: newest first); both
are 23xxx. AFTER row triggers run at the end of the statement, not per row. A non-integer literal is rounded
into a `bigint` column (a bound one fails with 22P02, which P5 should map to `conflict`). SQLite's OR IGNORE
also skips CHECK and NOT NULL failures; `ON CONFLICT DO NOTHING` does not. A duplicate JSON key reads the last
value (SQLite: first). Key columns are NOT NULL. Two `json_extract` results compare through `jsonKey`: numbers
by value, `true`/`false` as 1/0, strings by text, a container by its stored text, which keeps the writer's
whitespace where SQLite minifies (key order counts in both). `COLLATE NOCASE` is `asciiLower`, which folds A-Z
only, as SQLite does; `lower()` would also fold non-ASCII letters. A non-array has no elements; the config
limit counts stored, not minified, text; `queue_order` is an identity column.

Tests: `app/test/storage/postgres-dialect.test.ts` (pure) and `dialect-equivalence.test.ts`, which compares the SQLite chain with
snapshots in `app/test/storage/postgres-baseline/` and runs the cases on SQLite. `ci/postgres-baseline` (required by `ci/checks`)
regenerates them on the pinned postgres:19 digest and fails on any diff or unexpected outcome; they record its `server_version`, so a
new digest needs new snapshots. Regenerate on that digest: `docker run -d --rm --name <c> -e POSTGRES_PASSWORD=<synthetic> postgres@sha256:ffa9a690…`,
then `node --import tsx app/test/storage/postgres-baseline/describe-postgres.ts <c> <domain>` and `… /trigger-parity.ts`; the output is byte-stable.
