import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { apiOperations, INPUT_CHUNK_ROUTE } from '@beetle/contracts/api';
import type { FastifyInstance } from 'fastify';
import type * as ApiErrors from '../../src/adapters/inbound/http/api-errors.js';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import { upgradeDrainExchanges, upgradeFenceExchanges } from '../../src/bootstrap/upgrade-fence.js';
import { drainFixture, persisted, session, workspace } from './upgrade-drain-fixture.js';
import type { Opened, Session } from './upgrade-drain-fixture.js';

// Every route the composed backend registers, as Fastify sees it.
const registered = vi.hoisted(() => new Set<string>());
vi.mock('../../src/adapters/inbound/http/api-errors.js', async (load) => {
  const actual = await load<typeof ApiErrors>();
  return {
    ...actual,
    createApiServer: (...args: Parameters<typeof actual.createApiServer>): FastifyInstance => {
      const server = actual.createApiServer(...args);
      server.addHook('onRoute', (route) => {
        for (const method of [route.method].flat()) registered.add(`${method} ${route.url}`);
      });
      return server;
    },
  };
});

/**
 * Every admission path that is not a read, and what an upgrade drain or fence does to it.
 * A new mutating route fails the first test until it is classified here. `admitted` paths
 * are the contract's exceptions: browser-session exchange, run/export cancellation,
 * comparison, previews and the upgrade controls themselves. `drain` paths pass the gate under an
 * app drain only, where the handler narrows them (discarding a staging upload: upgrade-drain-work).
 */
const admission = {
  createOrganization: 'refused',
  patchOrganization: 'refused',
  deleteOrganization: 'refused',
  patchInstallationSettings: 'refused',
  patchOrganizationSettings: 'refused',
  patchWorkspaceSettings: 'refused',
  previewInstallationRetention: 'admitted',
  previewOrganizationRetention: 'admitted',
  createWorkspace: 'refused',
  patchWorkspace: 'refused',
  deleteWorkspace: 'refused',
  createFolder: 'refused',
  patchFolder: 'refused',
  deleteFolder: 'refused',
  openLocalBrowserSession: 'admitted',
  pairBrowserSession: 'admitted',
  logoutBrowserSession: 'admitted',
  createSuite: 'refused',
  patchSuite: 'refused',
  createSuiteRevision: 'refused',
  createInput: 'refused',
  appendInputChunk: 'refused',
  sealInput: 'refused',
  deleteInput: 'drain',
  patchInput: 'refused',
  createRun: 'refused',
  retryRun: 'refused',
  cancelRun: 'admitted',
  setRunNote: 'refused',
  pinRun: 'refused',
  unpinRun: 'refused',
  compareRuns: 'admitted',
  createExport: 'refused',
  createRunExport: 'refused',
  cancelExport: 'admitted',
  previewWorkspaceRetention: 'admitted',
  applyWorkspaceRetention: 'refused',
  previewRunDeletion: 'admitted',
  discardWorkspaceRetention: 'refused',
  startUpgradeDrain: 'admitted',
  cancelUpgradeDrain: 'admitted',
  activateUpgrade: 'admitted',
  requestRuntimePool: 'refused',
  createAutomationToken: 'refused',
  deleteAutomationToken: 'refused',
  checkInstallationStorage: 'admitted',
} as const;
type Path = keyof typeof admission;

/** The registered non-read routes, by name: contract operations plus the raw input chunk upload. */
function mutatingRoutes(): Map<string, string> {
  const names = new Map<string, string>([[`PUT ${INPUT_CHUNK_ROUTE}`, 'appendInputChunk']]);
  for (const operation of apiOperations)
    names.set(`${operation.method} ${apiRoutePath(operation.path)}`, operation.name);
  const routes = new Map<string, string>();
  for (const key of registered) {
    if (key.startsWith('GET ') || key.startsWith('HEAD ')) continue;
    routes.set(names.get(key) ?? `unnamed ${key}`, key);
  }
  return routes;
}
/** A request the route cannot parse: a refusal proves the gate ran before the body parser. */
function unparsable(key: string, ids: Record<string, string>) {
  const [method, route] = key.split(' ') as ['POST' | 'PATCH' | 'PUT' | 'DELETE', string];
  const url = route.replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name] ?? randomUUID());
  return key === `PUT ${INPUT_CHUNK_ROUTE}`
    ? { method, url: `${url}?offset=0`, payload: Buffer.from('synthetic'), type: 'application/octet-stream' }
    : { method, url, payload: '{"requestId":' };
}
async function replies(api: Session, routes: Map<string, string>, ids: Record<string, string>) {
  const result = new Map<string, { status: number; code: unknown }>();
  for (const [name, key] of routes) {
    const response = await api.send(unparsable(key, ids));
    result.set(name, { status: response.statusCode, code: (response.json() as { code?: unknown }).code });
  }
  return result;
}
async function checkClosed(
  opened: Opened,
  api: Session,
  ids: Record<string, string>,
  open: Map<string, { status: number; code: unknown }>,
  phase: 'draining' | 'fenced',
) {
  const routes = mutatingRoutes();
  const before = await persisted(opened);
  const closed = await replies(api, routes, ids);
  for (const [name, reply] of closed) {
    const kind = admission[name as Path];
    if (kind === 'refused' || (kind === 'drain' && phase === 'fenced'))
      expect(reply, name).toEqual({ status: 503, code: 'upgrade_pending' });
    else expect(reply, name).toEqual(open.get(name));
  }
  // Nothing the backend owns on disk changed: no row, no staged byte, no control write.
  expect(await persisted(opened)).toEqual(before);
}

const fixture = drainFixture();

it('classifies every registered mutating route, and admits exactly the contract exceptions', async () => {
  const opened = await fixture.open();
  const routes = mutatingRoutes();
  expect([...routes.keys()].sort()).toEqual(Object.keys(admission).sort());
  const admitted = Object.entries(admission).filter(([, kind]) => kind === 'admitted');
  expect(new Set(admitted.map(([name]) => routes.get(name)))).toEqual(upgradeFenceExchanges);
  const drained = Object.entries(admission).filter(([, kind]) => kind === 'drain');
  expect(new Set(drained.map(([name]) => routes.get(name)))).toEqual(upgradeDrainExchanges);
  await fixture.close(opened.app);
});

it('refuses every other admission path before body parsing and without writes, under a drain and under the fence', async () => {
  const opened = await fixture.open();
  const api = await session(opened.app);
  const { params } = await workspace(api);
  // Open: the same unparsable requests reach the parser (or the resource check), never the gate.
  const open = await replies(api, mutatingRoutes(), params);
  for (const [name, reply] of open) expect(reply.code, name).not.toBe('upgrade_pending');
  expect((await api.upgrade()).phase).toBe('open');

  await api.json('POST', '/api/v2/installation/upgrade/drain', { scope: { kind: 'installation' } }, 200);
  expect((await api.upgrade()).phase).toBe('draining');
  await checkClosed(opened, api, params, open, 'draining');
  const ready = await opened.app.server.inject({ method: 'GET', url: '/health/ready' });
  expect([ready.statusCode, ready.json()]).toMatchObject([503, { reason: 'upgrade_pending' }]);
  await api.json('DELETE', '/api/v2/installation/upgrade/drain', { scope: { kind: 'installation' } }, 200);
  expect(await replies(api, mutatingRoutes(), params)).toEqual(open);
  await fixture.close(opened.app);

  const fence = randomUUID();
  const fenced = await fixture.open({ fence, from: opened });
  const host = await session(fenced.app);
  expect(await host.upgrade()).toMatchObject({ phase: 'fenced', operationId: fence });
  await checkClosed(fenced, host, params, open, 'fenced');
  await host.json(
    'POST',
    '/api/v2/installation/upgrade/activation',
    { scope: { kind: 'installation' }, operationId: fence },
    200,
  );
  expect((await host.upgrade()).phase).toBe('activated');
  // Activation reopens admission in-process, with the drain controls back to their open behaviour.
  expect((await replies(host, mutatingRoutes(), params)).get('createOrganization')).toEqual(
    open.get('createOrganization'),
  );
});
