# Postgres metadata (plans P4 and P5)

`dialect*.ts` hold pure SQL helpers; `baseline/` creates metadata schema `POSTGRES_BASELINE_SCHEMA_VERSION` in one script
([baseline/CONTEXT.md](baseline/CONTEXT.md)): every SQLite table, index and view and 511 of 517 triggers;
the 6 gram folds are written by the application on Postgres only (`grams.ts`, a no-op on SQLite).

Worker (P5): the SQLite metadata worker opens `PostgresConnection` (`connection.ts`) when `options.postgres`
is set, from a bound `stores.metadata` ([external stores](../../../../../docs/system/contracts/external-stores.md#metadata-store)).
The worker stays synchronous: `bridge.ts` posts each statement to a helper thread (`helper.ts`, async `pg`) and
blocks in `Atomics.wait` slices on a shared signal word; the helper beats a heartbeat word every 50 ms. A dead or
wedged helper, a missed deadline (statement timeout + 500 ms) or a protocol fault breaks the bridge for good and
terminates it. Helper: `execArgv: []`, 32 MiB old generation. `helper-session.ts`: TLS from `sslmode`
(`verify-full` default, CA file), password file, `statement_timeout`, `application_name`, a session advisory
lock (`owner-lock.ts`; held elsewhere is `owned`), and one idle reconnect that retakes the lock (inside a
transaction, a dropped session is `unavailable`). `worker.ts` checks server ≥ 19 and `beetle_meta`: newer is
`schema_newer`, older or missing `unavailable`. Statement times feed `storage-latency.ts` as `postgres_statement`.

Translator (`translate*.ts`, `sql-tokens.ts`): the adapters' SQLite text becomes Postgres text, cached per
statement. `?` is `$n`, cast from the bound value unless Postgres infers it; NULL is inline. `IS` is
`IS [NOT] DISTINCT FROM`, `INSERT OR IGNORE` is `ON CONFLICT DO NOTHING`, `INDEXED BY` drops, two PRAGMAs are
shimmed. `json_extract` is `json` in a SELECT list (read back as SQLite does), numeric beside arithmetic, else
text; `strftime`, `unixepoch`, `typeof`, `GLOB` and boolean aggregates map to `dialect.ts`. `group_concat`,
`printf` and `json_group_*` are refused, not guessed; `json_each` has no rewrite. Only exercised statements are proven.

Errors (`sqlstate.ts`): 23xxx and 22P02 are `conflict` (as SQLite's 1811), 08xxx and 57P01–05 `unavailable`,
others the internal mapping. `RAISE(ABORT, m)` is 23000 with message m. Guards: `beetle.<guard>` and
`beetle.<guard>_row` by `SET LOCAL` ([guard-state](../sqlite/guard-state/CONTEXT.md)).

Not faithful: two refusing triggers report the first in name order; AFTER row triggers run at statement end;
OR IGNORE does not skip CHECK or NOT NULL failures; a failed statement aborts the transaction; a duplicate JSON
key reads the last value; `COLLATE NOCASE` is `asciiLower`; `queue_order` is an identity read by `RETURNING`.

Tests: `app/test/storage/postgres-worker/` (bridge, translator, session), `app/test/metadata-conformance/`
(both dialects), `postgres-dialect.test.ts` and `dialect-equivalence.test.ts` with snapshots in
`app/test/storage/postgres-baseline/`. Postgres tests need `BEETLE_TEST_POSTGRES_URL` (a user that may CREATE
DATABASE); `CI_POSTGRES=1` without it fails. Regenerate snapshots: `docker run -d --rm --name <c> -e
POSTGRES_PASSWORD=<synthetic> postgres:19`, then `node --import tsx app/test/storage/postgres-baseline/describe-postgres.ts <c> <domain>`.
