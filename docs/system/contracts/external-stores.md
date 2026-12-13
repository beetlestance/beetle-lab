# External stores

How an installation is bound to a store the operator runs, and how every start checks that
binding ([decision 044](../../decisions/044-bring-your-own-store.md), proposed). The parser and
the comparison are `app/src/bootstrap/store-binding.ts`; the installer and the backend each run
the comparison on their own environment. This release records no binding and moves no bytes:
it adds the selector field, the refusals and the Compose overlay. Artefacts and metadata stay
local, and the S3 adapter, the marker object and `setup store move` come later
([plan](../../plans/byo-store.md)).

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
| equal         | present           | external; this release still refuses with `configuration`, as it serves local stores only  |

Setup prints `binding_changed artefact_store`, and the backend exits with
`binding_changed`, each with fixed text that names the fix and repeats no setting. There is no
fallback to local files or to an empty database. A fresh setup with `BEETLE_S3_*` set refuses
with `invalid_input` for now, because a binding is recorded only together with the store's
marker object, which needs the S3 client.

## Compose overlay

`compose.stores.yml` gives setup and the backend one more network, `stores` (a bridge, not
internal), for egress to the store, and passes them the `BEETLE_S3_*` names and the AWS chain's
variables unset unless the shell sets them. `control` stays internal; the agent and engine
attempts never join `stores`. The release Compose files do not include the overlay yet.

Tests: `app/src/bootstrap/store-binding.test.ts`, `app/src/bootstrap/configuration.test.ts`,
`tools/install/test/installed-request.test.ts`, `tools/install/test/compose-options.test.ts`,
`tools/install/test/upgrade-state.test.ts` (the selector step) and
`tools/install/test/upgrade-floor.test.ts` (from the floor, 2.0.2).

## Related

- [Installation](installation.md#installation-layout), [Upgrade](upgrade.md), [Storage](storage.md)

## Anchors

| Code                                             | Reviewed       |
| ------------------------------------------------ | -------------- |
| `app/src/bootstrap/store-binding.ts`             | `33294187ab25` |
| `app/src/bootstrap/installation-receipt.ts`      | `dce1eb8c08a9` |
| `tools/install/src/receipt.ts`                   | `6ceb6da8885f` |
| `tools/install/src/installed-request.ts`         | `bcbda2a853fc` |
| `tools/install/upgrade/state.ts`                 | `3b3067ad8bc7` |
| `contracts/src/installation-generation/index.ts` | `9ac39ef663cb` |
| `compose.stores.yml`                             | `1688518ab107` |
