# Installation

How an installation is created, packaged and started, and which identities bind it.
`tools/install/` provisions offline and packages Compose first boot; the agent bootstrap and
`agent/src/installation-state/` own serving startup and journal authority; the backend binds
that authority to each delivery. Operator steps live in the [guides](../../guides/development.md).

## Trust boundary and topology

Setup and the agent hold Docker host control through the socket; setup, agent code and
administrators sit inside that boundary ([decision 018](../../decisions.md#018-the-agent-is-trusted-with-docker-host-control)).
The identity checks below reduce privileges; they do not sandbox socket access.

| Service         | Network                                                                                                                                                                                                     | Identity                                                                                          | Limits (CPU / memory / PIDs) | Mounts                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------- |
| frontend        | ingress + control; only `<bind>:<port>` → 8080 published (bind is loopback unless [decision 032](../../decisions.md#032-one-administrator-may-reach-an-installation-over-a-private-network) network access) | UID/GID 101                                                                                       | 0.1 / 64 MiB / 32            | none                                                           |
| backend         | control (internal)                                                                                                                                                                                          | 1000:1000                                                                                         | 1 / 256 MiB / 64             | config ro, backend data rw                                     |
| agent           | control (internal) + `beetle-<instance>-targets` (callback)                                                                                                                                                 | starts root with only `SETUID`/`SETGID`, drops to 1000:1000 + socket group                        | 1 / 256 MiB / 64             | config ro, journal rw, staging rw, published inputs ro, socket |
| setup           | targets; `agent` → loopback for the upgrade health check                                                                                                                                                    | starts root with `CHOWN`, `FOWNER`, `SETUID`, `SETGID` for empty-skeleton preparation, then drops | 1 / 256 MiB / 64             | home, socket                                                   |
| engine attempts | `beetle-<instance>-targets` bridge, never control                                                                                                                                                           | non-root, per-attempt spec                                                                        | admission budget             | staged inputs, output, scratch                                 |

All services: read-only root filesystem, `cap_drop: ALL` plus the listed additions,
`no-new-privileges`, bounded `/tmp` (16 MiB) and logs. Every engine attempt container
(`agent/src/backends/docker/prepare.ts`) likewise has a read-only root, no privileged mode,
all capabilities dropped, `no-new-privileges`, the admitted PID limit and a
bounded tmpfs; it joins only the target network and never gets the socket. A reporting engine
(the `k6` image) is the one with additions: its PID 1 is the reporter, which runs as root with only
`SETUID` and `SETGID`, holds the run's token in memory, and starts the wrapper and k6 as 1000:1000 behind
pipes, so k6 cannot read the token. Its folders are anonymous volumes deleted with the container, not staging
mounts ([decision 074](../../decisions.md#074-the-engine-reports-to-the-agent-over-http-with-a-one-run-token)). The upgrade health check runs agent and backend in setup's network namespace for at most 120 s ([upgrade](upgrade.md#command)). Sources:
`docker-compose.yml` (ordinary first boot) and `compose.rewrite.yml` (explicit setup
profile). Built from source, images are tagged `beetle-lab-<role>:<version>` in `docker-compose.yml`, so a source installation runs `setup upgrade` once after building a new version, as for any upgrade; the release files pin image digests. The frontend proxies only `/api/v2/` to `backend:4311` with buffering and upstream
retries off and a 2 MiB body limit (`web/container/nginx.conf`). All Compose data lives in the volume `beetle-<instance>-data` ([decision 037](../../decisions.md#037-installation-data-lives-in-a-docker-volume)),
mounted by subpath at the same absolute paths in setup, backend and agent; engine folders are
volume subpath mounts. Staging is exactly one read-write volume mount; ancestor mounts reject.

## Installation layout

| Path under root                   | Owner                                           | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installation.json`               | provisioner                                     | receipt: version 1, operation UUID, installation UUID, request digest, phase `initializing`/`ready`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `config/installation.json`        | provisioner, immutable                          | settings seed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `config/backend-agent.json`       | provisioner                                     | agent origin, token path, installation UUID, profile pins, storage ceilings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `config/agent.json`               | provisioner                                     | closed agent configuration with inspected daemon/image facts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `config/agent-token`              | provisioner                                     | 43–128 character base64url credential, never printed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `config/configuration-state.json` | capacity change, offline upgrade, origin change | mutable selector ([resources](resources.md#offline-capacity-change)); `upgradeFence` while an upgrade awaits activation; `origin` after an [origin change](origin-change.md); `imageNames` after an upgrade to other image references; `release`, the release that created or last upgraded it ([upgrade](upgrade.md#command)); format version 2 since the upgrade `state` step, which may carry `stores`, the binding to an operator's own store, recorded by a fresh setup with `BEETLE_S3_*` after it wrote the store's marker ([external stores](external-stores.md#fresh-setup-and-the-marker)) or with `BEETLE_DATABASE_*` after it created the database's schema ([metadata store](metadata-store.md#fresh-setup)); version 3 since the next step, which may carry `sensors`, the [sensor policy](resources.md#offline-capacity-change) |
| `backend/`                        | backend                                         | `metadata.sqlite`, `inputs/{staging,published}`, `outputs/`, `upgrade-control.json` ([app drain and activation](upgrade.md)), `upgrade-host.json` (the host's record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `agent/journal/journal.sqlite`    | agent                                           | journal, its authority UUID and the adopted [live pool](resources.md#live-pool-policy) (the installed pool stays the baseline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `agent/staging/`                  | agent                                           | per-attempt staging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Files are 0600, directories 0700, single-link, no-follow, owned by the common positive
UID/GID. Nothing is recursively chowned, repaired or deleted on failure.

## Offline provisioning

`provisionFreshInstallation(request, context)` in `tools/install/index.ts` returns
installation ID, `created`/`unchanged` and paths; never a credential.

- Request: closed bounded JSON ≤ 256 KiB (`tools/install/types.ts`); fixed monotonic
  deadline ≤ 30 s; one operation per process; no retries.
- Docker use is read-only GETs of daemon info, the agent, engine and optional export images and
  the target network. Linux only; daemon and images share amd64 or arm64; image IDs are immutable SHA-256.
- The engine manifest template's `imageDigest` is replaced only by the inspected image ID.
  Profiles derive through the shared catalogue and installed identity.
- Commit order: exclusive `initializing` receipt first; private files; Journal opened
  through its public entrypoint (it generates its own authority); Journal configured with
  approved profiles; authority gate completed with that exact authority; all handles closed;
  receipt atomically becomes `ready`.
- Replay of a `ready` root is `unchanged` only after receipt, configuration, authority and
  image pins match the same request (moved images: `upgrade_required`, which after a rollback names the previous release's command; fenced: [Upgrade](upgrade.md)). It never rotates
  tokens or rewrites settings and never inventories runtime data; a serving lease is `conflict`.
- Existing Compose roots keep baseline `installationValues` and `agentPolicy` ([decision 031](../../decisions.md#031-installed-settings-outlive-shipped-defaults));
  changed recorded bindings, an origin other than the one served (`external_origin`; [origin change](origin-change.md))
  and `BEETLE_S3_*` settings other than the recorded store (`artefact_store`; [external stores](external-stores.md#start-check)) and `BEETLE_DATABASE_*` other than the recorded database (`metadata_store`; [metadata store](metadata-store.md)) refuse with `binding_changed`; other differences (such as the engine template) stay `recovery_required`. Image references
  only locate images: the digest keeps the recorded ones (selector `imageNames`, else tags Docker holds for the image IDs pinned now or at setup), the run inspects the given ones ([decision 040](../../decisions.md#040-image-references-locate-images-image-ids-identify-them)).
- `inspectReadyConfiguration` checks receipt, configuration and pins without the Journal.
- Failure codes: `invalid_input`, `inspection`, `unsafe_root`, `conflict`, `recovery_required`,
  `upgrade_required`, `upgrade_blocked`, `origin_blocked`, `binding_changed`, `network_access_required`, `move_required`, `move_blocked`,
  `store_move_required`, `external_store`, `cancelled`, `deadline`, `io`, `cleanup`. CLI exit 2 for argument errors, else 1, with fixed text; partial roots are kept.
- The installer may import only public entrypoints of agent bootstrap, installation-state,
  journal, catalog, admission, Docker backend, engine provider and backend configuration; runtime services
  never import the installer (`npm run check:architecture`).

## Engine callback

An installation with a reporting engine opens the agent's callback listener (default port 4313, `engineProvider.callbackPort`)
on the targets network, which the agent joins for it. The listener serves only `/engine/v1/*` and trusts only a token
(`agent/src/engine-report/`, [decision 074](../../decisions.md#074-the-engine-reports-to-the-agent-over-http-with-a-one-run-token)):

| Request                                | Effect                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `POST /engine/v1/register`             | the single-use launch value from the container environment becomes a 60 s session token, once per run              |
| `POST /engine/v1/renew`                | rotates the token every 15 s; the previous token stays valid 30 s; an expired or replayed token gets 401           |
| `GET /engine/v1/files/{input,secret}/` | one staged input or secret file                                                                                    |
| `PUT /engine/v1/live`                  | the latest live frame (≤ 1 MiB), held for the live read                                                            |
| `PUT /engine/v1/output/{n}?path=`      | the n-th result file, in order, with `x-beetle-sha256` and length; counted against the output budget as it arrives |
| `POST /engine/v1/complete`             | the exit code and the ordered file list, which must equal what was uploaded                                        |

An engine that cannot renew its token within its life hard-stops k6 and exits 75; the run closes as `runtime_lost`.

## Engine provider

The agent gets, watches, stops and removes engine containers through one provider port
(`agent/src/engine-provider/types.ts`, [decision 061](../../decisions.md#061-engine-containers-come-from-a-provider)):
`create` and `start` (two durable steps, start at most once), `status`, `stop`, `kill`, `reap` and
`reapRetired` (removal after sealed, acknowledged output, or by recorded identity during retirement),
`limits`, and optional `sampleResources` and `readLive`. The port names no Docker type; the plan it passes
is the provider's own. The `docker` provider (`agent/src/backends/docker/provider.ts`) is the only one and is
the former Docker backend unchanged.

`agent.json` may carry an optional top-level `engineProvider` (absent on installations set up earlier, which
load as `docker`), also accepted as `engineProvider` in the installer's provision request:

| Field                  | Meaning                                                                                   | Default                                      |
| ---------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- |
| `provider`             | `docker` (the only value)                                                                 | `docker`                                     |
| `maxRunSize`           | largest run, any of `cpuMillis`, `memoryBytes`, `pids`; each a positive integer           | no bound beyond admission's per-run ceilings |
| `maxConcurrentEngines` | most engines the installation holds at once, from `create` until stopped, gone or removed | no bound beyond admission's `maxConcurrent`  |
| `callbackPort`         | the agent's callback port for reporting engines, 1024 to 65535                            | 4313                                         |

An unset bound adds no check, so a run admitted before a ceiling was lowered still starts after a restart. The size and the count are checked before `create` and `start`; a run over
the size is rejected, one over the count is refused `overflow`, and neither reaches the provider.

## Compose first boot

`tools/install/compose/` is the setup entrypoint for `docker compose up`; the home (default path `$PWD/.beetle`)
is the volume root, installation in `data`. Pre-volume host data refuses `move_required` until `setup move-data`; a settled move is projected to `data/backend/move.json` ([decision 038](../../decisions.md#038-outputs-copied-by-the-data-move-may-be-removed)); an artefact store move that has not switched refuses other commands and the backend with `store_move_required` ([external stores](external-stores.md#store-move)), and a metadata store move other setup commands ([metadata store](metadata-store.md#store-move)). Ordinary setup and `setup check-storage` time 30 `synchronous=FULL` commits in a temporary directory under `maintenance/` (an untouched volume: its root) and only warn, `storage_slow`, above a 100 ms p99; they never refuse. The local launcher's `up` and `check-storage` run it under the deployment's `data/`; local setup removes a `.storage-probe-XXXXXX` directory left there, if it holds only probe files, before its exact-name checks. The backend's session-only `POST /installation/storage-check` (decision 059) shares the constants and report in `app/src/domain/storage-probe/` but times 16 KiB appends with `fdatasync`, the cost of such a commit, under its data root.

- A fresh root and every skeleton directory must be Docker-created `root:root` 0755; foreign
  ownership refuses before any mutation. Only proven empty skeleton directories are touched
  through retained descriptors.
- A separate bootstrap gate serializes configuration preparation; it is not Journal
  authority.
- Agent identity `socket-group-drop-v1`: the agent is PID 1, sets only the socket group,
  drops to UID/GID 1000 and verifies zero effective, permitted and ambient capabilities
  before agent code runs (`agent/src/bootstrap/container-identity.ts`). Staging verifies
  image, entrypoint, empty command, private PID namespace, no init, no privileged mode and
  only `SETUID`/`SETGID`.
- Fresh data delegates to the offline provisioner. A ready root is checked with
  `inspectReadyConfiguration`; serving never opens the offline authority owner. A second `up`
  keeps credentials, settings, history and pins; only [`setup upgrade`](upgrade.md) re-pins and [`setup origin`](origin-change.md) changes the origin.

## Starter policy

`tools/install/starter/policy.ts` supplies the defaults; CPU is in millicores. A fresh install
reads Docker `GET /info` and sets the pool to the machine share (decision 036).

| Policy                    | CPU                     | Memory                   | PIDs | Other                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ----------------------- | ------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pool                      | share (2000 unmeasured) | share (1 GiB unmeasured) | 512  | output 256 MiB, staging 128 MiB, concurrency 64, storage 2 GiB, free-space reserve 256 MiB                                                                                                                                                                                                                             |
| Per-run ceiling (default) | share (1000)            | share (512 MiB)          | 128  | timeout 300000 ms, output 64 MiB, staging 64 MiB; engine minimum 250 / 64 MiB when measured, else the default until `--share auto`; the run default is 1000 / 512 MiB with 64 PIDs and 16 MiB output (a measured k6 run peaks at 43 PIDs and writes about 1 MiB in 3 minutes), or the share when smaller (small hosts) |
| Control reserve           | 3100                    | 832 MiB                  | 192  | equals the backend, agent, frontend and chart worker hard caps; installations set up earlier keep 1350 or 2100 (decision 031, decision 065)                                                                                                                                                                            |
| Headroom                  | 250                     | 128 MiB                  | 16   | output and staging 0                                                                                                                                                                                                                                                                                                   |

`maxConcurrent` 64 (no count limit of its own; the CPU, memory, PID, output and disk queues decide, decision 063), no `engineProvider` (see [Engine provider](#engine-provider)), `maxTimeoutMs` 300000, `observationTtlMs` 1000, no required sensors,
retention `manual`. The k6 profile is `k6-v1`/`k6-local`, catalogue 1, config version 1,
tmpfs 16 MiB, controls cpu/memory/pids/timeout/output. Phases
validate/prepare/execute/collect/seal: prepare and execute use 300000 ms, the others 5000
ms; execute output 64 MiB, others 4 MiB. The placeholder image digest is never executable.

## Agent executable configuration

`BEETLE_AGENT_CONFIG_FILE` alone selects configuration
(`agent/src/bootstrap/installed-config.ts`):

- absolute canonical private file ≤ 256 KiB, fatal UTF-8, closed version 1 envelope; unknown
  keys reject; no environment interpolation; journal directory owned by the process UID, 0700;
- 1–32 engines, each pinned to a daemon-resolved local image ID; images that declare volumes
  reject; no tag or newer pin is selected on restart;
- credential file read through the shared private-file intake, exactly 43–128 base64url bytes;
- listen defaults to `127.0.0.1:4312`; hosts `127.0.0.1`, `::1` or `0.0.0.0` (private
  container network only; never published).

Unknown capacity returns unavailable, never a fabricated catalogue. Diagnostics expose fixed
cause codes, never paths or secrets.

## Journal authority

| Rule                                                                                                                                                                                                                                                                                              | Owner                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| A new empty journal persists one random authority UUID; missing or malformed authority in an existing journal is recovery, never initialization                                                                                                                                                   | `agent/src/journal/`                      |
| Control store: separate SQLite outside backup paths, EXCLUSIVE locking, `synchronous=EXTRA`, 16 pages of 4096 bytes, 64 KiB cache, no mmap                                                                                                                                                        | `agent/src/installation-state/storage.ts` |
| `openServingState` accepts only `ready` and binds the opened journal's UUID before any execution owner starts; the serving facade has no mutators                                                                                                                                                 | `agent/src/installation-state/`           |
| UUID equality cannot detect a substituted older same-UUID journal, journal-only rewind or whole-machine rollback; those are outside supported recovery                                                                                                                                            | `agent/src/installation-state/index.ts`   |
| Capabilities publish `journalAuthority`; the backend persists it with the first possible delivery, before PUT; the binding is immutable                                                                                                                                                           | `app/src/adapters/outbound/runner/`       |
| Expected authority travels in `x-beetle-journal-authority`, outside the Offer                                                                                                                                                                                                                     | `agent/src/transport/request-identity.ts` |
| Mismatch returns 409 `authority_mismatch`; a missing, duplicate or malformed header is 400 `invalid_protocol`; the agent's own capabilities self-check failing is 503 `authority_mismatch`; only an authenticated current-authority 404 `attempt_not_found` permits re-offer of the same original | `agent/src/transport/`                    |

Unknown or mismatched authority keeps every charge and forbids re-offer or a new attempt.
Restored history is read-only ([decision 016](../../decisions.md#016-first-release-restoration-is-historical-and-isolated)).

## Installed identity

`Offer.installedIdentity` is required: `manifestId`, `profileId`, `catalogVersion`,
`manifestDigest`, `profileDigest`, `schemaDigest` (`contracts/src/installed-identity.ts`).
Digests are SHA-256 over `beetle-lab.installed-manifest.v1` or
`beetle-lab.installed-profile.v1`, LF, then canonical JSON ≤ 65536 bytes. The agent derives
them from its captured snapshots and never trusts supplied labels.

- New enqueue, prepare, start and recovery compare all six fields exactly.
- An identical accepted attempt replays its original snapshot before catalogue validation;
  conflicting contents reject.
- Records missing a binding are never synthesized or dispatched; drive reports
  `installed_identity` before any reservation.
- The browser-facing profile name is a backend alias, never the agent `profileId`.

## Installed providers

`agent/src/providers/` supplies input bytes and secrets from installation configuration
only, never from an HTTP job.

| Limit                                  | Value                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Private file read                      | 1–262144 bytes                                                                                     |
| Concurrent file leases per process     | 2, no queue                                                                                        |
| Stream buffer                          | ≤ 64 KiB                                                                                           |
| Secret bindings / value                | 256 / ≤ 64 KiB                                                                                     |
| Concurrent input streams               | 256, then `busy`                                                                                   |
| Secret references per k6 configuration | ≤ 64, ≤ 128 KiB serialised (`prepareK6SecretReferences`); otherwise `unsupported_secret_reference` |

Input layout is `inputRoot/<organization>/<workspace>/<input>/<sha256>`; the Stager verifies
size and hash against the Offer. Private files must be regular, single-link, owner-only and
re-identified around reads. Providers never write, delete or `mkdir`. Failed close keeps its
lease forever and refuses clean close. A secret reference matches a binding only on its
exact organisation, workspace, name, provider, reference and version (case sensitive); an
unversioned reference matches only an unversioned binding, and a version is an operator
assertion, not content identity. Duplicate bindings reject, values pass byte-for-byte, and a
request alias never becomes an environment variable name or file path
(`agent/src/providers/capture.ts`).

## Installation controller

`agent/src/installation/` composes admission, staging and attempt controllers.

| Limit                         | Value                                |
| ----------------------------- | ------------------------------------ |
| Generation entries            | 64                                   |
| Outstanding public operations | 64                                   |
| Concurrent preparations       | 2; saturation defers without failing |

- Accepted means durably queued or already accepted, never validated or passed.
- Admission precedes preparation; an admitted reservation stays charged while any original
  is uncertain. Launch requires successful preparation quiescence.
- A charged reservation without a create token is abandoned setup and is aborted, never
  restaged. Claimed work reconstructs its exact plan and must match the persisted spec
  digest.
- `cancel` and `stop` persist intent before signalling; replies do not claim termination.
  Close is cached and drains every original independently.

## Related

- Decisions [015](../../decisions.md#015-automatic-administrator-browser-access), [016](../../decisions.md#016-first-release-restoration-is-historical-and-isolated), [018](../../decisions.md#018-the-agent-is-trusted-with-docker-host-control); [Resources](resources.md), [Storage](storage.md)
- [Development guide](../../guides/development.md), [backup and restore](../../../site/src/content/docs/guides/backup-and-restore.md)

## Anchors

| Code                                      | Reviewed       |
| ----------------------------------------- | -------------- |
| `tools/install/src/`                      | `6d680728a082` |
| `tools/install/compose/`                  | `0c756fdfaf58` |
| `tools/install/starter/policy.ts`         | `87d9acf47bff` |
| `agent/src/bootstrap/installed-config.ts` | `1975e2348c51` |
| `agent/src/installation-state/`           | `b735fee47ceb` |
| `contracts/src/installed-identity.ts`     | `564605f73a36` |
