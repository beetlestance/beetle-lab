# External stores

How an installation is bound to a store the operator runs, how every start checks that
binding, and what happens when the store does not answer
([decision 044](../../decisions.md#044-bring-your-own-postgres-and-s3)). The parser and the
comparison are `app/src/bootstrap/store-binding.ts`; the installer and the backend each run
the comparison on their own environment. A fresh setup with `BEETLE_S3_*` publishes run and
export artefacts to that S3-compatible store ([adapter](object-store.md)); without them
everything stays local, unchanged. Metadata stays in SQLite unless the selector binds a
PostgreSQL database ([metadata store](metadata-store.md)): a fresh setup with `BEETLE_DATABASE_*` binds it.
An existing installation changes its artefact store only with `setup store move artefacts`
([below](#store-move), [decision 049](../../decisions.md#049-moving-published-artefacts-between-local-disk-and-s3)), and its metadata
store only with `setup store move metadata` ([metadata store](metadata-store.md#store-move)).

## Environment

`BEETLE_S3_BUCKET` selects an S3-compatible artefact store; `BEETLE_S3_ENDPOINT`, `_REGION`,
`_PREFIX` and `_FORCE_PATH_STYLE` are optional. A variable set to the empty string counts as
unset, as Compose passes it. Parsing is strict and refuses with `configuration` in the backend
(`invalid_input` in setup):

- Any other `BEETLE_S3_*` name, a setting without `BEETLE_S3_BUCKET`, or a malformed value.
  The bucket follows S3 naming (3–63 lower-case letters, digits, `.` and `-`, no `..`). The
  region is lower-case letters, digits and `-`. The prefix is plain segments joined by `/`,
  with no empty, `.` or `..` segment, at most 512 characters. `_FORCE_PATH_STYLE` is `true` or `false`.
- An endpoint with user information, a path, a query or a fragment, or a scheme other than
  `https` or `http`. Only its origin (scheme, lower-case host, port) is kept.
- Credentials come only from the standard AWS chain (`AWS_*` variables or mounted shared
  files). Nothing here reads them, so they never reach the binding, receipts, logs or error text.

## Binding

The selector (`config/configuration-state.json`) has format version 2 since 2.3, and 3 since the
sensor policy ([resources](resources.md#offline-capacity-change)); the upgrade's `state` steps move
an older selector up (`tools/install/upgrade/state.ts`,
[decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release) Rule 1) and change nothing else. Fresh
setup writes version 3. The baseline receipt `installation.json` stays version 1 and never
carries a binding. Readers accept a version 1 to 3 selector (`installationReceiptVersions` in
`contracts/src/installation-generation/`).

`stores` is absent while every store is local. When present (version 2 or 3):
`{artefacts: {kind: 's3', bucket, endpoint, region, prefix, forcePathStyle, installationId}}`.
An unset optional setting is `null`; `installationId` must be the selector's. Capture is strict:
any other entry or field is `recovery_required` in setup and `configuration` in the backend.
A `metadata` entry, `{kind: 'postgres', host, port, database, installationId}`, is captured
as strictly by setup and the backend ([metadata store](metadata-store.md)); a selector rename that records or
removes one keeps the `artefacts` entry, and the reverse.

## Start check

Setup (`installedRequest`, for ordinary setup, upgrade, origin change, data move and capacity
change; a store move compares itself, [below](#store-move)) and the backend (`loadBackendConfiguration`) compare the parsed environment with
`stores` on every start. The backend's offline uses by the installer and recovery (readiness,
replay, the committed generation, with or without a supplied receipt) validate the recorded
field only, because setup has already compared its own environment.

| Environment   | `stores` recorded | Result                                                                                  |
| ------------- | ----------------- | --------------------------------------------------------------------------------------- |
| none          | absent            | local, unchanged                                                                        |
| set           | absent            | `binding_changed`: setting the environment never turns a store on; `--to external` does |
| none or other | present           | `binding_changed`, including any single dropped or changed setting                      |
| equal         | present           | external: artefacts are published to and read from the bound store                      |

Setup prints `binding_changed artefact_store`, and the backend exits with
`binding_changed`, each with fixed text that names the fix and repeats no setting. There is no
fallback to local files or to an empty database.

## Metadata store

`BEETLE_DATABASE_*` and `stores.metadata`, the marker row, fresh setup on PostgreSQL, the round-trip
warning and `setup store move metadata` are in [Metadata store](metadata-store.md).

## Fresh setup and the marker

A fresh setup with `BEETLE_S3_*` writes the store's marker object first
(`tools/install/src/store-marker.ts`; `<prefix>/beetle-installation.json`, written once with
`If-None-Match: *`, within 10 s and the operation's deadline), before anything local. Only then
does it create the installation and record `stores` in the selector. A store that does not
answer is `io` and leaves the home empty; a prefix holding another installation's marker is
`conflict`; settings the client refuses (a dotted bucket without path style) are `invalid_input`.

## Store move

`docker compose run --rm --no-deps setup store move artefacts --to external|local --operation-id <uuid>`
(`tools/install/store-move/`) copies every published artefact, run output slots and export
artefacts, to the other store, verifies each copy, then switches `stores` with one selector
rename. `--to external` needs `BEETLE_S3_*` (with the overlay) and no `stores`; `--to local`
needs the recorded settings. Anything else is `invalid_input` (no settings) or `conflict`.

- **Gate.** Selector `ready` (else `move_blocked capacity_change`), both startup leases for the
  whole move (`conflict`), then the upgrade's quiescence checks: no unfinished upgrade, no running
  agent, backend or engine container, no unpublished slot or pending deletion
  (`move_blocked <items>`), and this release's metadata schema (`upgrade_required`).
- **Record and fact.** `<home>/store-move/artefacts.json` (states `copying`, `switching`,
  `switched`, `failed`; a page cursor and totals) is written first, then the backend fact
  `data/backend/artefact-move.json`: `{version: 1, operationId, state: 'copying'|'switched',
to: 'local'|'s3', movedAt}` (`movedAt` null while copying). While a move has not switched,
  the backend refuses to start with `store_move_required`, and setup refuses every other command
  with it; the fix is to rerun the move with the same `--to` and `--operation-id`.
- **Copy.** Artefacts are read page by page from cold metadata
  (`cold-inspection/artefacts.ts`), with a checkpoint per page. To S3: the marker is claimed
  first (absent, `If-None-Match: *`, or this installation's, else `conflict`); each object is
  uploaded single-part when it fits 8 MiB, with `x-amz-meta-beetle-move` set to the operation
  ID, and checked by HEAD. To local: the adapter's verified read, whole SHA-256, an exclusive
  0600 sibling, a no-overwrite link, then a full re-read. An object or file already at the
  target is kept only if it is the same artefact, else `conflict`.
- **Switch.** `movedAt` is the switch time, no earlier than any copy's `Last-Modified`. Then the
  selector rename, the fact `switched`, the record `switched`. A rerun resumes at the step it
  stopped; a switched ID replays `unchanged`. Output: one JSON line `{status: 'moved'|'unchanged',
installationId, operationId, to, artefacts, bytes}`, exit 0.
- **Failure.** A source or copy that fails verification is `recovery_required`; it and a
  `conflict` record `failed` and restore the previous fact, so the old binding stays usable and
  nothing switches. A store that does not answer (`io`), `cancelled` or `deadline` stays resumable.
- **Sources are kept.** The copies keep their published identities. The bound S3 store accepts
  an object the move copied by its move metadata, `Last-Modified` at or before `movedAt`, its
  length, and a single-part checksum or one pinned full SHA-256 read
  ([adapter](object-store.md#invariants)); local removal takes the later of `move.json` and
  `artefact-move.json` as its bound ([decision 038](../../decisions.md#038-outputs-copied-by-the-data-move-may-be-removed)).
  Retention removes only the copy in the bound store; the source copy stays for the operator.

## Failure modes

The backend probes the marker (`bootstrap/object-store-health.ts`, 5 s per probe) before it
serves, then every 30 s, or every 5 s while the store does not answer; every artefact job's
outcome also counts (`output-runtime/roots.ts`).

| Condition                                                    | Result                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Marker absent or another installation's, at start or later   | exit `binding_changed` (fixed hint); Compose restarts into the refusal |
| No answer: transport, timeout, 5xx, throttling, 401/403, 4xx | stall `object_store_unreachable`; nothing exits                        |
| An answer again (probe or job)                               | the stall clears on its own                                            |

While the stall lasts, `/healthz` is 503 with `stall: object_store_unreachable` (a file stall's
`storage_stalled` wins), `/health/ready` is `not_ready` with that reason (after `storage_stalled` and `storage_low`), and
`storage-admission.ts` refuses `createRun`, `retryRun`, `createExport`, `createRunExport` and
`applyWorkspaceRetention` before the body with the retryable 503 `storage_unavailable`. Uploads,
reads of metadata and cancellation go on. Artefact reads (downloads, export scripts, charts) are
refused by the output runtime's reader before any request (even one the
[read cache](object-store.md#invariants) could serve), and a read that meets the outage is
503 `storage_unavailable` too; nothing is reported missing, and history indexing waits 30 s
(`store_unavailable`) rather than recording a run unavailable. Publication and deletion wait:
the byte port's `unavailable` keeps a transfer pending (`store_unavailable`), and a deletion's
file keeps its phase, with file turns backing off 1 s doubling to 30 s; absence is recorded only
from a receipt proven by HEAD 404. `getInstallationStatus` carries `storeStatus` (`artefacts`:
`reachable` or `unreachable`, `checkedAt`) only for an external store, and the app shows "The
artefact store is unreachable; new runs are paused until it answers" while it says so.
`getInstallationCapacity` answers `accepting: false` with `reason` `object_store_unreachable`
from that same `storeStatus`, after the upgrade fence, a file stall and low space
([decisions 051 and 053](../../decisions.md#051-capacity-names-an-unreachable-artefact-store)).

## Backup and restore

Cold backup refuses an installation whose selector has `stores` with `external_store`, before any
lease or destination (`tools/recovery/src/stores.ts`): setup cannot snapshot someone else's
bucket, and an archive of local metadata alone would name objects it does not hold. The way back
is `setup store move artefacts --to local` (and `setup store move metadata --to local` for a
PostgreSQL binding, which is refused the same way), then a backup; the moved files are ordinary local
artefacts to it. Restore reads only archives, and no archive of an external installation exists.

## Upgrade

`setup upgrade` (prepare) of an installation with `stores` reads the bound store's marker before
the leases and the fence (`tools/install/upgrade/store.ts`, 10 s): no answer refuses
`upgrade_blocked store_unreachable`, an answer without this installation's marker refuses
`binding_changed artefact_store` with the marker hint, and nothing is written either way. The
health check's candidate backend shares setup's network namespace, so `stores` too, and starts with
setup's `BEETLE_S3_*` and AWS variables ([upgrade](upgrade.md#command)). The upgrade's sealed copy
covers the local root only; objects in the store are never rewritten, so a rollback leaves them as
they are, and objects published after the backup stay in the bucket. PostgreSQL metadata: schema copy or in
place ([metadata store](metadata-store.md#upgrade-capacity-and-backup)).

## Compose overlay

`compose.stores.yml` gives setup and the backend one more network, `stores` (a bridge, not
internal), for egress to the store, and passes them the `BEETLE_S3_*` names and the AWS chain's
variables unset unless the shell sets them. `control` stays internal; the agent and engine
attempts never join `stores`. Each release publishes the overlay as the asset `compose.stores.yml`
next to `docker-compose.yml` (`tools/delivery/registry/install-compose.ts`: the source file below
its own header, no image); every command that needs the store passes both files,
`docker compose -f docker-compose.yml -f compose.stores.yml`.

Tests: `app/src/bootstrap/store-binding.test.ts`, `app/src/bootstrap/configuration.test.ts`,
`tools/install/test/installed-request.test.ts`, `tools/install/test/compose-options.test.ts`,
`tools/install/test/store-marker.test.ts`, `tools/install/test/upgrade-state.test.ts` (the
selector step), `tools/install/test/upgrade-store.test.ts` (the upgrade preflight),
`tools/recovery/test/backup-store.test.ts` (the backup refusal), `tools/install/test/upgrade-floor.test.ts` (from the floor, 2.0.2), and with the
in-process fake store `app/test/bootstrap/object-store-{health,admission}.test.ts`,
`app/test/output-runtime/object-store.test.ts`, `app/test/output-deletion-runtime/object-store.test.ts`
and `app/test/http/object-store-artifacts.test.ts`. The store move:
`tools/install/test/store-move-artefacts.test.ts` (a kill at each step in both directions),
`app/test/object-store/moved.test.ts`, `app/test/output-runtime/move-fact.test.ts` and
`app/test/storage/cold-published-artefacts.test.ts`. At release, the profile `external-s3`
(`tools/qualification/native-application/external-stores/`, amd64, versitygw v1.12.0) runs
setup, outages, an upgrade from the floor, the move both ways and the upgrade of an installation
the latest published release bound to S3 (rolled back, then activated) on the packaged images.

## Related

- [Installation](installation.md#installation-layout), [Upgrade](upgrade.md), [Storage](storage.md), [Metadata store](metadata-store.md)

## Anchors

| Code                                             | Reviewed       |
| ------------------------------------------------ | -------------- |
| `app/src/bootstrap/store-binding.ts`             | `3815f1094896` |
| `app/src/bootstrap/metadata-binding.ts`          | `be21a83e1a3b` |
| `app/src/bootstrap/metadata-store.ts`            | `7fa0aafe393e` |
| `app/src/bootstrap/installation-receipt.ts`      | `2b3aa63d60c0` |
| `tools/install/src/receipt.ts`                   | `ef49e4fd5d6e` |
| `tools/install/src/installed-request.ts`         | `62a6b263783f` |
| `tools/install/upgrade/state.ts`                 | `a86fcf83f85e` |
| `contracts/src/installation-generation/index.ts` | `5d92b42419a6` |
| `compose.stores.yml`                             | `71b346926fad` |
| `app/src/bootstrap/object-store-health.ts`       | `8b9e4850e0fd` |
| `app/src/bootstrap/storage-admission.ts`         | `b87f8498079b` |
| `app/src/bootstrap/output-runtime/roots.ts`      | `16de5ea64d24` |
| `tools/install/src/store-marker.ts`              | `a8c799f16dfd` |
| `tools/install/store-move/`                      | `3e803d4d649a` |
| `app/src/bootstrap/output-runtime/move-fact.ts`  | `cbadfac777d9` |
| `tools/install/upgrade/store.ts`                 | `7845e70f943b` |
