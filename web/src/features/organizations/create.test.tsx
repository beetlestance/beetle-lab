// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { apiError, ids, json, mount, org, readNamespace, testClient, workspace } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';

afterEach(cleanup);
// The first wait includes loading the lazy route chunk.
const ready = { timeout: 5000 };
const field = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('makes the new organization address from its name until the address is edited', async () => {
  const api = testClient((request) =>
    request.method === 'POST' ? json({ ...org(), name: 'Platform team', slug: 'platform' }, 201) : readNamespace(request),
  );
  mount(api.client, routes.organization(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: /switch organization/ }, ready));
  fireEvent.click(await screen.findByRole('button', { name: 'Create organization' }));
  const dialog = screen.getByRole('dialog', { name: 'New organization' });
  expect(dialog).toHaveAccessibleDescription(/An organization groups workspaces/);
  field('Name', 'Platform team');
  expect(screen.getByLabelText('Address')).toHaveValue('platform-team');
  expect(within(dialog).getByText('13 / 48')).toBeVisible();
  expect(within(dialog).getByText(/Made from the name; edit it if you like/)).toBeVisible();
  field('Address', 'platform');
  field('Name', 'Platform team two');
  expect(screen.getByLabelText('Address')).toHaveValue('platform');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create organization' }));
  await waitFor(() => expect(api.records.some((record) => record.method === 'POST')).toBe(true));
  expect(api.records.find((record) => record.method === 'POST')?.body).toMatchObject({
    name: 'Platform team two',
    slug: 'platform',
  });
});

it('shows a taken workspace name on the field when Beetle refuses the create', async () => {
  const api = testClient((request) => (request.method === 'POST' ? json(apiError('conflict'), 409) : readNamespace(request)));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: 'Create workspace' }, ready));
  const dialog = screen.getByRole('dialog', { name: 'New workspace in Same organization' });
  expect(dialog).toHaveAccessibleDescription(/A workspace holds suites, inputs, runs and its own settings/);
  field('Name', 'Search');
  expect(within(dialog).getByText('6 / 128')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create workspace' }));
  const message = await within(dialog).findByText('Same organization already has a workspace called search. Names ignore case.');
  expect(message).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  expect(within(dialog).getByRole('button', { name: 'Create workspace' })).toBeDisabled();
  expect(within(dialog).queryByText('Version or intent conflict')).not.toBeInTheDocument();
  field('Name', 'payments-team');
  expect(within(dialog).queryByText(/already has a workspace/)).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Create workspace' })).toBeEnabled();
});

it('keeps a bare conflict on a workspace rename as a version conflict, not a taken name', async () => {
  const api = testClient((request) => (request.method === 'PATCH' ? json(apiError('conflict'), 409) : readNamespace(request)));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: `Rename ${workspace().name}` }, ready));
  field('Name', 'Renamed');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Refresh latest version' })).toBeVisible();
  expect(screen.queryByText(/already has a workspace/)).not.toBeInTheDocument();
});

it('shows a taken workspace name on the field when Beetle names /name on a rename', async () => {
  const taken = { ...apiError('conflict'), retryable: false, fields: [{ path: '/name', code: 'conflict' }] };
  const api = testClient((request) => (request.method === 'PATCH' ? json(taken, 409) : readNamespace(request)));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: `Rename ${workspace().name}` }, ready));
  const dialog = screen.getByRole('dialog', { name: 'Rename workspace' });
  field('Name', 'Payments');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  const message = await within(dialog).findByText('Same organization already has a workspace called payments. Names ignore case.');
  expect(message).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  expect(within(dialog).queryByRole('button', { name: 'Refresh latest version' })).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
});

it('prefers the named /name field on a workspace create conflict', async () => {
  const taken = { ...apiError('conflict'), retryable: false, fields: [{ path: '/name', code: 'conflict' }] };
  const api = testClient((request) => (request.method === 'POST' ? json(taken, 409) : readNamespace(request)));
  mount(api.client, routes.organizationWorkspaces(ids.a));
  fireEvent.click(await screen.findByRole('button', { name: 'Create workspace' }, ready));
  const dialog = screen.getByRole('dialog', { name: 'New workspace in Same organization' });
  field('Name', 'Search');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create workspace' }));
  expect(await within(dialog).findByText('Same organization already has a workspace called search. Names ignore case.')).toBeVisible();
  expect(within(dialog).queryByText('Version or intent conflict')).not.toBeInTheDocument();
});
