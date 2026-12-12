// Replays captured commands against the real worker bundle, applying the product's 5 s watchdog rules as observers.
import { Worker } from 'node:worker_threads'; import { readFileSync } from 'node:fs'; import { randomUUID } from 'node:crypto';
const [name, label] = process.argv.slice(2);
const wd = JSON.parse(readFileSync(`/cap/${name}-workerData.json`, 'utf8')); wd.path = `/data/${name}-${randomUUID()}.sqlite`;
if (wd.bootstrap) wd.bootstrap.runtime = null; // production opens with runtime: null (app/src/bootstrap/configuration.ts:192)
const cmds = readFileSync(`/cap/${name}-commands.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(c => c.kind !== 'close');
const t0 = performance.now(); const w = new Worker(`/cap/${name}-worker.js`, { workerData: wd });
const pending = new Map(); let lastProgress = 0; let maxGap = 0; const res = { label, name };
const ready = await new Promise(r => w.on('message', m => { if (m.kind === 'ready' || m.kind === 'startup_error') r(m); else { const p = pending.get(m.id); pending.delete(m.id); const now = performance.now(); maxGap = Math.max(maxGap, now - lastProgress); lastProgress = now; p?.(m); } }));
res.startupMs = Math.round(performance.now() - t0); console.error('startup', ready.kind, ready.code ?? '', res.startupMs); w.on('exit', c => { console.error('worker exit', c, Math.round(performance.now()-t0)); for (const r of pending.values()) r({ ok: false, code: 'worker_exit' }); pending.clear(); }); w.on('error', e => console.error('worker error', e?.code ?? e?.message)); res.startup = ready.kind; res.startupWatchdogWouldFire = res.startupMs > 5000;
const send = c => new Promise(r => { pending.set(c.id, r); w.postMessage(c); });
const half = name === 'journal' ? 31 : cmds.length; const lat = []; let failed = 0;
for (const c of cmds.slice(0, half)) { const s = performance.now(); lastProgress = s; const m = await send(c); lat.push(performance.now() - s); if (!m.ok) { failed++; console.error('op failed', c.kind, m.code); } }
res.sequential = { n: lat.length, failed, p50: Math.round([...lat].sort((a,b)=>a-b)[Math.floor(lat.length/2)]), max: Math.round(Math.max(...lat)) };
if (name === 'journal') { maxGap = 0; lastProgress = performance.now(); const s = performance.now(); const out = await Promise.all(cmds.slice(half).map(send));
  res.queued31 = { totalMs: Math.round(performance.now() - s), failed: out.filter(m => !m.ok).length, maxGapBetweenCompletionsMs: Math.round(maxGap), progressWatchdogWouldFire: maxGap > 5000 }; }
res.maxOpMs = res.sequential.max; res.progressWatchdogWouldFireSequential = res.sequential.max > 5000;
console.log(JSON.stringify(res)); await w.terminate();
