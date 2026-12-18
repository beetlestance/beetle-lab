# Roadmap

Status: active. Delivery phases and accepted direction. Open gaps are owned by the
[backlog](backlog.md); current behaviour by [capabilities](../system/capabilities.md).
[Feature inventory](../evidence/legacy-features.md) records the original capabilities;
[acceptance requirements](../evidence/acceptance-ledger.md) retain all 69 IDs.
Historical task estimates and execution reports are indexed in
[HISTORY](../evidence/README.md). A previous closeout is not blanket release acceptance.

## Accepted direction

Ship through Docker Compose with separate frontend, backend and bounded execution
containers. Engines are pluggable. Keep single-administrator access (OpenID Connect sign-in
over a network, [decision 058](../decisions/058-oidc-owner-for-network-access.md); automation over
HTTP with one owner token, [decision 059](../decisions/059-http-only-automation.md); both built),
durable history, explicit budgets and retention. Linux containers on amd64 and arm64 are targets;
native macOS/Windows and process-mode qualification are not first-release targets.

Use the existing SQLite-backed metadata/journal and filesystem artifacts for the
single-host profile, or an operator's own S3 artefact store and PostgreSQL metadata
([decision 044](../decisions/044-bring-your-own-store.md), built); shared multi-instance
storage and multi-user IAM are later design work.
For hosted execution, the agent asks a provider (ECS or Kubernetes) for one engine container per
run, so nothing holds the Docker socket; the Docker provider stays the single-host default
([decision 061](../decisions/061-engine-providers.md), [plan](active/engine-providers.md)).
No legacy application data migration is required. Preserve existing rewrite data
when implementing supported resource or installation changes.

## Delivery phases

R0–R4 (primitives, execution, the k6 path, UI and API, supported installation and
qualification) shipped as [2.0.1](../evidence/release-2.0.1.md); their remaining gaps
are in the [backlog](backlog.md).

| Phase | Scope                                                               |
| ----- | ------------------------------------------------------------------- |
| R5    | Additional engines such as Playwright and mutation adapters         |
| R6    | Test-case authoring and generation with reviewable outputs          |
| R7    | Optional shared storage, remote agents and multi-user authorisation |

## Ownership and scope

The [system overview](../system/overview.md) and focused contracts own architecture;
[engineering](../engineering/conventions.md) owns implementation conventions;
[verification](../engineering/verification.md) owns required checks and evidence rules.
Use one task owner per shared boundary and preserve the agreed failure/resource
invariants. Do not introduce another framework merely to close a bounded defect.
