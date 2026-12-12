import { describe, expect, it, vi } from 'vitest';
import { fixture, tracking, deferred, value } from './fixture.js';
import type { ReaderPorts } from '../../src/collection/control/ports.js';
import { fileStall } from '../../src/transport/storage-health.js';
import { storageStalls } from '../../src/storage-stall/index.js';

// Slow-storage decision 6: a stalled control read fails health within its read bound, and once
// it returns health recovers and the next read sees the same frame: nothing lost or doubled.
describe('stalled control reads', () => {
  const f = fixture();
  it('reports a held open past the read deadline and recovers when it returns', async () => {
    await f.write(`${JSON.stringify(f.event(1))}\n`);
    const issued = deferred<void>(); const release = deferred<void>(); const t = tracking(); let held = false;
    const ports: ReaderPorts = { ...t.ports, open: async (...args) => {
      if (!held) { held = true; issued.resolve(); await release.promise; } return t.ports.open(...args);
    } };
    const reader = f.reader(null, ports);
    const operation = reader.read({ deadline: performance.now() + 300, stopped: false });
    await issued.promise; expect(fileStall()).toBeNull();
    expect(await operation.result).toEqual({ ok: false, reason: 'deadline' });
    await vi.waitFor(() => expect(storageStalls.stalled()).toBe('collection'), { timeout: 3000, interval: 25 });
    expect(fileStall()).toBe('storage_stalled');
    release.resolve(); await operation.quiesced;
    expect(fileStall()).toBeNull(); await reader.close();
    // A fresh reader from the same durable checkpoint reads the one frame.
    const next = await value(f.reader(null));
    expect(next.kind).toBe('batch'); if (next.kind === 'batch') expect(next.request.events).toHaveLength(1);
  });
});
