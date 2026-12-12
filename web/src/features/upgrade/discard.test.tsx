// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ApiClientFailure, InputRecord, UpgradeStatus } from '@beetle/contracts/api';
import { apiError, ids, json, mount, org, testClient, workspace } from '../../app/test-fixtures.js';
import type { RequestRecord } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { discardText } from './discard.js';
import { upgradeStatus } from './test-fixtures.js';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const scope = { kind: 'workspace' as const, organizationId: ids.a, workspaceId: ids.workspace };
function upload(id: string, name: string, state: InputRecord['state'] = 'staging'): InputRecord {
  return {
    id,
    scope,
    name,
    folderId: ids.folder,
    sha256: 'a'.repeat(64),
    bytes: 4_000_000,
    offset: 1_000_000,
    version: 4,
    state,
    reason: null,
  };
}
const stuck = upload('11111111-1111-4111-8111-111111111111', 'orders.csv');
const done = { ...upload('22222222-2222-4222-8222-222222222222', 'users.csv', 'published'), offset: 4_000_000 };

function draining(uploads: number): UpgradeStatus {
  return upgradeStatus({
    phase: 'draining',
    operationId: '00000000-0000-4000-8000-0000000000d1',
    unfinished: { runs: 0, exports: 0, uploads, removals: 0 },
    backup: { atLeastBytes: 1_000_000, freeBytes: { status: 'measured', value: 50_000_000_000 } },
  });
}

function server(discard: (request: RequestRecord) => Response) {
  let inputs = [stuck, done];
  const api = testClient((request) => {
    const path = request.path.split('?')[0]!;
    if (path === '/api/v2/settings') return json(settings());
    if (path === '/api/v2/installation/upgrade')
      return json(draining(inputs.filter((i) => i.state === 'staging').length));
    if (path === '/api/v2/organizations')
      return json({ scope: { kind: 'installation' }, items: [org()], nextCursor: null });
    if (path === `/api/v2/organizations/${ids.a}/workspaces`)
      return json({ scope: { kind: 'organization', organizationId: ids.a }, items: [workspace()], nextCursor: null });
    if (path.endsWith('/inputs') && request.method === 'GET') return json({ scope, items: inputs, nextCursor: null });
    if (request.method === 'DELETE') {
      const reply = discard(request);
      if (reply.status === 202) inputs = [done];
      return reply;
    }
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  return api;
}

async function discardStuck() {
  const list = await screen.findByRole('region', { name: 'Unfinished uploads in Same workspace' });
  expect(within(list).getByText(/orders\.csv · 25% of 4 MB received/)).toBeVisible();
  expect(within(list).queryByText(/users\.csv/)).not.toBeInTheDocument();
  expect(within(list).getByRole('link', { name: 'Same organization / Same workspace' })).toHaveAttribute(
    'href',
    routes.inputs(ids.a, ids.workspace),
  );
  fireEvent.click(within(list).getByRole('button', { name: 'Discard… orders.csv' }));
  const dialog = await screen.findByRole('dialog', { name: 'Discard this upload' });
  expect(dialog).toHaveTextContent('“orders.csv” never finished uploading');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Discard upload' }));
}

it('lists staging uploads by workspace and discards one after confirmation', async () => {
  const receipt = (request: RequestRecord) => ({
    id: stuck.id,
    scope,
    requestId: request.body?.requestId,
    operation: 'delete',
    acceptedVersion: 5,
  });
  const api = server((request) => json(receipt(request), 202));
  mount(api.client, routes.upgradeSettings);
  await discardStuck();
  expect(await screen.findByText('Discarded “orders.csv”. The upgrade no longer waits for it.')).toBeVisible();
  const call = api.records.find((record) => record.method === 'DELETE');
  expect(call?.path).toBe(`/api/v2/organizations/${ids.a}/workspaces/${ids.workspace}/inputs/${stuck.id}`);
  expect(call?.body).toMatchObject({ scope, expectedVersion: 4 });
  await waitFor(() => expect(screen.getByText('Ready to upgrade')).toBeVisible());
});

it('says a stale version and a refused discard apart, and discards nothing', async () => {
  let reply = json(apiError('conflict'), 409);
  mount(server(() => reply).client, routes.upgradeSettings);
  await discardStuck();
  expect(await screen.findByRole('alert')).toHaveTextContent('changed since this list was read');
  reply = json(apiError('upgrade_pending'), 503);
  await discardStuck();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('cannot be discarded now'));
  expect(screen.getByText('Draining for upgrade')).toBeVisible();
});

it('words each outcome', () => {
  const failure = (code: 'conflict' | 'upgrade_pending', status: number): ApiClientFailure => ({
    kind: 'protocol',
    status,
    protocol: apiError(code),
  });
  expect(discardText('a.csv', null)).toMatch(/^Discarded “a\.csv”/);
  expect(discardText('a.csv', failure('conflict', 409))).toMatch(/Nothing was discarded/);
  expect(discardText('a.csv', failure('upgrade_pending', 503))).toMatch(/host has set the upgrade pause/);
  expect(discardText('a.csv', { kind: 'transport' })).toMatch(/is unknown/);
});

it('opens many staging uploads in a review dialog instead of inline', async () => {
  const many = Array.from({ length: 12 }, (_, n) =>
    upload(`33333333-3333-4333-8333-${String(n).padStart(12, '0')}`, `part-${n}.csv`),
  );
  const api = testClient((request) => {
    const path = request.path.split('?')[0]!;
    if (path === '/api/v2/settings') return json(settings());
    if (path === '/api/v2/installation/upgrade') return json(draining(12));
    if (path === '/api/v2/organizations')
      return json({ scope: { kind: 'installation' }, items: [org()], nextCursor: null });
    if (path.endsWith('/workspaces'))
      return json({ scope: { kind: 'organization', organizationId: ids.a }, items: [workspace()], nextCursor: null });
    if (path.endsWith('/inputs')) return json({ scope, items: many, nextCursor: null });
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
  fireEvent.click(await screen.findByRole('button', { name: 'Review 12 uploads' }));
  const dialog = await screen.findByRole('dialog', { name: 'Unfinished uploads (12)' });
  const region = within(dialog).getByRole('region', { name: 'Unfinished uploads' });
  expect(region).toHaveAttribute('tabindex', '0');
  expect(within(region).getAllByRole('button', { name: /^Discard…/ })).toHaveLength(12);
  // Discard replaces the review with its confirmation.
  fireEvent.click(within(region).getByRole('button', { name: 'Discard… part-3.csv' }));
  expect(await screen.findByRole('dialog', { name: 'Discard this upload' })).toHaveTextContent('“part-3.csv”');
  expect(screen.queryByRole('dialog', { name: 'Unfinished uploads (12)' })).not.toBeInTheDocument();
});
