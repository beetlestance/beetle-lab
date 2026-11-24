import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validate } from '@beetle/contracts';
import type { AdmissionCommand, CapacityPolicyValue, PoolConfiguration } from '../../src/admission/index.js';
import { createEngineCatalog } from '../../src/catalog/index.js';
import { CapabilityView } from '../../src/bootstrap/capabilities.js';
import { CapacityPolicyService } from '../../src/bootstrap/capacity-policy.js';
import { configuration } from '../admission/fixtures.js';
import { registration } from '../catalog/fixtures.js';
import { setup, settle } from '../observation/publisher-fixtures.js';

const owners: ReturnType<typeof setup>[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  try {
    await Promise.all(owners.splice(0).map((f) => f.publisher.close()));
  } finally {
    vi.useRealTimers();
  }
});
const pool = (cpuMillis: number) => ({ cpuMillis, memoryBytes: 4000 });
function value(config: PoolConfiguration, pending = false, version = 0): CapacityPolicyValue {
  const adopted = pool(config.pool.cpuMillis);
  return { policy: { version, baseline: pool(4000), adopted }, configuration: config, pending };
}

it('publishes the adopted pool, its receipt status and a digest that follows the live configuration', async () => {
  const f = setup();
  owners.push(f);
  f.publisher.start();
  await settle();
  let current = configuration();
  let status = value(current).policy;
  const view = new CapabilityView({
    journalAuthority: '33333333-3333-4333-8333-333333333333',
    configuration: () => current,
    policy: () => status,
    catalog: createEngineCatalog([registration()]),
    published: () => f.publisher.snapshot(),
    wallNow: () => f.clock.wall,
  });
  const before = await view.capabilities();
  expect(validate('Capabilities', before).ok).toBe(true);
  expect(before.capacityPolicy).toEqual({ version: 0, baseline: pool(4000), adopted: pool(4000) });
  current = { ...current, pool: { ...current.pool, cpuMillis: 4500 } };
  status = value(current, false, 1).policy;
  const after = await view.capabilities();
  expect(validate('Capabilities', after).ok).toBe(true);
  expect(after.capacityPolicy?.adopted.cpuMillis).toBe(4500);
  expect(after.observation.policyDigest).not.toBe(before.observation.policyDigest);
  expect(after.observation.pool.cpuMillis).toBeGreaterThanOrEqual(before.observation.pool.cpuMillis);
});

it('mirrors journal decisions, polls only while a lowering is pending and stops on close', async () => {
  const installed = configuration();
  const lowered = { ...installed, pool: { ...installed.pool, cpuMillis: 4000 } };
  const replies: CapacityPolicyValue[] = [value(installed)];
  const admission = vi.fn(async (input: AdmissionCommand) => {
    if (input.kind !== 'capacityPolicy') throw new Error('unexpected');
    const next = replies.shift() ?? value(lowered, false, 2);
    return input.request ? { ...next, receipt: { requestId: input.request.requestId, version: 2, pool: pool(4000), state: 'pending' as const, requestedAtMs: input.now } } : next;
  });
  const service = await CapacityPolicyService.open(admission, () => 100_000, 1000);
  expect(service.configuration()).toBe(installed);
  await vi.advanceTimersByTimeAsync(5000);
  expect(admission).toHaveBeenCalledTimes(1);
  replies.push(value(installed, true, 2));
  const reply = await service.request({ requestId: '11111111-1111-4111-8111-111111111111', expectedVersion: 1, pool: pool(4000) });
  expect(reply.receipt.state).toBe('pending');
  expect(service.status().version).toBe(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(admission).toHaveBeenCalledTimes(3);
  expect(service.configuration()).toBe(lowered);
  await vi.advanceTimersByTimeAsync(5000);
  expect(admission).toHaveBeenCalledTimes(3);
  await service.close();
  await expect(service.request({ requestId: '22222222-2222-4222-8222-222222222222', expectedVersion: 2, pool: pool(4000) })).rejects.toMatchObject({ status: 503 });
});
