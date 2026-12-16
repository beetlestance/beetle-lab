// SPIKE-ONLY. Async Postgres client thread: answers one request at a time on a MessagePort and wakes
// the blocked caller through Atomics.notify on a shared Int32 flag.
import { workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
const require = createRequire(`${process.env.SPIKE_DEPS}/package.json`);
const { port, sab, conn, driver } = workerData;
const flag = new Int32Array(sab);
const wake = (message) => { port.postMessage(message); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); };
let run;
try {
  if (driver === 'null') {
    run = async () => ({ rows: [], rowCount: 0 }); // no network: the bridge's own cost
  } else if (driver === 'postgres') {
    const sql = require('postgres')(conn, { max: 1, prepare: true, onnotice: () => {} });
    await sql`select 1`;
    run = async (text, values) => { const rows = await sql.unsafe(text, values ?? [], { prepare: true }); return { rows: [...rows], rowCount: rows.count }; };
  } else {
    const pg = require('pg');
    const client = new pg.Client(conn);
    await client.connect();
    run = async (text, values) => { const r = await client.query({ text, values }); return { rows: r.rows, rowCount: r.rowCount }; };
  }
  wake({ ok: true, ready: true });
} catch (error) { wake({ ok: false, code: error.code ?? 'connect', message: String(error.message) }); }
port.on('message', async ({ text, values }) => {
  try { wake({ ok: true, ...(await run(text, values)) }); }
  catch (error) { wake({ ok: false, code: error.code ?? 'unknown', message: String(error.message) }); }
});
