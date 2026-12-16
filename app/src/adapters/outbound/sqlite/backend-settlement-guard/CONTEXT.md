# Backend settlement guard

Private fixed synchronous insertion, per-table/original purge and counter updates.
No callback runs while its per-DB permit exists. Eligibility is derived before permit.
Exact frame permissions have one owner here; SQL alone cannot mint authorization.
The `settlement` guard flag carries the phase (insert, purge:<table>, usage, replay);
`checks.ts` holds the row comparisons both the pre-write checks and SQLite callbacks use.
The replay counter is a compare-and-set of the values read when the permit is built.
Any rollback/restoration uncertainty poisons the connection before attempting close.
The Store checks poison before later commands. Foreign keys stay enabled throughout.
Contract: docs/system/contracts/outputs-settlement.md.
