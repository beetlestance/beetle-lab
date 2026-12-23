# Upgrade

How a ready installation moves to rebuilt images without losing state. The host
command in `tools/install/upgrade/` owns backup, fence, apply, activation and
rollback; the backend owns the fence it reads from the selector
(`app/src/bootstrap/upgrade-fence.ts`) and the app drain and app activation
(`app/src/bootstrap/upgrade-gate.ts`). Startup identity checks stay strict:
replay never re-pins ([installation](installation.md#offline-provisioning)).

## Command

`docker compose run --rm setup upgrade [prepare|status|activate|rollback]`
(`tools/install/upgrade/`) re-pins a ready installation to rebuilt images. Ordinary setup runs the same
`prepare` then `activate` on its own when the images moved (migrate on start, decision 071,
`compose/migrate-on-start.ts`): Compose has already stopped and removed the old backend and agent
before it starts setup, so the preconditions below hold. A last upgrade that was rolled back is
retried on start only when `BEETLE_RETRY_UPGRADE` names its operation ID, for orchestrators that cannot run a command in
the installation (Compose passes it; setup prints the value). The retry is a new operation, so a setting left in place never
starts a second one; a blocked prepare changes nothing and names the previous release's file. Default action is `prepare`. Every result carries
`releases.floor`, with `from` and `to` once an operation exists.

- Preconditions, checked offline before anything is written: both startup leases (a serving
  owner is `conflict`); the configured daemon; no live engine container or agent container
  (created-but-not-started is allowed); metadata schema 29 to current and Journal schema 26 to
  current, every format in `upgrade/state.ts` from its floor version to this release's (else
  `upgrade_blocked state_schema`), with no nonterminal runs, exports, executions, dispatch outbox rows, output
  deletions, output sources or slots, attempt ownership, Journal reservations, admission
  queue, attempts, delivery or staging. A `finalizing` run that an agent up to 3.6.0 left by stopping its
  engine on shutdown (no user cancel, nothing running) is not a blocker: the new release closes it
  ([settlement](outputs-settlement.md)). Nor, upgrading from a metadata schema before 71, is a `finalizing` run whose
  execution is released and whose source is adopted with a file not yet published: a damaged copy, or a source file the
  agent has lost or holds at another size, stops a run there for ever, and the new release resumes the transfer
  ([decision 086](../../decisions.md#086-a-copy-that-never-matches-ends-the-run-as-incomplete)). A resume applies this by
  the schema its operation recorded as its source, so it also holds once the metadata step has run. An attempt with an output absence closure is terminal
  even though the closure freezes it before `exited` (a never-started or refused attempt). Unfinished input uploads, publications and deletions
  are not blockers: no process owns them while the services are stopped, so the sealed copy
  carries their rows and bytes, and the backend's startup recovery resumes or finishes them
  as after a restart. A migration that changes `input_blobs` converts such rows. Each blocker is named:
  `upgrade_blocked engine_containers,runs`. A pending [origin change](origin-change.md) is
  `upgrade_blocked origin_change`; the selector's `origin` field is carried unchanged. Release
  identity ([decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release)): the installer ships the root
  `package.json` `version` and its floor `beetle.upgradesFrom`, the oldest release it upgrades
  from (`tools/install/src/release.ts`); the selector's `release` names the release that
  installed or last prepared it. A recorded release below the floor or above this one (semver
  precedence, a prerelease before its release) is refused before the lease with
  `upgrade_blocked release_not_supported`, and stderr names the installed release and the floor;
  a selector without one (2.0.2 and older) is left to the schema checks. The bundle also
  declares the floor's schemas (`beetle.upgradesFromSchemas`: metadata `user_version`, Journal
  and recovery-control versions): a named release must carry each from the floor's up to this
  release's, as the forward chain migrates each from wherever it stands, else
  `upgrade_blocked metadata_schema`, `journal_schema` or `recovery_control_schema`. Recovery
  control is read before its lease, which opens only this release's schema; an unnamed
  installation's must be in the same range. An installation bound to an S3 store
  ([external stores](external-stores.md#upgrade)) must then reach it and find its own marker, within
  10 s, still before the lease (`store.ts`): no answer is `upgrade_blocked store_unreachable`, an answer
  without the marker `binding_changed artefact_store`. An installation bound to PostgreSQL metadata
  must likewise reach the database and find its marker in the bound schema (`store_unreachable`,
  `binding_changed metadata_store`); its metadata step migrates a schema copy with `CREATE` on the
  database and the bound schema in place without it ([metadata store](metadata-store.md#upgrade-capacity-and-backup), [decision 067](../../decisions.md#067-without-create-a-postgresql-upgrade-migrates-in-place)). The fence commit records this release, and the receipt's `from`/`to` carry both. The request keeps the installation's baseline settings
  and policy ([decision 031](../../decisions.md#031-installed-settings-outlive-shipped-defaults)). Nothing else may differ from it except the
  config schema digest of an installed identity with the same manifest, profile and catalog
  version (a compatible revision of the same schema `$id`; the Journal step approves it). Any
  other difference is `recovery_required`.
- **Free space** ([decision 071](../../decisions.md#071-the-app-prepares-an-upgrade-the-operator-changes-the-image-tags)). With the leases held and no fence yet, before the receipt, `space.ts` sizes the copy as `backup.ts` would (the data root and the extra files, within its limits) and `statfs`es the upgrade directory (its parent before the first operation): the volume must hold the copy plus a margin of 10 % of it, at least 256 MiB (`app/src/domain/upgrade-checks/`); a resumed operation's earlier `backup` and `backup.partial` count as free. Short is `upgrade_blocked insufficient_space`, nothing written; stderr names the bytes needed and available.
- Order: durable receipt `backing_up` (old and new image pins and schema versions) in
  `<home>/upgrade/receipt.json`; a cold copy of the whole root plus `bootstrap.sqlite`
  (copied as evidence, never restored: after installation nothing writes it, since setup's gate
  only holds its lock and commits no change, and the candidate and services mount only `data/`
  subpaths of the volume), sealed by the SHA-256 of its manifest (path, kind, mode, size, SHA-256 per entry), then
  `applying`; one atomic selector rename that sets the new pins as a generation together with
  `upgradeFence` and `imageNames` (the image references the request digest was recorded with, not the ones inspected now, [decision 040](../../decisions.md#040-image-references-locate-images-image-ids-identify-them)); the numbered
  steps of every other persisted format that changed since the floor (`state`, recorded only
  when one ran; `upgrade/state.ts`; a version 1 selector becomes version 2, [external stores](external-stores.md#binding), and version 2 becomes 3, which may carry `sensors`); Journal profile approval; metadata migration; health check;
  `awaiting_activation`. Each step is recorded and idempotent; a rerun resumes. Until the
  selector rename nothing in the root has changed, so a resume before it retakes the backup.
- **Health check.** With the leases released and the fence still set, `prepare` starts the
  candidate (`check.ts`, `health.ts`; Compose: `candidate.ts`) as the Compose agent and backend
  services from the candidate images, in the setup container's network namespace (its
  `extra_hosts` resolves `agent` to loopback; the backend listens on loopback only; that
  namespace has a route out through `targets`, and the backend gets setup's `BEETLE_S3_*`
  and AWS variables when `BEETLE_S3_BUCKET` is set; a network installation's `BEETLE_OIDC_*`
  pass through `compose/oidc.ts` with a secret file read into an inline secret), labelled
  `dev.beetle.upgrade-check`. Within 120 s it must show, in order: the backend serving behind the
  fence (`/health/ready` 503 `upgrade_pending`), the agent's `/healthz` ok and `/runner/v1/capabilities`
  200, runner protocol `1.0`, and the selector's Journal authority and installation. A stopped
  container or a mismatched agent fails at once. The stack is always stopped and removed; a
  stopped Compose agent holding the agent's name is renamed aside (`<name>-held`) for the check and
  renamed back after, because on start it is the container Compose starts next. A pass records the `health` step and
  result in the receipt and host record, then `awaiting_activation`; a failure writes one
  diagnostic line, records the result and cause under `rolling_back`, rolls back as below and
  refuses `upgrade_blocked health_check,<cause>`, ending `rolled_back`. A candidate that
  cannot be stopped is `recovery_required` (step `health`, `candidate_stop_failed`).
- While `upgradeFence` is set the backend refuses every mutation except browser-session
  exchanges, run/export cancellation, comparison and previews with retryable `503
upgrade_pending`, before body parsing, so nothing is written (the input chunk upload included);
  the exceptions are matched as Fastify registers the route (`:param`); reads continue and
  `/health/ready` reports `not_ready` with reason `upgrade_pending`, ahead of a storage stall, whose
  refusal (`storage_stalled`, [storage](storage.md#metadata-worker)) runs in the same `onRequest` admission pattern. Capacity changes refuse with `upgrade_blocked`. Token and access writes are refused like other metadata writes; the storage check, which writes no metadata, is admitted (decision 059). Releases that predate the fence
  refuse the selector outright, because their receipt capture rejects unknown fields.
- `activate` requires the selected configuration to match freshly inspected images, removes
  the fence and records `activated`; it is idempotent. Images that moved again refuse with
  `recovery_required`; roll back instead. When the app had already activated, the receipt
  records `recovery_required` (step `activation`, `images_moved`), retried with `activate`.
- `rollback` is allowed only before activation and records cause `administrator` (an interrupted
  rollback resumed keeps its cause; the failure a rollback recovers from moves to `history`). It verifies the seal and installation
  identity, requires stopped containers and both leases, rebuilds the root from the backup
  beside it, compares the result with the manifest and swaps it in with two renames recorded
  under `rolling_back`; a rerun completes an interrupted swap. The old pins remain, so normal
  startup reports `upgrade_required` again. The replaced root stays under
  `upgrade/<operation>/replaced` for the operator to remove. Last, after the host record, the
  finished receipt moves to `upgrade/<operation>/receipt.json` (one rename, both directories
  fsynced), so the restored release, whose readers accept only their own receipt fields, finds
  no `receipt.json`. `status`, a rerun of `rollback`, `prepare` and the startup hint find the
  archived copy through the host record in the restored root (`readLastUpgrade`); a record or
  copy this release cannot read (a later release's) counts as none. A kill before the move
  leaves `rolled_back` in place, as releases up to 2.2.1 always did; a rerun of `rollback` or
  the next `prepare` moves it. A backup that fails its seal
  (`backup_invalid`) or a copy that differs from it (`restore_mismatch`) leaves the root as it
  was and records `recovery_required` (step `rollback`). The sealed copy covers the local root
  only: with PostgreSQL metadata the receipt's `metadataPath` (`schema_copy` or `in_place`) and every
  result's `metadataRollback` say whether the rollback returns the metadata (`automatic`) or the
  operator restores their own database backup (`operator_backup`).
- **Recovery.** `recovery_required` keeps the failed step and cause; `prepare` refuses it.
  Recovery is fix forward: the operator fixes the cause and reruns the step (`rollback` for
  `health` and `rollback`, `activate` for `activation`).
- **Previous release.** A rollback restores the previous pins, not a running stack, and setup
  does not start the previous release itself: the installation pins only the agent and engine
  image IDs (`from.pins` in the receipt), never the backend or frontend; a release file names
  images by digest, which cannot be retagged, and retagging a source install's new tags would
  run the old images under the new file; containers started outside Compose would contend with
  its names and lifecycle (`compose/previous.ts`). Every `rolled_back` result, `status`
  included, carries `restore`: `docker compose -f docker-compose.previous.yml up -d --no-build`,
  the previous release's own file that the upgrade guide keeps, whose images the restored pins
  select. Ordinary setup refused with `upgrade_required` after a rollback prints that command and the retry setting.
- `GET /api/v2/installation/upgrade` (`getUpgradeStatus`, read-only) reports the running
  release (a valid `BEETLE_RELEASE`, else the backend package version bundled at build time) and metadata schema, the phase (`open`, `draining`, `fenced` or
  `activated`, with the operation UUID when not open), `releases.floor` (the oldest release it upgrades from in one step, `beetle.upgradesFrom` from the bundled root `package.json`, as `setup upgrade status` reports it; null when the build carries none; [decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release)), unfinished runs, exports, uploads and removals,
  and the backup's lower bound (charged storage) against fresh agent free space, else unknown.
  `preChecks` (decision 071) names what the upgrade would otherwise fail on, before anything stops: `space` passes when that free space holds the lower bound plus the margin above, refuses `insufficient_space` below it, and is unknown, never pass, while free space is unknown; `metadata` is the metadata step's path read from the store (`installation-status/upgrade-path.ts`: `sealed_copy` on SQLite; on PostgreSQL `schema_copy` with `CREATE` on the database, else `in_place`) with `rollback` `automatic` or `operator_backup`, unknown when the store fails to answer. Neither refuses the drain; the host repeats the space check on the whole root. A newer release's floor is the browser's check ([Web UI](web-ui.md#release-notices)).
  The host phase and steps stay with `upgrade status`; `host` reports the host's record of the
  last operation (below), else null. Settings › Installation › Upgrade shows it;
  the web shell explains a refused action once. The backend never checks for releases online;
  the browser's optional daily release check is in [Web UI](web-ui.md#release-notices).
- **App drain.** `startUpgradeDrain` and `cancelUpgradeDrain` (`POST`/`DELETE
/api/v2/installation/upgrade/drain`) open and lift a drain recorded in
  `<data>/backend/upgrade-control.json` (`upgrade-control.ts`: version, drain operation and
  start, at most eight app activations; strict parse, 4 KiB, atomic replace; only the
  serving backend writes it). While draining, the backend refuses the same mutations as
  under the fence, reports phase `draining` and `/health/ready` `not_ready`. Drained means
  every unfinished count is zero; nothing is cancelled for the administrator. The one
  drain-only exception lets the administrator discard an abandoned upload: `deleteInput`
  (`DELETE /api/v2/organizations/{organizationId}/workspaces/{workspaceId}/inputs/{inputId}`,
  body scope, request UUID and `expectedVersion`) passes the gate, and its handler accepts
  only an input still `staging` at that version (`202` receipt, operation `delete`; the
  upload count drops once its bytes are released). Any other input is `503 upgrade_pending`,
  a stale version `409 conflict`, both without a write; a retried discard replays its receipt.
  Chunks and seal stay refused. Under the fence `deleteInput` is refused before parsing, as
  startup recovery owns staged uploads there. A backend
  started under the selector fence clears the drain: the host fence has taken over. The file
  is part of the cold backup, so a rollback restores the drain as it was.
- **App activation.** Under the fence, `activateUpgrade` (`POST
/api/v2/installation/upgrade/activation`, body operation UUID) records that operation as
  activated and lifts the fence in-process (phase `activated`); any other operation is
  `409 conflict`. On the next start, ordinary `setup` completes it exactly as `setup upgrade
activate` (selector and receipt) when it can take both leases, and otherwise leaves it for
  a later start (`compose/fenced-start.ts`). Host `rollback` refuses an operation activated
  in the app with `upgrade_blocked activated`.
- **Host record.** The host writes `<data>/backend/upgrade-host.json`
  (`app/src/bootstrap/upgrade-host-record.ts`: version and one `UpgradeHostRecord`, strict
  parse against the API schema, 4 KiB, atomic replace) with the services stopped: at
  `awaiting_activation` (from and to release, backup path, health), at `activated`, and after a
  rollback, written into the restored root (`rolled_back`, `cause` such as `administrator`); a
  step with no way back writes `recovery_required` with `failedStep` and `cause`. `history`
  keeps the failures a later outcome replaced (a failed check that started the rollback, then each
  `recovery_required`), oldest first, at most four (the first and the latest three), in the
  receipt and the record. Version 1 records without it stay valid. The rollback writes the record
  into the root the previous release serves, so any later field must stay readable by it. The
  backend reads it once at startup; an invalid record stops startup, like an invalid upgrade control.
- Ordinary `setup` starts a fenced stack only when the receipt is `awaiting_activation`;
  otherwise it stops with `upgrade_blocked upgrade_incomplete` and asks for `setup upgrade`
  again.

Tests: `tools/install/test/upgrade-operation.test.ts`, `app/test/bootstrap/upgrade-fence.test.ts`,
`app/test/bootstrap/upgrade-gate.test.ts`, `app/test/bootstrap/upgrade-drain-routes.test.ts` (every
registered non-read route classified; under a drain and under the fence each refused one answers
`503 upgrade_pending` to an unparsable body with nothing on disk changed, and each exception behaves
as when open), `app/test/bootstrap/upgrade-drain-work.test.ts` (the drain cancels nothing; the
administrator's cancellations, comparison and previews drain every count to zero; an admitted chunk
upload and a sealed publication finish under the drain, a staged upload stays counted until the
administrator discards it, deleting a published input stays refused without writes),
`app/test/bootstrap/upgrade-host-record.test.ts`, `tools/install/test/upgrade-host-record.test.ts`,
`tools/install/test/upgrade-release.test.ts`, `tools/install/test/upgrade-health.test.ts`,
`tools/install/test/upgrade-space.test.ts` (fits, refused with nothing written, a resumed partial copy counted free), `app/test/application/upgrade-pre-checks.test.ts`, `app/test/domain/upgrade-checks.test.ts`, `web/src/features/upgrade/pre-checks.test.tsx`, the metadata path on each dialect (`app/test/metadata-conformance/dispatch-session.test.ts`) and before and after a grant (`tools/install/test/upgrade-postgres.test.ts`),
`tools/install/test/upgrade-candidate.test.ts`, `tools/install/test/upgrade-store.test.ts` (the store preflight), `tools/install/test/upgrade-rollback-receipt.test.ts` (after a
rollback, automatic or not, the readers of 2.0.2 and 2.1.0, frozen in `upgrade-receipt-replay.ts`, find no receipt,
status still reports it; kills around the move), `tools/install/test/upgrade-rollback-evidence.test.ts` (every
part restored, a mismatched copy or seal refused with the root untouched, refusal after activation, the
history kept), `tools/install/test/upgrade-bootstrap-gate.test.ts` (`bootstrap.sqlite` unchanged byte for
byte under the real gate across prepare, the check and rollback), `tools/install/test/compose-upgrade-previous.test.ts`,
`web/src/features/upgrade/upgrade.test.tsx`,
`app/test/application/installation-status.test.ts`,
`app/test/storage/upgrade-schema029.test.ts`, `app/test/storage/upgrade-carried-inputs.test.ts`,
`tools/install/test/upgrade-state.test.ts` (formats outside the databases), and the chain from the floor
([decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release)): `app/test/storage/upgrade-chain.test.ts` (populated metadata
from every schema 29 to current), `agent/test/journal/upgrade-chain.test.ts` (the Journal from 26) and
`tools/install/test/upgrade-floor.test.ts` (an installation in the floor's state).
Every CI container run upgrades the latest published release to the candidate images end to end,
with a run before and after, a prepare rolled back and the previous release started again with
`restore` (same installation, its run readable), the health check passed and activation in the app
(`tools/qualification/native-application/compose/upgrade.ts`), then the same pass again from the
floor release's published file when it differs ([decision 043](../../decisions.md#043-upgrade-from-an-oldest-supported-release);
the storage-delay profile runs only the first).

## Related

- [Installation](installation.md), [Recovery](recovery.md#upgrade-backup-and-rollback), [Resources](resources.md#offline-capacity-change)

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `tools/install/upgrade/`                             | `97a3b89f611b` |
| `tools/install/src/selection.ts`                     | `9567b14e41c3` |
| `app/src/bootstrap/upgrade-fence.ts`                 | `df8414c1ad6f` |
| `app/src/bootstrap/upgrade-gate.ts`                  | `81b54018fc49` |
| `agent/src/journal/cold-inspection/`                 | `b2d2ead5196b` |
| `app/src/adapters/outbound/sqlite/cold-inspection/`  | `05a3c0ceaad3` |
| `app/src/domain/upgrade-checks/`                     | `f3b504ada60c` |
| `app/src/application/installation-status/upgrade.ts` | `fcdbdebaa50d` |
| `web/src/features/upgrade/pre-checks.ts`             | `2ddbabfa9eea` |
