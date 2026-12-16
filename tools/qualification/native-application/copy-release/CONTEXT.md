# Copy-release qualification (decision 057)

Shared by repeated-memory (bounded-load/run.ts), stopped-runs (stopped/execute.ts) and the
upgrade pass (compose/upgrade.ts). values.ts holds the pure acceptance, unit-tested in
values.test.ts; offline.ts reads both SQLite files through a capped UID 1000 helper of the
backend image, only while the backend and agent are stopped.

- acceptReleased: a finalised, undeleted Run has one `output_copy_releases` row `cleaned`,
  one agent `output_cleanup_receipts` row, its agent hold still held and no tombstone.
- acceptSettledOnce: a released Run deleted afterwards has no release row, one backend
  `backend_retired_runs` and one agent `retired_attempts` tombstone, and no agent hold.
- acceptNoOutputWait: no queue sample waited at agent admission with `output_unavailable`.
- publicCopyRelease: on a failed repeated-memory case, the check in progress (`queue`, `settle`,
  `released`) and counts of release states, receipts, holds and tombstones; never attempt IDs.
- settle.ts: nothing public reports a release, so it stops backend and agent, reads, and
  restarts them for up to four 20 s rounds (about 100 s) until every release is cleaned.
- reconcile.ts: the upgrade pass's rollback renumbers the first Run's folder, so after one
  settle round it runs `agent reconcile --apply` (decision 030) and requires `reconciled`.
- stopped.ts: kills the agent right after a run is finalised, records what the kill
  interrupted (`pending`, `cleaned` or `absent`; timing decides), then deletes the run.

Native behaviour is unproven until these profiles pass in a release or CI run.
