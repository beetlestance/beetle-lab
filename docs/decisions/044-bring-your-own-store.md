# Decision 044: Bring your own Postgres and S3

Status: proposed on 13 December 2026; accepted with conditions on 16 December 2026; built by 17 December 2026
(see the [amendments](#amendment-17-december-2026-built)). Questions still open are in the
[backlog](../plans/backlog.md#open-work). It narrows the overview's "later distributed profile" for PostgreSQL and
S3 to a single installation. Multi-instance shared mode stays out of scope.

## Decision

- **Connect, don't host.** Beetle Lab never ships, starts or manages Postgres, S3 or Grafana; the operator can point an
  installation at their own. With neither set, nothing changes: SQLite, local files, the same selector bytes and the
  same Compose topology.
- **The environment says where; the installation records what.** `BEETLE_DATABASE_URL` selects PostgreSQL 19 or later
  for the backend metadata. `BEETLE_S3_BUCKET`, with optional `BEETLE_S3_ENDPOINT`, `_REGION`, `_PREFIX` and
  `_FORCE_PATH_STYLE`, selects any S3-compatible store for published artefacts. Credentials come from the standard AWS
  chain. Setup records a non-secret **store binding** in the selector: the kind, host, database or bucket, prefix and
  the installation ID. Each store also holds a marker with that installation ID: a row in Postgres, and an object under
  the prefix in S3. Every start checks the environment against the binding and the marker. A mismatch, including a
  variable that was dropped, refuses with `binding_changed`. The backend never falls back to an empty SQLite file or to
  local disk. Changing stores is an explicit offline move.
- **In scope:** `metadata.sqlite`, and the published output tree (run and export artefacts, which retention deletes).
  **Stays local:** the agent's Journal and staging (engine containers mount them; Journal authority, decisions 016 and
  029); backend output staging (resumable appends need a file, and only publication goes to S3); `namespace.sqlite`,
  `recovery-control.sqlite`, `bootstrap.sqlite`, config, the agent token, the selector, upgrade receipts,
  `upgrade-control.json`, `upgrade-host.json` and move facts. Setup and the startup leases read all of these before any
  network store can be reached. Inputs stay local too: the agent reads published inputs through a read-only mount.
- **Secrets** live only in the process environment or in mounted secret files (`BEETLE_DATABASE_PASSWORD_FILE`, the AWS
  shared files). They never enter the data root, the binding, receipts, archives, logs, `/healthz`, status or error
  bodies. URLs are redacted to host and database. TLS is the default: `verify-full` unless the URL says otherwise, and
  `https` unless the endpoint is explicitly `http`; setup warns on either opt-out. A `compose.stores.yml` overlay gives
  the backend and setup a non-internal network; `control` stays internal.
- **One owner.** The Postgres worker keeps one connection with a session advisory lock keyed on the installation ID, in
  place of SQLite's exclusive lock. A second backend refuses to start.
- **Backup, restore and upgrade.** Cold backup and historical restore refuse an installation with an external store (new code `external_store`). Setup cannot snapshot someone else's database or bucket. The way back is a move to local first. An upgrade keeps its sealed copy of the local root. It copies the metadata schema server-side into `beetle_<operation>`, migrates the copy in one transaction and health-checks it. Rollback points the binding back at the untouched old schema; activation keeps it until the next upgrade, as with `replaced`. A missing `CREATE` privilege or an unreachable store refuses before the fence with `upgrade_blocked` (`store_privileges`, `store_unreachable`). Artefact objects are never rewritten in place; a future format change writes new keys and is a numbered step (decision 043, Rule 1).
- **Moving.** `setup store move metadata|artefacts --to local|external` runs offline under both leases and the upgrade
  quiescence checks, against an empty target, and resumes by operation ID. It copies, verifies (row counts and per-table
  digests; size and SHA-256 per object), then swaps the binding with one selector rename. The source is kept until the
  operator removes it. Moved files are read and removed under the existing moved-file rules (decisions 029 and 038).
- **Failure modes.** Postgres unreachable at startup: no open progress, so exit 1 under decision 041, and Compose restarts the backend. Connection loss during an operation: a fatal worker failure, as now, with no automatic retry of the write. An idle drop reconnects once if the lock comes back. `statement_timeout` (4 s) stays below the 5 s watchdog. S3 unreachable at startup or during a run: `/healthz` 503 with the stall `object_store_unreachable`; new work and artefact reads get the retryable 503 `storage_unavailable` through the stall admission hook. Publication and deletion wait, because the bytes are safe in local staging and with the agent. A SHA mismatch, or an object missing under a valid marker, is `integrity` and fences the runtime as today.

## Why

Env selection is kept, but without a recorded binding a restart that loses one variable would serve an empty
installation or report every artefact missing. The schema copy keeps automatic rollback without asking the operator to
restore their own database. Local state stays where the installer can read it offline.

## Alternatives

- Pure env selection with no binding: rejected, because it fails silently.
- A user backup confirmation instead of the schema copy: kept as a fallback where `CREATE` is refused.
- Hosting Postgres or MinIO in Compose: rejected; that is the hosting the principle rules out.

## Consequences

- Every metadata migration ships in both dialects with a schema-equivalence test, for good.
- About 20 JavaScript functions that SQLite triggers call, some reading in-process state, become transaction settings or
  checks in the application layer for Postgres.
- There is no Beetle-made backup of external data. Retention cannot promise erasure in a versioned bucket.

## Review triggers

Revisit if a supported operation exceeds the 5 s watchdog on a networked database, if a store cannot hold the marker, or
if shared multi-instance mode is planned.

## Amendment, 16 December 2026: P1 go with conditions (approved)

- **Approved by the user on 16 December 2026: go with conditions.** Driver `pg` (node-postgres) 8.x, measured at 8.23.1, in a helper thread behind an `Atomics.wait` bridge that costs 0.005–0.02 ms a statement and about 24 MiB idle (about 70 MiB at peak with a 32 MiB helper heap). The floor is PostgreSQL 19 (user decision, same day; 19.0 was then measured and matches 17.6). The median operation issues 8 statements. [Evidence](../evidence/postgres-spike-c1504d8a/README.md).
- **Conditions.** No worker operation issues more than 300 statements, enforced by a counting test: the subtree walk (10,013, 11 s at 1 ms), history search with counts (1,743), both retention previews (about 1,330) and the namespace page (708) become set-based queries (recursive CTEs, batched reads), in SQLite first, for about 2–3 engineer-weeks before P5. Supported round-trip time is 1 ms or less; setup warns above it. The repeated-memory profile passes with Postgres before P7.

## Amendment, 17 December 2026: built

- **Both stores are built as decided.** S3 artefacts: [external stores](../system/contracts/external-stores.md) (binding, marker, failure modes, backup refusal, upgrade preflight) and the [adapter](../system/contracts/object-store.md); the move is [decision 049](049-artefact-store-move.md), capacity naming the store [decision 051](051-capacity-names-the-store.md). PostgreSQL metadata: the [metadata store](../system/contracts/metadata-store.md) (fresh setup, the move, the 1 ms round-trip warning, the schema-copy upgrade and capacity changes). Of the P1 conditions, the 300-statement budget holds (`app/test/storage/statement-budget.test.ts`) and the driver is `pg` 8.x; the memory profile on PostgreSQL, `repeated-memory-postgres`, is a report-only release profile that no release has run yet (2.4.0 predates it), so that condition is still open.
- **Settled by the build.** Setting `BEETLE_DATABASE_URL` or `BEETLE_S3_BUCKET` on an existing installation refuses with `binding_changed` until `setup store move` runs. The S3 client signs its own requests (no AWS SDK). versitygw v1.12.0 is the only store CI qualifies; AWS S3 is compatible, not qualified. `external-s3` runs on amd64 only. A missing `CREATE` refuses the upgrade (`upgrade_blocked store_privileges`); the user-backup fallback is not built.
- **Not yet proven in a release.** `external-postgres` and `repeated-memory-postgres` report only until they pass in a release; an upgrade of an installation already bound to S3 or PostgreSQL is covered by both profiles' bound-upgrade cases (from the latest published release, rolled back, then activated) and is proven once a release has passed them.
