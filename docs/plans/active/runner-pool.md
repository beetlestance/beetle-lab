# Runner pool: engines without Docker control

Status: direction accepted by the user on 17 December 2026 as
[decision 061](../../decisions/061-runner-pool.md) (proposed); nothing is built. RP1 starts once
open questions 1–3 are answered. Paths come from reading `522f4233`.

## Goal

Run engines in long-lived runner containers that a platform starts and scales (Compose replicas,
beetle-deploy replicas, an ECS service on Spot), so no Beetle Lab component on the run path holds
Docker authority, and Beetle Lab can be hosted at `lab.beetlestance.com` on beetle-fleet without a
dedicated Docker host. The Docker backend stays the default for single-host installations.

## What the code imposes

- **One container per run through the socket.** `agent/src/backends/docker/prepare.ts` builds a fixed
  create spec (read-only root, all capabilities dropped, `no-new-privileges`, admitted CPU, memory and
  PID limits, bounded tmpfs, the targets network only) and `daemon-client.ts` drives it over the
  socket (API 1.47). The agent starts as root with only `SETUID`/`SETGID` and drops to 1000:1000 plus
  the socket group ([installation](../../system/contracts/installation.md#trust-boundary-and-topology)).
- **Staged roots are a shared volume.** Staging writes `<stagingRoot>/<runtimeName>/{input,output,secrets}`
  (`agent/src/staging/`); the engine mounts them as volume subpaths ([decision 037](../../decisions/037-installation-data-volume.md)),
  input and secrets read-only. Collection (`agent/src/collection/`) and the output guard
  (`agent/src/guard/service.ts`) read the output folder in place; `agent/src/output-transfer/` serves it.
- **Live frames come through Docker.** The wrapper writes one mailbox file in a per-attempt tmpfs
  volume; the agent reads it through the archive endpoint (`mailbox-read.ts`, decision 013).
- **Evidence comes from the daemon.** `inspect.ts` refuses a disabled OOM killer or default ulimits;
  `resources.ts` samples Docker stats; OOM needs runtime evidence, not exit 137 (decision 005).
- **Stop is Docker stop.** SIGTERM with a five-second grace, then kill (`agent/src/supervisor/`); inside,
  `engines/k6/wrapper/process/` sends TERM, then KILL after 5 s, to k6's process group.
- **Retirement removes containers.** The reaper (`agent/src/runtime-reaper/`) deletes stopped engine
  containers and mailbox volumes from Journal facts (decision 039).
- **Capacity is a share of one host.** `agent/src/admission/policy.ts` fits each run's CPU, memory and
  PIDs into a pool bounded by Docker-info totals (`backends/docker/capacity.ts`).
- **The engine image is one-shot.** `engines/k6/Dockerfile` ends `USER 1000:1000` with entrypoint
  `bootstrap/main.js`; `/beetle/{input,secrets,output}` sit on the read-only root.
- **Settlement needs exit evidence.** A missing wrapper exit code or OOM flag stays pending
  `exit_evidence` ([settlement](../../system/contracts/outputs-settlement.md)); closing those is an open
  backlog item (Outputs row).

## Target shape

The agent keeps every authority it has today and gains a pool backend behind `BackendPort`. Runners
join a new `runners` network that the agent joins with a separate listener; they never join
`control`. A runner registers (enrolment secret, class, image digest, observed cgroup limits),
waits for a lease, downloads inputs and secrets into fresh scratch folders mounted at the paths the
wrapper already uses, starts the wrapper under a second UID, streams control events, outputs and
live frames back, reports exit evidence and exits. The orchestrator replaces it.

## Phases

### RP1. Protocol and lease model

Define the runner protocol (`contracts/runner/v2`): register, lease, renew, input fetch, event and
output upload, live frames, exit report. Leases carry the attempt key, an epoch, a one-run token
and an expiry; renewals are one request in flight with a fixed cadence.

- **Accept:** schemas with bounded bodies; a lease model test where a partitioned runner kills k6
  before the agent may declare it lost (runner deadline < lease expiry + grace); the agent records a
  definitive "runner lost" settlement that the source-free closure accepts; replayed or stale tokens
  refuse; an agent restart resumes a live lease by token.
- **Needs:** an amendment to the settlement table (lost runner, no exit code) and to decision 013.
- **Open:** lease length and grace (bounded by the five-second stop grace?); whether a lost run's
  reason is `artifact_incomplete`, as for failed collection, or a new `runner_lost`.

### RP2. Runner process in the engine image

A `runner` Dockerfile target from `engine-base`. It starts as root with only `SETUID`/`SETGID`
(the agent's own pattern), keeps its credential file readable only by its UID and runs the wrapper
and k6 as a second non-root UID with `no-new-privileges`. Before registering it checks
`memory.max`, `cpu.max` and `pids.max` against its class and refuses on a mismatch.

- **Accept:** k6 cannot read the credential file or the runner's `/proc` entries; unit tests for
  class checks; one run per container, then exit 0; the wrapper and its budgets are unchanged.
- **Open:** whether ECS Fargate keeps `SETUID`/`SETGID` from the default set (it restricts added
  capabilities); one image with two entrypoints or a separate runner image.

### RP3. Outputs, results and live frames over HTTP

The runner uploads control frames, artefact chunks and the sealed result in order with byte counts
and SHA-256; the agent writes them into the staging layout collection already reads, so sealing,
custody and copy release (decision 057) keep their code. The runner bounds output locally; the agent
bounds each upload by the reservation's output budget. Live frames are read from the mailbox file in
the runner and pushed under the lease token.

- **Accept:** a torn upload never publishes; output limits stop at the same byte counts as the guard;
  live frames reach the backend through the existing sink with the approved subset (decision 014).
- **Open:** scratch must be disk-backed (tmpfs counts against the memory limit that bounds k6);
  upload while k6 runs or only after exit for large history.

### RP4. Capacity classes and gauges

Installed config lists runner classes (for example small: 1 CPU, 1 GiB; large: 4 CPU, 8 GiB).
Admission fits a run to the smallest free class that covers its request; staging, output and
retention debt stay agent-disk admission as today. New OpenTelemetry gauges:
`beetle.runners.{free,busy,registered}{class}` and queued runs per class, beside `beetle.queue.runs`.

- **Accept:** a run larger than every class refuses `budget_unavailable`; capacity reports runners,
  not Docker totals; no run identifier in any metric (decision 045).
- **Open:** the 60 s default export interval sets autoscaler reaction time; whether to recommend a
  shorter interval for pool installations.

### RP5. Compose replicas profile and qualification

`compose.pool.yml`: an agent without the socket, a `runners` network and a runner service with
`deploy.replicas` and `restart: always`. Setup selects the backend per installation.

- **Accept:** every row of the qualification table below passes on amd64 and arm64.

### RP6. Hosted on beetle-fleet

Run backend, agent and runners as beetle-deploy services at `lab.beetlestance.com`, with runner
replicas set by beetle-deploy and later by its autoscaler. Replica and autoscale support is planned
separately in beetle-deploy (`docs/plans/replicas-and-autoscale.md`, open pull request). Fleet hosting
no longer needs a dedicated Docker host.

- **Needs:** a setup path without the socket (image capture, data preparation and upgrade checks
  are Docker calls today), sign-in before exposure (decision 058) and the agent's data on a
  persistent volume.
- **Open:** how setup and upgrade run as one-shot jobs on the platform; Spot interruptions end
  runs errored, so whether large runs avoid Spot.

## Qualification to redo for the pool

| Today                                                   | Pool equivalent                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| Native OOM and limits (large and compressed responses)  | OOM killer kills k6, runner reports `memory_limit`; runner killed too |
| Stop and kill (`stopped-runs`, `cancel`)                | Stop over the lease, agent and runner restarts, lost lease            |
| Retirement and reaper (decision 039)                    | Nothing to remove; staging copy release and retirement unchanged      |
| Output custody and sealing (decision 009)               | Upload ordering, torn and duplicate uploads, seal verified at agent   |
| Live metrics (decisions 013 and 014)                    | Pushed frames, approved subset, `final` frame after exit (048)        |
| Conformance short and long profiles                     | Same cases, pool profile                                              |
| `repeated-memory`, `parallel-isolated`, `storage-stall` | Runner churn, parallel runners, agent upload stall                    |

## Out of scope

Per-run tasks through Kubernetes Jobs or ECS RunTask (a later backend), more than one run per
runner, a replicated agent, and Beetle Lab scaling anything itself.

## Open questions

1. Is a lost runner's reason `artifact_incomplete` or a new `runner_lost`?
2. One engine image with a runner entrypoint, or a separate runner image?
3. Do inputs and secrets travel per lease from the agent, or should runners read them from the
   artefact store (decision 044) to keep agent bandwidth down?
4. Should a hosted installation keep the Docker backend available at all?
