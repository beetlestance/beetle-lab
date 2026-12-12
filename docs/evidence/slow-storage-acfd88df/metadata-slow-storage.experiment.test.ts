// EXPERIMENT ONLY (investigate/slow-disk). Requires DYLD_INSERT_LIBRARIES=<slowfs.dylib>; skipped otherwise.
import { it, expect } from 'vitest';
import { readFile, rm, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const version = (p: string) => { if (!existsSync(p)) return -1; process.env.SLOWFS_MATCH='none'; const d = new DatabaseSync(p, { readOnly: true }); const v = (d.prepare('PRAGMA user_version').get() as {user_version:number}).user_version; d.close(); process.env.SLOWFS_MATCH='beetle-metadata-'; return v; };
import { storageFixture, seed, createFolder } from './fixture.js';

const enabled = Boolean(process.env.DYLD_INSERT_LIBRARIES && process.env.SLOWFS_LOG);
const fixture = storageFixture();
const LOG = process.env.SLOWFS_LOG ?? '';
const record = (line: object) => appendFile(process.env.SLOWFS_OUT ?? '/dev/null', JSON.stringify(line) + '\n');
async function syncs(): Promise<number> {
  if (!existsSync(LOG)) return 0;
  const text = await readFile(LOG, 'utf8'); await rm(LOG); return text.split('\n').filter(Boolean).length;
}
it.runIf(enabled)('metadata: fsyncs per phase and the delay that trips the watchdogs', async () => {
  process.env.SLOWFS_MATCH = 'beetle-metadata-';
  for (const ms of [0, 200, 1000, 2000, 3000]) {
    process.env.SLOWFS_MS = '0'; const path = fixture.path(); await syncs();
    process.env.SLOWFS_MS = String(ms);
    let t = performance.now(); let fresh: object; let m;
    try { m = await fixture.open(path); fresh = { ok: true, ms: Math.round(performance.now() - t), syncs: await syncs() }; }
    catch (e) { fresh = { ok: false, ms: Math.round(performance.now() - t), code: (e as { code?: string }).code, syncs: await syncs() }; }
    let write: object = { skipped: true };
    if (m) {
      t = performance.now();
      try { await seed(m); write = { ok: true, ms: Math.round(performance.now() - t), ops: 2, syncs: await syncs() }; }
      catch (e) { write = { ok: false, ms: Math.round(performance.now() - t), code: (e as { code?: string }).code, syncs: await syncs() }; }
      t = performance.now();
      try { await createFolder(m, 10); write = { ...write, folder: { ok: true, ms: Math.round(performance.now() - t), syncs: await syncs() } }; }
      catch (e) { write = { ...write, folder: { ok: false, ms: Math.round(performance.now() - t), code: (e as { code?: string }).code } }; }
      await m.abort().catch(() => undefined);
    }
    process.env.SLOWFS_MS = '0'; await syncs();
    await record({ experiment: 'metadata', fsyncDelayMs: ms, fresh, write });
  }
}, 600000);
it.runIf(enabled)('metadata: restart loop on a fresh install converges?', async () => {
  process.env.SLOWFS_MATCH = 'beetle-metadata-';
  for (const ms of [1000]) {
    process.env.SLOWFS_MS = String(ms); const path = fixture.path(); const attempts: object[] = [];
    for (let i = 0; i < 8; i++) {
      const t = performance.now();
      try { const m = await fixture.open(path); attempts.push({ ok: true, ms: Math.round(performance.now() - t) });
        process.env.SLOWFS_MS = '0'; await syncs(); await fixture.close(m);
        process.env.SLOWFS_MS = String(ms); const t2 = performance.now(); const r = await fixture.open(path);
        attempts.push({ reopenOfInstalled: true, ms: Math.round(performance.now() - t2), syncs: await syncs() });
        const t3 = performance.now(); await seed(r); attempts.push({ firstWritesAfterReopen: 2, ms: Math.round(performance.now() - t3), syncs: await syncs() });
        await r.abort(); break; }
      catch { attempts.push({ ok: false, ms: Math.round(performance.now() - t), syncs: await syncs(), userVersion: version(path) }); }
    }
    process.env.SLOWFS_MS = '0';
    await record({ experiment: 'metadata-restart-loop', fsyncDelayMs: ms, attempts });
  }
}, 900000);
it.skipIf(enabled)('slow-storage experiment needs the fsync injector', () => { expect(enabled).toBe(false); });
