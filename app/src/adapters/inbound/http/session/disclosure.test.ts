import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ApiError } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { authPath, fixture, host, origin, organizationsPath } from './test-fixture.js';
import type { LocalSessionOptions } from './index.js';
import { loopbackPeer } from './disclosure.js';
import { createApiServer, OriginRefusal } from '../api-errors.js';

const servers: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });
function setup(options: Partial<LocalSessionOptions> = {}) {
  const value = fixture(options); servers.push(value.server); return value;
}
async function refusal(server: FastifyInstance, remoteAddress: string, headers: Record<string, string> = {}) {
  const response = await server.inject({ url: `${authPath}session`, remoteAddress, headers: { host: 'localhost:43127', ...headers } });
  expect(response.statusCode).toBe(403);
  expect(response.headers['cache-control']).toBe('no-store');
  const body = response.json<ApiError>();
  expect(validateApi('ApiError', body).ok).toBe(true);
  expect(body).toMatchObject({ code: 'forbidden', message: 'Access denied' });
  return body.allowedOrigin;
}

describe('loopback peer', () => {
  it('admits 127.0.0.0/8, ::1 and IPv4-mapped 127.x only', () => {
    for (const address of ['127.0.0.1', '127.255.3.9', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::FFFF:127.1.2.3', '::ffff:7f00:1'])
      expect(loopbackPeer(address)).toBe(true);
    for (const address of [undefined, '', 'localhost', '0.0.0.0', '::', '128.0.0.1', '10.0.0.1', '172.18.0.2', '192.168.1.20',
      '::2', '::127.0.0.1', '::ffff:10.0.0.1', 'fe80::1', '2001:db8::1', '127.0.0.1:43127', ' 127.0.0.1'])
      expect(loopbackPeer(address)).toBe(false);
  });
});

describe('allowed origin on a Host/Origin refusal', () => {
  it('names the origin to loopback peers over IPv4, IPv6 and IPv4-mapped IPv6', async () => {
    const { server } = setup();
    for (const peer of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1'])
      expect(await refusal(server, peer)).toBe(origin);
    expect(await refusal(server, '127.0.0.1', { host, origin: 'http://foreign.invalid' })).toBe(origin);
    expect(await refusal(server, '::1', { host, 'sec-fetch-site': 'cross-site' })).toBe(origin);
  });

  it('keeps the bare refusal for remote peers', async () => {
    const { server } = setup();
    for (const peer of ['192.168.1.20', '10.0.0.7', '172.18.0.3', '::ffff:10.0.0.1', 'fe80::1', '2001:db8::7'])
      expect(await refusal(server, peer)).toBeUndefined();
  });

  it('cannot be granted by forwarding headers, and any forwarding header withholds it', async () => {
    const { server } = setup();
    const spoofs = [
      { 'x-forwarded-for': '127.0.0.1' }, { forwarded: 'for=127.0.0.1' }, { forwarded: 'for="[::1]"' },
      { 'x-real-ip': '::1' }, { via: '1.1 localhost' }, { 'x-forwarded-host': host },
    ];
    for (const headers of spoofs) {
      expect(await refusal(server, '192.168.1.20', headers)).toBeUndefined();
      expect(await refusal(server, '127.0.0.1', headers)).toBeUndefined();
    }
    expect(await refusal(server, '192.168.1.20', { origin })).toBeUndefined();
    expect(await refusal(server, '192.168.1.20', { host: 'localhost' })).toBeUndefined();
  });

  it('trusts the topology behind the bundled proxy, never its peer address or headers', async () => {
    const { server } = setup({ ingress: 'loopback-proxy' });
    expect(await refusal(server, '172.18.0.3')).toBe(origin);
    expect(await refusal(server, '172.18.0.3', { 'x-forwarded-for': '203.0.113.9' })).toBeUndefined();
    expect(() => setup({ ingress: 'proxy' as never })).toThrow('Invalid session ingress');
  });

  it('never names a network origin, whatever the peer or ingress', async () => {
    const network = { externalOrigin: 'https://beetle.example', access: 'network' } as const;
    for (const ingress of ['socket', 'loopback-proxy'] as const) {
      const { server } = setup({ ...network, ingress });
      expect(await refusal(server, '127.0.0.1')).toBeUndefined();
      expect(await refusal(server, '::1', { host: 'beetle.example', origin: 'https://foreign.invalid' })).toBeUndefined();
    }
  });

  it('adds nothing to other refusals from a loopback peer', async () => {
    const { server, paired } = setup();
    const { headers } = await paired();
    const response = await server.inject({ method: 'POST', url: organizationsPath, remoteAddress: '127.0.0.1',
      headers: { ...headers, 'x-beetle-csrf': 'C'.repeat(43), 'content-type': 'application/json' }, payload: '{}' });
    expect(response.statusCode).toBe(403); expect(response.json<ApiError>().allowedOrigin).toBeUndefined();
    const pairing = await server.inject({ method: 'POST', url: `${authPath}pair`, remoteAddress: '127.0.0.1',
      headers: { host, origin, 'content-type': 'text/plain', 'x-beetle-pair': '1' }, payload: '{}' });
    expect(pairing.statusCode).toBe(403); expect(pairing.json<ApiError>().allowedOrigin).toBeUndefined();
  });

  it('emits only a schema-valid loopback origin from the error mapper', async () => {
    const server = createApiServer(); servers.push(server);
    server.get('/named', async () => { throw new OriginRefusal('http://[::1]:4567'); });
    server.get('/foreign', async () => { throw new OriginRefusal('https://beetle.example'); });
    expect((await server.inject({ url: '/named' })).json<ApiError>().allowedOrigin).toBe('http://[::1]:4567');
    const foreign = await server.inject({ url: '/foreign' });
    expect(foreign.statusCode).toBe(403); expect(foreign.json<ApiError>().allowedOrigin).toBeUndefined();
  });
});
