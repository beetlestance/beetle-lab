import { afterEach, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CapacityPolicyChange, CapacityPolicyReply } from '@beetle/contracts';
import { validate } from '@beetle/contracts';
import type { AgentHttpOptions } from '../../src/transport/index.js';
import { AgentHttpError, createAgentServer } from '../../src/transport/index.js';
import { credential } from './fixtures.js';

const authority = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const url = '/runner/v1/capacity-policy';
const change: CapacityPolicyChange = {
  requestId: '11111111-1111-4111-8111-111111111111',
  expectedVersion: 0,
  pool: { cpuMillis: 4000, memoryBytes: 4_000_000_000 },
};
const reply = (requestId = change.requestId): CapacityPolicyReply => {
  const receipt = { requestId, version: 1, pool: change.pool, state: 'adopted' as const, requestedAtMs: 1, decidedAtMs: 1 };
  return { receipt, status: { version: 1, baseline: change.pool, adopted: change.pool, latest: receipt } };
};
const servers: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
function server(capacityPolicy?: AgentHttpOptions['capacityPolicy']): FastifyInstance {
  const unused = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const options = {
    credential,
    journalAuthority: authority,
    installation: { cancelExportOriginal: unused, enqueueExport: unused, enqueue: unused },
    journal: { get: unused, readEvents: unused, acknowledge: unused },
    capabilities: unused,
    ...(capacityPolicy ? { capacityPolicy } : {}),
  } as unknown as AgentHttpOptions;
  const value = createAgentServer(options);
  servers.push(value);
  return value;
}
const headers = { authorization: `Bearer ${credential}`, 'x-beetle-journal-authority': authority };

it('decides a live pool change under the bearer and journal authority and returns the bound receipt', async () => {
  const service = vi.fn(async () => reply());
  const response = await server(service).inject({ method: 'PUT', url, headers, payload: change });
  expect(response.statusCode).toBe(200);
  expect(validate('CapacityPolicyReply', response.json()).ok).toBe(true);
  expect(service).toHaveBeenCalledWith(change);
});

it('refuses missing credentials, missing or foreign authority and malformed bodies before the service', async () => {
  const service = vi.fn(async () => reply());
  const app = server(service);
  const { authorization: _token, ...anonymous } = headers;
  void _token;
  expect((await app.inject({ method: 'PUT', url, headers: anonymous, payload: change })).statusCode).toBe(401);
  const { 'x-beetle-journal-authority': _authority, ...unbound } = headers;
  void _authority;
  expect((await app.inject({ method: 'PUT', url, headers: unbound, payload: change })).statusCode).toBe(400);
  const foreign = { ...headers, 'x-beetle-journal-authority': '00000000-0000-4000-8000-000000000001' };
  const mismatch = await app.inject({ method: 'PUT', url, headers: foreign, payload: change });
  expect(mismatch.statusCode).toBe(409);
  const malformed = { ...change, pool: { ...change.pool, pids: 1 } };
  expect((await app.inject({ method: 'PUT', url, headers, payload: malformed })).statusCode).toBe(400);
  expect(service).not.toHaveBeenCalled();
});

it('reports unavailable without a policy owner and passes a receipt conflict through', async () => {
  expect((await server().inject({ method: 'PUT', url, headers, payload: change })).statusCode).toBe(503);
  const conflict = server(async () => {
    throw new AgentHttpError(409, 'conflicting_digest');
  });
  expect((await conflict.inject({ method: 'PUT', url, headers, payload: change })).statusCode).toBe(409);
  const foreignReceipt = server(async () => reply('22222222-2222-4222-8222-222222222222'));
  expect((await foreignReceipt.inject({ method: 'PUT', url, headers, payload: change })).statusCode).toBe(500);
});
