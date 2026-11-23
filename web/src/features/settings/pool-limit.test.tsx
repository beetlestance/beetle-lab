// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { validateApi } from '@beetle/contracts/api';
import type { InstallationStatus } from '@beetle/contracts/api';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from './test-fixtures.js';
import { changeCapacityHref, poolLimitText } from './PoolLimit.js';
import fixture from '../../../../contracts/fixtures/api/valid/installation-status.json';

afterEach(cleanup);
const row = (heading: string) => screen.getByRole('heading', { name: heading }).closest('li')!;

function status(limit?: InstallationStatus['pool']['limit']): InstallationStatus {
  const value = structuredClone(fixture) as InstallationStatus;
  if (limit) value.pool.limit = limit;
  const checked = validateApi('InstallationStatus', value);
  if (!checked.ok) throw new Error('Invalid synthetic installation status');
  return checked.value;
}

it('says what the machine could give under the pool memory and CPU rows, linking the capacity guide', async () => {
  const limit = {
    memoryBytes: { status: 'measured' as const, value: Math.round(7.6 * 1024 ** 3) },
    cpuMillis: { status: 'measured' as const, value: 6000 },
  };
  const api = testClient((request) => json(request.path.endsWith('/status') ? status(limit) : settings()));
  mount(api.client, routes.settings);
  fireEvent.click(await screen.findByRole('radio', { name: 'Shared capacity' }));
  const memory = await within(row('Memory for all runs')).findByText(/This machine can give up to 7\.6 GiB\./);
  expect(memory).toHaveTextContent(
    'This machine can give up to 7.6 GiB. Raising the pool beyond what was installed needs a capacity change.',
  );
  expect(within(memory).getByRole('link', { name: 'capacity change' })).toHaveAttribute('href', changeCapacityHref);
  expect(within(row('CPU for all runs')).getByText(/This machine can give up to 6 CPUs\./)).toBeVisible();
  expect(within(row('Runs at once')).queryByText(/This machine can give/)).not.toBeInTheDocument();
  expect(changeCapacityHref).toBe('/docs/guides/change-capacity/');
});

it('says nothing about a limit that is absent or not measured', () => {
  expect(poolLimitText(status(), 'pool.memoryBytes')).toBeNull();
  expect(poolLimitText(undefined, 'pool.cpuMillis')).toBeNull();
  const unmeasured = status({
    memoryBytes: { status: 'not_measured', value: null },
    cpuMillis: { status: 'unknown', value: null },
  });
  expect(poolLimitText(unmeasured, 'pool.memoryBytes')).toBeNull();
  expect(poolLimitText(unmeasured, 'pool.cpuMillis')).toBeNull();
  const single = status({ memoryBytes: { status: 'not_measured', value: null }, cpuMillis: { status: 'measured', value: 1000 } });
  expect(poolLimitText(single, 'pool.cpuMillis')).toBe('This machine can give up to 1 CPU.');
});
