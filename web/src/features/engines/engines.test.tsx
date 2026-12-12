// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import type { InstallationSettings } from '@beetle/contracts/api';
import { apiError, json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { engineCatalogue, installationStatus } from './test-fixtures.js';
import { STORAGE_SLOW_P99_MS, storageSlowText } from './storage-slow.js';

afterEach(cleanup);

function client(status: Response | (() => Response), catalogue: () => Response = () => json(engineCatalogue())) {
  return testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/engines') return catalogue();
    if (request.path === '/api/v2/installation/status') return typeof status === 'function' ? status() : status;
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
}

it('keeps the status and catalogue fixtures inside the public schema', () => {
  expect(validateApi('InstallationStatus', installationStatus()).ok).toBe(true);
  expect(validateApi('EngineCatalogue', engineCatalogue()).ok).toBe(true);
});

it('shows only the planned engines the catalogue lists, in its order', async () => {
  const listed = engineCatalogue();
  listed.engines = listed.engines.filter((engine) => engine.id === 'k6' || engine.id === 'lint');
  const api = client(json(installationStatus()), () => json(listed));
  mount(api.client, routes.engines);
  const planned = (await screen.findByRole('heading', { name: 'Planned' })).closest('section')!;
  expect(within(planned).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Lint checks']);
});

it('says planned engines could not be read instead of inventing them', async () => {
  const api = client(json(installationStatus()), () => json(apiError('storage_unavailable'), 503));
  mount(api.client, routes.engines);
  expect(await screen.findByText('Planned engines could not be read.')).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Planned' })).not.toBeInTheDocument();
  expect(await screen.findByRole('heading', { name: 'Load test' })).toBeVisible();
});

it('names a single profile by its engine, k6, and hides the profile ID', async () => {
  const base = settings() as InstallationSettings;
  const runDefaults = { ...base.values.runDefaults, engineProfile: 'k6-local' };
  const one = { ...base, values: { ...base.values, supportedProfiles: ['k6-local'], runDefaults } };
  const status = installationStatus('ready', {
    engines: [{ profileId: 'k6-local', imageDigest: `sha256:${'c'.repeat(64)}`, image: 'verified_at_agent_start' }],
  });
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(one);
    if (request.path === '/api/v2/engines') return json(engineCatalogue(status));
    if (request.path === '/api/v2/installation/status') return json(status);
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.engines);
  const card = (await screen.findByRole('heading', { name: 'Load test' })).closest('li')!;
  expect(within(card).getByText('k6')).toBeVisible();
  expect(await within(card).findByText(/image verified when the agent started/)).toBeVisible();
  expect(within(card).queryByText('k6-local')).not.toBeInTheDocument();
  expect(within(card).queryByText('Default')).not.toBeInTheDocument();
});

it('groups k6 profiles in one installed card with image facts and the default profile', async () => {
  const api = client(json(installationStatus()));
  mount(api.client, routes.engines);
  const k6 = (await screen.findByRole('heading', { name: 'Load test' })).closest('li')!;
  expect(within(k6).getByText('Installed')).toBeVisible();
  await within(k6).findByText(/image verified/);
  expect(within(k6).getByText('Default')).toBeVisible();
  expect(await within(k6).findByText(/image verified when the agent started/)).toBeVisible();
  const profiles = within(k6).getByRole('list', { name: 'Profiles' });
  expect(within(profiles).getByText('k6-small')).toBeVisible();
  expect(within(profiles).getAllByText(/image/)).toHaveLength(1);
  expect(screen.queryByText(/runner agent/)).not.toBeInTheDocument();
});

it('labels planned engines and their sample bars as samples', async () => {
  const api = client(json(installationStatus()));
  mount(api.client, routes.engines);
  const planned = (await screen.findByRole('heading', { name: 'Planned' })).closest('section')!;
  expect(within(planned).getAllByText('Planned')).toHaveLength(7);
  expect(within(planned).getByRole('heading', { name: 'Mutation testing' })).toBeVisible();
  expect(within(planned).getByRole('heading', { name: 'Snapshot testing' })).toBeVisible();
  expect(within(planned).getByText('The bar on each card is a sample of what its runs would report.')).toBeVisible();
});

it('reports minutes since the agent was last heard from when it is stale', async () => {
  const api = client(json(installationStatus('stale')));
  mount(api.client, routes.engines);
  const notice = await screen.findByText(/hasn't heard from the runner agent for 2 min\./);
  expect(notice.closest('[role="status"]')).toHaveTextContent("New runs and exports can't start until it reports again.");
});

it.each(['unreachable', 'unavailable', 'stale'] as const)('shows the unavailable notice for %s', async (state) => {
  const api = client(json(installationStatus(state)));
  mount(api.client, routes.engines);
  const notice = await screen.findByText(/New runs and exports can't start/);
  expect(notice.closest('[role="status"]')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Installation status' })).toHaveAttribute('href', routes.settings);
  expect(screen.getByText('Unavailable')).toBeVisible();
});

it('still lists profiles when status cannot be read', async () => {
  const api = client(json(apiError('storage_unavailable'), 503));
  mount(api.client, routes.engines);
  expect(await screen.findByText('Agent and image status could not be read.')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Load test' })).toBeVisible();
  expect(screen.queryByText(/image verified/)).not.toBeInTheDocument();
});

const latency = (p99Ms: number | null) => ({
  storageLatency: { metadata: { samples: p99Ms === null ? 0 : 40, p50Ms: p99Ms && 30, p99Ms, maxMs: p99Ms } },
});

it('says storage is slow above the p99 threshold and keeps the engine installed', async () => {
  const status = installationStatus('ready', latency(2300));
  expect(validateApi('InstallationStatus', status).ok).toBe(true);
  mount(client(json(status)).client, routes.engines);
  expect(await screen.findByText('Storage is slow (p99 2300 ms)')).toBeVisible();
  const card = screen.getByRole('heading', { name: 'Load test' }).closest('li')!;
  expect(within(card).getByText('Installed')).toBeVisible();
});

it('says nothing about storage below the threshold, when idle or when an older backend omits latency', () => {
  expect(storageSlowText(installationStatus('ready', latency(STORAGE_SLOW_P99_MS)))).toBe('Storage is slow (p99 500 ms)');
  expect(storageSlowText(installationStatus('ready', latency(STORAGE_SLOW_P99_MS - 1)))).toBeUndefined();
  expect(storageSlowText(installationStatus('ready', latency(null)))).toBeUndefined();
  expect(storageSlowText(installationStatus())).toBeUndefined();
  expect(storageSlowText(undefined)).toBeUndefined();
});
