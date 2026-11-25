// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { apiError, ids, json, mount, readNamespace, testClient } from './test-fixtures.js';
import { settings, orgScope, workspaceScope } from '../features/settings/test-fixtures.js';
import { routes } from './routes.js';

afterEach(cleanup);
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Save ${name}` }));
const patches = (records: { method: string; body?: unknown }[]) =>
  records.filter((record) => record.method === 'PATCH') as { body?: { requestId?: string; expectedVersion?: number; patch?: unknown } }[];
const row = (heading: string) => screen.getByRole('heading', { name: heading }).closest('li')!;

describe('settings save bar', () => {
  it('saves a workspace override through its scoped PATCH endpoint in display units', async () => {
    const data = settings(workspaceScope);
    if ('overrides' in data) data.overrides.runDefaults = { budget: { pids: 12 } };
    data.effective.runDefaults.budget.pids = { value: 12, source: workspaceScope, allowedRange: { minimum: 1, maximum: 100 } };
    const api = testClient(request => request.method === 'GET' && /\/(organizations|workspaces)\/[^/?]+$/.test(request.path) ? readNamespace(request) : json(data));
    mount(api.client, routes.workspaceSettings(ids.a, ids.workspace));
    expect(await screen.findByLabelText('Processes per run')).toHaveValue('12');
    change('Processes per run', '13');
    expect(within(row('Processes per run')).getByText('Changed here, not saved yet')).toBeVisible();
    expect(screen.getByText('1 unsaved change in Same workspace.')).toBeVisible();
    save('Same workspace'); await screen.findByText(/^Saved\. New runs in/);
    expect(api.records.find(record => record.method === 'PATCH')).toMatchObject({
      path: `/api/v2/organizations/${ids.a}/workspaces/${ids.workspace}/settings`,
      body: { scope: workspaceScope, patch: { runDefaults: { budget: { pids: 13 } } } },
    });
  });
  it('keeps a known validation failure editable without replay or false success', async () => {
    const api = testClient(request => request.method === 'PATCH' ? json(apiError('invalid_value'), 422) : json(settings(orgScope)));
    mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('Remove finished runs older than');
    change('Remove finished runs older than', '30'); save('this organization');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save: Remove finished runs older than was not accepted. Nothing was changed.');
    expect(within(row('Remove finished runs older than')).getByText('Beetle did not accept this value. Nothing was saved.')).toBeVisible();
    expect(screen.getByLabelText('Remove finished runs older than')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Invalid value')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Saved\./)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry identical request' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save this organization' })).toBeDisabled();
    change('Remove finished runs older than', '31');
    expect(screen.getByRole('button', { name: 'Save this organization' })).toBeEnabled();
  });
  it('shows inherited values and saves only the changed override', async () => {
    const api = testClient(() => json(settings(orgScope)));
    mount(api.client, routes.organizationSettings(ids.a));
    expect(await screen.findByLabelText('CPU for this organization')).toHaveValue('1');
    expect(within(row('CPU for this organization')).getByText('Inherited from installation')).toBeVisible();
    change('CPU for this organization', '1.5'); save('this organization');
    await screen.findByText(/^Saved\. New runs in/);
    expect(patches(api.records)[0]?.body).toMatchObject({ expectedVersion: 1, schemaVersion: 2,
      scope: orgScope, patch: { capacity: { cpuMillis: 1500 } } });
    expect(api.records.filter(record => record.method === 'GET' && record.path.endsWith('/settings'))).toHaveLength(2);
  });
  it('sends explicit null for Inherit instead, and Undo drops the change', async () => {
    const data = settings(orgScope);
    if ('overrides' in data) data.overrides.runDefaults = { engineProfile: 'k6-small', budget: { pids: 20 } };
    data.effective.runDefaults.engineProfile = { value: 'k6-small', source: orgScope, allowedValues: ['k6', 'k6-small'] };
    data.effective.runDefaults.budget.pids = { value: 20, source: orgScope, allowedRange: { minimum: 1, maximum: 100 } };
    const api = testClient(() => json(data)); mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('Engine for new runs');
    fireEvent.click(within(row('Processes per run')).getByRole('button', { name: 'Inherit instead' }));
    fireEvent.click(within(row('Processes per run')).getByRole('button', { name: 'Undo' }));
    fireEvent.click(within(row('Engine for new runs')).getByRole('button', { name: 'Inherit instead' }));
    expect(within(row('Engine for new runs')).getByText('Will inherit from installation, not saved yet')).toBeVisible();
    save('this organization'); await screen.findByText(/^Saved\. New runs in/);
    expect(patches(api.records)[0]?.body?.patch).toEqual({ runDefaults: { engineProfile: null } });
  });
  it('replaces a complete installation group while leaving other groups omitted', async () => {
    const api = testClient(request => request.path.endsWith('/status') ? json(apiError('storage_unavailable'), 503) : json(settings()));
    mount(api.client, routes.settings);
    fireEvent.click(await screen.findByRole('radio', { name: 'Shared capacity' }));
    change('Disk always left free', '0.000000002'); save('installation'); await screen.findByText(/^Saved\. New runs in/);
    expect(patches(api.records)[0]?.body?.patch).toEqual({ pool: { cpuMillis: 2000, memoryBytes: 4096, pids: 100, outputBytes: 4096, concurrency: 2, storageBytes: 10000, freeSpaceReserveBytes: 2 } });
    expect(screen.getByText('What the host reports could not be read.')).toBeVisible();
  });
  it('saves the administrator name as its own installation field', async () => {
    const api = testClient(() => json(settings()));
    mount(api.client, routes.settings);
    change(await screen.findByRole('heading', { name: 'Administrator name' }).then(() => 'Administrator name'), 'Meera');
    save('installation'); await screen.findByText(/^Saved\. New runs in/);
    expect(patches(api.records)[0]?.body?.patch).toEqual({ administratorName: 'Meera' });
  });
  it('rejects out-of-range and malformed values before transport', async () => {
    const api = testClient(() => json(settings(orgScope))); mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('CPU for this organization');
    change('CPU for this organization', '3');
    expect(within(row('CPU for this organization')).getByText('Must be from 0.001 to 2 CPUs, the shared pool’s CPU.', { exact: false })).toBeVisible();
    expect(within(row('CPU for this organization')).getByRole('link', { name: 'Raise it in Shared capacity.' })).toHaveAttribute('href', '/settings?view=capacity#setting-pool-cpuMillis');
    expect(screen.getByLabelText('CPU for this organization')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('CPU for this organization')).toHaveAccessibleDescription('Must be from 0.001 to 2 CPUs, the shared pool’s CPU. Raise it in Shared capacity.');
    expect(screen.getByRole('button', { name: 'Save this organization' })).toBeDisabled();
    change('CPU for this organization', '1'); change('Remove finished runs older than', 'soon');
    expect(screen.getByText('Must be from 1 to 365000 days, or Off.')).toBeVisible();
    change('Remove finished runs older than', '4'); save('this organization'); await screen.findByText(/^Saved\. New runs in/);
    expect(patches(api.records)).toHaveLength(1);
    expect(patches(api.records)[0]?.body?.patch).toEqual({ capacity: { cpuMillis: 1000 }, retention: { mode: 'enabled', ageDays: 4 } });
  });
  it.each(['transport', '503'])('replays %s with the identical request ID/version/body, editing starts a new intent', async failure => {
    const api = testClient(request => {
      if (request.method === 'PATCH') { if (failure === 'transport') throw new Error('Synthetic lost response'); return json(apiError('storage_unavailable'), 503); }
      return json(settings(orgScope));
    });
    mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('CPU for this organization'); change('CPU for this organization', '1.5'); save('this organization');
    expect(await screen.findByText('Beetle did not confirm the save.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save this organization' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry identical request' }));
    await waitFor(() => expect(patches(api.records)).toHaveLength(2));
    await screen.findByRole('button', { name: 'Retry identical request' });
    let writes = patches(api.records); expect(writes[0]?.body).toEqual(writes[1]?.body);
    change('CPU for this organization', '1.6'); save('this organization');
    await waitFor(() => expect(patches(api.records)).toHaveLength(3));
    writes = patches(api.records); expect(writes[2]?.body?.requestId).not.toEqual(writes[0]?.body?.requestId);
    expect(writes[2]?.body?.patch).toEqual({ capacity: { cpuMillis: 1600 } });
  });
  it('opens Changed elsewhere on a conflict and saves the kept draft against the refreshed version', async () => {
    let version = 1;
    // Someone else saved version 2 (CPU per run 1.2 here) before this page's save arrived.
    const theirs = () => {
      const data = settings(orgScope, 2);
      if ('overrides' in data) data.overrides.capacity = { cpuMillis: 1200 };
      data.effective.capacity!.cpuMillis = { value: 1200, source: orgScope, allowedRange: { minimum: 1, maximum: 2000 },
        inherited: { value: 1000, source: { kind: 'installation' } } };
      return data;
    };
    const api = testClient(request => {
      if (request.method !== 'PATCH') return json(version === 1 ? settings(orgScope) : theirs());
      version = 2; return json(apiError('conflict'), 409);
    });
    mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('CPU for this organization'); change('CPU for this organization', '1.5'); save('this organization');
    const dialog = await screen.findByRole('alertdialog', { name: 'Settings changed since you opened them' });
    // The 409 carries no values: the overlay reads the level once more and shows yours next to now.
    expect(await within(dialog).findByText((_, node) => node?.tagName === 'LI'
      && node.textContent === 'CPU for this organization: yours 1.5 CPUs, now 1.2 CPUs')).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reload settings' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('CPU for this organization')).toHaveValue('1.5');
    await waitFor(() => expect(api.records.filter(record => record.method === 'GET' && record.path.endsWith('/settings'))).toHaveLength(2));
    save('this organization');
    await waitFor(() => expect(patches(api.records)).toHaveLength(2));
    expect(patches(api.records)[1]?.body?.expectedVersion).toBe(2);
  });
  it('shows the inherited value on an override and when Inherit instead is drafted', async () => {
    const data = settings(orgScope);
    if ('overrides' in data) data.overrides.capacity = { cpuMillis: 1500 };
    data.effective.capacity!.cpuMillis = { value: 1500, source: orgScope, allowedRange: { minimum: 1, maximum: 2000 },
      inherited: { value: 500, source: { kind: 'installation' } } };
    mount(testClient(() => json(data)).client, routes.organizationSettings(ids.a));
    expect(await screen.findByLabelText('CPU for this organization')).toHaveValue('1.5');
    expect(within(row('CPU for this organization')).getByText('If inherited: 0.5 CPUs from installation')).toBeVisible();
    fireEvent.click(within(row('CPU for this organization')).getByRole('button', { name: 'Inherit instead' }));
    expect(within(row('CPU for this organization')).getByText('Will inherit 0.5 CPUs from installation, not saved yet')).toBeVisible();
    expect(within(row('CPU for this organization')).queryByText(/^If inherited/)).not.toBeInTheDocument();
  });
  it('puts each refused leaf named by the reply on its own row with its reason', async () => {
    const refusal = { ...apiError('invalid_value'), fields: [
      { path: '/overrides/capacity/cpuMillis', code: 'range' as const, reason: 'above_pool' as const }] };
    const api = testClient(request => request.method === 'PATCH' ? json(refusal, 422) : json(settings(orgScope)));
    mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('CPU for this organization');
    change('CPU for this organization', '1.5'); change('Processes per run', '20'); save('this organization');
    expect(await within(row('CPU for this organization')).findByText('Above the shared capacity for all runs. Beetle did not save it.')).toBeVisible();
    expect(screen.getByLabelText('CPU for this organization')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Processes per run')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save: CPU for this organization is outside the allowed range. Nothing was changed.');
  });
  it('keeps a draft when leaving the level and shows its count on the level tab', async () => {
    const api = testClient(request => request.path.endsWith('/settings') ? json(settings(orgScope)) : readNamespace(request));
    mount(api.client, routes.organizationSettings(ids.a));
    await screen.findByLabelText('CPU for this organization'); change('CPU for this organization', '1.5');
    expect(within(screen.getByRole('navigation', { name: 'Settings level' })).getByRole('link', { name: 'Organization 1' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Switch organization A' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Organization settings' }));
    expect(await screen.findByLabelText('CPU for this organization')).toHaveValue('1.5');
    expect(screen.getByText(/^1 unsaved change in /)).toBeVisible();
    expect(patches(api.records)).toHaveLength(0);
  });
});
