# Installation status

AgentStatusBoard keeps only the latest capacity sample outcome and the last ready facts in
memory; clock rollback cannot replace a newer outcome. getInstallationStatus derives the
agent state (disabled/unknown/unreachable/unavailable/stale/ready, 5000 ms freshness) and
reports host or staging quantities as measured only from a fresh ready sample; otherwise
unknown or not_measured, never zero. Backend space prefers the reader's own `dataRoot()` (decision 053). getRunQueue adds the route scope and requires the
stored run identity. Both validate a <=64 KiB response and never contact the agent or
authorize dispatch. See docs/system/contracts/resources.md#installation-status-read.
Focused checks: npx vitest run app/test/application/installation-status.test.ts

Optional installed engine metadata requires fresh ready facts and one exact approved
profile/engine/config/image match. Invalid/ambiguous metadata stays absent. Board
facts and their nested fields are copied/frozen; no caller aliases survive.
Version is not historical-run evidence. See contracts/engine-metadata.md.
engineCatalogue maps one status read to installed k6 plus PLANNED_ENGINES. getUpgradeStatus
(upgrade.ts) reports release, schema, fence, unfinished work, backup size and decision 071's `preChecks`
(space with the margin of ../../domain/upgrade-checks, the reader's `metadataUpgradePath`, unknown when it
fails or is absent) (contracts/upgrade.md). Focused: app/test/application/upgrade-pre-checks.test.ts.
Additive `storageLatency.metadata` copies the reader's in-memory metadata worker latency
(samples, p50/p99/max; no operation names) when the reader has one; diagnostics only.
Additive `storageLow` (`reserve` or `floor`) mirrors the reader's `storageLow()`.
Additive `storageStall: "storage_stalled"` appears only while the reader's `storageStall()` reports
a file stall, when new work is refused (decision 042).
`pool.policy` maps the agent's live pool policy (`../runtime-pool/policy.ts`); `requestRuntimePool` changes it (contracts/resources.md#live-pool-policy).
installationCapacity (capacity.ts) projects one status read and the upgrade phase into the
unauthenticated InstallationCapacity: accepting, the first refusal (upgrade, file stall, low space
from `storageLow` (decision 053), an unreachable store from `storeStatus`, agent; decision 051) and free/full/unknown slots. No
identifier, count, timestamp or measurement (decision 047).
Focused checks: npx vitest run app/test/application/installation-capacity.test.ts
