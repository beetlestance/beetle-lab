import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import { storageFixture } from '../storage/fixture.js';
import { ready } from '../output-deletion/fixture.js';
import { cleaned } from '../output-deletion/cleanup-ack/fixture.js';
import { startOutputDeletionRuntime } from '../../src/application/output-deletion-runtime/index.js';
const storage = storageFixture();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const unused = (): never => {
  throw Error('No file deletion in this test');
};

/**
 * The backend half of decision 057 as composed in production: every lane wired, the real metadata
 * worker and its wire codecs. An agent that answers `cleaned` sees the release well inside one
 * qualification window, so a release left `pending` points at the agent exchange.
 */
it('releases a finalised Run through the real metadata worker soon after the driver starts', async () => {
  const f = ready(0);
  const path = storage.path();
  f.db.prepare('VACUUM INTO ?').run(path);
  const metadata = await storage.open(path, { runtime: null });
  const deletions = metadata.outputDeletions;
  const started = performance.now();
  const calls: number[] = [];
  const gateway = {
    retireOutput: async (request: RetirementRequest) => {
      calls.push(performance.now() - started);
      return { ok: true as const, value: cleaned(request) };
    },
  };
  const failures: unknown[] = [];
  const runtime = startOutputDeletionRuntime({
    metadata: deletions,
    files: { prepareRemoval: unused, remove: unused },
    freeSpaceReserveBytes: 0,
    intervalMs: 250,
    onFailure: async (error) => {
      failures.push(error);
    },
    retirement: { metadata: deletions, gateway, digest },
    settlement: {
      metadata: deletions,
      store: metadata.outputSettlements,
      gateway: { settleOutput: async () => ({ ok: false as const, error: { kind: 'transport' as const } }) },
      digest,
    },
    reclaim: { metadata: deletions, clock: () => Date.now() },
    copyRelease: { metadata: deletions, gateway, digest },
  });
  try {
    let page = await deletions.scanCopyReleases({ limit: 32 });
    while (page.items.length && performance.now() - started < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      page = await deletions.scanCopyReleases({ limit: 32 });
    }
    expect(page.items).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBeLessThan(5000);
    expect(failures).toEqual([]);
  } finally {
    await runtime.close();
    await storage.close(metadata);
  }
}, 30000);
