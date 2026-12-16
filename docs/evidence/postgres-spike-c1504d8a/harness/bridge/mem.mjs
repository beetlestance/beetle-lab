// SPIKE-ONLY. RSS cost of the bridge: one fresh process per driver; baseline, then the helper thread
// with the driver loaded and connected, after 2,000 small queries and after 20 x 10,000-row reads.
// SPIKE_DEPS=... node --expose-gc mem.mjs <pg|postgres|null> host port
import { SyncPg } from './sync-bridge.mjs';
const [driver, host, port] = process.argv.slice(2);
const mib = (b) => +(b / 1048576).toFixed(1);
const sample = () => { globalThis.gc?.(); const m = process.memoryUsage(); return { rss: mib(m.rss), heap: mib(m.heapUsed), external: mib(m.external) }; };
const base = sample();
const conn = driver === 'postgres' ? `postgres://postgres:spike@${host}:${port}/spike` : { host, port: +port, user: 'postgres', password: 'spike', database: 'spike' };
const limits = process.env.HELPER_OLD_MB ? { maxOldGenerationSizeMb: +process.env.HELPER_OLD_MB, maxYoungGenerationSizeMb: 4 } : undefined;
const b = new SyncPg(conn, { driver, resourceLimits: limits });
const connected = sample();
for (let i = 0; i < 2000; i++) b.query('SELECT id FROM folders WHERE ws=$1 AND parent_id=$2 ORDER BY id LIMIT $3', [1, i % 1000, 10001]);
const small = sample();
let peak = 0;
for (let i = 0; i < 20; i++) { b.query('SELECT id, parent_id, repeat($1, 64) AS pad FROM folders WHERE ws=1', ['x']); peak = Math.max(peak, process.memoryUsage().rss); }
const large = { ...sample(), peakRss: mib(peak) };
const helperHeap = await b.worker.getHeapStatistics?.().then((h) => mib(h.used_heap_size)).catch(() => null);
await b.close();
console.log(JSON.stringify({ driver, helperOldMb: limits?.maxOldGenerationSizeMb ?? null, node: process.version, base, connected, small, large, helperHeapMiB: helperHeap, deltaRssMiB: +(large.rss - base.rss).toFixed(1), peakDeltaMiB: +(large.peakRss - base.rss).toFixed(1) }));
