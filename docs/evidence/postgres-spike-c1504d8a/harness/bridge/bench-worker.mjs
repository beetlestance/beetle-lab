// SPIKE-ONLY. Runs inside a worker thread, like the metadata worker. Times async pg, the sync bridge
// (pg and postgres drivers) and the worst-case shapes at each target (direct or a delay proxy).
import { workerData, parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { SyncPg } from './sync-bridge.mjs';
const require = createRequire(`${process.env.SPIKE_DEPS}/package.json`);
const pg = require('pg');
const { targets, base } = workerData;
const now = () => Number(process.hrtime.bigint()) / 1e6;
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  return { n: s.length, mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(4), p50: +q(0.5).toFixed(4), p99: +q(0.99).toFixed(4) }; };
const CHILD = 'SELECT id FROM folders WHERE ws=$1 AND parent_id=$2 ORDER BY id LIMIT $3';
async function asyncLoop(conn, n, text, values) {
  const c = new pg.Client(conn); await c.connect(); const xs = [];
  for (let i = 0; i < n + 50; i++) { const t = now(); await c.query({ text, values }); if (i >= 50) xs.push(now() - t); }
  await c.end(); return stats(xs);
}
function syncLoop(bridge, n, text, values) { const xs = [];
  for (let i = 0; i < n + 50; i++) { const t = now(); bridge.query(text, values); if (i >= 50) xs.push(now() - t); }
  return stats(xs); }
function walk(bridge) { // the shape of Entities.subtreeHeight: one indexed child query per visited node
  const t = now(); const queue = [0]; let q = 0;
  for (let h = 0; h < queue.length; h++) { q++; for (const r of bridge.query(CHILD, [1, queue[h], 10001]).rows) queue.push(r.id); }
  return { nodes: queue.length, queries: q, ms: +(now() - t).toFixed(1) }; }
function cte(bridge) { const xs = []; let rows = 0;
  for (let i = 0; i < 5; i++) { const t = now();
    rows = bridge.query(`WITH RECURSIVE sub(id, depth) AS (SELECT id, 0 FROM folders WHERE ws=$1 AND id=$2
      UNION ALL SELECT f.id, s.depth+1 FROM folders f JOIN sub s ON f.ws=$1 AND f.parent_id=s.id WHERE s.depth < 8)
      SELECT count(*)::int AS n, max(depth) AS height FROM sub`, [1, 0]).rows[0].n; xs.push(now() - t); }
  return { rows, ...stats(xs) }; }
function ingest(bridge, runId) { // 100 single-row inserts in one transaction vs one set-based insert
  let t = now(); bridge.query('BEGIN');
  for (let i = 0; i < 100; i++) bridge.query('INSERT INTO events(run_id, seq, body) VALUES ($1,$2,$3)', [runId, i, 'x'.repeat(512)]);
  bridge.query('COMMIT'); const perRow = now() - t;
  t = now(); bridge.query(`INSERT INTO events(run_id, seq, body) SELECT $1, s, repeat('x', 512) FROM generate_series(100, 199) s`, [runId]);
  return { perRowMs: +perRow.toFixed(2), setBasedMs: +(now() - t).toFixed(2), statementsPerRow: 102, statementsSetBased: 1 }; }
const out = [];
{ const nb = new SyncPg({}, { driver: 'null' }); const nul = syncLoop(nb, 20000, 'SELECT 1'); await nb.close();
  const big = new SyncPg({}, { driver: 'null' }); await big.close();
  out.push({ target: 'null-helper', injectedRttMs: 0, bridgeOnly: nul }); }
for (const target of targets) {
  const host = target.port === base.port ? base.host : '127.0.0.1'; // proxies listen locally
  const conn = { ...base, host, port: target.port };
  const n = target.rtt >= 1 ? 400 : 2000;
  const row = { target: target.name, injectedRttMs: target.rtt };
  row.asyncSelect1 = await asyncLoop(conn, n, 'SELECT 1');
  row.asyncChild = await asyncLoop(conn, n, CHILD, [1, 5, 10001]);
  const b = new SyncPg(conn);
  row.syncSelect1 = syncLoop(b, n, 'SELECT 1');
  row.syncChild = syncLoop(b, n, CHILD, [1, 5, 10001]);
  if (target.workloads) { row.walk = walk(b); row.cte = cte(b); row.ingest = ingest(b, 1000 + target.port); }
  await b.close();
  const p = new SyncPg(`postgres://${base.user}:${base.password}@${host}:${target.port}/${base.database}`, { driver: 'postgres' });
  row.syncSelect1Porsager = syncLoop(p, n, 'SELECT 1');
  row.syncChildPorsager = syncLoop(p, n, CHILD, [1, 5, 10001]);
  await p.close();
  out.push(row); parentPort.postMessage({ progress: target.name });
}
parentPort.postMessage({ done: out });
