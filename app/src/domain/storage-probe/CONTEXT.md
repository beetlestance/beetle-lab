# Storage probe report

Public entry: storageReport/storageResult and the decision 042 constants in index.ts.
Pure: nearest-rank p50/p99 of commit latencies, rounded to 0.1 ms; fewer than 30 commits
or a p99 above 100 ms is slow. Slow only warns; nothing is refused.
Consumers: tools/install/src/storage.ts (setup check-storage, SQLite commits) and
app/src/adapters/outbound/storage-probe (the backend storage check, decision 059).
No clock, file, transport, logging or side effects.
Focused tests: tools/install/test/storage-probe.test.ts, app/test/storage-check/.
