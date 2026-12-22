# Engine providers: one container per run from Docker, ECS or Kubernetes

Status: direction accepted by the user on 17 December 2026 as
[decision 061](../../decisions.md#061-engine-containers-come-from-a-provider) (proposed). The owner answered open
questions 1–3 on 22 December 2026 (see Open questions); question 4 stays open. EP1 (the provider port and the
`docker` provider), EP2 (engines report over HTTP) and EP3 (the `ecs` provider) are done; EP4 onward is not built.
The "What the code imposes" section describes the code before EP1 (`522f4233`).

## Goal

For each run, the agent asks a capacity provider for one engine container of the run's size, runs
the job and throws the container away, as Jenkins cloud plugins do for build agents. Lab ships
`docker` (today's backend, the local default), `ecs` and `kubernetes`, so an installation can run
where a platform hands out containers instead of a Docker socket.

## What the code imposes

- **One container per run through the socket.** `agent/src/backends/docker/prepare.ts` builds a fixed
  create spec (read-only root, all capabilities dropped, `no-new-privileges`, admitted CPU, memory and
  PID limits, bounded tmpfs, the targets network only) and `daemon-client.ts` drives it (API 1.47). The
  agent starts as root with only `SETUID`/`SETGID` and drops to 1000:1000 plus the socket group
  ([installation](../../system/contracts/installation.md#trust-boundary-and-topology)).
- **Staged roots are a shared volume.** Staging writes `<stagingRoot>/<runtimeName>/{input,output,secrets}`
  (`agent/src/staging/`), mounted into the engine as volume subpaths ([decision 037](../../decisions.md#037-installation-data-lives-in-a-docker-volume)).
  Collection (`agent/src/collection/`) and the output guard (`agent/src/guard/service.ts`) read the
  output folder in place; `agent/src/output-transfer/` serves it to the backend.
- **Live frames came through Docker** (until EP2). The agent read the wrapper's mailbox file from a per-attempt
  tmpfs volume through the archive endpoint (`mailbox-read.ts`, decision 013); engines now push them over HTTP (decision 074).
- **Evidence comes from the daemon.** `inspect.ts` refuses a disabled OOM killer or default ulimits;
  `resources.ts` samples Docker stats; OOM needs runtime evidence, not exit 137 (decision 005).
- **Stop is Docker stop.** SIGTERM with a five-second grace, then kill (`agent/src/supervisor/`); inside,
  `engines/k6/wrapper/process/` sends TERM, then KILL after 5 s, to k6's process group.
- **Retirement removes containers** from Journal facts (`agent/src/runtime-reaper/`, decision 039).
- **Capacity is a share of one host.** `agent/src/admission/policy.ts` fits CPU, memory and PIDs into
  a pool bounded by Docker-info totals (`backends/docker/capacity.ts`).
- **The engine image is one-shot.** `engines/k6/Dockerfile` ends `USER 1000:1000` with entrypoint
  `bootstrap/main.js`; `/beetle/{input,secrets,output}` sit on the read-only root.
- **Settlement needs exit evidence.** A missing exit code or OOM flag stays pending `exit_evidence`
  ([settlement](../../system/contracts/outputs-settlement.md)); closing those is an open backlog item.

## Applies to every provider

- **Engine reports over HTTP** with a one-run token: inputs and secrets down; control events,
  artefact chunks, the sealed result and live frames up, ordered, with byte counts and SHA-256.
  Scratch folders are disk-backed (tmpfs counts against the memory limit that bounds k6).
- **The engine needs a route to the agent.** Topology options: the agent in the same VPC, cluster
  or Docker network as its engines (private callback), or a public callback URL behind TLS where the
  token is the only authority. k6 shares the engine's network namespace, so it can reach the callback.
- **Credential separation.** k6 must not read the token. A second UID needs `SETUID`/`SETGID` in the
  engine container, which Fargate's capability limits and PodSecurity `restricted` may refuse; the
  alternative is a token that is useless once the run is registered.
- **Loss.** Provider says stopped: definitive settlement, closed errored like an uncollected run.
  Provider unknown: the engine kills k6 when it cannot renew its token, and the agent closes after
  token expiry plus a grace.
- **Bounds.** Largest run size and most concurrent engines per installation, checked before
  `start`; a hard stop at the run timeout; `reap` by label or tag removes anything Lab started.

## Phases

### EP1. Provider port and `docker` provider

Extract `start`, `status`, `stop`, `reap` and `limits` from `agent/src/backends/docker/` behind one
port; the Docker backend becomes the `docker` provider. No behaviour change.

- **Accept:** the port has no Docker types; the size and concurrency bounds are installed settings.
- **Done (EP1):** `agent/src/engine-provider/` holds the port, the settings (`engineProvider` in
  `agent.json`: `provider`, `maxRunSize`, `maxConcurrentEngines`, all optional, default `docker` with no extra
  bound) and the limit check; `agent/src/backends/docker/provider.ts` is the `docker` provider. Checked by typecheck,
  lint, architecture and a local-Docker smoke run, not by suites (the repository has none by policy).
  Left for later: the Supervisor's plan type is still the Docker `RuntimePlan` (the port is generic over it),
  and Compose has no environment variable for the setting yet.

### EP2. Engine reports over HTTP, token and lost-runtime settlement

Add the engine side to the image (a reporting entrypoint around the wrapper) and the agent's callback
listener, first with the `docker` provider and no shared staging mount.

- **Accept:** a torn upload never publishes; output limits stop at the guard's byte counts; live frames
  keep the approved subset (decision 014) and the `final` frame (048); a stale or replayed token
  refuses; a lost runtime closes by the rule above; OOM from `memory.events` gives `memory_limit`.
- **Needs:** amendments to decision 013 and the settlement table.
- **Decided (decisions 074, 075):** frames are pushed during the run; result files upload after k6 exits, ordered, with
  byte counts and SHA-256, counted against the output budget as they arrive; a lost engine closes as the new
  `runtime_lost`; the token is one per attempt, 60 s, renewed every 15 s, and k6 cannot read it because the reporter
  holds it as root while the wrapper and k6 run as uid 1000; one path, with staged mounts kept only for the offline
  export engine.
- **Done (EP2):** `engines/k6/link/` and `bootstrap/` (reporter and core), `agent/src/engine-report/` (listener, hub,
  credentials, upload), `contracts/src/engine-link/`, the docker provider's anonymous-volume scratch folders, the
  journal 32, SQLite 59 and PostgreSQL 59 `runtime_lost` reason. Checked by the repository gates and four end-to-end runs on
  local Docker (finished, cancelled, output limit, engine killed), not by suites.
- **Done after EP2 (decision 076):** live history for a reporting run before its files upload, kept by the backend from the
  pushed frames (SQLite 060, PostgreSQL 60). The other three items left after EP2 (unknown status past expiry, inputs from S3,
  OOM for providers without Docker evidence) are done in EP3.

### EP3. `ecs` provider

RunTask on an operator-registered task definition family, capacity provider strategy (Fargate by
default, EC2 or Spot optional), overrides limited to CPU, memory, environment and command; tasks
tagged with the installation and attempt. IAM: `ecs:RunTask`, `StopTask`, `DescribeTasks`,
`ListTasks` on one cluster and family, `iam:PassRole` for one task role.

- **Accept:** API contract tests against moto server (Apache-2.0; implements RunTask, StopTask and
  DescribeTasks at the API level, without containers); end-to-end runs through a test double that
  maps RunTask to local Docker; a refused override never reaches AWS.
- **Real AWS:** a written command list in `tools/qualification/ecs/` for the maintainer to run. Agents
  never run it; it is billable.
- **Open:** Fargate start latency against warm EC2 capacity; Fargate's ephemeral storage for scratch.
- **Done (EP3):** `agent/src/backends/ecs/` is the provider (RunTask on the operator's family, Fargate default with
  Fargate Spot or EC2 as settings, overrides of CPU, memory, environment and command only, refusals before any AWS
  call, tags and `startedBy`, DescribeTasks status, StopTask, reap by tag with ListTasks and DescribeTasks);
  `engineProvider.ecs` and the `BEETLE_ECS_*` Compose names carry its settings ([installation](../../system/contracts/installation.md#engine-provider)).
  ECS stop codes and container exits map onto the existing settlement: a platform-ended task or a refused RunTask is
  the lost exit (`runtime_lost`), an out-of-memory container reason is `memory_limit`. A run whose status stays unknown
  for 90 s closes `runtime_lost` and the provider is asked to stop it (no new journal reason: `runtime_lost` already
  existed). With an S3 store the agent puts each staged input in the store and engines read it through a signed URL
  behind `AgentLink.download` in `engines/k6/link/`, which closes the "Inputs on S3" backlog row for engines.
  Checked by the repository gates, a moto server (RunTask, DescribeTasks, ListTasks and StopTask at API level) and a
  local-Docker double (`tools/qualification/ecs/double.ts`) behind a full Compose installation: a finished run, a
  stop and a platform loss (the unknown-status rule is covered by the evidence code only, not run).
  moto lacks `capacityProviderStrategy`, so its script used a launch type shim; the double covers the strategy path. `tools/qualification/ecs/` holds the real-AWS command list, which agents never run.
  Differences from the plan: `create` cannot make a stopped task, so it only checks and `start` is the RunTask;
  `inputs` defaults to `agent` for `docker` so installations with an S3 store do not need engines to reach it;
  ECS has no per-run PID cap and the provider reads no resource samples. EP3 also fixed `captureRuntimeOptions`,
  which dropped `engineProvider` from the installed settings.

### EP4. `kubernetes` provider

One Job per run in one namespace, `backoffLimit: 0`, PodSecurity `restricted`, RBAC on jobs and pods
in that namespace only, `ttlSecondsAfterFinished` as a backstop to `reap`.

- **Accept:** qualification on kind or k3d in CI (a real cluster, free); OOM and stop cases pass.

### EP5. A hosted installation with `ecs`

Backend and agent as long-running services, engines as ECS tasks.

- **Needs:** a setup path without the socket, sign-in before exposure (decision 058), the agent's
  data on a persistent volume, the agent and engines in one VPC.

## Testing without paid services

`docker`: existing suites. `kubernetes`: kind or k3d. `ecs`: moto server plus the local-Docker
double. LocalStack is not planned: since March 2026 it needs an account and auth token, and its free
tier is non-commercial ([announcement](https://blog.localstack.cloud/the-road-ahead-for-localstack/),
[licensing](https://docs.localstack.cloud/aws/licensing/)).

## Qualification to redo per provider

| Today                                                   | Provider equivalent                                   |
| ------------------------------------------------------- | ----------------------------------------------------- |
| Native OOM and limits (large and compressed responses)  | `memory.events` OOM, engine killed by the platform    |
| Stop and kill (`stopped-runs`, `cancel`)                | Provider stop, agent restart, lost runtime, Spot stop |
| Retirement and reaper (decision 039)                    | `reap` by tag; staging copy release unchanged         |
| Output custody and sealing (decision 009)               | Upload ordering, torn and duplicate uploads           |
| Live metrics (decisions 013 and 014)                    | Pushed frames, approved subset, `final` frame         |
| Conformance short and long profiles                     | Same cases per provider                               |
| `repeated-memory`, `parallel-isolated`, `storage-stall` | Many tasks, concurrency bound, agent upload stall     |

## Open questions

Answered by the owner on 22 December 2026:

1. **Agent and engines:** the agent runs in the same network, VPC or cluster as its engines, with a private
   callback. There is no public callback.
2. **Image:** one engine image with a reporting entrypoint, not a separate image.
3. **Inputs:** engines read their inputs from the artefact store (decision 044) when S3 is configured, instead of
   through the agent. This also closes the "Inputs on S3" backlog row, in EP2 and EP3, not EP1.

Still open:

4. Is Fargate start latency acceptable, or do hosted installations need warm EC2 capacity?
