// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { validateApi } from '@beetle/contracts/api';
import type { InstallationStatus, RuntimePoolReceipt } from '@beetle/contracts/api';
import { apiError, json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from './test-fixtures.js';
import { failureText, parseCpus, parseGib, receiptText } from './runtime-pool.js';
import fixture from '../../../../contracts/fixtures/api/valid/installation-status.json';

afterEach(cleanup);
const GIB = 1024 ** 3;
const installed = { cpuMillis: 1000, memoryBytes: GIB };

function status(version = 0, adopted = installed): InstallationStatus {
  const value = structuredClone(fixture) as InstallationStatus;
  value.pool.limit = {
    cpuMillis: { status: 'measured', value: 6000 },
    memoryBytes: { status: 'measured', value: 6 * GIB },
  };
  value.pool.policy = { version, installed, adopted, latest: null };
  const checked = validateApi('InstallationStatus', value);
  if (!checked.ok) throw new Error('Invalid synthetic installation status');
  return checked.value;
}
const receipt = (
  state: RuntimePoolReceipt['state'],
  reason: RuntimePoolReceipt['reason'] = null,
): RuntimePoolReceipt => ({
  requestId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  pool: { cpuMillis: 4000, memoryBytes: 4 * GIB },
  state,
  reason,
  requestedAt: '2026-01-01T00:00:00.000Z',
  decidedAt: state === 'pending' ? null : '2026-01-01T00:00:00.000Z',
});

async function openCapacity(handler: (path: string, method: string, body?: Record<string, unknown>) => Response) {
  const api = testClient((request) => handler(request.path, request.method, request.body));
  mount(api.client, routes.settings);
  fireEvent.click(await screen.findByRole('radio', { name: 'Shared capacity' }, { timeout: 5000 }));
  return { api, form: await screen.findByRole('form', { name: 'Runtime pool' }) };
}

it('raises the runtime pool from Settings with a versioned request and shows it adopted', async () => {
  let adopted = false;
  const { api, form } = await openCapacity((path, method) => {
    if (path.endsWith('/runtime-pool') && method === 'POST') {
      adopted = true;
      return json({
        scope: { kind: 'installation' },
        receipt: receipt('adopted'),
        policy: status(1, receipt('adopted').pool).pool.policy,
      });
    }
    if (path.endsWith('/status')) return json(adopted ? status(1, receipt('adopted').pool) : status());
    return json(settings());
  });
  expect(form).toHaveTextContent('The agent gives runs up to 1 CPUs and 1 GiB');
  expect(form).toHaveTextContent('This machine can give up to 6 CPUs and 6 GiB.');
  expect(screen.getAllByText(/Raise the runtime pool below to go past it\./)).toHaveLength(2);
  fireEvent.change(within(form).getByLabelText('CPUs'), { target: { value: '4' } });
  fireEvent.change(within(form).getByLabelText('Memory (GiB)'), { target: { value: '4' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Apply runtime pool' }));
  expect(await within(form).findByRole('status')).toHaveTextContent('Runs can now use up to 4 CPUs and 4 GiB.');
  const sent = api.records.find((record) => record.path.endsWith('/runtime-pool'));
  expect(sent?.body).toMatchObject({ expectedVersion: 0, pool: { cpuMillis: 4000, memoryBytes: 4 * GIB } });
  expect(sent?.body?.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(api.records.filter((record) => record.path.endsWith('/status')).length).toBeGreaterThan(1);
});

it('says honestly when a request is refused without a receipt', async () => {
  const { form } = await openCapacity((path, method) => {
    if (path.endsWith('/runtime-pool') && method === 'POST') return json(apiError('invalid_value'), 422);
    if (path.endsWith('/status')) return json(status());
    return json(settings());
  });
  fireEvent.click(within(form).getByRole('button', { name: 'Apply runtime pool' }));
  expect(await within(form).findByRole('alert')).toHaveTextContent('below the shared pool saved in Settings');
});

it('explains every receipt state and parses only plain decimals', () => {
  expect(receiptText(receipt('pending'))).toBe(
    'Lowering to 4 CPUs and 4 GiB waits until no run is using capacity, then it applies by itself.',
  );
  expect(receiptText(receipt('refused', 'above_limit'))).toBe(
    'That is more than this machine can give runs. Nothing changed.',
  );
  expect(receiptText(receipt('refused', 'version_conflict'))).toMatch(/^The runtime pool changed/);
  expect(failureText({ kind: 'transport' })).toBe('The request did not reach the agent. Nothing changed.');
  expect(parseCpus('2.5')).toBe(2500);
  expect(parseGib('1.5')).toBe(1.5 * GIB);
  for (const bad of ['', '0', '-1', '1e3', '1.2345', 'abc']) {
    expect(parseCpus(bad)).toBeUndefined();
    expect(parseGib(bad)).toBeUndefined();
  }
});
