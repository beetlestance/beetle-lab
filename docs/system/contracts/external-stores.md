# External stores

How an installation is bound to a store the operator runs, how every start checks that
binding, and what happens when the store does not answer
([decision 044](../../decisions/044-bring-your-own-store.md), proposed). The parser and the
comparison are `app/src/bootstrap/store-binding.ts`; the installer and the backend each run
the comparison on their own environment. A fresh setup with `BEETLE_S3_*` publishes run and
export artefacts to that S3-compatible store ([adapter](object-store.md)); without them
everything stays local, unchanged. Metadata always stays local, and an existing installation
cannot change stores yet (`setup store move` comes later, [plan](../../plans/byo-store.md)).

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

The selector (`config/configuration-state.json`) has format version 2 since this release; the
upgrade's `state` step moves a version 1 selector to it (`tools/install/upgrade/state.ts`,
[decision 043](../../decisions/043-upgrade-floor.md) Rule 1) and changes nothing else. Fresh
setup writes version 2. The baseline receipt `installation.json` stays version 1 and never
carries a binding. Readers accept a version 1 or 2 selector (`installationReceiptVersions` in
`contracts/src/installation-generation/`).

`stores` is absent while every store is local. When present (version 2 only):
`{artefacts: {kind: 's3', bucket, endpoint, region, prefix, forcePathStyle, installationId}}`.
An unset optional setting is `null`; `installationId` must be the selector's. Capture is strict:
any other entry or field is `recovery_required` in setup and `configuration` in the backend.
A `metadata` entry is reserved for PostgreSQL and is refused until a later selector version adds it.

## Start check

Setup (`installedRequest`, for ordinary setup, upgrade, origin change, data move and capacity
change) and the backend (`loadBackendConfiguration`) compare the parsed environment with
`stores` on every start. The backend's offline uses by the installer and recovery validate the
recorded field only, because setup has already compared its own environment.

| Environment   | `stores` recorded | Result                                                                                     |
| ------------- | ----------------- | ------------------------------------------------------------------------------------------ |
| none          | absent            | local, unchanged                                                                           |
| set           | absent            | `binding_changed`: setting the environment never turns a store on; that needs a store move |
| none or other | present           | `binding_changed`, including any single dropped or changed setting                         |
| equal         | present           | external: artefacts are published to and read from the bound store                         |

Setup prints `binding_changed artefact_store`, and the backend exits with
`binding_changed`, each with fixed text that names the fix and repeats no setting. There is no
fallback to local files or to an empty database.

## Fresh setup and the marker

A fresh setup with `BEETLE_S3_*` writes the store's marker object first
(`tools/install/src/store-marker.ts`; `<prefix>/beetle-installation.json`, written once with
`If-None-Match: *`, within 10 s and the operation's deadline), before anything local. Only then
does it create the installation and record `stores` in the selector. A store that does not
answer is `io` and leaves the home empty; a prefix holding another installation's marker is
`conflict`; settings the client refuses (a dotted bucket without path style) are `invalid_input`.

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
`storage_stalled` wins), `/health/ready` is `not_ready` with that reason, and
`storage-admission.ts` refuses `createRun`, `createExport`, `createRunExport` and
`applyWorkspaceRetention` before the body with the retryable 503 `storage_unavailable`. Uploads,
reads of metadata and cancellation go on. Artefact reads (downloads, export scripts, charts) are
refused by the output runtime's reader before any request, and a read that meets the outage is
503 `storage_unavailable` too; nothing is reported missing, and history indexing waits 30 s
(`store_unavailable`) rather than recording a run unavailable. Publication and deletion wait:
the byte port's `unavailable` keeps a transfer pending (`store_unavailable`), and a deletion's
file keeps its phase, with file turns backing off 1 s doubling to 30 s; absence is recorded only
from a receipt proven by HEAD 404. `getInstallationStatus` carries `storeStatus` (`artefacts`:
`reachable` or `unreachable`, `checkedAt`) only for an external store, and the app shows "The
artefact store is unreachable; new runs are paused until it answers" while it says so.
`getInstallationCapacity` does not name the store yet.

## Compose overlay

`compose.stores.yml` gives setup and the backend one more network, `stores` (a bridge, not
internal), for egress to the store, and passes them the `BEETLE_S3_*` names and the AWS chain's
variables unset unless the shell sets them. `control` stays internal; the agent and engine
attempts never join `stores`. The release Compose files do not include the overlay yet.

Tests: `app/src/bootstrap/store-binding.test.ts`, `app/src/bootstrap/configuration.test.ts`,
`tools/install/test/installed-request.test.ts`, `tools/install/test/compose-options.test.ts`,
`tools/install/test/store-marker.test.ts`, `tools/install/test/upgrade-state.test.ts` (the
selector step), `tools/install/test/upgrade-floor.test.ts` (from the floor, 2.0.2), and with the
in-process fake store `app/test/bootstrap/object-store-{health,admission}.test.ts`,
`app/test/output-runtime/object-store.test.ts`, `app/test/output-deletion-runtime/object-store.test.ts`
and `app/test/http/object-store-artifacts.test.ts`.

## Related

- [Installation](installation.md#installation-layout), [Upgrade](upgrade.md), [Storage](storage.md)

## Anchors

| Code                                             | Reviewed       |
| ------------------------------------------------ | -------------- |
| `app/src/bootstrap/store-binding.ts`             | `5549c414ee75` |
| `app/src/bootstrap/installation-receipt.ts`      | `dce1eb8c08a9` |
| `tools/install/src/receipt.ts`                   | `6ceb6da8885f` |
| `tools/install/src/installed-request.ts`         | `bcbda2a853fc` |
| `tools/install/upgrade/state.ts`                 | `3b3067ad8bc7` |
| `contracts/src/installation-generation/index.ts` | `9ac39ef663cb` |
| `compose.stores.yml`                             | `1688518ab107` |
| `app/src/bootstrap/object-store-health.ts`       | `8b9e4850e0fd` |
| `app/src/bootstrap/storage-admission.ts`         | `5774f0ed796f` |
| `app/src/bootstrap/output-runtime/roots.ts`      | `5fa4f9ad66ce` |
| `tools/install/src/store-marker.ts`              | `02dba21d6c4a` |
