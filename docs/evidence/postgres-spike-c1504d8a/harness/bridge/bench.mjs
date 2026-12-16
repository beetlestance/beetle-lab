// SPIKE-ONLY. Seeds synthetic tables, then runs bench-worker.mjs in a worker thread.
// SPIKE_DEPS=<dir with pg@8 and postgres@3> node bench.mjs <out.json> name:port:rtt[:w] ...
import { Worker } from 'node:worker_threads';
import { loadavg } from 'node:os';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(`${process.env.SPIKE_DEPS}/package.json`);
const pg = require('pg');
const base = { host: process.env.PGHOST ?? '127.0.0.1', port: Number(process.env.PGPORT ?? 55432), user: 'postgres', password: 'spike', database: 'spike' };
const [outFile, ...specs] = process.argv.slice(2);
const targets = specs.map((s) => { const [name, port, rtt, w] = s.split(':'); return { name, port: +port, rtt: +rtt, workloads: w === 'w' }; });
const c = new pg.Client(base); await c.connect();
await c.query(`DROP TABLE IF EXISTS folders, events;
  CREATE TABLE folders(ws int NOT NULL, id int NOT NULL, parent_id int, PRIMARY KEY (ws, id));
  CREATE INDEX folders_children ON folders(ws, parent_id, id);
  CREATE TABLE events(run_id int NOT NULL, seq int NOT NULL, body text NOT NULL, PRIMARY KEY (run_id, seq));`);
// 10,000 nodes, depth <= 4 (fan-out 10): 1 + 10 + 100 + 1000 + 8889
await c.query(`INSERT INTO folders SELECT 1, 0, NULL;
  INSERT INTO folders SELECT 1, i, (i - 1) / 10 FROM generate_series(1, 9999) i;
  ANALYZE folders;`);
const server = (await c.query('SHOW server_version')).rows[0].server_version; await c.end();
const worker = new Worker(new URL('./bench-worker.mjs', import.meta.url), { workerData: { targets, base } });
worker.on('message', (m) => { if (m.progress) console.error('done', m.progress);
  if (m.done) { writeFileSync(outFile, JSON.stringify({ server, node: process.version, loadavg: loadavg(), at: new Date().toISOString(), results: m.done }, null, 1)); console.log('wrote', outFile); } });
worker.on('error', (e) => { console.error(e); process.exitCode = 1; });
