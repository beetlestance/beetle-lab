# Bring your own Postgres and S3

Status: proposed on 13 December 2026; the Postgres track is approved with conditions (16 December 2026, [decision 044](../decisions/044-bring-your-own-store.md)); the remaining
[open questions](#open-questions) are still open. The S3 track (S1–S5) is built: a fresh installation can publish artefacts to S3, an existing one can move there and back, and the release profile `external-s3` qualifies it. Paths come from reading `08db4a5f`.

## What the code imposes

- **Metadata is synchronous SQLite in one worker.** `app/src/adapters/outbound/sqlite/` is 297 files
  and about 23,000 lines. 144 of those files import `DatabaseSync` from `node:sqlite`. There are 389
  `prepare` sites, 271 triggers raising 300 `RAISE(ABORT)`s, about 400 `json_*` calls, 25 `GLOB`s and
  47 migrations (`migration0NN.ts`). `transaction.ts` wraps synchronous closures in `BEGIN IMMEDIATE`.
  `safe-code.ts` maps SQLite `errcode` values (5, 6, 19).
- **Triggers call JavaScript.** About 20 functions are registered with `db.function`, and some read
  in-process state: `retention-accounting-guard/`, `backend-settlement-guard/`, `cleanup-ack-guard/`,
  `output-absence/values.ts`, `run-history/values.ts`, `run-search-fold.ts`, `*/stopped-history.ts`.
  Postgres triggers cannot call back into Node.
- **123 test files open SQLite directly** under `app/test`, so they cannot be reused against Postgres.
  Parity has to be proven at the port level (`app/src/ports/*`) through `openMetadata`.
- **Artefacts sit behind two narrow ports.** `OutputByteStore` (`prepare`, `append`, `publish`, `read`,
  `close`) and `OutputDeletionStore` are implemented in `app/src/adapters/outbound/files/outputs/`
  (about 1,300 lines). Runs and exports share one byte store. Readers: `adapters/inbound/http/artifact-content/`,
  `run-artifacts/`, `exports/{content,script}.ts` and `application/run-metrics/io.ts`. A chart read
  streams up to 32 MiB with a full SHA-256 check. Wiring: `bootstrap/output-runtime/{index,roots,move-fact}.ts`.
- **Published identities are opaque 64-hex digests** (`files/outputs/identity.ts`). An S3 identity
  fits the existing slot guards, so the S3 track needs no metadata migration.
- **The backend cannot reach the network.** It is on `control: {internal: true}` with a 256 MiB limit
  (`docker-compose.yml`), and its only runtime dependencies are `fastify` and `ajv`.
- **Five contracts are already at their 220-line limit:** storage, installation, outputs-collection,
  outputs-settlement and exports. New behaviour goes in a new `docs/system/contracts/external-stores.md`,
  linked from them. Each PR documents what it ships, and stamps anchors with `npm run docs:stamp`.

## Order

The S3 track comes first: it is small and has value on its own. The Postgres track starts only after
the spike (P1) says go. Every PR leaves an installation that sets neither store byte-for-byte as it
is now. External settings are refused with `configuration` until the PR that supports them. Migration
numbers and root `package.json` dependencies are reserved through the coordinator, and so are the
`.github/workflows/` changes.

### S1. Store binding (M, about 700 lines)

- Add an optional selector field `stores`, absent for local. It gets a numbered state step in
  `tools/install/upgrade/state.ts` (decision 043, Rule 1). Parsing goes in `tools/install/src/{receipt,installed-request}.ts`
  and `app/src/bootstrap/{installation-receipt,configuration}.ts`. A new `bootstrap/store-binding.ts`
  parses the environment, redacts it and compares it with the binding (`binding_changed`).
- New `compose.stores.yml` overlay: a `stores` network for the backend and setup.
- Tests: `app/src/bootstrap/configuration.test.ts`, `tools/install/test/upgrade-state.test.ts` (the
  step from the floor), and a new `store-binding.test.ts` covering redaction and a dropped variable.
- Docs: new `external-stores.md` (binding and refusal), plus a row in installation's layout.

### S2. S3 adapter, not wired (L, about 2,000 lines)

- New `app/src/adapters/outbound/object-store/`: a client and the credential chain; `openS3OutputBytes`
  (staging is delegated to the local half split out of `files/outputs/store.ts`; publish is a PUT or
  multipart upload with `x-amz-checksum-sha256`, then a HEAD check); reads are ranged GETs with `If-Match`.
  `OutputDeletionStore` does a DELETE, then requires HEAD 404 as proof of absence. It also covers the
  identity domain `beetle.output.published.s3.v1` and the installation marker object.
- Tests: an in-process fake S3 for faults (5xx, timeouts, a short body, a checksum mismatch, a
  missing object) in `app/test/object-store/`, and `s3-server.integration.test.ts`. The integration test
  must fail, not skip, when `CI_STORES=1` is set and `BEETLE_TEST_S3_ENDPOINT` is not. The unit lane
  needs an S3 test server in `ci.yml` (coordinator): a pinned versitygw binary, no container.
- Built, with its own [contract page](../system/contracts/object-store.md) (S1 owns `external-stores.md`).

### S3. Wire S3 and its failure modes (L, about 1,500 lines)

- Built: [external stores](../system/contracts/external-stores.md) (fresh setup, marker and
  failure modes) and the [adapter](../system/contracts/object-store.md). Capacity naming an
  unreachable store came later, as [decision 051](../decisions/051-capacity-names-the-store.md).

### S4. `setup store move artefacts` (L, about 1,500 lines)

- Built, per [decision 049](../decisions/049-artefact-store-move.md):
  [external stores](../system/contracts/external-stores.md#store-move) and the
  [adapter](../system/contracts/object-store.md#invariants). Left to S5: qualifying the move
  against a real store (the release profile below) and the site guide.

### S5. Recovery, upgrade and qualification for S3 (M, about 900 lines, plus CI)

- Built: backup refusal and upgrade preflight in [external stores](../system/contracts/external-stores.md#backup-and-restore),
  `compose.stores.yml` as a release asset, the profile ([qualification](../../tools/qualification/native-application/external-stores/CONTEXT.md))
  and the [site guide](../../site/src/content/docs/guides/bring-your-own-stores.md). Restore refuses by construction:
  no archive of an external installation exists. Not qualified end to end: upgrading an installation that is
  already bound to S3 (the floor cannot create one) and `getInstallationCapacity` naming the store
  (built and unit-tested under decision 051, not in the release profile).
- `tools/recovery/src/{backup,types}.ts`: add the refusal `external_store`. `tools/install/upgrade/{apply,candidate,check}.ts`:
  a reachability and marker preflight, and the candidate on the stores network with the environment.
- New release profile `external-s3` (`tools/qualification/native-application/external-stores/s3.ts`,
  a pinned versitygw server). It covers a fresh install, runs, downloads and a retention delete; the server killed
  during publication, then recovery; a start with the server down (`storage_unavailable`); an upgrade from
  the floor's Compose file; and a move local → S3 → local.
- Docs: recovery, upgrade, a new site guide `guides/bring-your-own-stores.md`, and `backup-and-restore.md`.

### P1. Postgres spike, go or no-go (M, time-boxed to about one week)

- Run as a one-day trial on 16 December 2026 at `c1504d8a`: [evidence](../evidence/postgres-spike-c1504d8a/README.md).
  **Go with conditions**, approved on 16 December 2026 in the dated amendment to
  [decision 044](../decisions/044-bring-your-own-store.md). The median worker operation issues 8 statements;
  the subtree walk issues 10,013, which projects to 3.2, 11.2 and 31.2 s at 0.2, 1 and 3 ms against the 5 s
  watchdog. The bridge costs 0.005–0.02 ms a statement, and the helper thread with `pg` about 24 MiB idle.
- Conditions before P5: a budget of 300 statements per operation, so the subtree walk, history search, both
  retention previews and the namespace page become set-based queries in SQLite first (about 2–3
  engineer-weeks); a supported round-trip time of 1 ms or less; `pg` 8.x; the memory profile with Postgres.
- Budget met in SQLite (`feat/set-based-metadata`): subtree walk, history search, folder page, previews and apply now issue
  18, 28, 12, 47/42 and 67 (was 17,033 at 100 Runs of 128 files), held by `statement-budget.test.ts`.

### P2. Connection seam, SQLite only (L by file count, mechanical)

- Built (`feat/sql-connection-seam`): `sqlite/connection.ts` declares `SqlConnection` (`prepare` with `run`/`get`/`all`,
  `exec`, `isTransaction`, `close`, and the SQLite-only `function` that P3 retires) and `SqlError`/`sqlFailure`, used by
  `safe-code.ts`. `DatabaseSync` satisfies it unwrapped, so the emitted JavaScript is unchanged. Still SQLite: `schema.ts`,
  the migrations, `BEGIN IMMEDIATE` in `transaction.ts`, `files/outputs/lease*.ts` and `recovery-control/storage.ts`.

### P3. Guards without in-process state (M–L)

- Built in SQLite (`feat/stateless-guards`, no schema change): every frame guard raises a [`GuardState`](../../app/src/adapters/outbound/sqlite/guard-state/CONTEXT.md)
  flag (`SET LOCAL beetle.<guard>` for Postgres), and each executor checks its exact rows first, refusing as the trigger
  would; the SQLite triggers stay. Absence digests and history summaries are checked the same way; `history_search_terms`
  is a fold, so P4c writes the grams from the application. Apply and previews issue 2 fewer statements. Tests: `app/test/storage/guard-checks/`.

### P4a–c. Postgres dialect and baseline schema (XL in total, each L)

- New `app/src/adapters/outbound/postgres/`: a baseline at schema 50 (55 tables and 517 SQLite triggers at that
  number) and `dialect.ts`, split by domain: (a) namespaces, settings, suites, inputs, session and receipts;
  (b) runs, dispatch, execution and events; (c) outputs, settlement, retention, history and search.
- P4a–c built and merged in `feat/postgres-p4`, not wired ([context](../../app/src/adapters/outbound/postgres/CONTEXT.md)): all 55
  tables, 62 indexes, 3 views and 511 of the 517 triggers; the application writes the 6 gram folds (`history-grams.ts`).
  `dialect-equivalence.test.ts` checks the shape and runs 466 trigger cases (29 documented divergences) and 108 expression cases.

### P5. Postgres worker (L, about 2,000 lines)

- `postgres/worker.ts` covers TLS, the CA and password files, `statement_timeout`, the advisory lock,
  `application_name` and the `beetle_meta` schema number (`schema_newer`). SQLSTATE codes map to
  `StorageError`: 23xxx to conflict; 08xxx and 57P0x to unavailable. It also owns the idle reconnect
  rule and reuses `storage-latency.ts`. `bootstrap/api.ts` and `configuration.ts` choose the worker
  from the binding.
- Tests: a port-level conformance suite in `app/test/metadata-conformance/` runs on both dialects. It
  needs a Postgres service container in `ci.yml`, with the same fail-not-skip rule.
- Built in `feat/postgres-p5` ([context](../../app/src/adapters/outbound/postgres/CONTEXT.md)): `pg` on a helper thread behind an Atomics bridge, SQL translated at run time, guard row keys, which the baseline triggers compare (`guardRowIs`).

### P6. Setup and `setup store move metadata` (L)

- Fresh install with Postgres and moves both ways, verified by row counts and per-table digests. Built in
  `feat/postgres-p6` ([contract](../system/contracts/metadata-store.md)): a 1 ms round-trip warning, not a refusal.

### P7. Upgrade by schema copy, and qualification (L, plus CI)

- `tools/install/upgrade/{apply,steps,rollback,receipt,state}.ts`: a privilege preflight; copy into
  `beetle_<operation>`, migrate and health-check; rollback switches the binding back; activation keeps
  one previous schema. Fault tests cover every step.
- New release profile `external-postgres`: a fresh install; runs with Postgres killed mid-run (exit,
  restart, reconcile); a forced health failure that rolls back; and a move SQLite → Postgres → SQLite.
  The first Postgres release is fresh-install only; the next one adds an upgrade from it.
- Built in `feat/postgres-p7`/`-p7b`: schema-copy upgrade, capacity, conformance; `external-postgres`, `repeated-memory-postgres` report only ([contract](../system/contracts/metadata-store.md#upgrade-capacity-and-backup)).

### D. Close-out (S)

Update `overview.md` and `capabilities.md`, the site guides and `CHANGELOG.md`. Remove the backlog
row and delete this plan.

**Honest total:** the S3 track is 5 PRs, about 7,000 lines with tests, roughly 4–6 engineer-weeks. The
Postgres track is 8 PRs after the spike, 15,000–25,000 lines, roughly 3–5 engineer-months. On top of
that, every future metadata migration has to be written and tested twice, permanently.

## Open questions

1. **Binding:** confirm that setting `BEETLE_DATABASE_URL` or `BEETLE_S3_BUCKET` on an existing
   installation is refused until `setup store move` runs, rather than switching silently.
2. **Postgres at all:** decided 16 December 2026: go with the P1 conditions.
3. **Dependencies:** for S3, AWS SDK v3 (the real credential chain, but large inside a 256 MiB
   backend) or a hand-written SigV4 client with a small chain. For Postgres: `pg` 8.x (decided 16 December 2026).
4. **Support matrix:** PostgreSQL 19 or later (decided 16 December 2026); versitygw v1.12.0 is the only store CI qualifies (decided in S5; MinIO no longer publishes images or binaries; moto lacks checksums). AWS S3 is
   "compatible, not qualified", since the release pipeline makes no paid calls.
5. **Inputs:** keep them local for good, or plan a transfer path to the agent later.
6. **Upgrade:** is the schema copy, which needs `CREATE` and double the space for a while, acceptable?
   Is a user-backup confirmation flag an acceptable fallback?
7. **Backup with S3 only:** decided in S5: refuse with `external_store`; move back to local first.
8. **CI budget:** decided in S5: `external-s3` runs on amd64 only (17 release jobs).
9. **Chart reads** download up to 32 MiB per read from S3. Accept that, or plan a bounded local cache.
10. **Plan location:** this file sits at `docs/plans/byo-store.md` as briefed. The plans README
    suggests `proposed/`.
