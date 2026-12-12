// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import type { ApiClient, ApiClientFailure, UpgradeStatus } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { ApiContext, errorMessage, unknownOutcome, useApi } from '../../app/api.js';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { backupText, pathText, unfinishedText } from './model.js';
import { UpgradeBanner } from './UpgradeBanner.js';
import { UpgradeWatch } from './watch.js';
import { upgradeStatus } from './test-fixtures.js';

afterEach(cleanup);

const status = upgradeStatus;

const refusal: ApiClientFailure = {
  kind: 'protocol',
  status: 503,
  protocol: {
    code: 'upgrade_pending',
    message: 'Paused for upgrade',
    retryable: true,
    requestId: '12345678-1234-4234-8234-123456789012',
    fields: [],
  },
};

it('keeps the fixture inside the public schema', () => {
  expect(validateApi('UpgradeStatus', status()).ok).toBe(true);
});

it('shows release, the pause, unfinished work, backup size and the host commands', async () => {
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(status());
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
  expect(await screen.findByText('Beetle 2.0.0')).toBeVisible();
  expect(screen.getByText('Paused for upgrade')).toBeVisible();
  expect(screen.getByText(/1 run and 2 removals still finishing\. The upgrade waits/)).toBeVisible();
  expect(screen.getByText(/at least 3\.0 GB; 50\.0 GB is free/)).toBeVisible();
  expect(
    screen.getByText(
      'Beetle 2.0.0 upgrades in one step from 1.9.0 or later. For a newer release, see the release notes for the oldest version it upgrades from.',
    ),
  ).toBeVisible();
  expect(document.body).not.toHaveTextContent(/one release at a time|skipping a release/iu);
  const steps = screen.getByRole('list', { name: 'Upgrade commands' });
  expect(within(steps).getByText('docker compose run --rm setup upgrade activate')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Check for upgrade' })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Not checked yet in this browser.');
  expect(screen.getByRole('checkbox', { name: 'Check for updates' })).toBeChecked();
});

it('names a development build and an open installation without inventing a release', async () => {
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade')
      return json(status({ phase: 'open', operationId: null, release: { name: null, metadataSchema: 42 } }));
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
  expect(await screen.findByText('Beetle (development build)')).toBeVisible();
  expect(screen.getByText(/^This build upgrades in one step from 1\.9\.0 or later\./u)).toBeVisible();
  expect(screen.getByText('No upgrade is in progress.')).toBeVisible();
  expect(screen.queryByText('Paused for upgrade')).not.toBeInTheDocument();
});

it('names the floor from the status, and no floor when the build carries none (decision 043)', () => {
  expect(pathText(status({ releases: { floor: '2.0.2' }, release: { name: '2.1.0', metadataSchema: 47 } }))).toBe(
    'Beetle 2.1.0 upgrades in one step from 2.0.2 or later. For a newer release, see the release notes for the oldest version it upgrades from.',
  );
  expect(pathText(status({ releases: { floor: null } }))).toBe(
    'Upgrading is one step from any supported release; see the release notes for the oldest version it upgrades from.',
  );
});

function upgradeServer(initial: UpgradeStatus) {
  let current = initial;
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(current);
    if (request.path === '/api/v2/installation/upgrade/drain') {
      current =
        request.method === 'POST'
          ? { ...current, phase: 'draining', operationId: '00000000-0000-4000-8000-0000000000d1' }
          : { ...current, phase: 'open', operationId: null };
      return json(current);
    }
    if (request.path === '/api/v2/installation/upgrade/activation') {
      current = { ...current, phase: 'activated' };
      return json(current);
    }
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  return api;
}

it('starts a drain after confirmation, shows the counts, and cancels it', async () => {
  const api = upgradeServer(status({ phase: 'open', operationId: null }));
  mount(api.client, routes.upgradeSettings);
  fireEvent.click(await screen.findByRole('button', { name: 'Prepare upgrade…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Prepare upgrade' });
  expect(dialog).toHaveTextContent('nothing is cancelled for you');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Start draining' }));
  expect(await screen.findByText('Draining for upgrade')).toBeVisible();
  expect(screen.getByText('1 run not finished')).toBeVisible();
  expect(screen.getByText('2 removals still freeing files')).toBeVisible();
  const drain = api.records.find((record) => record.path === '/api/v2/installation/upgrade/drain');
  expect(drain).toMatchObject({ method: 'POST', body: { scope: { kind: 'installation' } } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel upgrade' }));
  expect(await screen.findByText('No upgrade is in progress.')).toBeVisible();
  expect(api.records.some((record) => record.method === 'DELETE')).toBe(true);
});

it('shows the host commands once drained', async () => {
  const api = upgradeServer(
    status({
      phase: 'draining',
      operationId: '00000000-0000-4000-8000-0000000000d1',
      unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 },
    }),
  );
  mount(api.client, routes.upgradeSettings);
  expect(await screen.findByText('Ready to upgrade')).toBeVisible();
  const commands = screen.getByRole('list', { name: 'Drained commands' });
  expect(within(commands).getByText('docker compose run --rm setup upgrade')).toBeVisible();
  expect(within(commands).getByText(/releases\/latest\/download\/docker-compose\.yml/)).toBeVisible();
});

it('activates the fenced operation from the browser after confirmation', async () => {
  const api = upgradeServer(status());
  mount(api.client, routes.upgradeSettings);
  fireEvent.click(await screen.findByRole('button', { name: 'Activate…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Activate this release' });
  expect(dialog).toHaveTextContent('can no longer be rolled back');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
  expect(await screen.findByText('Activated')).toBeVisible();
  const activation = api.records.find((record) => record.path === '/api/v2/installation/upgrade/activation');
  expect(activation?.body).toEqual({
    scope: { kind: 'installation' },
    operationId: '00000000-0000-4000-8000-0000000000a1',
  });
});

it('describes drained work and never claims the backup fits when free space is unknown', () => {
  expect(unfinishedText({ runs: 0, exports: 0, uploads: 0, removals: 0 })).toBeNull();
  expect(unfinishedText({ runs: 2, exports: 1, uploads: 0, removals: 0 })).toBe('2 runs and 1 export still finishing');
  expect(backupText({ atLeastBytes: 5_000_000, freeBytes: { status: 'unknown', value: null } })).toBe(
    'The backup copies the data folder: at least 5 MB. Free disk space has not been reported.',
  );
  expect(backupText({ atLeastBytes: 2_000_000_000, freeBytes: { status: 'measured', value: 1_000_000_000 } })).toMatch(
    /only 1\.0 GB is free\. Free space before you prepare\./,
  );
});

it('treats an upgrade refusal as a known refusal with its own message', () => {
  expect(unknownOutcome(refusal)).toBe(false);
  expect(errorMessage(refusal)).toMatch(/paused for an upgrade, so nothing was changed/);
});

function Caller() {
  const api = useApi();
  return (
    <button type="button" onClick={() => void api.listOrganizations({ query: { limit: 1 } })}>
      Act
    </button>
  );
}

it('raises the paused banner after the first refused request and passes the reply through', async () => {
  const replies: unknown[] = [];
  const fake = {
    listOrganizations: () =>
      Promise.resolve({ ok: false, error: refusal }).then((reply) => {
        replies.push(reply);
        return reply;
      }),
  } as unknown as ApiClient;
  render(
    <MemoryRouter>
      <ApiContext.Provider value={fake}>
        <UpgradeWatch>
          <Caller />
          <UpgradeBanner />
        </UpgradeWatch>
      </ApiContext.Provider>
    </MemoryRouter>,
  );
  expect(screen.queryByText('Beetle is paused for an upgrade')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Act' }));
  expect(await screen.findByText('Beetle is paused for an upgrade')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Upgrade status' })).toHaveAttribute('href', routes.upgradeSettings);
  expect(replies).toEqual([{ ok: false, error: refusal }]);
});
