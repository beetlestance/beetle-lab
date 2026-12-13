import { describe, expect, it, vi } from 'vitest';
import { fixture, tracking, deferred } from './fixture.js';
import { fileStall } from '../../src/transport/storage-health.js';
import { storageStalls } from '../../src/storage-stall/index.js';

// Slow-storage decision 6: a stalled output collection read fails health within its bound, and
// health recovers once the read returns; collecting again finds the same verified outputs.
describe('stalled output collection', () => {
  const f = fixture();
  it('reports a held read past the collection deadline and recovers when it returns', async () => {
    const result = f.result(); await f.write(result); const issued = deferred<void>(); const release = deferred<void>(); let held = false;
    const t = tracking({ read: async () => { if (!held) { held = true; issued.resolve(); await release.promise; } } });
    const operation = f.collect(f.options(result, { deadline: performance.now() + 300 }), t.ports);
    await issued.promise; expect(fileStall()).toBeNull();
    expect(await operation.result).toEqual({ ok: false, reason: 'deadline' });
    await vi.waitFor(() => expect(storageStalls.stalled()).toBe('collection'), { timeout: 3000, interval: 25 });
    expect(fileStall()).toBe('storage_stalled');
    const closing = operation.close(); release.resolve(); await closing; await operation.quiesced;
    expect(fileStall()).toBeNull(); expect(t.closed.length).toBe(t.opened.length);
    expect(await f.collect(f.options(result)).result).toMatchObject({ ok: true });
  });
  it('reports a held stat of an open file past the collection deadline and recovers when it returns', async () => {
    const result = f.result(); await f.write(result); const issued = deferred<void>(); const release = deferred<void>(); let held = false;
    const t = tracking({ stat: async () => { if (!held) { held = true; issued.resolve(); await release.promise; } } });
    const operation = f.collect(f.options(result, { deadline: performance.now() + 300 }), t.ports);
    await issued.promise; expect(fileStall()).toBeNull();
    expect(await operation.result).toEqual({ ok: false, reason: 'deadline' });
    await vi.waitFor(() => expect(storageStalls.stalled()).toBe('collection'), { timeout: 3000, interval: 25 });
    expect(fileStall()).toBe('storage_stalled');
    const closing = operation.close(); release.resolve(); await closing; await operation.quiesced;
    expect(fileStall()).toBeNull(); expect(t.closed.length).toBe(t.opened.length);
    expect(await f.collect(f.options(result)).result).toMatchObject({ ok: true });
  });
});
