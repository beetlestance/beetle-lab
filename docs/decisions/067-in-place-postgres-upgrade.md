# Decision 067: Without CREATE, a PostgreSQL upgrade migrates in place

Status: accepted and built on 18 December 2026. It amends the upgrade rule of
[decision 044](044-bring-your-own-store.md), replacing its "user backup confirmation" fallback.
Current behaviour: [metadata store](../system/contracts/metadata-store.md#upgrade-capacity-and-backup).

## Context

An upgrade of an installation bound to PostgreSQL copies the metadata schema server-side into
`beetle_<operation>`, migrates the copy in one transaction and health-checks it; rollback points the
binding back at the untouched old schema. The copy needs `CREATE` on the database and as much space
again while both schemas exist. Without `CREATE` the upgrade refuses with
`upgrade_blocked store_privileges`, so an operator who grants Beetle Lab only its own schema cannot
upgrade at all. Decision 044 kept a user-backup confirmation as the fallback but did not build it.

The database belongs to the operator, who already backs it up; Beetle Lab cannot snapshot it
(decision 044). Self-hosted applications on a user's own database commonly migrate in place on
upgrade and document the way back as restoring a backup: GitLab asks for a backup before upgrading
and supports downgrade only by restoring one, and Grafana runs its schema migrations at startup and
likewise points to a backup for going back.

## Decision

- **Keep the schema copy when `CREATE` is granted.** Nothing changes there, automatic rollback
  included.
- **Without `CREATE`, migrate in place in one transaction.** The numbered metadata steps run on the
  bound schema inside a single transaction, so a failure leaves the old schema exactly as it was.
  There is no prompt or confirmation; `store_privileges` no longer blocks the upgrade.
- **Going back means restoring your own backup.** After an in-place upgrade the old schema no longer
  exists, so rollback cannot return the metadata. The docs say so before the upgrade: back up the
  database first; to go back, restore that backup and the previous images.

## Rejected

- **Refuse without `CREATE`** (today): blocks upgrades for least-privilege operators for good.
- **A user-backup confirmation prompt**: the operator owns and backs up the database already; a
  prompt adds a step and an unattended-upgrade blocker without making the migration safer.
- **Beetle Lab takes a dump first**: it would need the operator's backup tooling, space and
  credentials, the hosting decision 044 rules out.

## Consequences

- The upgrade records which path it took (receipt `metadataPath`: `schema_copy` or `in_place`,
  written before the step runs), and every `setup upgrade` result says whether the metadata can be
  returned automatically (`metadataRollback`: `automatic` or `operator_backup`).
- Migrations must stay transactional on PostgreSQL: `postgres/migrations.ts` refuses a step that
  cannot run inside a transaction, and `app/test/storage/postgres-migrations.test.ts` fails on one.
- The local data root keeps its sealed copy and rollback as before; only external metadata differs.
