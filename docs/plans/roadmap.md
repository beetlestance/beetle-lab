# Roadmap

Status: active. Delivery phases and accepted direction. Open gaps are owned by the
[backlog](backlog.md); current behaviour by [capabilities](../system/capabilities.md).
[Feature inventory](../evidence/legacy-features.md) records the original capabilities;
[acceptance requirements](../evidence/acceptance-ledger.md) retain all 69 IDs.
Historical task estimates and execution reports are indexed in
[HISTORY](../evidence/README.md). A previous closeout is not blanket release acceptance.

## Accepted direction

Ship through Docker Compose with separate frontend, backend and bounded execution
containers. Engines are pluggable. Keep single-administrator access, durable history,
explicit budgets and retention. Linux containers on amd64 and arm64 are targets;
native macOS/Windows and process-mode qualification are not first-release targets.
For hosted execution, the agent asks a provider (ECS, Kubernetes, later beetle-deploy) for one
engine container per run, so nothing holds the Docker socket; the Docker provider stays the
single-host default ([decision 061](../decisions/061-engine-providers.md), [plan](active/engine-providers.md)).

Use the existing SQLite-backed metadata/journal and filesystem artifacts for the
single-host profile. A bring-your-own S3 artefact store is built and PostgreSQL metadata
is in progress ([decision 044](../decisions/044-bring-your-own-store.md),
[plan](byo-store.md)); shared multi-instance storage and multi-user IAM are later design work.
No legacy application data migration is required. Preserve existing rewrite data
when implementing supported resource or installation changes.

## Delivery phases

R0–R4 (primitives, execution, the k6 path, UI and API, supported installation and
qualification) shipped as [2.0.1](../evidence/release-2.0.1.md); their remaining gaps
are in the [backlog](backlog.md).

| Phase | Scope                                                           |
| ----- | --------------------------------------------------------------- |
| R5    | Additional engines such as Playwright and mutation adapters     |
| R6    | Test-case authoring and generation with reviewable outputs      |
| R7    | Optional shared storage, remote agents and hosted authorisation |

## Ownership and scope

The [system overview](../system/overview.md) and focused contracts own architecture;
[engineering](../engineering/conventions.md) owns implementation conventions;
[verification](../engineering/verification.md) owns required checks and evidence rules.
Use one task owner per shared boundary and preserve the agreed failure/resource
invariants. Do not introduce another framework merely to close a bounded defect.
