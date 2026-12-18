# Installation status reads

getPoolUsage and getRunQueue are worker-side read-only snapshots in one transaction,
allowed in historical mode. They mirror dispatch accounting: charged execution_records
and export_jobs (more than 64 rows is unavailable), queued counts through the pending
partial indexes, and position from immutable queue_order across uncancelled queued runs
and exports. Holders are named only within the requested workspace; other workspaces
are counted. Untracked legacy intents report a null position. Operations are a closed
envelope (kind, key, optional transport messageId). No migration.
Optional capacityBlockReason uses the same dispatch individual-fit and active isolation policy via one
scoped current-attempt point lookup plus bounded charged rows; no pending-list scan.
It omits fairness/aggregate occupancy: null does not promise eligibility or claim.
The existing read transaction owns this advisory callback; it cannot reserve work.
getMetadataUpgradePath (`upgrade-path.ts`, decision 071) answers `sealed_copy` on SQLite; on PostgreSQL one
untranslated catalog read, `has_database_privilege(current_database(), 'CREATE')`: `schema_copy`, else `in_place`.
Focused checks: npx vitest run app/test/storage/installation-status.test.ts app/test/metadata-conformance/dispatch-session.test.ts
