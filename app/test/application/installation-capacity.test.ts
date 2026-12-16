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
type Store = 'reachable' | 'unreachable';
type Low = 'reserve' | 'floor';
function reader(facts: PoolUsageFacts, stalled = false, store?: Store, low?: Low): InstallationStatusReader {
  return {
    poolUsage: () => Promise.resolve(facts),
    unfinishedWork: () => Promise.resolve({ runs: 0, exports: 0, uploads: 0, removals: 0 }),
    runQueue: () => Promise.reject(new Error('unused')),
    storageStall: () => (stalled ? 'storage_stalled' : null),
    ...(store ? { storeStatus: () => ({ artefacts: store, checkedAtMs: 9_000 }) } : {}),
    storageLow: () => low ?? null,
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
interface Options {
  ready?: boolean;
  stalled?: boolean;
  store?: Store;
  low?: Low;
  upgrade?: boolean;
}
async function statusAndCapacity(facts: PoolUsageFacts, options: Options) {
  const nowMs = 10_000;
  const agent = options.ready === false ? null : readyBoard(nowMs).snapshot();
  const status = await getInstallationStatus({
    reader: reader(facts, options.stalled, options.store, options.low),
    agent,
    nowMs,
  });
  return { status, capacity: installationCapacity(status, options.upgrade ?? false) };
}
async function capacity(facts: PoolUsageFacts, options: Options) {
  return (await statusAndCapacity(facts, options)).capacity;
}

it('accepts with free slots only beside a ready agent, a known effective count and an empty queue', async () => {
  expect(await capacity(usage(1, 2, 0), {})).toEqual({ accepting: true, reason: null, slots: 'free' });
  expect(await capacity(usage(2, 2, 0), {})).toEqual({ accepting: true, reason: null, slots: 'full' });
  expect(await capacity(usage(0, 2, 1), {})).toEqual({ accepting: true, reason: null, slots: 'full' });
  expect(await capacity(usage(0, null, 0), {})).toEqual({ accepting: true, reason: null, slots: 'unknown' });
});

it('names the first refusal in order: upgrade, storage stall, unreachable store, then the agent', async () => {
  const free = usage(0, 2, 0);
  expect(await capacity(free, { upgrade: true, stalled: true, store: 'unreachable', ready: false })).toEqual({
    accepting: false,
    reason: 'upgrade_pending',
    slots: 'unknown',
  });
  expect(await capacity(free, { stalled: true, store: 'unreachable', ready: false })).toMatchObject({
    reason: 'storage_stalled',
  });
  expect(await capacity(free, { store: 'unreachable', ready: false })).toEqual({
    accepting: false,
    reason: 'object_store_unreachable',
    slots: 'unknown',
  });
  expect(await capacity(free, { store: 'unreachable' })).toEqual({
    accepting: false,
    reason: 'object_store_unreachable',
    slots: 'free',
  });
  expect(await capacity(free, { stalled: true, ready: false })).toMatchObject({ reason: 'storage_stalled' });
  expect(await capacity(free, { stalled: true })).toEqual({
    accepting: false,
    reason: 'storage_stalled',
    slots: 'free',
  });
  expect(await capacity(free, { ready: false })).toEqual({
    accepting: false,
    reason: 'agent_unavailable',
    slots: 'unknown',
  });
});

it('names the store exactly while the same status read reports it unreachable', async () => {
  const free = usage(0, 2, 0);
  for (const store of [undefined, 'reachable', 'unreachable'] as const) {
    const { status, capacity: value } = await statusAndCapacity(free, store ? { store } : {});
    const unreachable = status.storeStatus?.artefacts === 'unreachable';
    expect(value.reason === 'object_store_unreachable').toBe(unreachable);
    expect(value.accepting).toBe(!unreachable);
  }
});

it('carries only the three closed fields, whatever the status holds', async () => {
  const value = await capacity(usage(1, 2, 0), {});
  expect(Object.keys(value).sort()).toEqual(['accepting', 'reason', 'slots']);
  expect(validateApi('InstallationCapacity', { ...value, queuedRuns: 0 }).ok).toBe(false);
  expect(JSON.stringify(value)).not.toMatch(/sha256|[0-9]/);
});

it('names low space after a stall and before an unreachable store, from the same status read (decision 053)', async () => {
  const free = usage(0, 2, 0);
  expect(await capacity(free, { upgrade: true, low: 'floor' })).toMatchObject({ reason: 'upgrade_pending' });
  expect(await capacity(free, { stalled: true, low: 'floor', store: 'unreachable' })).toMatchObject({
    reason: 'storage_stalled',
  });
  for (const low of ['reserve', 'floor'] as const) {
    const { status, capacity: value } = await statusAndCapacity(free, { low, store: 'unreachable', ready: false });
    expect(status.storageLow).toBe(low);
    expect(value).toEqual({ accepting: false, reason: 'storage_low', slots: 'unknown' });
  }
  const { status, capacity: value } = await statusAndCapacity(free, {});
  expect(status.storageLow).toBeUndefined();
  expect(value.accepting).toBe(true);
});
