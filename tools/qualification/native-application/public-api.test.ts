import { expect, it, vi } from 'vitest';
import type { ApiClient, Run } from '@beetle/contracts/api';
import { SETTLEMENT_DEADLINE_MS, finished, settlementPolls } from './public-api.js';

it('derives the settlement poll cap from the deadline and keeps the default at 180 polls', () => {
  expect(SETTLEMENT_DEADLINE_MS).toBe(60_000);
  expect(settlementPolls(SETTLEMENT_DEADLINE_MS)).toBe(180);
  expect(settlementPolls(120_000)).toBe(360);
  expect(settlementPolls(1)).toBe(1);
});

const queued = { id: 'run', scope: { organizationId: 'org', workspaceId: 'ws' } } as unknown as Run;
function runningApi() {
  const getRun = vi.fn(async () => ({ ok: true as const, value: { state: 'running' } }));
  return { api: { getRun } as unknown as ApiClient, getRun };
}

it('gives up after the derived poll cap when the run never settles', async () => {
  vi.useFakeTimers();
  try {
    const { api, getRun } = runningApi();
    const settled = finished(api, queued, 200, 1000).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await settled).toEqual(new Error('Public run did not reach verified terminal settlement'));
    expect(getRun).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('rejects a non-positive or fractional deadline before polling', async () => {
  const { api, getRun } = runningApi();
  for (const deadline of [0, -1, 1.5, Number.NaN]) await expect(finished(api, queued, 200, deadline)).rejects.toThrow();
  expect(getRun).not.toHaveBeenCalled();
});
