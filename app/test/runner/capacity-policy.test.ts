import { expect, it } from 'vitest';
import type { CapacityPolicyChange, CapacityPolicyReply } from '@beetle/contracts';
import { createRunnerGateway } from '../../src/adapters/outbound/runner/index.js';
import { identity, loopback, send } from './fixtures.js';

const change: CapacityPolicyChange = {
  requestId: '11111111-1111-4111-8111-111111111111',
  expectedVersion: 0,
  pool: { cpuMillis: 4000, memoryBytes: 4 * 1024 ** 3 },
};
function reply(requestId = change.requestId): CapacityPolicyReply {
  const receipt = { requestId, version: 1, pool: change.pool, state: 'adopted' as const, requestedAtMs: 1, decidedAtMs: 1 };
  return { receipt, status: { version: 1, baseline: change.pool, adopted: change.pool, latest: receipt } };
}

it('sends the capacity policy PUT with bearer and journal authority and binds the receipt to the request', async () => {
  const seen: Array<{ method: string | undefined; url: string | undefined; authority: string | string[] | undefined; body: string }> = [];
  let answer: { value: unknown; status: number } = { value: reply(), status: 200 };
  const server = await loopback((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      if (seen.length >= 4) return void response.destroy();
      seen.push({ method: request.method, url: request.url, authority: request.headers['x-beetle-journal-authority'], body });
      send(response, answer.value, answer.status);
    });
  });
  const gateway = createRunnerGateway(server.loaded);
  try {
    const ok = await gateway.capacityPolicy(identity.journalAuthority, change);
    expect(ok).toEqual({ ok: true, value: reply() });
    expect(seen[0]).toMatchObject({ method: 'PUT', url: '/runner/v1/capacity-policy', authority: identity.journalAuthority });
    expect(JSON.parse(seen[0]!.body)).toEqual(change);
    answer = { value: reply('22222222-2222-4222-8222-222222222222'), status: 200 };
    expect(await gateway.capacityPolicy(identity.journalAuthority, change)).toMatchObject({ ok: false, error: { kind: 'response' } });
    answer = { value: { error: 'conflicting_digest' }, status: 409 };
    expect(await gateway.capacityPolicy(identity.journalAuthority, change)).toEqual({
      ok: false,
      error: { kind: 'response', status: 409 },
    });
    expect(await gateway.capacityPolicy('NOT-A-UUID', change)).toEqual({ ok: false, error: { kind: 'request' } });
    expect(seen).toHaveLength(3);
  } finally {
    await gateway.close();
    await server.close();
  }
});
