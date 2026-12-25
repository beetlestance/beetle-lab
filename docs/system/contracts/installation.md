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

## Missing images

Packaged setup (`tools/install/compose/`, and [remote agent setup](remote-agents.md#setup-of-a-host))
looks up its image references and asks Docker to pull the ones it does not hold
(`tools/install/src/image-pull.ts`, `POST /images/create`):

- The agent, engine and export images, for every command except `check-storage`, `upgrade status` and
  `upgrade rollback`. `upgrade prepare` adds the backend image, which its health check starts.
- Only Docker's 404 starts a pull. An image that is present, built locally or not, is never pulled or replaced.
- 15 minutes for all of a run's pulls together, before the configuration steps' 30 s start and before
  the installation or a join token is touched; so a failed or interrupted pull is simply run again. Remote agent
  setup has prepared its empty data directories by then, which a rerun accepts.
- SIGINT and SIGTERM (Ctrl+C, `docker compose down`) stop a pull at once: `cancelled`.
- A failure is `image_unavailable`, then the image and Docker's reason; remote agent setup prints both on
  its `Agent setup failed:` line.
- Setup sends no registry credentials, because it cannot read the ones `docker login` keeps for the CLI. `docker compose
up` and `docker compose pull` use them and bring every image in, the engine and export images included. `docker compose
run --rm setup …` does not: run `docker compose pull` before it when the registry needs a login.

The Compose files list the engine and export images as services with `scale: 0`: no container runs, but
`up`, `pull` and `build` bring them in with the others. The agent never pulls; it checks image IDs, and a run whose
image has gone [waits for it](engines.md#manifest).

## Installation layout

| Path under root                   | Owner                                           | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installation.json`               | provisioner                                     | receipt: version 1, operation UUID, installation UUID, request digest, phase `initializing`/`ready`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `config/installation.json`        | provisioner, immutable                          | settings seed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `config/backend-agent.json`       | provisioner                                     | agent origin, token path, installation UUID, profile pins, storage ceilings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `config/agent.json`               | provisioner                                     | closed agent configuration with inspected daemon/image facts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `config/agent-token`              | provisioner                                     | 43–128 character base64url credential, never printed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `config/configuration-state.json` | capacity change, offline upgrade, origin change | mutable selector ([resources](resources.md#offline-capacity-change)); `upgradeFence` while an upgrade awaits activation; `origin` after an [origin change](origin-change.md); `imageNames`, the image references the request digest was recorded with, kept through upgrades (absent until the first upgrade when 3.7.0 or earlier set the installation up); `release`, the release that created or last upgraded it ([upgrade](upgrade.md#command)); format version 2 since the upgrade `state` step, which may carry `stores`, the binding to an operator's own store, recorded by a fresh setup with `BEETLE_S3_*` after it wrote the store's marker ([external stores](external-stores.md#fresh-setup-and-the-marker)) or with `BEETLE_DATABASE_*` after it created the database's schema ([metadata store](metadata-store.md#fresh-setup)); version 3 since the next step, which may carry `sensors`, the [sensor policy](resources.md#offline-capacity-change) |
| `backend/`                        | backend                                         | `metadata.sqlite`, `inputs/{staging,published}`, `outputs/`, `upgrade-control.json` ([app drain and activation](upgrade.md)), `upgrade-host.json` (the host's record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `agent/journal/journal.sqlite`    | agent                                           | journal, its authority UUID and the adopted [live pool](resources.md#live-pool-policy) (the installed pool stays the baseline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `agent/staging/`                  | agent                                           | per-attempt staging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Files are 0600, directories 0700, single-link, no-follow, owned by the common positive
UID/GID. Nothing is recursively chowned, repaired or deleted on failure.

## Offline provisioning

`provisionFreshInstallation(request, context)` in `tools/install/index.ts` returns
installation ID, `created`/`unchanged` and paths; never a credential.

- Request: closed bounded JSON ≤ 256 KiB (`tools/install/types.ts`); fixed monotonic
  deadline ≤ 30 s; one operation per process; no retries.
- Docker use is read-only GETs of daemon info, the agent, engine and optional export images and
  the target network. Packaged setup first [downloads the images that are missing](#missing-images). Linux only; daemon and images share amd64 or arm64; image IDs are immutable SHA-256.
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
  only locate images: the digest keeps the recorded ones (selector `imageNames`; without it, the spelling that reproduces the digest among `name:tag`, `name@digest` and `name:tag@digest`, built from the names Docker holds for the image IDs pinned now or at setup, the given reference, the installed release and, when Docker holds none, the published repository: `tools/install/src/image-names.ts`), the run inspects the given ones ([decision 040](../../decisions.md#040-image-references-locate-images-image-ids-identify-them)).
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
| `GET /engine/v1/files/{input,secret}/` | one staged input or secret file (inputs come from the artefact store instead when it holds them)                   |
| `PUT /engine/v1/live`                  | the latest live frame (≤ 1 MiB), held for the live read                                                            |
| `POST /engine/v1/load-ended`           | k6 has exited and sends no more load; an agent without the route answers 404, which the engine ignores             |
| `PUT /engine/v1/output/{n}?path=`      | the n-th result file, in order, with `x-beetle-sha256` and length; counted against the output budget as it arrives |
| `POST /engine/v1/complete`             | the exit code and the ordered file list, which must equal what was uploaded                                        |

An engine that cannot renew its token within its life hard-stops k6 and exits 75; the run closes as `runtime_lost`. A run whose
status stays unknown for the token's life plus 30 s closes the same way, and the agent asks the provider to stop the engine.

Every call the engine makes has a connect timeout (5 s), an idle timeout (10 s) and an overall one (15 s; a file transfer gets 60 s plus 1 s for each
256 KiB). An upload may be idle for 40 s, because the agent answers it only once its disk has taken it ([decision 085](../../decisions.md#085-a-running-installation-rides-out-a-storage-stall-of-about-25-s)). Renewal is tried twice per 15 s tick and an input download three times before its first byte; live frames, uploads and the completion are not
retried. With the network blackholed the engine declares itself lost 30 s after its last renewal (the token's life less two renewal periods), hard-stops k6
and exits 75, and always ends the container, so the run closes as `runtime_lost` well inside the 60 s token life. An input whose size or SHA-256 is not
the one offered (the object changed under unchanged metadata) or that the store refuses ends the engine with exit 77, and the run closes errored with
reason `setup_failed`.

## Engine provider

The agent gets, watches, stops and removes engine containers through one provider port
(`agent/src/engine-provider/types.ts`, [decision 061](../../decisions.md#061-engine-containers-come-from-a-provider)):
`create` and `start` (two durable steps, start at most once), `status`, `stop`, `kill`, `reap` and
`reapRetired` (removal after sealed, acknowledged output, or by recorded identity during retirement),
`limits`, and optional `sampleResources` and `readLive`. The port names no Docker type; the plan it passes
is the provider's own. The `docker` provider (`agent/src/backends/docker/provider.ts`) is the former Docker backend
unchanged and the default. The `ecs` provider (`agent/src/backends/ecs/`, [decision 061](../../decisions.md#061-engine-containers-come-from-a-provider))
runs each engine as one ECS task (**experimental**: checked only against moto and a local Docker double, never on real AWS)
and the `kubernetes` provider (`agent/src/backends/kubernetes/`) as one Kubernetes Job (qualified on kind). Both are
chosen at setup; the rest of this section says how.

`agent.json` may carry an optional top-level `engineProvider` (absent on installations set up earlier, which
load as `docker`), also accepted as `engineProvider` in the installer's provision request:

| Field                  | Meaning                                                                                   | Default                                      |
| ---------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- |
| `provider`             | `docker`, `ecs` (experimental), `kubernetes` or `task-runner`                             | `docker`                                     |
| `maxRunSize`           | largest run, any of `cpuMillis`, `memoryBytes`, `pids`; each a positive integer           | no bound beyond admission's per-run ceilings |
| `maxConcurrentEngines` | most engines the installation holds at once, from `create` until stopped, gone or removed | no bound beyond admission's `maxConcurrent`  |
| `callbackPort`         | the agent's callback port for reporting engines, 1024 to 65535                            | 4313                                         |
| `callbackHost`         | the name or address engines outside the agent's Docker network reach it on                | the agent container                          |
| `inputs`               | `store` (engines read input files from the S3 artefact store) or `agent`                  | `store` for `ecs`, else `agent`              |
| `ecs`                  | required with `ecs`, refused otherwise: the fields below                                  | none                                         |
| `kubernetes`           | required with `kubernetes`, refused otherwise: the fields further below                   | none                                         |
| `taskRunner`           | required with `task-runner`, refused otherwise: the fields in its own section             | none                                         |

`engineProvider.ecs` (`agent/src/engine-provider/ecs-settings.ts`):

| Field              | Meaning                                                                                 | Default   |
| ------------------ | --------------------------------------------------------------------------------------- | --------- |
| `region`           | AWS region of the cluster                                                               | required  |
| `cluster`          | ECS cluster name or ARN                                                                 | required  |
| `family`           | task definition family the operator registered; RunTask uses its latest active revision | required  |
| `container`        | the container in that family that the overrides apply to                                | `engine`  |
| `subnets`          | 1 to 16 subnet IDs for the tasks' network interfaces                                    | required  |
| `securityGroups`   | 1 to 5 security group IDs; they must let the engine reach the agent's callback port     | required  |
| `capacity`         | `fargate`, `fargate-spot` or `ec2` (warm capacity)                                      | `fargate` |
| `capacityProvider` | the EC2 capacity provider's name; required with `ec2`, refused otherwise                | none      |
| `assignPublicIp`   | give tasks a public address (the callback is private; leave off)                        | `false`   |

Compose chooses the provider at first setup from `BEETLE_ENGINE_PROVIDER` (`docker` or `ecs`) and, for `ecs`,
`BEETLE_ECS_REGION` (else `AWS_REGION`), `BEETLE_ECS_CLUSTER`, `BEETLE_ECS_FAMILY`, `BEETLE_ECS_CONTAINER`,
`BEETLE_ECS_SUBNETS` and `BEETLE_ECS_SECURITY_GROUPS` (comma-separated), `BEETLE_ECS_CAPACITY`,
`BEETLE_ECS_CAPACITY_PROVIDER`, `BEETLE_ECS_ASSIGN_PUBLIC_IP`, plus `BEETLE_ENGINE_CALLBACK_HOST` and
`BEETLE_ENGINE_INPUTS`. For `kubernetes`: `BEETLE_K8S_NAMESPACE`, `BEETLE_K8S_IMAGE`, `BEETLE_K8S_CONTAINER`,
`BEETLE_K8S_KUBECONFIG`, `BEETLE_K8S_IMAGE_PULL_POLICY`, `BEETLE_K8S_IMAGE_PULL_SECRET` and `BEETLE_K8S_TTL_SECONDS`. For
`task-runner`: `BEETLE_TASK_RUNNER_URL`, `BEETLE_TASK_RUNNER_SERVICE`, `BEETLE_TASK_RUNNER_TASK`,
`BEETLE_TASK_RUNNER_TIMEOUT_SECONDS` and `BEETLE_TASK_RUNNER_HOLD_SECONDS`. `BEETLE_TASK_RUNNER_AUTH_HEADER` or `_FILE`
is read by the agent at every start and never written down ([authentication](task-runner.md#authentication)).
A wrong value, or a name of a provider that was not chosen, is `invalid_input`. The agent gets
`AWS_*` and `BEETLE_S3_*` from the same `.env`, so the SDK's credential chain finds its credentials and the agent
finds the artefact store; the engine image needs neither. An installation set up earlier keeps its provider.

### Script exports run on Docker

A script export is not a run: its engine has no network and reads staged mounts, which only Docker can give it. Under
every provider, plans without a reporting engine go to the Docker daemon the agent already uses, for every operation
including status, stop and removal after an agent restart; only runs go to the chosen provider. The agent needs that
daemon to start at all (it verifies its engine images there), so no installation has a provider and no Docker.

### Agent restart

Stopping or restarting the agent leaves running engines alone. The next agent finds them again (Docker by container
identity, `ecs` by `startedBy`, `kubernetes` by label, `task-runner` by the attempt label) and the engine renews its
session, so the run finishes. Only a run whose engine was never started is stopped, as `artifact_incomplete`. An engine
declares itself lost after 30 s without a renewal, so a longer outage, or an engine that ends while no agent is there to
take its result, closes the run errored `runtime_lost` and its results are gone. A backend restart does not affect the
engine, which talks only to the agent.

### The `ecs` provider (experimental)

Experimental: every check of this provider ran against a moto server (RunTask, DescribeTasks, ListTasks and StopTask
at API level) and a local-Docker double, never on real AWS, because the project's owner has no AWS account and does
not pay for testing. Treat the first real deployment as its qualification;
[`tools/qualification/ecs/`](../../../tools/qualification/ecs/README.md) has the moto check and, as guidance for
operators who run on AWS, a command list (billable; the project does not run it).

- **One RunTask per run**, on `family` with the capacity provider strategy `capacity` names (Fargate by default).
  Overrides carry the task CPU and memory (the smallest Fargate size that holds the run, or the exact request on EC2),
  the engine container's CPU and hard memory limit, its environment and its command. A plan that wants anything else
  (a staged mount, a bind, no network, a privileged container) is refused `unsupported` before any AWS call, as is an
  environment name that is not a variable name, a size no Fargate task holds, or overrides over 8000 characters.
- **Identity.** The run's runtime name is the task's `startedBy` and the engine's status `id`, so `status`,
  `stop` and `reap` find the task again after an agent restart with ListTasks. Tasks carry the tags
  `beetle:installation`, `beetle:attempt`, `beetle:generation` and `beetle:run`; retirement stops every active task of
  an attempt found by tag (ListTasks + DescribeTasks). `clientToken` is derived from the name, so a replayed RunTask
  cannot start a second task. `create` checks the plan and that no task exists; `start` is the RunTask, at most once.
- **Status.** Every state before STOPPED reads `running`. STOPPED reads `exited` with the engine container's exit code;
  an out-of-memory container reason reads as OOM (`memory_limit`); a task the platform ended (any stop code but
  `UserInitiated` and `EssentialContainerExited`: Spot interruption, host loss, a task that failed to start) and a
  RunTask ECS refused read as the reporter's lost exit 75, so the run closes `runtime_lost`. A task ECS has forgotten
  (kept about an hour after it stops) reads `missing`.
- **Stop** is StopTask, which sends SIGTERM and then SIGKILL after the container's `stopTimeout`; set it to 10 s or
  less in the task definition. `kill` is the same call. ECS cannot cap PIDs per run: put an `nproc` ulimit in the task definition.
- **Task definition.** Operator-registered: the engine image, `readonlyRootFilesystem`, `/beetle/input`,
  `/beetle/output` and `/beetle/secrets` as writable volumes, the capabilities the reporter needs (`SETUID`, `SETGID`),
  `entryPoint: ["node"]` (the command override supplies the profile's arguments, as the Docker spec does), `BEETLE_K6_REPORT_V1=1` and the other image variables, and no log driver that writes run data.
  [`tools/qualification/ecs/`](../../../tools/qualification/ecs/README.md) has a template and the IAM policy.
- **IAM** (the agent's role): `ecs:RunTask`, `ecs:TagResource`, `ecs:StopTask`, `ecs:DescribeTasks` and `ecs:ListTasks` on
  one cluster and family, and `iam:PassRole` for the family's task and execution roles.
- **Network.** The agent reaches ECS (an endpoint or NAT) and runs where engines can reach `callbackHost`:`callbackPort`
  and, with `inputs: store`, where engines can reach the artefact store. There is no public callback.

### The `kubernetes` provider

`engineProvider.kubernetes` (`agent/src/engine-provider/kubernetes-settings.ts`):

| Field                     | Meaning                                                                                             | Default        |
| ------------------------- | --------------------------------------------------------------------------------------------------- | -------------- |
| `namespace`               | the one namespace Jobs are created in; its RBAC and PodSecurity labels are the operator's           | required       |
| `image`                   | the engine image as the cluster pulls it (a digest reference is best)                               | required       |
| `container`               | the engine container's name in the pod                                                              | `engine`       |
| `kubeconfig`              | absolute path of a kubeconfig in the agent's container; omitted means the pod's own service account | in-cluster     |
| `imagePullPolicy`         | `Always`, `IfNotPresent` or `Never`                                                                 | `IfNotPresent` |
| `imagePullSecret`         | an existing image pull Secret in the namespace                                                      | none           |
| `ttlSecondsAfterFinished` | Kubernetes removes a finished Job and its pod after this long, 60 to 604800 (a backstop to `reap`)  | 3600           |

- **One Job per run**, `backoffLimit: 0`, one pod, `restartPolicy: Never`. The Job name is the first 55 characters of
  the runtime name; Job and pod carry the labels `beetle.dev/installation`, `beetle.dev/attempt`,
  `beetle.dev/generation` and `beetle.dev/run`. The plan's size is the pod's CPU and memory (requests equal limits);
  the engine container gets the profile's environment and command; nothing else is overridable. A plan that wants a
  staged mount, a bind, no network, a privileged container or a capability beyond `SETUID` and `SETGID` is refused
  `unsupported` before any API call, as is a bad environment name.
- **PodSecurity: the namespace enforces `baseline`, not `restricted`.** The reporter starts as root with only `SETUID`
  and `SETGID` and runs k6 as uid 1000, so k6 cannot read the run's token ([decision 074](../../decisions.md)).
  `restricted` forbids root and any added capability, so it would refuse every engine; the alternatives (a token that
  stays readable, or splitting the reporter into a second container with its own pipe protocol) change the engine
  image and weaken or rebuild EP2's isolation. `baseline` still refuses privileged pods, host namespaces and
  paths, and unsafe sysctls, and the provider's pods meet the rest of `restricted` (seccomp `RuntimeDefault`, no
  privilege escalation, every other capability dropped, read-only root, no service account token); the shipped
  namespace sets `audit` and `warn` at `restricted` so what remains is named. A short root init container with only
  `CHOWN` gives the three scratch emptyDirs to uid 1000, as the image's own volumes are under Docker.
- **Identity and status.** The engine status `id` is a 64-hex digest of the runtime name. `status` lists the run's pods
  by label (oldest first: a replacement pod is never the engine) and reads the engine container: terminated reads
  `exited` with its exit code, `OOMKilled` is the OOM flag (`memory_limit`); a pod the platform ended (eviction, node
  loss, a `DisruptionTarget` condition, a deletion Lab did not ask for), an image that cannot be pulled for 2 minutes,
  and a Job with no pod for 2 minutes read the reporter's lost exit 75 (`runtime_lost`). A Job that lost its pod is
  suspended so no replacement starts. A Job Kubernetes has forgotten reads `missing` (after 30 s from the create).
  An answer the API server does not give (network, 5xx, 403) is `unknown`, and a reporting engine unknown for 90 s
  closes `runtime_lost` (supervisor rule, unchanged).
- **A lost node.** The pod tolerates a `not-ready` or `unreachable` node for 30 s instead of the default 300 s, so
  Kubernetes marks it for deletion about 80 s after the node goes silent and the run closes `runtime_lost`; without
  that it would sit until the run's own timeout and close as `timeout`. The Job is deleted at once; the pod object
  goes when the node returns or is removed from the cluster.
- **Stop** deletes the Job with Foreground propagation: SIGTERM, then SIGKILL after the pod's 10 s grace. `kill`
  also deletes each pod with no grace. Retirement deletes every Job of the attempt by label; a finished run's Job is
  removed when retirement settles (about half a minute after the run ends), and `ttlSecondsAfterFinished` removes
  anything retirement missed. Kubernetes cannot cap PIDs per run (a kubelet setting) and the provider reads no resource
  samples.
- **RBAC** (the agent's identity): in the engine namespace only, `jobs`: `create`, `get`, `list`, `patch`, `delete`;
  `pods`: `get`, `list`, `delete`. [`tools/qualification/kubernetes/manifests.yaml`](../../../tools/qualification/kubernetes/manifests.yaml)
  ships the namespace (with its PodSecurity labels), ServiceAccount, Role and RoleBinding.
- **Network.** The agent reaches the API server (in-cluster config, or a kubeconfig with a token, tokenFile or client
  certificate; TLS verification cannot be turned off) and runs where engine pods reach `callbackHost`:`callbackPort`
  (default 4313) privately: as a Service in the cluster (`callbackHost` is its DNS name) or, for local qualification,
  a container on the cluster's Docker network with a fixed address. There is no public callback. The launch value
  is an environment variable of the pod, so `get pods` in the namespace is as sensitive as the callback; it is
  single-use and the engine's session token never appears in the spec. Restrict engine pods' egress to their targets
  and the callback with a NetworkPolicy where your CNI enforces them:
  [`network-policy.yaml`](../../../tools/qualification/kubernetes/network-policy.yaml) is an optional one (callback,
  target, cluster DNS and, with `inputs: store`, the S3 store; a blocked store ends the run `runtime_lost`).
- **Qualification:** [`tools/qualification/kubernetes/`](../../../tools/qualification/kubernetes/README.md) runs a
  finished run, a cancel, an out-of-memory run, an engine pod deleted mid-run, an unreadable cluster, an agent restart, a
  data run and a script export on a kind cluster, and optionally a lost worker node, Calico with the NetworkPolicy and
  inputs from an S3 store.

### Engine inputs from the artefact store

When the installation is bound to an artefact store, the backend publishes each input there when it is sealed, under
`<prefix>/inputs/<organisation>/<workspace>/<input>/<sha256>` (the local layout), with `x-amz-checksum-sha256` and
the SHA-256 and installation as object metadata; the upload's staging file is removed once the object is verified by
HEAD. The backend keeps no published copy on disk. The agent copies nothing: staging checks that each offered object is
there with the offered size and recorded SHA-256 (a missing object fails the run before the engine starts) and writes
no input bytes to its disk, only `offer.json`, `staging.json` and `manifest.json`. The engine then reads the bytes by
one of two routes, chosen by `inputs`, and checks size and SHA-256 as before: `store` hands it a signed read URL
(10 minutes, no token to the store); `agent` has the engine call `GET /engine/v1/files/input/` and the agent streams the
object from the store, hashing as it goes and breaking the response on a mismatch. `BEETLE_S3_*` and the AWS credentials
must be the same on the backend and the agent. A script export's engine has no network and no report link, so for it
the agent does copy the objects into the staged input folder, checking size and SHA-256. Secrets are never put in the
store. No object belongs to a run, so a finished, cancelled, errored or `runtime_lost` run leaves nothing to clean up; an input's object goes when the input is
deleted. An input published to local disk before the store was bound is verified, put in the store and removed from disk
when the backend next starts. `setup store move artefacts --to local` does not carry inputs back; re-upload them.

An unset bound adds no check, so a run admitted before a ceiling was lowered still starts after a restart. The size and the count are checked before `create` and `start`; a run over
the size is rejected, one over the count is refused `overflow`, and neither reaches the provider.

## Access and users

`BEETLE_ACCESS=local` (the default) is one implicit Owner on a loopback address. `BEETLE_ACCESS=network` needs OpenID
Connect sign-in; anyone the provider admits may sign in, with roles on organisations and workspaces ([decision 100](../../decisions.md#100-roles-on-an-organisation)), per-user tokens and registered machine
identities ([decision 077](../../decisions.md#077-many-users-per-workspace-roles-per-user-tokens-and-registered-machine-identities), [OIDC sign-in](oidc-sign-in.md)). Settings: `BEETLE_OIDC_ISSUER`, `BEETLE_OIDC_CLIENT_ID`,
`BEETLE_OIDC_CLIENT_SECRET` or `_FILE`, `BEETLE_OIDC_OWNER_EMAIL` (claims the one Owner), `BEETLE_OIDC_BACKCHANNEL_ORIGIN` and
`BEETLE_OIDC_API_AUDIENCE` (audience required of provider-issued bearer tokens; unset refuses them, and it must differ from the client ID so an ID token never passes). Switching an
installation from local to network access moves its tokens to the claimed Owner.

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
only, never from an HTTP job. The one other source is a secret Lab stores, sent for one attempt
([remote agents](remote-agents.md#secrets)); references with provider `lab` are answered from those.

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

### The `task-runner` provider

Runs each engine through any HTTP service that speaks the [task runner contract](task-runner.md): Lab starts a run of
one registered task with its CPU, memory, link environment, labels and an idempotency key (the attempt id), asks for
its status, stops it and finds it again by label. The operator registers the engine task on the runner (image,
capabilities, scratch folders, network, ceilings); Lab only overrides what the task allows. Lab adapts to the runner's
API as it stands. Checked against a runner built from a local checkout and the local Docker daemon
([`tools/qualification/task-runner/`](../../../tools/qualification/task-runner/README.md)).

`engineProvider.taskRunner` (`agent/src/engine-provider/task-runner-settings.ts`):

| Field                   | Meaning                                                                         | Default  |
| ----------------------- | ------------------------------------------------------------------------------- | -------- |
| `url`                   | the runner's base URL, `http` or `https`, no credentials or query               | required |
| `service`               | the runner's service that owns the task                                         | required |
| `task`                  | the task that runs one engine                                                   | required |
| `authHeader`            | sent verbatim as `Authorization`; new installations use the environment (below) | none     |
| `requestTimeoutSeconds` | longest one call, 1 to 30                                                       | 10       |
| `holdSeconds`           | how long `start` keeps asking while the runner answers 429 or 503, 1 to 25      | 25       |

- **Status mapping, refusals and holds** are in the contract. In short: `pending` and `running` read `running`; an exit
  with the runner's out-of-memory flag reads OOM (`memory_limit`); a run the runner ended itself, one that failed to
  start, a vanished record and a stop Lab did not ask for read the reporter's lost exit 75 (`runtime_lost`); an answer
  Lab cannot read leaves the status unknown, and past the token's life plus 30 s the run closes `runtime_lost`.
- **Inputs** default to `agent` (engines fetch them from the agent over the private network); `store` would need a route
  from the runner's containers to the artefact store.
- **Callback.** The agent runs where the runner's containers can reach `callbackHost`:`callbackPort`; there is no public
  callback. A plan that wants a staged mount, a bind, no network or a privileged container is refused `unsupported`
  before any call, as for the other providers.
- **Credentials.** Give the authorization value by environment or private file
  ([authentication](task-runner.md#authentication)); `authHeader` in the settings table is the older form, held in clear
  in `agent.json`, and still works. A runner that refuses the value fails the run at once as `setup_failed`.

## Anchors

| Code                                      | Reviewed       |
| ----------------------------------------- | -------------- |
| `tools/install/src/`                      | `6d680728a082` |
| `tools/install/compose/`                  | `0c756fdfaf58` |
| `tools/install/starter/policy.ts`         | `87d9acf47bff` |
| `agent/src/bootstrap/installed-config.ts` | `1975e2348c51` |
| `agent/src/installation-state/`           | `b735fee47ceb` |
| `contracts/src/installed-identity.ts`     | `564605f73a36` |
