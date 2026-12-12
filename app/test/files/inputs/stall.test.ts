import { lstat } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { nativePort } from '../../../src/adapters/outbound/files/inputs/native.js';
import { INPUT_STALL_MS } from '../../../src/adapters/outbound/files/inputs/job.js';
import { storageStalls } from '../../../src/adapters/outbound/files/custody/stalls.js';
import { fileStall } from '../../../src/bootstrap/storage-health.js';
import { context, deferred, finish, fixture, pending, record } from './fixture.js';
import type { Fixture } from './fixture.js';

// Slow-storage decision 6: an upload staging operation unanswered for a request lifetime is a
// reported stall; the retained original still settles once, and health recovers.
let files: Fixture | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await files?.dispose();
  files = undefined;
});
it('reports a stalled upload sync after its 30 s bound and recovers when it returns', async () => {
  const gate = deferred();
  const entered = deferred();
  let held = false;
  files = await fixture({ ...nativePort, sync: async (handle) => {
    if (!held && (await handle.stat()).isFile()) {
      held = true;
      entered.resolve();
      await gate.promise;
    }
    await nativePort.sync(handle);
  } });
  const input = record();
  const job = files.store.prepare(input, context);
  await entered.promise;
  const base = performance.now();
  const clock = vi.spyOn(performance, 'now');
  clock.mockReturnValue(base + INPUT_STALL_MS - 1000);
  expect(fileStall()).toBeNull();
  clock.mockReturnValue(base + INPUT_STALL_MS + 1000);
  expect(fileStall()).toBe('storage_stalled');
  expect(storageStalls.stalled()).toBe('upload_staging');
  expect(await pending(job.settled)).toBe(true);
  clock.mockRestore();
  gate.resolve();
  await finish(job);
  expect(fileStall()).toBeNull();
  // A replayed prepare reconciles the one staged file; nothing is duplicated or lost.
  await finish(files.store.prepare(input, context));
  expect((await lstat(files.path(input))).size).toBe(0);
});
