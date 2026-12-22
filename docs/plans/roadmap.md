# Roadmap

Delivery phases and accepted direction. Open gaps are in the [backlog](backlog.md);
current behaviour is in [capabilities](../system/capabilities.md).

## Accepted direction

Ship through Docker Compose with separate frontend, backend and bounded execution
containers. Engines are pluggable. Keep single-administrator access (OpenID Connect sign-in
over a network, [decision 058](../decisions.md#058-network-access-requires-openid-connect-sign-in-as-the-owner); automation over
HTTP with one owner token, [decision 059](../decisions.md#059-automation-is-http-only-with-one-owner-managed-token); both built),
durable history, explicit budgets and retention. Linux containers on amd64 and arm64 are targets;
native macOS/Windows and process mode are not targets yet.

Use the existing SQLite-backed metadata/journal and filesystem artifacts for the
single-host profile, or an operator's own S3 artefact store and PostgreSQL metadata
([decision 044](../decisions.md#044-bring-your-own-postgres-and-s3), built). One backend owns an
installation's data; running several backend instances on the same data is not planned.
For hosted execution, the agent asks a provider (ECS or Kubernetes) for one engine container per
run, so nothing holds the Docker socket; the Docker provider stays the single-host default
([decision 061](../decisions.md#061-engine-containers-come-from-a-provider)).
No legacy application data migration is required. Preserve existing rewrite data
when implementing supported resource or installation changes.

## Delivery phases

R0–R4 (primitives, execution, the k6 path, UI and API, supported installation)
shipped as 2.0.1; their remaining gaps
are in the [backlog](backlog.md).

| Phase | Scope                                                                                                                                                                                                                                                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R5    | Additional engines such as Playwright and mutation adapters                                                                                                                                                                                                                                                                                                   |
| R6    | Test-case authoring and generation with reviewable outputs                                                                                                                                                                                                                                                                                                    |
| R7    | Multi-user authorisation (delivered, [decision 077](../decisions.md#077-many-users-per-workspace-roles-per-user-tokens-and-registered-machine-identities)) and remote agents (delivered, [decision 078](../decisions.md#078-remote-agents-dial-out-to-the-one-backend)): several agents per installation, each reached over TLS, with clear ownership of runs |

## Ownership and scope

The [system overview](../system/overview.md) and focused contracts own architecture;
[engineering](../engineering/conventions.md) owns implementation conventions;
[checks](../engineering/verification.md) lists what CI runs.
Use one task owner per shared boundary and preserve the agreed failure/resource
invariants. Do not introduce another framework merely to close a bounded defect.
