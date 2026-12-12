import { expect, it } from 'vitest';
import { storageStalls } from '../../src/storage-stall/index.js';
import { createAgentServer } from '../../src/transport/index.js';
import { fixture, scope, deferred } from './fixtures.js';

// Decision 042, amended: during its own storage stall the agent defers every new original with
// the existing retryable reply (429 budget_unavailable, retry transport), before preflight or a
// Journal write. Accepted originals replay as before; cancellation works; release reopens dispatch.
const f = fixture();

it('defers a new original while a staging operation is stalled, keeps admitted work, and reopens on release', async () => {
  const e = await f.setup();
  const manager = e.create();
  const authority = await e.owner.journalAuthority();
  const app = createAgentServer({
    credential: 'S'.repeat(64),
    journalAuthority: authority,
    installation: manager,
    journal: e.owner,
    capabilities: async (): Promise<never> => {
      throw new Error('unexpected capabilities');
    },
  });
  const headers = (key: ReturnType<typeof scope>) => ({
    authorization: `Bearer ${'S'.repeat(64)}`,
    'x-beetle-organization-id': key.organizationId,
    'x-beetle-workspace-id': key.workspaceId,
    'x-beetle-generation': '1',
    'x-beetle-journal-authority': authority,
  });
  const put = (source: typeof e.offer) =>
    app.inject({
      method: 'PUT',
      url: `/runner/v1/attempts/${source.attemptId}`,
      headers: headers(scope(source)),
      payload: source,
    });
  const admitted = e.offer;
  const fresh = structuredClone(e.offer);
  fresh.attemptId = '00000000-0000-4000-8000-0000000000f2';
  const gate = deferred<void>();
  let stalled: Promise<void> | undefined;
  try {
    expect((await put(admitted)).statusCode).toBe(202);
    // The fault seam: one staging operation is issued and never returns; its bound is already spent.
    stalled = storageStalls.watch('staging', 0, () => gate.promise);
    expect(storageStalls.stalled()).toBe('staging');

    const refused = await put(fresh);
    expect([refused.statusCode, refused.json()]).toEqual([
      429,
      expect.objectContaining({ reason: 'budget_unavailable', retry: 'transport', attemptId: fresh.attemptId }),
    ]);
    // Nothing was recorded for the new original.
    await expect(e.owner.readOffer(scope(fresh))).rejects.toMatchObject({ code: 'not_found' });
    // The accepted original still replays its snapshot: admitted work is not refused.
    const replay = await put(admitted);
    expect([replay.statusCode, replay.json()]).toEqual([
      202,
      expect.objectContaining({ attemptId: admitted.attemptId }),
    ]);
    expect(await manager.enqueue(fresh)).toEqual({
      accepted: false,
      decision: { kind: 'defer', reason: 'storage_stalled' },
    });
    // Cancelling admitted work is not new work.
    const key = scope(admitted);
    const cancel = await app.inject({
      method: 'POST',
      url: `/runner/v1/attempts/${key.attemptId}/cancel`,
      headers: headers(key),
      payload: { protocolVersion: '1.0', ...key, generation: 1 },
    });
    expect([cancel.statusCode, cancel.json()]).toEqual([200, expect.objectContaining({ attemptId: key.attemptId })]);

    // The stalled operation returns: the same original is accepted on its next offer.
    gate.resolve();
    await stalled;
    expect(storageStalls.stalled()).toBeNull();
    const accepted = await put(fresh);
    expect([accepted.statusCode, accepted.json()]).toEqual([
      202,
      expect.objectContaining({ attemptId: fresh.attemptId }),
    ]);
    expect(await e.owner.readOffer(scope(fresh))).toEqual(fresh);
  } finally {
    gate.resolve();
    await stalled;
    await app.close();
  }
});
