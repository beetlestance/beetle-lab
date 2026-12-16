# SPIKE-ONLY. Projected wall time per operation: statements x (RTT + bridge + server), seconds.
# Run from docs/evidence/postgres-spike-c1504d8a; writes data/projection.csv.
# bridge = 0.02 ms (sync minus async per query, upper end; the bare bridge is 0.005 ms) and
# server = 0.10 ms (async pg per indexed query on the Docker network, network floor included).
import csv
BRIDGE, SERVER, WATCHDOG = 0.02, 0.10, 5.0
ops = [
  ('namespace:patchFolder, 10,000-folder subtree', 10013, 'harness'),
  ('listRuns name search + counts (256 folders, 255 suites, 152 notes)', 1743, 'harness'),
  ('previewWorkspaceRetention, 100-run window', 1336, 'harness (in-process)'),
  ('previewParentRetention, 100-run page', 1331, 'harness (in-process)'),
  ('list (namespace page)', 708, 'test suite max'),
  ('settleBackendOutput', 160, 'test suite max'),
  ('applyWorkspaceRetention (test scale, not 100 candidates)', 117, 'test suite max'),
  ('eventIngest, 100 records', 111, 'test suite max (batch limit 100)'),
  ('getRunEvents, 100-row page', 109, 'test suite max'),
  ('run:createRun', 27, 'test suite max'),
  ('median operation', 8, 'test suite p50'),
]
with open('data/projection.csv', 'w', newline='') as f:
  w = csv.writer(f); w.writerow(['operation', 'statements', 'source', 's_at_0.2ms', 's_at_1ms', 's_at_3ms', 'over_5s_at'])
  for name, n, src in ops:
    t = [round(n * (rtt + BRIDGE + SERVER) / 1000, 3) for rtt in (0.2, 1, 3)]
    over = next((str(r) for r, x in zip((0.2, 1, 3), t) if x > WATCHDOG), '')
    w.writerow([name, n, src, *t, over]); print(name, n, t, over)
