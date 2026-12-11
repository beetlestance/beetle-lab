// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Suite } from '@beetle/contracts/api';
import { apiError, ids, json, mount, readNamespace, testClient } from '../../app/test-fixtures.js';
import type { RequestRecord } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';

afterEach(cleanup);
// The first wait includes loading the lazy route chunk.
const ready = { timeout: 5000 };
const scope = { kind: 'workspace' as const, organizationId: ids.a, workspaceId: ids.workspace };
const suiteId = '11111111-1111-4111-8111-111111111111';
const suite = (name: string, version: number): Suite => ({
  id: suiteId,
  scope,
  name,
  version,
  folderId: ids.root,
  currentRevisionId: null,
});
const patches = (records: RequestRecord[]) => records.filter((record) => record.method === 'PATCH');

function server(reply: (request: RequestRecord, attempt: number) => Response, current: () => Suite) {
  let attempts = 0;
  return testClient((request) => {
    if (request.method === 'PATCH') return reply(request, ++attempts);
    if (request.path.endsWith(`/suites/${suiteId}`)) return json(current());
    if (request.path.includes(`/suites/${suiteId}/revisions?`)) return json({ scope, suiteId, items: [], nextCursor: null });
    if (request.path.includes('/suites?')) return json({ scope, items: [current()], nextCursor: null });
    return readNamespace(request);
  });
}

async function openRename() {
  fireEvent.click(await screen.findByRole('button', { name: 'Rename' }, ready));
  return screen.getByRole('dialog', { name: 'Rename suite' });
}

it('renames a suite with patchSuite, its read version and only the name', async () => {
  let latest = suite('steady-1.2k', 4);
  const api = server(
    (request) => {
      latest = suite(String(request.body?.name), 5);
      return json(latest);
    },
    () => latest,
  );
  mount(api.client, routes.suite(ids.a, ids.workspace, suiteId));
  const dialog = await openRename();
  expect(dialog).toHaveAccessibleDescription('Its revisions and runs stay with it. Run history search uses the new name.');
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'steady-1.2k-sale' } });
  expect(within(dialog).getByText('16 / 128')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename suite' })).not.toBeInTheDocument());
  const [request] = patches(api.records);
  expect(request?.path).toBe(`/api/v2/organizations/${ids.a}/workspaces/${ids.workspace}/suites/${suiteId}`);
  expect(request?.body).toEqual({ scope, requestId: expect.any(String), expectedVersion: 4, name: 'steady-1.2k-sale' });
  expect(await screen.findByRole('heading', { name: 'steady-1.2k-sale', level: 1 })).toBeVisible();
});

it('shows Changed elsewhere with the latest name and renames again with the latest version', async () => {
  let latest = suite('steady-1.2k', 4);
  const api = server(
    (request, attempt) => {
      if (attempt === 1) {
        latest = suite('steady-1.2k-peak', 6);
        return json(apiError('conflict'), 409);
      }
      latest = suite(String(request.body?.name), 7);
      return json(latest);
    },
    () => latest,
  );
  mount(api.client, routes.suite(ids.a, ids.workspace, suiteId));
  const dialog = await openRename();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'steady-1.2k-sale' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
  expect(
    await within(dialog).findByText(
      'This suite was changed in another tab since you opened this. Its name is now steady-1.2k-peak. Rename again to replace it.',
    ),
  ).toBeVisible();
  expect(within(dialog).getByLabelText('Name')).toHaveValue('steady-1.2k-sale');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename again' }));
  await waitFor(() => expect(patches(api.records)).toHaveLength(2));
  expect(patches(api.records)[1]?.body).toMatchObject({ expectedVersion: 6, name: 'steady-1.2k-sale' });
  expect(patches(api.records)[1]?.body?.requestId).not.toEqual(patches(api.records)[0]?.body?.requestId);
});

it('shows a taken name on the field and lets an edit start a new intent', async () => {
  const api = server(
    () => json({ ...apiError('conflict'), fields: [{ path: '/metadata/name', code: 'conflict' }] }, 409),
    () => suite('steady-1.2k', 4),
  );
  mount(api.client, routes.suite(ids.a, ids.workspace, suiteId));
  const dialog = await openRename();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Smoke' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
  expect(await within(dialog).findByText('Same workspace already has a suite called smoke. Names ignore case.')).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Rename' })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Smoke 2' } });
  expect(within(dialog).getByRole('button', { name: 'Rename' })).toBeEnabled();
});
