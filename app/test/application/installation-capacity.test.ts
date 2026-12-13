import { expect, it } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import {
  AgentStatusBoard,
  getInstallationStatus,
  installationCapacity,
} from '../../src/application/installation-status/index.js';
import type { InstallationStatusReader, PoolUsageFacts } from '../../src/ports/installation-status.js';

const digest = `sha256:${'a'.repeat(64)}`;
function usage(used: number, effective: number | null, queuedRuns: number): PoolUsageFacts {
  return {
    pool: {
      slots: { used, runs: used, exports: 0, configured: 4, effective },
      reservedCpuMillis: 500,
      reservedMemoryBytes: 1024,
      poolCpuMillis: 4000,
      poolMemoryBytes: 8192,
      queuedRuns,
      queuedExports: 0,
    },
    storage: { chargedBytes: 10, allocationBytes: 1000, reserveBytes: 100 },
  };
}
function reader(facts: PoolUsageFacts, stalled = false): InstallationStatusReader {
  return {
    poolUsage: () => Promise.resolve(facts),
    unfinishedWork: () => Promise.resolve({ runs: 0, exports: 0, uploads: 0, removals: 0 }),
    runQueue: () => Promise.reject(new Error('unused')),
    storageStall: () => (stalled ? 'storage_stalled' : null),
  };
}
function readyBoard(nowMs: number): AgentStatusBoard {
  const board = new AgentStatusBoard([{ profileId: 'standard', imageDigest: digest }]);
  board.record({
    kind: 'ready',
    checkedAtMs: nowMs,
    facts: {
      observedAtMs: nowMs,
      daemon: { cpuMillis: 8000, memoryBytes: 16384 },
      stagingFreeBytes: 5000,
      backendDisk: { totalBytes: 9000, availableBytes: 7000 },
      imageDigests: [digest],
    },
  });
  return board;
}
async function capacity(facts: PoolUsageFacts, options: { ready?: boolean; stalled?: boolean; upgrade?: boolean }) {
  const nowMs = 10_000;
  const agent = options.ready === false ? null : readyBoard(nowMs).snapshot();
  const status = await getInstallationStatus({ reader: reader(facts, options.stalled), agent, nowMs });
  return installationCapacity(status, options.upgrade ?? false);
}

it('accepts with free slots only beside a ready agent, a known effective count and an empty queue', async () => {
  expect(await capacity(usage(1, 2, 0), {})).toEqual({ accepting: true, reason: null, slots: 'free' });
  expect(await capacity(usage(2, 2, 0), {})).toEqual({ accepting: true, reason: null, slots: 'full' });
  expect(await capacity(usage(0, 2, 1), {})).toEqual({ accepting: true, reason: null, slots: 'full' });
  expect(await capacity(usage(0, null, 0), {})).toEqual({ accepting: true, reason: null, slots: 'unknown' });
});

it('names the first refusal in order: upgrade, then storage stall, then the agent', async () => {
  const free = usage(0, 2, 0);
  expect(await capacity(free, { upgrade: true, stalled: true, ready: false })).toEqual({
    accepting: false,
    reason: 'upgrade_pending',
    slots: 'unknown',
  });
  expect(await capacity(free, { stalled: true, ready: false })).toMatchObject({ reason: 'storage_stalled' });
  expect(await capacity(free, { stalled: true })).toEqual({ accepting: false, reason: 'storage_stalled', slots: 'free' });
  expect(await capacity(free, { ready: false })).toEqual({
    accepting: false,
    reason: 'agent_unavailable',
    slots: 'unknown',
  });
});

it('carries only the three closed fields, whatever the status holds', async () => {
  const value = await capacity(usage(1, 2, 0), {});
  expect(Object.keys(value).sort()).toEqual(['accepting', 'reason', 'slots']);
  expect(validateApi('InstallationCapacity', { ...value, queuedRuns: 0 }).ok).toBe(false);
  expect(JSON.stringify(value)).not.toMatch(/sha256|[0-9]/);
});
