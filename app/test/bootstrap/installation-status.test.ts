import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { runFixture, client, savedSuite, value } from './run-fixture.js';
import { settingsFixture, observation } from '../storage/fixture.js';
const fixture = runFixture();
function funded() {
  const settings = settingsFixture();
  settings.chain.installation.values.pool.storageBytes = 10_000_000;
  settings.runtime.pool.storageBytes = 10_000_000;
  return { installation: settings.chain.installation, runtime: observation(settings.runtime) };
}

it('serves installation status and the scoped run queue through the session-guarded generated client', async () => {
  const opened = await fixture.open(undefined, funded());
  const { api } = await client(opened.app);
  const saved = await savedSuite(api);
  const body = () => ({
    scope: saved.scope,
    requestId: randomUUID(),
    revisionId: saved.pinned.id,
    engineProfile: 'standard',
    budget: settingsFixture().chain.installation.values.runDefaults.budget,
    executionPolicy: { mode: 'parallel' as const, preferIdle: false },
  });
  const first = value(await api.createRun({ params: saved.params, body: body() }));
  const second = value(await api.createRun({ params: saved.params, body: body() }));
  const status = value(await api.getInstallationStatus({}));
  expect(status.agent).toEqual({ state: 'disabled', lastSeenAt: null, checkedAt: null });
  expect(status.host.cpuCores).toEqual({ status: 'unknown', value: null });
  expect(status.engines).toEqual([]);
  expect(status.pool).toMatchObject({ queuedRuns: 2, slots: { used: 0 } });
  const queue = value(await api.getRunQueue({ params: { ...saved.params, runId: second.id } }));
  expect(queue).toMatchObject({ runId: second.id, waiting: 'backend_queue', position: 2, holders: [] });
  expect(value(await api.getRunQueue({ params: { ...saved.params, runId: first.id } })).position).toBe(1);
  const missing = await api.getRunQueue({ params: { ...saved.params, runId: randomUUID() } });
  expect(missing.ok ? 0 : missing.error.status).toBe(404);
  const foreign = await api.getRunQueue({ params: { ...saved.params, workspaceId: randomUUID(), runId: first.id } });
  expect(foreign.ok ? 0 : foreign.error.status).toBe(404);
});

it('refuses the installation read without a paired session', async () => {
  const opened = await fixture.open(undefined, funded());
  const response = await opened.app.server.inject({ method: 'GET', url: '/api/v2/installation/status' });
  expect(response.statusCode).toBe(403);
});

it('answers capacity without a session from the same status read, no-store, within a fixed window', async () => {
  const opened = await fixture.open(undefined, funded());
  const read = () => opened.app.server.inject({ method: 'GET', url: '/api/v2/capacity' });
  const first = await read();
  expect(first.statusCode).toBe(200);
  expect(first.headers['cache-control']).toBe('no-store');
  // No agent runtime is configured here, so new work cannot start and slot use is unknown.
  expect(first.json()).toEqual({ accepting: false, reason: 'agent_unavailable', slots: 'unknown' });
  for (let index = 1; index < 60; index++) expect((await read()).statusCode).toBe(200);
  const limited = await read();
  expect(limited.statusCode).toBe(429);
  expect(limited.json()).toMatchObject({ code: 'rate_limited', retryable: true });
  expect(limited.headers['cache-control']).toBe('no-store');
  const status = await opened.app.server.inject({ method: 'GET', url: '/api/v2/installation/status' });
  expect(status.statusCode).toBe(403);
});
