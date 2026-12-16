import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DataRootHealth, openDataRootHealth } from '../../src/bootstrap/data-root-health.js';
import { getInstallationStatus, getUpgradeStatus } from '../../src/application/installation-status/index.js';
import type { InstallationStatusReader } from '../../src/ports/installation-status.js';

// Decision 053: the backend samples its own data root on its own timer; a blocked or failed sample
// ages into unknown, never low, and status reports the space without any agent.
const timing = { periodMs: 10, staleAfterMs: 100 };
type Sample = { total: number; available: number };
function fakeDisk() {
  const calls: { resolve: (value: Sample) => void; reject: (error: Error) => void }[] = [];
  let closed = 0;
  return {
    calls,
    closed: () => closed,
    disk: {
      sample: () =>
        new Promise<Sample>((resolve, reject) => {
          calls.push({ resolve, reject });
        }),
      close: () => {
        closed++;
        return Promise.resolve();
      },
    },
  };
}
const healths: DataRootHealth[] = [];
afterEach(async () => {
  await Promise.all(healths.splice(0).map((health) => health.close()));
});

it('keeps one original sample, reports it while fresh and ages a blocked one into unknown', async () => {
  let now = 1000;
  const fake = fakeDisk();
  const health = new DataRootHealth(fake.disk, 100, timing, () => now);
  healths.push(health);
  expect(health.sample()).toBeNull();
  const first = health.refresh();
  expect(health.refresh()).toBe(first);
  expect(fake.calls).toHaveLength(1);
  fake.calls[0]!.resolve({ total: 9000, available: 7000 });
  await first;
  expect(health.sample()).toEqual({ totalBytes: 9000, availableBytes: 7000 });
  const blocked = health.refresh();
  now += 100;
  expect(health.sample()).toEqual({ totalBytes: 9000, availableBytes: 7000 });
  now += 1;
  expect(health.sample()).toBeNull();
  fake.calls[1]!.resolve({ total: 9000, available: 6000 });
  await blocked;
  // The late result counts from its own start, so it is already stale.
  expect(health.sample()).toBeNull();
});

it('forgets the last sample when a read fails, and rejects a clock that moved back', async () => {
  let now = 1000;
  const fake = fakeDisk();
  const health = new DataRootHealth(fake.disk, 100, timing, () => now);
  healths.push(health);
  const first = health.refresh();
  fake.calls[0]!.resolve({ total: 10, available: 5 });
  await first;
  now = 999;
  expect(health.sample()).toBeNull();
  now = 1001;
  const failed = health.refresh();
  fake.calls[1]!.reject(new Error('io'));
  await failed;
  expect(health.sample()).toBeNull();
});

it('samples again on its own timer and close waits for the original before closing the handle', async () => {
  const fake = fakeDisk();
  const health = new DataRootHealth(fake.disk, 100, { periodMs: 10, staleAfterMs: 60_000 });
  health.start();
  await expect.poll(() => fake.calls.length).toBe(1);
  fake.calls[0]!.resolve({ total: 10, available: 5 });
  await expect.poll(() => fake.calls.length).toBe(2);
  const closing = health.close();
  expect(fake.closed()).toBe(0);
  fake.calls[1]!.resolve({ total: 10, available: 4 });
  await closing;
  expect(fake.closed()).toBe(1);
  expect(health.sample()).toEqual({ totalBytes: 10, availableBytes: 5 });
  expect(health.close()).toBe(closing);
});

it('pins a real private root and refuses one that fails the private-root checks', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'beetle-data-root-')));
  try {
    const root = join(parent, 'backend');
    await mkdir(root, { mode: 0o700 });
    const health = await openDataRootHealth(root, 0, { timing });
    healths.push(health);
    await expect.poll(() => health.sample()?.totalBytes ?? 0).toBeGreaterThan(0);
    await chmod(root, 0o755);
    await expect(openDataRootHealth(root, 0)).rejects.toThrow();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

function reader(dataRoot: () => { totalBytes: number; availableBytes: number } | null): InstallationStatusReader {
  return {
    poolUsage: () =>
      Promise.resolve({
        pool: {
          slots: { used: 0, runs: 0, exports: 0, configured: 2, effective: null },
          reservedCpuMillis: 0,
          reservedMemoryBytes: 0,
          poolCpuMillis: null,
          poolMemoryBytes: null,
          queuedRuns: 0,
          queuedExports: 0,
        },
        storage: { chargedBytes: 10, allocationBytes: 1000, reserveBytes: 100 },
      }),
    unfinishedWork: () => Promise.resolve({ runs: 0, exports: 0, uploads: 0, removals: 0 }),
    runQueue: () => Promise.reject(new Error('unused')),
    dataRoot,
  };
}

it('reports backend space from the own sample with no agent, and unknown while it is unknown', async () => {
  const known = await getInstallationStatus({
    reader: reader(() => ({ totalBytes: 9000, availableBytes: 7000 })),
    agent: null,
    nowMs: 1,
  });
  expect(known.agent.state).toBe('disabled');
  expect(known.disk).toMatchObject({
    backendFreeBytes: { status: 'measured', value: 7000 },
    backendTotalBytes: { status: 'measured', value: 9000 },
    stagingFreeBytes: { status: 'unknown', value: null },
  });
  const unknown = await getInstallationStatus({ reader: reader(() => null), agent: null, nowMs: 1 });
  expect(unknown.disk.backendFreeBytes).toEqual({ status: 'unknown', value: null });
});

it('reports the upgrade backup space from the own sample with no agent', async () => {
  const gate = { phase: () => 'open' as const, operationId: () => null, host: () => null };
  const facts = { release: null, floor: null, metadataSchema: 48 };
  const status = await getUpgradeStatus({
    reader: reader(() => ({ totalBytes: 9000, availableBytes: 7000 })),
    agent: null,
    facts,
    gate,
    nowMs: 1,
  });
  expect(status.backup.freeBytes).toEqual({ status: 'measured', value: 7000 });
  const unknown = await getUpgradeStatus({ reader: reader(() => null), agent: null, facts, gate, nowMs: 1 });
  expect(unknown.backup.freeBytes).toEqual({ status: 'unknown', value: null });
});
