import { expect, it } from 'vitest';
import {
  adoptPending,
  baselineDigest,
  decideChange,
  effectiveConfiguration,
  policyLimit,
  policyStatus,
  POLICY_OBSERVATION_MS,
  POLICY_RECEIPTS,
  PolicyConflict,
  reconcileBaseline,
} from '../../src/admission/index.js';
import type { CapacityPolicyChange, PolicyRecord } from '../../src/admission/index.js';
import { configuration, now, observation } from './fixtures.js';

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const change = (n: number, cpuMillis: number, memoryBytes: number, expectedVersion = 0): CapacityPolicyChange => ({
  requestId: id(n),
  expectedVersion,
  pool: { cpuMillis, memoryBytes },
});
const limit = { cpuMillis: 4800, memoryBytes: 4800 };
const context = (idle = false) => ({ configuration: configuration(), limit, idle, now });
const fresh = (): PolicyRecord => reconcileBaseline(null, configuration(), now);

it('starts from the installed pool and grows at once, never past the measured limit', () => {
  const record = fresh();
  expect(record).toMatchObject({ version: 0, adopted: { cpuMillis: 4000, memoryBytes: 4000 }, receipts: [] });
  const grown = decideChange(record, change(1, 4800, 4800), context());
  expect(grown.receipt).toMatchObject({ state: 'adopted', version: 1, decidedAtMs: now });
  expect(effectiveConfiguration(configuration(), grown.record).pool).toMatchObject({ cpuMillis: 4800, memoryBytes: 4800, pids: 40 });
  expect(decideChange(record, change(2, 4801, 4000), context()).receipt).toMatchObject({ state: 'refused', reason: 'above_limit' });
  expect(decideChange(record, change(3, 3999, 4000), context()).receipt).toMatchObject({ state: 'refused', reason: 'below_run_ceiling' });
  expect(decideChange(record, change(4, 4000, 4000, 7), context()).receipt).toMatchObject({ state: 'refused', reason: 'version_conflict' });
  const unknown = decideChange(record, change(5, 4000, 4000), { ...context(), limit: null });
  expect(unknown.receipt).toMatchObject({ state: 'refused', reason: 'capacity_unknown' });
  expect(unknown.record.version).toBe(0);
  expect(unknown.record.adopted).toEqual(record.adopted);
});

it('defers any lowering until nothing is charged and lets a newer request supersede it', () => {
  const grown = decideChange(fresh(), change(1, 4800, 4800), context()).record;
  const lower = decideChange(grown, change(2, 4000, 4800, 1), context(false));
  expect(lower.receipt).toMatchObject({ state: 'pending', version: 2 });
  expect(lower.record.adopted).toEqual({ cpuMillis: 4800, memoryBytes: 4800 });
  expect(adoptPending(lower.record, false, now + 1)).toBe(lower.record);
  const adopted = adoptPending(lower.record, true, now + 2);
  expect(adopted.adopted).toEqual({ cpuMillis: 4000, memoryBytes: 4800 });
  expect(policyStatus(adopted).latest).toMatchObject({ state: 'adopted', decidedAtMs: now + 2 });
  const superseding = decideChange(lower.record, change(3, 4800, 4000, 2), context(false));
  expect(superseding.record.receipts.find((item) => item.requestId === id(2))).toMatchObject({ state: 'refused', reason: 'superseded' });
  expect(decideChange(grown, change(4, 4000, 4000, 1), context(true)).receipt.state).toBe('adopted');
});

it('replays a requestId exactly and refuses a reused one with a different body', () => {
  const first = decideChange(fresh(), change(1, 4800, 4800), context());
  expect(decideChange(first.record, change(1, 4800, 4800), context())).toEqual(first);
  expect(() => decideChange(first.record, change(1, 4700, 4800), context())).toThrow(PolicyConflict);
});

it('keeps a bounded receipt history without dropping a pending request', () => {
  let record = decideChange(fresh(), change(1, 4800, 4800), context()).record;
  record = decideChange(record, change(2, 4000, 4000, 1), context(false)).record;
  for (let n = 3; n < POLICY_RECEIPTS + 10; n++) record = decideChange(record, change(n, 4000, 4000, 0), context()).record;
  expect(record.receipts).toHaveLength(POLICY_RECEIPTS);
  expect(record.receipts.some((item) => item.requestId === id(2) && item.state === 'pending')).toBe(true);
});

it('restarts from a changed installed baseline and refuses its pending request', () => {
  const grown = decideChange(fresh(), change(1, 4800, 4800), context()).record;
  expect(reconcileBaseline(grown, configuration(), now)).toBe(grown);
  const pending = decideChange(grown, change(2, 4000, 4000, 1), context()).record;
  const installed = configuration();
  installed.pool.cpuMillis = 4500;
  expect(baselineDigest(installed)).not.toBe(baselineDigest(configuration()));
  const reset = reconcileBaseline(pending, installed, now + 5);
  expect(reset).toMatchObject({ version: 3, baseline: { cpuMillis: 4500 }, adopted: { cpuMillis: 4500, memoryBytes: 4000 } });
  expect(reset.receipts.at(-1)).toMatchObject({ state: 'refused', reason: 'baseline_changed', decidedAtMs: now + 5 });
});

it('measures the limit only from a fresh Docker sample, minus reserve and headroom', () => {
  const docker = observation();
  docker.capacityProvenance = { ...docker.capacityProvenance, cpuMillis: 'docker-info', memoryBytes: 'docker-info' };
  expect(policyLimit(docker, configuration(), now)).toEqual({ cpuMillis: 4800, memoryBytes: 4800 });
  expect(policyLimit(docker, configuration(), now + POLICY_OBSERVATION_MS + 1)).toBeNull();
  expect(policyLimit(docker, configuration(), now - 1)).toBeNull();
  expect(policyLimit(observation(), configuration(), now)).toBeNull();
  expect(policyLimit({ ...docker, status: 'unknown' } as never, configuration(), now)).toBeNull();
  expect(policyLimit(null, configuration(), now)).toBeNull();
});
