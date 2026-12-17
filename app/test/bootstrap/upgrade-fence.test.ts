import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { apiOperations } from '@beetle/contracts/api';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import {
  installedRelease,
  protectUpgrade,
  releaseName,
  upgradeFacts,
  upgradeDrainExchanges,
  upgradeFenced,
  upgradeFenceExchanges,
} from '../../src/bootstrap/upgrade-fence.js';

const operation = (name: string) => apiOperations.find((item) => item.name === name)!;
function concrete(path: string): string {
  return path.replace(/\{[A-Za-z]+\}/g, '00000000-0000-4000-8000-000000000001');
}

it('reads the fence only from a valid selector field', () => {
  expect(upgradeFenced({ phase: 'ready' })).toBeNull();
  expect(upgradeFenced(null)).toBeNull();
  expect(upgradeFenced({ upgradeFence: '00000000-0000-4000-8000-000000000001' })).toBe(
    '00000000-0000-4000-8000-000000000001',
  );
  expect(() => upgradeFenced({ upgradeFence: 'not-a-uuid' })).toThrow('Invalid upgrade fence');
  expect(() => upgradeFenced({ upgradeFence: 7 })).toThrow('Invalid upgrade fence');
});

it('refuses new work with a retryable 503 while reads, cancellation and previews pass', async () => {
  const server = Fastify();
  server.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
    void reply.code(error.statusCode ?? 500).send({ code: error.code });
  });
  protectUpgrade(server);
  const names = ['createRun', 'retryRun', 'cancelRun', 'listRuns', 'previewRunDeletion', 'pairBrowserSession'];
  for (const name of names) {
    const { method, path } = operation(name);
    server.route({ method, url: apiRoutePath(path), handler: async () => ({ ok: true }) });
  }
  await server.ready();
  try {
    const call = async (name: string) => {
      const { method, path } = operation(name);
      const url = concrete(path);
      return method === 'GET' ? server.inject({ method, url }) : server.inject({ method, url, payload: {} });
    };
    for (const name of ['createRun', 'retryRun']) {
      const refused = await call(name);
      expect(refused.statusCode, name).toBe(503);
      expect(refused.json()).toEqual({ code: 'upgrade_pending' });
    }
    for (const name of ['cancelRun', 'listRuns', 'previewRunDeletion', 'pairBrowserSession'])
      expect((await call(name)).statusCode, name).toBe(200);
  } finally {
    await server.close();
  }
});

it('reports a release name only when it is well formed', () => {
  expect(releaseName('2.1.0')).toBe('2.1.0');
  expect(releaseName(undefined)).toBeNull();
  expect(releaseName('-bad')).toBeNull();
  expect(upgradeFacts({ release: '2.1.0' })).toMatchObject({ release: '2.1.0' });
  expect(upgradeFacts({})).toMatchObject({ release: null });
});

it('reports the floor from the root package.json, the one the bundled installer enforces (decision 043)', async () => {
  const { beetle } = (await import('../../../package.json')).default;
  expect(upgradeFacts({}).floor).toBe(beetle.upgradesFrom);
  expect(upgradeFacts({}, '1.9.0').floor).toBe('1.9.0');
  expect(upgradeFacts({}, undefined).floor).toBe(beetle.upgradesFrom);
  expect(upgradeFacts({}, '-bad').floor).toBeNull();
});

it('falls back to the bundled package version unless BEETLE_RELEASE names a valid release', async () => {
  const { version } = (await import('../../package.json')).default;
  expect(installedRelease(undefined)).toBe(version);
  expect(installedRelease('')).toBe(version);
  expect(installedRelease('2.1.0-rc.1')).toBe('2.1.0-rc.1');
  expect(installedRelease('-bad', '2.0.0')).toBe('2.0.0');
  expect(installedRelease(undefined, '')).toBeNull();
});

it('permits only named exchanges that exist in the contract', () => {
  // Keyed as Fastify registers them, so parameterised exceptions such as cancelRun match.
  const key = (name: string) => `${operation(name).method} ${apiRoutePath(operation(name).path)}`;
  expect(upgradeFenceExchanges.size).toBe(14);
  expect(upgradeFenceExchanges.has(key('cancelUpgradeDrain'))).toBe(true);
  // Decision 059: the storage check writes no metadata; the automation token's writes do.
  expect(upgradeFenceExchanges.has(key('checkInstallationStorage'))).toBe(true);
  expect(upgradeFenceExchanges.has(key('createAutomationToken'))).toBe(false);
  expect(upgradeFenceExchanges.has(key('deleteAutomationToken'))).toBe(false);
  expect(upgradeFenceExchanges.has(key('cancelRun'))).toBe(true);
  expect(upgradeFenceExchanges.has(key('createRun'))).toBe(false);
  expect(upgradeFenceExchanges.has(key('retryRun'))).toBe(false);
  // Discarding an input passes only an app drain; its handler admits only a staging upload.
  expect([...upgradeDrainExchanges]).toEqual([key('deleteInput')]);
  expect(upgradeFenceExchanges.has(key('deleteInput'))).toBe(false);
});

it('admits the drain-only exchanges under a drain and refuses them under the fence', async () => {
  for (const draining of [true, false]) {
    const server = Fastify();
    server.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
      void reply.code(error.statusCode ?? 500).send({ code: error.code });
    });
    protectUpgrade(
      server,
      () => true,
      () => draining,
    );
    for (const name of ['deleteInput', 'sealInput']) {
      const { method, path } = operation(name);
      server.route({ method, url: apiRoutePath(path), handler: async () => ({ ok: true }) });
    }
    await server.ready();
    try {
      const call = (name: string) =>
        server.inject({ method: operation(name).method, url: concrete(operation(name).path), payload: {} });
      expect((await call('deleteInput')).statusCode, String(draining)).toBe(draining ? 200 : 503);
      expect((await call('sealInput')).statusCode, String(draining)).toBe(503);
    } finally {
      await server.close();
    }
  }
});
