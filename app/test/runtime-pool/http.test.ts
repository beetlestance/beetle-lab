import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { client, runFixture } from '../bootstrap/run-fixture.js';

const fixture = runFixture();
const body = () => ({
  scope: { kind: 'installation' as const },
  requestId: randomUUID(),
  expectedVersion: 0,
  pool: { cpuMillis: 64_000, memoryBytes: 64 * 1024 ** 3 },
});

it('refuses a runtime pool request without a paired session', async () => {
  const opened = await fixture.open();
  const response = await opened.app.server.inject({
    method: 'POST',
    url: '/api/v2/installation/runtime-pool',
    payload: body(),
  });
  expect(response.statusCode).toBe(403);
});

it('says capacity is unavailable when this backend has no agent runtime', async () => {
  const opened = await fixture.open();
  const { api } = await client(opened.app);
  const result = await api.requestRuntimePool({ body: body() });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toMatchObject({ kind: 'protocol', protocol: { code: 'capacity_unavailable' } });
});
