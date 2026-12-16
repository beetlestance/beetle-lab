# Postgres metadata dialect (plan P4)

Not wired: nothing opens Postgres yet (the worker is P5) and no SQLite module imports this folder.
`dialect.ts` holds pure SQL helpers; `baseline/` creates metadata schema 50 (`POSTGRES_BASELINE_SCHEMA_VERSION`,
equal to `METADATA_SCHEMA_VERSION`) in one script in place of the migration chain.

Baseline: `baseline/index.ts` joins `common.ts` (`beetle_meta`, `beetle_guard`, `beetle_abort`, refusal
functions) with the domain files. Built: (a) namespaces, installation rows, suites and inputs, 15 tables,
19 indexes, 136 triggers; (b) runs, dispatch, execution, events and exports, 19 tables, 32 indexes, 187
triggers. P4c adds outputs, settlement, retention, history and search. `deferredTriggers` lists 40 SQLite
triggers on built tables still to come: 10 read a (c) table or the retired `history_search_terms` callback;
30 wait in `after-c.ts` (`domainBAfterCSql`, outside `baselineSql()`).

Mapping: INTEGER is `bigint` (flags stay 0/1), TEXT `text`, BLOB `bytea`; `typeof(x)='integer'` becomes
the column type; `length(CAST(x AS BLOB))` is `octet_length`; `GLOB` a regex (`globMatch`); `json_extract`
reads through `json`, not `jsonb`, so `1.0` stays real (`dialect.ts`, `dialect-values.ts`);
`IS`/`IS NOT` are `IS [NOT] DISTINCT FROM`; `char(1)` is `chr(1)`; `INDEXED BY` and `WITHOUT ROWID` drop;
forward foreign keys are added by `ALTER TABLE`; `offset` is reserved and quoted. `RAISE(ABORT, m)` is
SQLSTATE 23000 with message m, so P5 maps it to `conflict` as SQLite's 1811. A SQLite WHEN without a
subquery becomes the trigger's own WHEN, calling `beetle_refuse(message)`.

Guards: `retention_metadata_active()` and `backend_settlement_active()` read P3's flag,
`current_setting('beetle.<guard>', true)`. Callbacks that compared the exact row with the prepared frame
(`retention_owner_write_allowed`, `retention_counter_allowed`, `backend_settlement_counter`,
`backend_settlement_delete`) become phase checks (`guardOutside`); the executors check the row first.

Not faithful: two triggers refusing one write report the first in name order (SQLite: newest first);
both are 23xxx. AFTER row triggers run at the end of the statement, not per row, so a multi-row write
that reads its own earlier charge differs. A non-integer literal is rounded into a `bigint` column (a
bound one fails with 22P02, which P5 should map to `conflict`). SQLite's OR IGNORE also skips CHECK and
NOT NULL failures; `ON CONFLICT DO NOTHING` does not. A duplicate JSON key reads the last value (SQLite: first).
Key columns are NOT NULL; SQLite lets a TEXT primary key hold NULL, which no adapter write does.
JSON compares as `jsonb` (key order ignored, `true` is not `1`, a string is not an integer); a non-array has
no elements; the config limit counts stored, not minified, text; `queue_order` is an identity column; the
export_absences CHECK reads the digest, not the codec.

Tests: `app/test/storage/postgres-dialect.test.ts` (pure) and `dialect-equivalence.test.ts`, which compares the
SQLite chain with snapshots in `app/test/storage/postgres-baseline/` and runs the cases on SQLite. Regenerate after
a baseline change: `docker run -d --rm --name <c> -e POSTGRES_PASSWORD=<synthetic> postgres:19`, then
`node --import tsx app/test/storage/postgres-baseline/describe-postgres.ts <c> <domain>` and `… /trigger-parity.ts`.
