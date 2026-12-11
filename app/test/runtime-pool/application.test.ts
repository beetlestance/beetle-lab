import { expect, it, vi } from 'vitest';
import type { CapacityPolicyReply } from '@beetle/contracts';
import type { RuntimePoolRequest } from '@beetle/contracts/api';
import { requestRuntimePool } from '../../src/application/runtime-pool/index.js';
import { resolveEffectiveSettings } from '../../src/domain/settings/index.js';
import type { RuntimePoolAgent, RuntimePoolResult } from '../../src/ports/runtime-pool.js';
import type { SettingsReader, SettingsView } from '../../src/ports/settings-reader.js';
import { settingsFixture, uuid } from '../domain/fixtures.js';

const installation = { kind: 'installation' as const };
function reader(): { settings: SettingsReader; pool: { cpuMillis: number; memoryBytes: number } } {
  const { chain, runtime } = settingsFixture();
  const view = JSON.parse(
    JSON.stringify({ ...chain.installation, effective: resolveEffectiveSettings({ scope: installation, chain: { installation: chain.installation }, runtime }) }),
  ) as SettingsView;
  return {
    settings: { getSettings: vi.fn(async () => view), getSettingsIdentity: vi.fn() } as unknown as SettingsReader,
    pool: { cpuMillis: chain.installation.values.pool.cpuMillis, memoryBytes: chain.installation.values.pool.memoryBytes },
  };
}
const requestId = uuid(41);
function request(pool: { cpuMillis: number; memoryBytes: number }, version = 3): RuntimePoolRequest {
  return { scope: installation, requestId: requestId.toUpperCase(), expectedVersion: version, pool };
}
function reply(state: 'adopted' | 'pending' | 'refused', pool: { cpuMillis: number; memoryBytes: number }): CapacityPolicyReply {
  const receipt = {
    requestId,
    version: 4,
    pool,
    state,
    ...(state === 'refused' ? { reason: 'above_limit' as const } : {}),
    requestedAtMs: Date.UTC(2026, 0, 1),
    ...(state === 'pending' ? {} : { decidedAtMs: Date.UTC(2026, 0, 1, 0, 0, 1) }),
  };
  return { receipt, status: { version: 4, baseline: pool, adopted: pool, latest: receipt } };
}
const agent = (result: RuntimePoolResult): RuntimePoolAgent & { request: ReturnType<typeof vi.fn> } => ({
  request: vi.fn(async () => result),
});

it('forwards a lowercased, versioned request and maps the agent receipt to the public reply', async () => {
  const { settings, pool } = reader();
  const wanted = { cpuMillis: pool.cpuMillis * 2, memoryBytes: pool.memoryBytes * 2 };
  const fake = agent({ ok: true, value: reply('adopted', wanted) });
  const result = await requestRuntimePool({ request: request(wanted), settings, agent: fake });
  expect(fake.request).toHaveBeenCalledWith({ requestId, expectedVersion: 3, pool: wanted });
  expect(result).toEqual({
    scope: installation,
    receipt: {
      requestId,
      version: 4,
      pool: wanted,
      state: 'adopted',
      reason: null,
      requestedAt: '2026-01-01T00:00:00.000Z',
      decidedAt: '2026-01-01T00:00:01.000Z',
    },
    policy: expect.objectContaining({ version: 4, installed: wanted, adopted: wanted }),
  });
  const refused = await requestRuntimePool({
    request: request(wanted),
    settings,
    agent: agent({ ok: true, value: reply('refused', wanted) }),
  });
  expect(refused.receipt).toMatchObject({ state: 'refused', reason: 'above_limit' });
});

it('refuses below the saved shared pool before calling the agent', async () => {
  const { settings, pool } = reader();
  const fake = agent({ ok: true, value: reply('adopted', pool) });
  const below = { cpuMillis: pool.cpuMillis - 1, memoryBytes: pool.memoryBytes };
  await expect(requestRuntimePool({ request: request(below), settings, agent: fake })).rejects.toMatchObject({
    code: 'invalid_value',
  });
  expect(fake.request).not.toHaveBeenCalled();
});

it('maps a missing agent, an unobserved authority and agent failures honestly', async () => {
  const { settings, pool } = reader();
  const input = (value: RuntimePoolAgent | null) => ({ request: request(pool), settings, agent: value });
  await expect(requestRuntimePool(input(null))).rejects.toMatchObject({ code: 'capacity_unavailable' });
  await expect(requestRuntimePool(input(agent({ ok: false, error: { kind: 'unavailable' } })))).rejects.toMatchObject({
    code: 'capacity_unavailable',
  });
  await expect(
    requestRuntimePool(input(agent({ ok: false, error: { kind: 'response', status: 409 } }))),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    requestRuntimePool(input(agent({ ok: false, error: { kind: 'response', status: 503 } }))),
  ).rejects.toMatchObject({ code: 'capacity_unavailable' });
  const malformed = { ...request(pool), extra: true } as unknown as RuntimePoolRequest;
  await expect(requestRuntimePool({ request: malformed, settings, agent: null })).rejects.toMatchObject({
    code: 'invalid_value',
  });
});
