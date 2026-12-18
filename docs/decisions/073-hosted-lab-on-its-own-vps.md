# Decision 073: The hosted Lab runs on its own VPS managed by beetle-deploy

Status: user-approved, 18 December 2026. It amends the review triggers of
[decision 018](018-docker-host-trust-boundary.md) for BeetleStance's own hosted installation only.

## Context

Decision 018 trusts the agent with Docker on its host, which is root-equivalent, and asks for a
constrained Docker broker before a hosted deployment. The BeetleStance services (Keycloak,
PostgreSQL, Phase, the registry and the rest) share one Fleet host. Running Lab's agent there
would give it root over all of them, and load tests would compete for that host's CPU.

## Decision

The hosted Lab runs on a VPS of its own. beetle-deploy manages it the way it manages the Fleet
host: Fleet holds Lab's service and task definitions and the image tags, and deploys published
images; upgrades follow [decision 071](071-upgrade-by-image-tags.md) (change the image tags).

- The VPS runs only Lab: its frontend, backend, agent and test containers. No other service, and
  no credential that reaches another service, lives on it.
- Network access requires OIDC ([decision 058](058-oidc-owner-for-network-access.md)); the backend
  and agent stay on private networks.
- The VPS is treated as disposable: a compromised agent costs that VPS, not the Fleet host.

## Amendment to decision 018

For this single-administrator installation on a dedicated VPS, the "multi-user or hosted
deployment" and "internet-facing VPS" triggers do not require the broker. The broker is still
required before remote or shared agents, more than one user, or Lab sharing a host with another
service.

## Rejected

- Shared Fleet host: gives the agent root over every BeetleStance service.
- Build the broker first: several agent-weeks for an isolation a dedicated VPS already provides.

## Consequences

- beetle-deploy today assumes host-local Docker and one control plane. It needs a way to apply
  Lab's revisions on the second host (an executor on the VPS, or a remote Docker endpoint reached
  only over a private link). That is beetle-deploy's design work and its own decision.
- Someone provides the VPS; sizing follows Lab's installed limits (decision 063's agent CPUs).
