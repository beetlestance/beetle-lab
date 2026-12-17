# Decision 061: A runner pool runs engines without Docker control

Status: proposed on 17 December 2026; the user accepted the design direction and nothing is built.
Phases, qualification and open questions are in the [plan](../plans/active/runner-pool.md). It would
meet the remote and hosted review triggers of [decision 018](018-docker-host-trust-boundary.md) for
engine execution without the constrained broker.

## Decision

- **A second execution backend in the agent.** Beside `agent/src/backends/docker/`, the agent gets a
  pool backend behind the same `BackendPort` (`agent/src/supervisor/types.ts`). The agent keeps its
  Journal, admission, staging, collection, output transfer and retirement, so the backend–agent
  protocol does not change. The pool backend needs no Docker socket.
- **Long-lived runners, one run each.** An orchestrator keeps N runner containers alive: Compose
  `deploy.replicas` with `restart: always`, beetle-deploy replicas, or an ECS service on Spot. A
  runner is the engine image plus a small runner process. It connects outbound to the agent on a
  dedicated private network, registers as free, leases exactly one run, then exits so the
  orchestrator replaces it. One run per container keeps today's clean slate and keeps the container
  memory limit as the hard bound that [decision 005](005-native-k6-response-memory.md) relies on.
- **k6 cannot read the runner's credential.** The runner starts the existing wrapper
  (`engines/k6/wrapper/`), which starts k6, under a second non-root UID. Each runner has an
  enrolment secret in a file only its own UID can read; a lease adds a one-run token.
- **HTTP replaces the shared staging volume.** The runner downloads staged inputs and secrets for
  its lease, and uploads control events, outputs and live frames to the agent, which writes them
  where collection reads them today. Sealing ([decision 009](009-result-seal.md)) and output custody
  stay in the wrapper and agent.
- **Stop, OOM and loss.** Stop: the runner kills k6 and exits. An OOM kill in the container is
  reported from cgroup `memory.events` and keeps the `memory_limit` outcome. A runner that stops
  renewing its lease kills k6 itself; after the lease expires plus a grace, the agent records the
  runtime lost and the run closes errored as an uncollected run does.
- **Capacity is runner slots.** Admission fits a run into a free runner of a fixed class (CPU,
  memory, PIDs, scratch disk), not into a share of one host. The agent exports free and busy runners
  per class beside the existing `beetle.queue.runs` ([decision 045](045-opentelemetry-export.md)), so
  an external autoscaler can set replica counts. Beetle Lab never scales anything itself.
- **Chosen per installation.** The Docker backend stays the default for single-host installations.

## Why

On AWS and similar platforms, capacity is requested from the platform (Spot, autoscaling groups, ECS
desired count), not taken by giving an application root over a Docker daemon. Today the agent creates
one container per run through the socket (`prepare.ts`, `daemon-client.ts`), which is root-equivalent
on the host, so beetle-deploy cannot host Beetle Lab. A pool turns "start a container" into "lease a
container the platform already started", and no component on the run path holds Docker authority.

## Alternatives

- **Constrained Docker broker (018):** still a new security boundary that must validate full create
  bodies, and it still needs a Docker host per installation. Kept for hosted single-host use only.
- **Endpoint-filtering socket proxy:** rejected in 018; `containers/create` can still bind the host.
- **Rootless Docker:** limits damage to one user but is still a daemon per host and does not fit ECS
  or Fargate. Still recommended for the Docker backend.
- **Kubernetes Jobs or ECS RunTask per run:** a fresh task per run without idle runners, but it needs
  orchestrator API credentials in the agent. A later backend, not this one.

## Limits

- **Losses the Docker backend does not have.** Image pins, `OomKillDisable` and ulimits are no longer
  inspected by the agent; the runner checks its own cgroup limits against its class and the
  orchestrator's task definition is trusted. Engines lose "targets network only": k6 shares the
  runner's network namespace, so it can reach the agent's runner listener (but has no credential).
- **Amendments needed before code.** The live mailbox is read in the runner and pushed under the lease
  token, which amends [decision 013](013-live-metric-mailbox-custody.md) (no push authentication) and
  needs a pool `specDigest` for [decision 014](014-live-metric-approval-authority.md). A lost runner
  has no exit code or OOM flag, which the settlement table now leaves pending `exit_evidence`.
- **Setup still uses Docker.** Setup holds the socket for image capture, preparation and upgrade, so a
  hosted installation also needs a socket-free setup (plan RP6).
- **Cost and latency.** Idle runners hold their memory; scale from zero adds a container start (and on
  Spot, interruptions end runs errored; a rerun is a new Run, [decision 050](050-retry-is-a-new-run.md)).

## Review triggers

Revisit if a runner may serve more than one run, if the agent itself is replicated, or if a per-run
task backend (Kubernetes Jobs, ECS RunTask) is planned.
