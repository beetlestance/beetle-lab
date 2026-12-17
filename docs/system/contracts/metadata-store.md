# Metadata store

How an installation keeps its metadata in a PostgreSQL database the operator runs instead of
`data/backend/metadata.sqlite`: the binding and its start check, the marker row, fresh setup,
the round-trip warning and `setup store move metadata` (plan P6,
[decision 044](../../decisions/044-bring-your-own-store.md)). The selector, the overlay and the
artefact store are in [external stores](external-stores.md).

## Binding and start check

`BEETLE_DATABASE_URL` (`postgres://user@host[:port]/database`, at most an `sslmode`, default
`verify-full`) names a PostgreSQL 19 database; `BEETLE_DATABASE_PASSWORD_FILE` and `_CA_FILE` are
absolute paths read as private files. Parsing is strict (`configuration`,
`app/src/bootstrap/metadata-binding.ts`). Every backend start compares it with `stores.metadata`
(`app/src/bootstrap/metadata-store.ts`): neither is SQLite; the URL without a binding is
`binding_changed` (`not_moved`: setting it never moves SQLite data); a binding with no URL or a
different host, port or database is `binding_changed` (`changed`); equal selects the PostgreSQL
worker (`app/src/adapters/outbound/postgres/CONTEXT.md`). There is no fallback to SQLite. Setup
compares `BEETLE_DATABASE_*` with the binding the same way on every installed command (printing
`binding_changed metadata_store`), except the metadata move, which compares itself.

The database also holds `beetle_installation` outside the baseline: one row naming the
installation ID and, after a move, the move's operation ID. Opening the worker with a binding checks
it and refuses another installation's database (`conflict`). Setup and the move open their own
session (`postgres/setup/`, application name `beetle-lab-setup`, statement timeout at most 120 s and
the operation's deadline) and check, before writing, PostgreSQL 19 or later and `CREATE` on the
session's current schema (`invalid_input`).

**Round trips.** Fresh setup and a move to the database time 20 `SELECT 1` through the same worker
session after one warm-up statement. The median and maximum, the sample count and the limit (1 ms)
are in the output's `metadataStore.roundTrip`. A median above 1 ms is not refused: setup prints
`metadata_store_slow` on stderr with the measured median and the limit, because every request takes
several round trips and the supported deployment puts the database on the same host or network.
`sslmode` other than `verify-full` prints `metadata_store_tls` and is recorded as `tlsOptOut`.

The selector's `stores.metadata` is `{kind: 'postgres', host, port, database, installationId}`.
A selector rename that records or removes it keeps `stores.artefacts`, and the reverse.

## Fresh setup

A fresh setup binds the database after the artefact store's marker and before anything local
(`tools/install/src/metadata-store.ts`): an empty database receives the baseline and the marker row in one transaction; a database already holding
this installation's marker and baseline is reused unchanged (a rerun); any other table, or another
installation's marker, is `conflict`, and a server below 19 or missing privileges is
`invalid_input`. Then `stores.metadata` is recorded with the rest of the selector, and no
`metadata.sqlite` is created.

## Store move

`setup store move metadata --to external|local --operation-id <uuid>` (`tools/install/store-move/metadata.ts`)
copies every baseline table between `data/backend/metadata.sqlite` and the database offline.
`--to external` needs `BEETLE_DATABASE_*` and no `stores.metadata`; `--to local` needs the recorded
settings and no `metadata.sqlite` (`conflict`).

- **Gate.** As the artefact move: selector `ready`, both startup leases, the upgrade's quiescence
  checks read from the source (through the PostgreSQL session, read-only, when moving back), and this
  release's schema. A move runs only while the artefact move is settled, and the reverse.
- **Record.** `<home>/store-move/metadata.json` (`copying`, `switching`, `switched`, `failed`;
  table and row counts, and once verified a SHA-256 over the per-table digests and identity marks).
  While it is `copying` or `switching`, setup refuses every other command with `store_move_required`.
  There is no backend fact: until the selector rename the backend keeps using the recorded store.
- **Copy and verify.** One target transaction: each table read in key order, 50 rows a page,
  triggers and foreign keys deferred, identity high-water marks set; then per table the row count
  and an order-independent digest of the typed values are compared with the source, and only a
  match commits (with the marker row naming the operation, to PostgreSQL). A mismatch rolls the
  target back, records `failed` and is `recovery_required`; the binding is unchanged.
- **Switch.** To PostgreSQL: the selector rename, then `metadata.sqlite` is kept as
  `metadata.sqlite.moved-<operation>`. To SQLite: the copy is written to
  `metadata.sqlite.move-<operation>`, linked into place without overwriting, then the selector
  rename. The database is left as it was. A rerun resumes at the step it stopped (a committed copy
  is verified again before it is trusted); a switched ID replays `unchanged`. Output: one JSON line
  `{status, installationId, operationId, to, tables, rows}` with `metadataStore` for `--to external`.

## Upgrade, capacity and backup

On a PostgreSQL binding, `setup upgrade` refuses `upgrade_blocked metadata_store` and a capacity
change refuses `external_store`, before either writes anything: both still rewrite `metadata.sqlite` (plan P7).
The way through is `setup store move metadata --to local`, the command, then the move back.
Cold backup refuses a selector with `stores` (`external_store`,
[external stores](external-stores.md#backup-and-restore)).

## Tests

With `BEETLE_TEST_POSTGRES_URL` (`CI_POSTGRES=1` fails rather than skips without it):
`tools/install/test/store-move-metadata.test.ts` (fresh setup, the round-trip warning through a
delaying proxy, both directions, rollback, resume after each step, cold inspection through the
PostgreSQL session), `app/test/storage/metadata-move.test.ts` (both directions, the application
reading the copy, a mismatch rolled back) and `app/test/storage/metadata-move-digest.test.ts`.

## Related

- [External stores](external-stores.md), [Upgrade](upgrade.md), [Storage](storage.md)

## Anchors

| Code                                           | Reviewed       |
| ---------------------------------------------- | -------------- |
| `app/src/bootstrap/metadata-binding.ts`        | `962bdfd5d1a9` |
| `app/src/bootstrap/metadata-store.ts`          | `b9dd89edb36c` |
| `app/src/adapters/outbound/postgres/marker.ts` | `5e92b18b2f0c` |
| `app/src/adapters/outbound/postgres/setup/`    | `fd1ddd8d820b` |
| `app/src/adapters/outbound/metadata-move/`     | `024fed9ea405` |
| `tools/install/src/metadata-store.ts`          | `14824544aafc` |
| `tools/install/compose/metadata.ts`            | `ba316956b6f6` |
| `tools/install/store-move/metadata.ts`         | `810d54016e9c` |
| `tools/install/store-move/metadata-record.ts`  | `cdb1f03b8d40` |
| `tools/install/store-move/metadata-files.ts`   | `b61733d49a6b` |
| `tools/install/capacity/index.ts`              | `af3631c51293` |
| `tools/install/upgrade/store.ts`               | `c029d35c62a0` |
