import { afterEach, expect, it, vi } from 'vitest';
import { cleanupAccess } from '../../src/cleanup-access/index.js';
import { fixture, post } from './fixtures.js';
const f = fixture();
afterEach(() => vi.restoreAllMocks());
function lines(write: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return write.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.includes('"retirement_failed"'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

it('names the cause of a refused tick that the backend will retry as transport', async () => {
  const e = await f.http();
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const fence = cleanupAccess(e.owner.retirements).reserve(e.request);
  try {
    await fence.drain();
    const response = await post(e.origin, e.path, e.headers, e.request).result;
    expect(response.status).toBe(429);
  } finally {
    fence.release();
  }
  expect(lines(write)).toEqual([
    {
      component: 'agent',
      event: 'retirement_failed',
      attemptId: e.request.attemptId,
      error: 'RetirementPipelineError',
      code: 'capacity',
      status: 429,
    },
  ]);
});

it('names the failed pipeline step without message text or paths', async () => {
  const e = await f.http(16, (ports) => ({
    ...ports,
    inventory: {
      ...ports.inventory,
      open: async () => {
        throw Error('/private/path must not be reported');
      },
    },
  }));
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const response = await post(e.origin, e.path, e.headers, e.request).result;
  expect(response.status).toBe(503);
  expect(JSON.parse(response.body)).toMatchObject({ reason: 'execution_lost', retry: 'transport' });
  const reported = lines(write);
  expect(reported).toEqual([
    {
      component: 'agent',
      event: 'retirement_failed',
      attemptId: e.request.attemptId,
      error: 'RetirementPipelineError',
      code: 'unavailable',
      stage: 'inventory_io',
      status: 503,
    },
  ]);
  expect(JSON.stringify(reported)).not.toContain('private');
  expect(e.effects).toHaveLength(0);
});
