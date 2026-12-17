# Installation status routes

registerInstallationStatusRoutes binds getInstallationStatus, listEngines, getUpgradeStatus,
the upgrade controls (startUpgradeDrain, cancelUpgradeDrain, activateUpgrade, each replying
with the resulting status; the gate is `bootstrap/upgrade-gate.ts`) and getRunQueue behind the
composition-owned workspace visibility guard. The agent view is a synchronous in-memory
snapshot (null without an agent runtime); routes never issue agent I/O.
getInstallationCapacity (capacity.ts) is the one route here without the guard (decision 047):
its own scope sets no-store and admits 60 reads a minute backend-wide (FixedWindow, monotonic)
before projecting the same status read with the gate's phase; the rest get 429 rate_limited.
An unreachable external store reads `object_store_unreachable` there (decision 051).
checkInstallationStorage (storage-check.ts, decision 059) is session-only behind the guard: one
probe at a time (429 otherwise), reply within 10 s, else or without a data root `storage_unmeasured`.
Focused checks: npx vitest run app/test/bootstrap/installation-status.test.ts app/test/storage-check
app/test/bootstrap/object-store-admission.test.ts
