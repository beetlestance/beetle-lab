# Postgres metadata (plans P4 and P5)

`dialect*.ts` hold pure SQL helpers; `baseline/` creates metadata schema 75 (`POSTGRES_BASELINE_SCHEMA_VERSION` = `METADATA_SCHEMA_VERSION`)
in one script ([baseline/CONTEXT.md](baseline/CONTEXT.md)): (a) namespaces, installation rows (with the access tables of migration 061, decision 077), suites and inputs; (b) runs, dispatch,
execution, events and exports; (c) outputs, copy releases, set-aside attempts and clearances (migrations 054 and 057, decision 064), the stopped chart jobs (058, decision 065), the interim live history (060, decision 076), settlement, retention, history and search; then `crossDomainSql`. Every SQLite
table, index and view and 552 of 558 triggers; the 6 gram folds are written by the application on Postgres only (`grams.ts`, a no-op on SQLite). `migrations.ts`: the chain from the floor (53, 3.0.0) to the baseline (steps 54 set-asides, 55 `cpu_unavailable`, 56 empty, 57 clearances, 58 chart jobs, 61 access, 66 run host, 71 damaged copies), run inside the caller's transaction by the upgrade's copy and in-place paths; a step may hold only statements that run in a transaction block (decision 067). P7: every foreign key not already deferred is `DEFERRABLE INITIALLY IMMEDIATE`, so `SET CONSTRAINTS ALL DEFERRED` (the `defer_foreign_keys` shim) defers all of them as SQLite does.

Worker (P5): the SQLite metadata worker opens `PostgresConnection` (`connection.ts`) when `options.postgres`
is set, from a bound `stores.metadata` ([metadata store](../../../../../docs/system/contracts/metadata-store.md)). P6: `marker.ts`
(`beetle_installation`, checked on open), `setup/` (setup's session, privilege checks, round trips), `execNative`/`queryNative` untranslated.
The worker stays synchronous: `bridge.ts` posts each statement to a helper thread (`helper.ts`, async `pg`) and
blocks in `Atomics.wait` slices on a shared signal word; the helper beats a heartbeat word every 50 ms. A dead or
wedged helper (2 s of the caller's waits without a heartbeat), a missed deadline (statement timeout of 25 s, decision 085, + 500 ms) or a protocol fault breaks the bridge for good and
terminates it. Helper: `execArgv: []`, 32 MiB old generation; a process-wide `--max-old-space-size` or `--max-semi-space-size` (NODE_OPTIONS) overrides that, so the helper refuses to start with `heap_limit` (`unavailable`) when V8 reports a larger limit. `helper-session.ts`: TLS from `sslmode`
(`verify-full` default, CA file), password file, `statement_timeout` and an idle-in-transaction timeout, `application_name`, a session advisory
lock (`owner-lock.ts`; held elsewhere is `owned`), and one idle reconnect that retakes the lock (inside a
transaction, a dropped session is `unavailable`). A binding's `schema` (plan P7, an upgrade's copy `beetle_<operation>`) is the session's `search_path`, set in the startup options. `worker.ts` checks server ≥ 19 and `beetle_meta`: newer is
`schema_newer`, older or missing `unavailable`. Statement times feed `storage-latency.ts` as `postgres_statement`.

Translator (`translate*.ts`, `sql-tokens.ts`): the adapters' SQLite text becomes Postgres text, cached per
statement. `?` is `$n`, cast from the bound value unless Postgres infers it; NULL is inline. `IS` is
`IS [NOT] DISTINCT FROM`, `INSERT OR IGNORE` is `ON CONFLICT DO NOTHING`, `INDEXED BY` drops, `CROSS JOIN … ON` is
`JOIN … ON`, the reserved column `offset` is quoted, two PRAGMAs are shimmed. `json_extract` is `json` in a SELECT list (read back as SQLite does), numeric beside arithmetic, else
text; `strftime`, `unixepoch`, `typeof`, `GLOB` and boolean aggregates map to `dialect.ts`. `group_concat`,
`printf` and `json_group_*` are refused, not guessed; `json_array` is SQLite's text (no spaces); `json_each` has no rewrite (no runtime statement needs one). Only exercised statements are proven.

Errors (`sqlstate.ts`): 23xxx and 22P02 are `conflict` (as SQLite's 1811), 08xxx and 57P01–05 `unavailable`,
42xxx, 0A000 and other 22xxx (a statement the server cannot run) and a statement the translator refuses are `internal`: that
operation fails (HTTP `internal_error`; a background item is set aside for this start) and the backend stays up, and one
`statement_failed` line names the SQLSTATE and the statement. The adapters bind positionally, so a statement never uses `?1`.
Other SQLSTATEs take the internal mapping, `unavailable`, which fences the store and ends the backend. `RAISE(ABORT, m)` is 23000 with message m. Guards: `beetle.<guard>` and `beetle.<guard>_row` by
`SET LOCAL` ([guard-state](../sqlite/guard-state/CONTEXT.md)); triggers compare row keys by `guardRowIs` ([baseline](baseline/CONTEXT.md)).

Not faithful: two refusing triggers report the first in name order; AFTER row triggers run at statement end;
OR IGNORE does not skip CHECK or NOT NULL failures; a failed statement aborts the transaction; a duplicate JSON
key reads the last value; `COLLATE NOCASE` is `asciiLower`; `queue_order` is an identity read by `RETURNING`.

Tests: `app/test/storage/postgres-worker/` (bridge, translator, session, row keys), `app/test/metadata-conformance/` (both dialects;
needs `BEETLE_TEST_POSTGRES_URL` for a user that may CREATE DATABASE; `CI_POSTGRES=1` without it fails), `postgres-dialect.test.ts`
and `dialect-equivalence.test.ts` with snapshots in `app/test/storage/postgres-baseline/`. `ci/postgres-baseline` (required by
`ci/checks`) regenerates them on the pinned postgres:19 digest and fails on any diff; they record its `server_version`. Regenerate:
`docker run -d --rm --name <c> -e POSTGRES_PASSWORD=<synthetic> postgres@sha256:ffa9a690…`, then `describe-postgres.ts <c> <domain>`
and `trigger-parity.ts <c> <domain>` under `app/test/storage/postgres-baseline/`; the output is byte-stable.
