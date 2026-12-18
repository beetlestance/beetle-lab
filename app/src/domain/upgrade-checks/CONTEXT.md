# Upgrade pre-checks

Public entry: index.ts (decision 071). `upgradeSpaceRequired` is the safe copy plus a margin of
10 % of it, at least 256 MiB; `spaceCheck` passes, refuses `insufficient_space` or stays unknown
(unknown free space never passes). `metadataCheck` maps the metadata step's path (decision 067):
`sealed_copy` (SQLite) and `schema_copy` roll back automatically, `in_place` needs the operator's
database backup; neither refuses.
Consumers: app/src/application/installation-status/upgrade.ts (`getUpgradeStatus.preChecks`) and
tools/install/upgrade/space.ts (`setup upgrade prepare` before the copy).
Pure: no clock, file, database, transport or logging.
Focused tests: app/test/domain/upgrade-checks.test.ts, tools/install/test/upgrade-space.test.ts.
