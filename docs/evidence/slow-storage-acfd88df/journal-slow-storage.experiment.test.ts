// EXPERIMENT ONLY (investigate/slow-disk). Requires DYLD_INSERT_LIBRARIES=<slowfs.dylib>; skipped otherwise.
// Measures Journal behaviour with injected fsync latency at the libc boundary.
import { it, expect } from 'vitest';
import { readFile, writeFile, rm, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { journalFixture } from './fixtures.js';

const enabled = Boolean(process.env.DYLD_INSERT_LIBRARIES && process.env.SLOWFS_LOG);
const fixture = journalFixture();
const LOG = process.env.SLOWFS_LOG ?? '';
const OUT = process.env.SLOWFS_OUT ?? '/dev/null';
const record = (line: object) => appendFile(OUT, JSON.stringify(line) + '\n');
const delay = (ms: number) => { process.env.SLOWFS_MS = String(ms); };
async function syncs(): Promise<number> {
  if (!existsSync(LOG)) return 0;
  const text = await readFile(LOG, 'utf8'); await rm(LOG); return text.split('\n').filter(Boolean).length;
}
const offerN = (index: number) => ({ ...fixture.offer(),
  attemptId: `00000000-0000-4000-8001-${String(index).padStart(12, '0')}` });
const keyOf = (o: ReturnType<typeof offerN>) => ({ attemptId: o.attemptId, organizationId: o.organizationId, workspaceId: o.workspaceId });
let failureLines: string[] = [];
function captureStderr() {
  const original = process.stderr.write.bind(process.stderr);
  failureLines = [];
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    const s = String(chunk); if (s.includes('worker_failed')) failureLines.push(s.trim());
    return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  return () => { process.stderr.write = original; };
}

it.runIf(enabled)('fsync counts and timings per Journal phase', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-';
  for (const ms of [0, 50, 200]) {
    delay(ms); await syncs();
    const path = fixture.path();
    let t = performance.now(); const j = await fixture.open(path);
    const fresh = { ms: Math.round(performance.now() - t), syncs: await syncs() };
    t = performance.now(); await j.immutableOffer(offerN(1));
    const offer = { ms: Math.round(performance.now() - t), syncs: await syncs() };
    t = performance.now(); await j.durableCancel(keyOf(offerN(1)));
    const cancel = { ms: Math.round(performance.now() - t), syncs: await syncs() };
    t = performance.now(); await j.get(keyOf(offerN(1)));
    const read = { ms: Math.round(performance.now() - t), syncs: await syncs() };
    await fixture.close(j); const close = { syncs: await syncs() };
    t = performance.now(); const k = await fixture.open(path);
    const reopen = { ms: Math.round(performance.now() - t), syncs: await syncs() };
    await fixture.close(k); await syncs();
    await record({ experiment: 'phases', fsyncDelayMs: ms, fresh, offer, cancel, read, close, reopen });
  }
}, 600000);

it.runIf(enabled)('single-operation delay sweep: which fsync latency trips the 5 s watchdogs', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-';
  for (const ms of [1000, 2000, 3000, 6000]) {
    delay(0); const path = fixture.path(); const seed = await fixture.open(path);
    await seed.immutableOffer(offerN(1)); await fixture.close(seed); await syncs();
    const restore = captureStderr();
    delay(ms);
    let t = performance.now(); let reopen: object;
    let j;
    try { j = await fixture.open(path); reopen = { ok: true, ms: Math.round(performance.now() - t) }; }
    catch (e) { reopen = { ok: false, ms: Math.round(performance.now() - t), code: (e as { code?: string }).code }; }
    let cancel: object = { skipped: true };
    if (j) {
      t = performance.now();
      try { await j.durableCancel(keyOf(offerN(1))); cancel = { ok: true, ms: Math.round(performance.now() - t) }; }
      catch (e) { cancel = { ok: false, ms: Math.round(performance.now() - t), code: (e as { code?: string }).code }; }
      await j.abort().catch(() => undefined);
    }
    restore(); delay(0);
    await record({ experiment: 'sweep', fsyncDelayMs: ms, reopen, cancel, syncs: await syncs(), failures: failureLines });
    // Did the cancel commit despite the fail-closed report? (unknown outcome resolved on reopen)
    const check = await fixture.open(path);
    await record({ experiment: 'sweep-recovered', fsyncDelayMs: ms, cancelRequestedAfterReopen: (await check.get(keyOf(offerN(1)))).cancelRequested });
    await fixture.close(check); await syncs();
  }
}, 600000);

it.runIf(enabled)('sustained slowdown: 32 queued durable writes at several fsync latencies', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-';
  for (const ms of [5, 25, 100, 400, 1500]) {
    delay(0); const path = fixture.path(); const seed = await fixture.open(path);
    const offers = Array.from({ length: 31 }, (_, i) => offerN(i + 1));
    for (const o of offers) await seed.immutableOffer(o);
    await fixture.close(seed); await syncs();
    const j = await fixture.open(path); delay(ms); const restore = captureStderr();
    const t = performance.now(); const latencies: number[] = [];
    const results = await Promise.allSettled(offers.map(async o => {
      const s = performance.now(); await j.durableCancel(keyOf(o)); latencies.push(performance.now() - s); }));
    restore(); delay(0);
    latencies.sort((a, b) => a - b);
    await record({ experiment: 'sustained', fsyncDelayMs: ms, total: Math.round(performance.now() - t),
      ok: results.filter(r => r.status === 'fulfilled').length, failed: results.filter(r => r.status === 'rejected').length,
      p50: Math.round(latencies[Math.floor(latencies.length / 2)] ?? -1), p99: Math.round(latencies.at(-1) ?? -1),
      syncs: await syncs(), failures: failureLines });
    await j.abort().catch(() => undefined);
  }
}, 600000);

it.runIf(enabled)('largest fsync burst in a single operation (WAL auto-checkpoint)', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-'; delay(0); await syncs();
  const j = await fixture.open(fixture.path()); await syncs();
  let worst = { syncs: 0, op: -1 };
  const big = (i: number) => ({ ...offerN(10000 + i) });
  for (let i = 0; i < 400; i++) {
    await j.immutableOffer(big(i)); const n = await syncs(); if (n > worst.syncs) worst = { syncs: n, op: i };
  }
  await record({ experiment: 'checkpoint', ops: 400, worstSyncsInOneOp: worst });
}, 600000);

it.runIf(enabled)('main-thread block with a fast disk: does the progress timer fire falsely?', async () => {
  delay(0); const j = await fixture.open(fixture.path()); const restore = captureStderr();
  const pending = j.journalAuthority();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000); // main thread blocked 6 s, worker replies at once
  let outcome: object;
  try { await pending; outcome = { ok: true }; } catch (e) { outcome = { ok: false, code: (e as { code?: string }).code }; }
  restore();
  await record({ experiment: 'main-thread-block', blockMs: 6000, outcome, failures: failureLines });
}, 60000);

it.runIf(enabled)('full stall: watchdog fires; can the worker be terminated while fsync is blocked?', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-'; delay(0);
  const stall = `${LOG}.stall`; process.env.SLOWFS_STALL_FILE = stall;
  const path = fixture.path(); const j = await fixture.open(path); await j.immutableOffer(offerN(1)); await syncs();
  const restore = captureStderr();
  await writeFile(stall, '');
  const t = performance.now(); let failedAt = -1;
  const op = j.durableCancel(keyOf(offerN(1))).catch(() => { failedAt = Math.round(performance.now() - t); });
  await op;
  const abortStart = performance.now(); let abortedAt = -1;
  const aborting = j.abort().then(() => { abortedAt = Math.round(performance.now() - abortStart); });
  await new Promise(r => setTimeout(r, 8000));
  const terminatedWhileStalled = abortedAt >= 0;
  await rm(stall); await aborting; restore();
  await record({ experiment: 'stall', failedAfterMs: failedAt, terminatedWhileStalled, terminateMsAfterResume: abortedAt, failures: failureLines });
  delete process.env.SLOWFS_STALL_FILE; await syncs();
  const check = await fixture.open(path);
  await record({ experiment: 'stall-recovered', cancelRequestedAfterReopen: (await check.get(keyOf(offerN(1)))).cancelRequested });
  await fixture.close(check);
}, 120000);

it.runIf(enabled)('journal: restart loop on a fresh install converges?', async () => {
  process.env.SLOWFS_MATCH = 'beetle-events-';
  const { DatabaseSync } = await import('node:sqlite');
  const version = (p: string) => { if (!existsSync(p)) return -1; process.env.SLOWFS_MATCH = 'none';
    const d = new DatabaseSync(p, { readOnly: true }); const v = (d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    d.close(); process.env.SLOWFS_MATCH = 'beetle-events-'; return v; };
  for (const ms of [300, 500, 1000]) {
    delay(ms); const path = fixture.path(); const attempts: object[] = [];
    for (let i = 0; i < 6; i++) {
      const t = performance.now();
      try { const j = await fixture.open(path); attempts.push({ ok: true, ms: Math.round(performance.now() - t), syncs: await syncs() }); await j.abort(); break; }
      catch { attempts.push({ ok: false, ms: Math.round(performance.now() - t), syncs: await syncs(), userVersion: version(path) }); }
    }
    delay(0); await record({ experiment: 'journal-restart-loop', fsyncDelayMs: ms, attempts });
  }
}, 900000);
it.skipIf(enabled)('slow-storage experiment needs the fsync injector', () => { expect(enabled).toBe(false); });
