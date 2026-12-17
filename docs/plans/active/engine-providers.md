# Engine providers: one container per run from Docker, ECS or Kubernetes

Status: direction accepted by the user on 17 December 2026 as
[decision 061](../../decisions/061-engine-providers.md) (proposed); nothing is built. EP1 starts once
open questions 1–3 are answered. Paths come from reading `522f4233`.

## Goal

For each run, the agent asks a capacity provider for one engine container of the run's size, runs
the job and throws the container away, as Jenkins cloud plugins do for build agents. Lab ships
`docker` (today's backend, the local default), `ecs` and `kubernetes`; a `deploy` provider follows
beetle-deploy's one-off job API. Beetle Lab can then be hosted at `lab.beetlestance.com` on
beetle-fleet without a dedicated Docker host.

## What the code imposes

- **One container per run through the socket.** `agent/src/backends/docker/prepare.ts` builds a fixed
  create spec (read-only root, all capabilities dropped, `no-new-privileges`, admitted CPU, memory and
  PID limits, bounded tmpfs, the targets network only) and `daemon-client.ts` drives it (API 1.47). The
  agent starts as root with only `SETUID`/`SETGID` and drops to 1000:1000 plus the socket group
  ([installation](../../system/contracts/installation.md#trust-boundary-and-topology)).
- **Staged roots are a shared volume.** Staging writes `<stagingRoot>/<runtimeName>/{input,output,secrets}`
  (`agent/src/staging/`), mounted into the engine as volume subpaths ([decision 037](../../decisions/037-installation-data-volume.md)).
  Collection (`agent/src/collection/`) and the output guard (`agent/src/guard/service.ts`) read the
  output folder in place; `agent/src/output-transfer/` serves it to the backend.
- **Live frames come through Docker.** The agent reads the wrapper's mailbox file from a per-attempt
  tmpfs volume through the archive endpoint (`mailbox-read.ts`, decision 013).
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

- **Accept:** existing suites pass unchanged; the port has no Docker types; the size and
  concurrency bounds are installed settings with tests.

### EP2. Engine reports over HTTP, token and lost-runtime settlement

Add the engine side to the image (a reporting entrypoint around the wrapper) and the agent's callback
listener, first with the `docker` provider and no shared staging mount.

- **Accept:** a torn upload never publishes; output limits stop at the guard's byte counts; live frames
  keep the approved subset (decision 014) and the `final` frame (048); a stale or replayed token
  refuses; a lost runtime closes by the rule above; OOM from `memory.events` gives `memory_limit`.
- **Needs:** amendments to decision 013 and the settlement table.
- **Open:** upload while k6 runs or after exit for large history; the reason for a lost runtime
  (`artifact_incomplete` or a new `runtime_lost`).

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

### EP4. `kubernetes` provider

One Job per run in one namespace, `backoffLimit: 0`, PodSecurity `restricted`, RBAC on jobs and pods
in that namespace only, `ttlSecondsAfterFinished` as a backstop to `reap`.

- **Accept:** qualification on kind or k3d in CI (a real cluster, free); OOM and stop cases pass.

### EP5. Hosted on beetle-fleet with `ecs`

Backend and agent as beetle-deploy services at `lab.beetlestance.com`, engines as ECS tasks.

- **Needs:** a setup path without the socket, sign-in before exposure (decision 058), the agent's
  data on a persistent volume, the agent and engines in one VPC.

### EP6. `deploy` provider

After beetle-deploy ships a one-off job API (planned in beetle-deploy pull request #5, being
rewritten), add a provider for it and host engines through beetle-deploy.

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

1. Where does the agent run relative to its engines: same VPC or cluster, or a public callback?
2. One engine image with a reporting entrypoint, or a separate image?
3. Can engines read inputs from the artefact store (decision 044) instead of the agent?
4. Is Fargate start latency acceptable, or do hosted installations need warm EC2 capacity?
