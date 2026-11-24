// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { InputRecord } from '@beetle/contracts/api';
import { apiError, ids, json, mount, readNamespace, testClient, workspace } from './test-fixtures.js';
import { routes } from './routes.js';

afterEach(cleanup);
const record: InputRecord = { id: '11111111-1111-4111-8111-111111111111', version: 3,
  scope: { kind: 'workspace', organizationId: ids.a, workspaceId: ids.workspace }, folderId: ids.root,
  name: 'Route fixture input', bytes: 3, offset: 3, sha256: 'a'.repeat(64), state: 'published', reason: null };
const base = `/api/v2/organizations/${ids.a}/workspaces/${ids.workspace}/inputs`;

it('opens the scoped inventory from its workspace link and reads selected current status', async () => {
  const api = testClient(request => {
    if (request.path === `${base}?limit=100`) return json({ scope: record.scope, items: [record], nextCursor: null });
    if (request.path === `${base}/${record.id}`) return json(record);
    return readNamespace(request);
  });
  // A workspace section with the section tabs (the workspace Overview has none).
  mount(api.client, routes.exports(ids.a, ids.workspace));
  fireEvent.click(await screen.findByRole('link', { name: 'Inputs' }));
  expect(await screen.findByRole('heading', { name: 'Inputs' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: `Read current status for ${record.name}` }));
  expect(await screen.findByRole('heading', { level: 1, name: record.name })).toBeTruthy();
  expect(screen.queryByRole('table', { name: 'Workspace inputs' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Delete input' })).toBeTruthy();
  expect(api.records.filter(request => request.path === `${base}/${record.id}`)).toHaveLength(1);
});

it('supports direct inventory navigation without querying the folder or suite list', async () => {
  const api = testClient(request => request.path === `${base}?limit=100`
    ? json({ scope: record.scope, items: [], nextCursor: null }) : readNamespace(request));
  mount(api.client, routes.inputs(ids.a, ids.workspace));
  expect(await screen.findByText('No input files yet')).toBeTruthy();
  expect(api.records.some(request => /\/(folders|suites)\?/.test(request.path))).toBe(false);
  expect(screen.getByRole('heading', { level: 1, name: workspace().name })).toBeTruthy();
});

it('rejects malformed input namespace routes before issuing scoped reads', async () => {
  const api = testClient(() => { throw new Error('Unexpected route read'); });
  mount(api.client, routes.inputs('invalid', ids.workspace));
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(api.records).toHaveLength(0);
});

it('deep-links an input without listing unrelated files or reading bytes', async () => {
  const api = testClient(request => request.path === `${base}/${record.id}` ? json(record) : readNamespace(request));
  mount(api.client, routes.inputDetail(ids.a, ids.workspace, record.id));
  expect(await screen.findByRole('heading', { level: 1, name: record.name })).toBeTruthy();
  expect(api.records.filter(request => request.path.includes(base)).map(request => request.path)).toEqual([`${base}/${record.id}`]);
});

it('rejects malformed input detail identifiers before any request', async () => {
  const api = testClient(() => { throw new Error('Unexpected route read'); });
  mount(api.client, routes.inputDetail(ids.a, ids.workspace, 'bad'));
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(api.records).toHaveLength(0);
});

it('renames a published input through the shared editor with its read version', async () => {
  let current = record;
  const api = testClient(request => {
    if (request.method === 'PATCH') {
      current = { ...current, name: 'users.csv', version: current.version + 1 };
      return json(current);
    }
    return request.path === `${base}/${record.id}` ? json(current) : readNamespace(request);
  });
  mount(api.client, routes.inputDetail(ids.a, ids.workspace, record.id));
  fireEvent.click(await screen.findByRole('button', { name: 'Rename input' }));
  const dialog = await screen.findByRole('dialog', { name: 'Rename input' });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'users.csv' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'users.csv' })).toBeTruthy();
  const patch = api.records.find(request => request.method === 'PATCH');
  expect(patch?.path).toBe(`${base}/${record.id}`);
  expect(patch?.body).toMatchObject({ scope: record.scope, expectedVersion: 3, name: 'users.csv' });
});

it('offers no rename before an input is published and explains a stale version', async () => {
  const staging = { ...record, state: 'staging' as const, offset: 1 };
  const api = testClient(request => request.path === `${base}/${record.id}` ? json(staging) : readNamespace(request));
  mount(api.client, routes.inputDetail(ids.a, ids.workspace, record.id));
  expect(await screen.findByRole('heading', { level: 1, name: record.name })).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Delete input' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Rename input' })).toBeNull();
  cleanup();
  const stale = testClient(request => request.method === 'PATCH' ? json(apiError('conflict'), 409)
    : request.path === `${base}/${record.id}` ? json(record) : readNamespace(request));
  mount(stale.client, routes.inputDetail(ids.a, ids.workspace, record.id));
  fireEvent.click(await screen.findByRole('button', { name: 'Rename input' }));
  const dialog = await screen.findByRole('dialog', { name: 'Rename input' });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'users.csv' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await within(dialog).findByRole('button', { name: 'Refresh latest version' })).toBeTruthy();
});
