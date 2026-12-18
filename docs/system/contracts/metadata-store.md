# Metadata store

How an installation keeps its metadata in a PostgreSQL database the operator runs instead of
`data/backend/metadata.sqlite`: the binding and its start check, the marker row, fresh setup,
the round-trip warning and `setup store move metadata`
([decision 044](../../decisions.md#044-bring-your-own-postgres-and-s3)). The selector, the overlay and the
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

`stores.metadata` may also record `schema`, `beetle_` and the upgrade's operation ID in 32 hex
digits; the backend and setup open their sessions with it as `search_path`. Absent, the role's
default schema holds the metadata, as fresh setup and a move create it.

**Upgrade** (`tools/install/upgrade/metadata-schema.ts`, [decision 067](../../decisions.md#067-without-create-a-postgresql-upgrade-migrates-in-place)).
Before the leases, setup's session on the bound schema must answer
(`upgrade_blocked store_unreachable`) and find this installation's marker
(`binding_changed metadata_store`); nothing is written before these pass. The quiescence checks
read through the same session, read-only. The metadata step then takes one of two paths and
records it in the upgrade receipt as `metadataPath` before it runs (a resume keeps it):
`schema_copy` when the user has `CREATE` on the database (or the binding already names this
operation's copy), else `in_place`. The serving backend reports the same choice in advance, read-only,
as `getUpgradeStatus.preChecks.metadata` ([upgrade](upgrade.md#command), decision 071).

- `schema_copy` copies the bound schema into `beetle_<operation>` in one transaction
  (`metadata-move/schema-copy.ts`): this installation's other upgrade schemas are dropped, the
  baseline and a marker naming the operation are created, every carried table is copied with
  `INSERT … SELECT`, identity marks follow, each table's count and digest and the marks are compared
  with the source, then the copy is migrated; only then it commits. A mismatch rolls everything back
  and is `recovery_required`, with the binding unchanged. Then one selector rename records `schema`
  (the fence stays). A rerun verifies a committed copy again before binding it; a bound copy must be
  at this release's schema. Rollback restores the sealed selector, whose binding names the untouched
  source. Activation keeps the source; the next upgrade drops it. The schema a fresh setup or a move
  created is never dropped.
- `in_place` (`metadata-move/schema-in-place.ts`) migrates the bound schema itself in one
  transaction: the marker must name this installation, the chain runs, and the schema must end at
  this release's number before it commits. Any failure rolls it all back, leaving the schema as it
  was, and is `recovery_required`; there is no prompt. The binding does not change, and a rerun over
  a schema already at this release's number runs no step. A rollback restores the root but cannot
  return the metadata.

`setup upgrade` results (`status`, `rollback` and the rest) carry `metadataPath` and
`metadataRollback`: `automatic` after `schema_copy`, `operator_backup` after `in_place`, meaning the
operator restores their own database backup together with the previous release. It is
`operator_backup` even when the in-place transaction rolled back, since the path is recorded before
it runs. SQLite installations carry neither. The health check's candidate backend gets
`BEETLE_DATABASE_*` and read-only copies of the setup container's mounts that hold the password and
CA files (`candidate.ts`).

**Migration chain** (`postgres/migrations.ts`). A fresh database is created at the baseline's
number; an older one is carried by numbered steps, each `to - 1` to `to`, from the floor (53, the
baseline 3.0.0 created) to the baseline, run by both paths inside their transaction, each number recorded in
`beetle_meta`. A step may hold only statements PostgreSQL runs inside a transaction block: the
runner refuses transaction control, `CONCURRENTLY`, `VACUUM`, database, tablespace and subscription
DDL, `ALTER SYSTEM`, whole-database `REINDEX` and `CLUSTER`, `DISCARD ALL` and `ALTER TYPE … ADD
VALUE` before anything runs (`non_transactional`), and a gap is `version`. The only step is 57
(set-aside clearances, decision 064); schemas 55 and 56 changed the baseline without a step yet, so
the chain from 54 still refuses with `version` until they get theirs. The copy is created with this
release's baseline, so it verifies only against a source at that number.

**Capacity.** `setup` capacity changes open setup's session on the bound schema, prove the cold
state through it (`openColdSource` with a metadata reader) and write the settings in one
transaction, then publish the generation, resumable by operation ID as on SQLite.

Cold backup refuses a selector with `stores` (`external_store`,
[external stores](external-stores.md#backup-and-restore)).

## Tests

With `BEETLE_TEST_POSTGRES_URL` (`CI_POSTGRES=1` fails rather than skips without it):
`tools/install/test/store-move-metadata.test.ts` (fresh setup, the round-trip warning through a
delaying proxy, both directions, rollback, resume after each step, cold inspection through the
PostgreSQL session), `app/test/storage/metadata-move.test.ts` (both directions, the application
reading the copy, a mismatch rolled back), `app/test/storage/metadata-move-digest.test.ts`,
`app/test/storage/metadata-schema-copy.test.ts` (the upgrade's copy, prune, rerun, refusals),
`app/test/storage/postgres-migrations.test.ts` (the chain's transaction guard and gaps; in place: no
step, two steps, a step that fails part way and one outside a transaction, both leaving the schema as it
was) and `tools/install/test/upgrade-postgres.test.ts` (prepare, activate, a failed check rolled back, a
crash after the copy, a mismatch, in place for a role without `CREATE` with its rollback reporting
`operator_backup`, a migration failing part way, capacity before and after an upgrade).
At release, the report-only profile `external-postgres`
(`tools/qualification/native-application/external-postgres/`) also upgrades an installation the
latest published release (3.0.0 or later) bound to PostgreSQL: rolled back, then activated onto the
schema copy. `app/test/storage/metadata-move-heap.test.ts` moves 48 receipts of 2 MB each both ways inside
setup's 256 MiB helper. `app/test/metadata-conformance/` runs on both dialects, among others:
`heap.test.ts` (lists, reads, replays and the queue over 24 one-MiB revisions and their runs, inside
the backend helper's 32 MiB), `dispatch-events.test.ts` (claims and event custody) and
`retention-settlement.test.ts` (the output settlement executor and a retention Apply, each seeded
as SQLite and carried to PostgreSQL by the real move).

## Related

- [External stores](external-stores.md), [Upgrade](upgrade.md), [Storage](storage.md)

## Anchors

| Code                                               | Reviewed       |
| -------------------------------------------------- | -------------- |
| `app/src/bootstrap/metadata-binding.ts`            | `be21a83e1a3b` |
| `app/src/bootstrap/metadata-store.ts`              | `7fa0aafe393e` |
| `app/src/adapters/outbound/postgres/marker.ts`     | `5e92b18b2f0c` |
| `app/src/adapters/outbound/postgres/migrations.ts` | `afd6f44fa6e6` |
| `app/src/adapters/outbound/postgres/setup/`        | `c918858f7526` |
| `app/src/adapters/outbound/metadata-move/`         | `ae0449c672dc` |
| `tools/install/src/metadata-store.ts`              | `9c23e7e763fd` |
| `tools/install/compose/metadata.ts`                | `ba316956b6f6` |
| `tools/install/store-move/metadata.ts`             | `ded50d09c483` |
| `tools/install/store-move/metadata-record.ts`      | `cdb1f03b8d40` |
| `tools/install/store-move/metadata-files.ts`       | `b61733d49a6b` |
| `tools/install/capacity/index.ts`                  | `160950d7c24e` |
| `tools/install/upgrade/store.ts`                   | `7845e70f943b` |
| `tools/install/upgrade/metadata-schema.ts`         | `e3704e2a140c` |
