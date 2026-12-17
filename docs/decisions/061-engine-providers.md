# Decision 061: Engine containers come from a provider

Status: proposed on 17 December 2026; the user accepted the design direction and nothing is built.
Phases, testing and open questions are in the [plan](../plans/active/engine-providers.md). It meets
the remote and hosted review triggers of [decision 018](018-docker-host-trust-boundary.md) for the
`ecs` and `kubernetes` providers; 018 is unchanged for the `docker` provider.

## Decision

- **One provider port, one container per run.** As Jenkins cloud plugins do for build agents, the
  agent asks a provider for one engine container of a given size, runs the job and throws it away.
  The port: `start(spec)` returns a handle, then `status`, `stop`, `reap` by label or tag, and a
  `limits` query. The spec carries the image digest, CPU, memory, PIDs, environment (including a
  one-run token), network and callback URL, and the timeout. It sits behind `BackendPort`
  (`agent/src/supervisor/types.ts`); Journal, admission, staging, collection and retirement stay.
- **First-party providers.** `docker` is today's backend (`agent/src/backends/docker/`) and stays
  the local default. `ecs` calls RunTask on an operator-registered task definition family, with the
  launch type from a capacity provider strategy (Fargate by default, EC2 or Spot optional); Lab may
  override only CPU, memory, environment and command. `kubernetes` creates one Job per run in one
  namespace under PodSecurity `restricted`. A `deploy` provider follows once beetle-deploy has a
  one-off job API.
- **Least privilege is the platform's.** The `ecs` role may only `ecs:RunTask`, `StopTask`,
  `DescribeTasks` and `ListTasks` on one cluster and task family, plus `iam:PassRole` for one task
  role; `kubernetes` RBAC covers only jobs and pods in its namespace. This is the constrained broker
  018 asked for, enforced by AWS or the cluster instead of custom code.
- **Engines report over HTTP.** A remote container cannot share a staging volume, so with every
  provider the engine downloads inputs and secrets and sends control events, outputs, the sealed
  result ([decision 009](009-result-seal.md)) and live frames to the agent under its one-run token.
  The agent writes them where collection reads them today.
- **Stop, OOM and loss.** Stop is the provider's stop. OOM is read from cgroup `memory.events` in
  the container and keeps `memory_limit`. When the provider reports the container stopped (Spot
  interruption, task lost) the agent records a definitive settlement and the run closes errored as
  an uncollected run does. When status is unknown, the engine kills k6 once it cannot renew its token,
  and the agent waits for token expiry plus a grace before closing.
- **Cost and safety bounds in Lab.** Each installation sets a largest run size and a most concurrent
  engines; Lab checks both before calling a provider and stops every engine at its run timeout.

## Why

On AWS and similar platforms, capacity is requested (ECS tasks, Spot, autoscaling), not taken by
giving an application root over a Docker daemon. Today the agent creates each container through the
socket (`prepare.ts`, `daemon-client.ts`), so beetle-deploy cannot host Beetle Lab. A per-run request
keeps today's clean slate and makes the container memory limit the hard bound that
[decision 005](005-native-k6-response-memory.md) needs, on whichever platform runs it.

## Alternatives

- **Pre-warmed runner pool:** proposed first and set aside on 17 December 2026; idle runners hold
  memory, and Lab would reimplement what ECS and Kubernetes already schedule.
- **Portainer or another Docker API proxy:** rejected; it passes the Docker API through, so a
  compromised agent still creates privileged containers. Endpoint filtering was rejected in 018.
- **Custom Docker broker (018):** unnecessary where a platform provider fits; kept for later.
- **Rootless Docker:** still a daemon per host; recommended for the `docker` provider.

## Limits

- **Less to inspect.** Image pins, `OomKillDisable` and ulimits are checked by the agent only for
  `docker`; elsewhere the engine checks its own cgroup limits and the task definition is trusted.
- **Amendments before code.** Pushed live frames amend [decision 013](013-live-metric-mailbox-custody.md)
  (no push authentication) and need a provider `specDigest` for
  [decision 014](014-live-metric-approval-authority.md). A runtime closed without an exit code is
  pending `exit_evidence` in the settlement table today.
- **Setup keeps the socket for `docker`.** Image capture, preparation and upgrade use it; a hosted
  installation needs a setup path without it.
- **Start latency.** A Fargate task starts more slowly than a local container (to be measured); warm EC2 capacity is faster but costs while idle.

## Review triggers

Revisit if a container may serve more than one run, or if the agent itself is replicated.
