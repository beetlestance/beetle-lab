// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApiClient, ApiClientResult, UpgradeStatus } from '@beetle/contracts/api';
import { ApiContext, useApi } from '../../app/api.js';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { blockedTitle, upgradeBlockers } from './blockers.js';
import { UpgradeOffline, stillOfflineAfterMs } from './offline.js';
import { UpgradeWatch, observe } from './watch.js';
import { parseAnnouncement, readAnnouncement, storeAnnouncement } from './announced.js';
import { upgradeStatus } from './test-fixtures.js';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
});

function status(overrides: Partial<UpgradeStatus> = {}): UpgradeStatus {
  return upgradeStatus({
    phase: 'draining',
    operationId: '00000000-0000-4000-8000-0000000000d1',
    unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 },
    ...overrides,
  });
}
const lowSpace = { atLeastBytes: 3_000_000_000, freeBytes: { status: 'measured' as const, value: 1_000_000_000 } };
const unknownSpace = { atLeastBytes: 3_000_000_000, freeBytes: { status: 'unknown' as const, value: null } };

it('names each reason the upgrade cannot go on, with where to resolve it', () => {
  const draining = upgradeBlockers(
    status({ unfinished: { runs: 2, exports: 0, uploads: 1, removals: 0 }, backup: lowSpace }),
  );
  expect(draining.map((blocker) => [blocker.id, blocker.kind, blocker.link.to])).toEqual([
    ['runs', 'wait', routes.workspaces],
    ['uploads', 'wait', routes.workspaces],
    ['space', 'fix', routes.capacitySettings],
  ]);
  expect(blockedTitle(draining)).toBe('Draining for upgrade');
  // Before a drain, unfinished work is not a reason: the drain waits for it.
  const open = upgradeBlockers(status({ phase: 'open', unfinished: { runs: 2, exports: 0, uploads: 0, removals: 0 } }));
  expect(open).toEqual([]);
  expect(blockedTitle(upgradeBlockers(status({ phase: 'open', backup: lowSpace })))).toBe('Upgrade blocked');
  expect(blockedTitle(upgradeBlockers(status({ backup: unknownSpace })))).toBe('Check before you upgrade');
  expect(upgradeBlockers(status({ phase: 'fenced', backup: lowSpace }))).toEqual([]);
});

function serve(current: UpgradeStatus) {
  return testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(current);
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
}

it('shows a blocked drain with each reason and link, and no host commands', async () => {
  mount(
    serve(status({ unfinished: { runs: 0, exports: 0, uploads: 2, removals: 0 }, backup: lowSpace })).client,
    routes.upgradeSettings,
  );
  expect(await screen.findByText('Draining for upgrade')).toBeVisible();
  const list = screen.getByRole('list', { name: 'What blocks the upgrade' });
  expect(within(list).getByText('2 unfinished uploads')).toBeVisible();
  expect(within(list).getByText('Not enough space for the backup')).toBeVisible();
  expect(within(list).getByRole('link', { name: 'Host disk' })).toHaveAttribute('href', routes.capacitySettings);
  expect(within(list).getByRole('link', { name: 'Open workspaces' })).toHaveAttribute('href', routes.workspaces);
  expect(screen.queryByRole('list', { name: 'Drained commands' })).not.toBeInTheDocument();
});

it('shows the host commands once drained, still naming unknown free space', async () => {
  mount(serve(status({ backup: unknownSpace })).client, routes.upgradeSettings);
  expect(await screen.findByText('Ready to upgrade')).toBeVisible();
  expect(screen.getByText('Free disk space is unknown')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Check the agent' })).toHaveAttribute('href', routes.engines);
  expect(screen.getByRole('list', { name: 'Drained commands' })).toBeVisible();
});

it('blocks an open installation without space, while Prepare stays available', async () => {
  mount(serve(status({ phase: 'open', operationId: null, backup: lowSpace })).client, routes.upgradeSettings);
  expect(await screen.findByText('Upgrade blocked')).toBeVisible();
  expect(screen.getByRole('list', { name: 'What blocks the upgrade' })).toHaveTextContent(/only 1\.0 GB is free/);
  expect(screen.getByRole('button', { name: 'Prepare upgrade…' })).toBeEnabled();
});

const down: ApiClientResult<unknown> = { ok: false, error: { kind: 'transport' } };
const up = (phase: UpgradeStatus['phase']): ApiClientResult<unknown> => ({ ok: true, value: status({ phase }) });

const op = '00000000-0000-4000-8000-0000000000d1';
const other = '00000000-0000-4000-8000-0000000000e2';
const withOp = (phase: UpgradeStatus['phase'], operationId: string | null): ApiClientResult<unknown> => ({
  ok: true,
  value: status({ phase, operationId }),
});

it('treats a stopped backend as offline only after the upgrade was announced', () => {
  const start = { paused: false, announcement: null };
  expect(observe(start, 'listRuns', down, 5)).toBe(start);
  const announced = observe(start, 'getUpgradeStatus', up('draining'), 1);
  expect(announced.announcement).toEqual({ operationId: op, phase: 'draining', offlineSince: null });
  const offline = observe(announced, 'listRuns', down, 7);
  expect(offline.announcement?.offlineSince).toBe(7);
  expect(observe(offline, 'listRuns', down, 9).announcement?.offlineSince).toBe(7);
  const proxy = observe(announced, 'listRuns', { ok: false, error: { kind: 'response', status: 502 } }, 8);
  expect(proxy.announcement?.offlineSince).toBe(8);
  // Any served reply ends the spell without ending the announcement.
  expect(observe(offline, 'listRuns', { ok: true, value: {} }, 10).announcement).toEqual(announced.announcement);
});

it('clears the announcement only for open or activated with a different operation or none', () => {
  const fenced = observe({ paused: false, announcement: null }, 'getUpgradeStatus', withOp('fenced', op), 1);
  // The same operation activated stays announced: setup restarts the services to record it.
  const activated = observe(fenced, 'getUpgradeStatus', withOp('activated', op), 2);
  expect(activated.announcement).toEqual({ operationId: op, phase: 'activated', offlineSince: null });
  expect(observe(fenced, 'getUpgradeStatus', withOp('activated', other), 3).announcement).toBeNull();
  expect(observe(fenced, 'getUpgradeStatus', withOp('open', null), 3).announcement).toBeNull();
  // A refusal alone announces, without an operation; the next open status clears it.
  const refusal: ApiClientResult<unknown> = {
    ok: false,
    error: { kind: 'protocol', status: 503, protocol: { code: 'upgrade_pending' } as never },
  };
  const refused = observe({ paused: false, announcement: null }, 'patchInstallationSettings', refusal, 4);
  expect(refused).toEqual({ paused: true, announcement: { operationId: null, phase: null, offlineSince: null } });
  expect(observe(refused, 'getUpgradeStatus', withOp('open', null), 5).announcement).toBeNull();
});

it('reads only a well-formed stored announcement', () => {
  const good = { operationId: op, phase: 'fenced', offlineSince: 12 };
  expect(parseAnnouncement(JSON.stringify(good))).toEqual(good);
  expect(parseAnnouncement(JSON.stringify({ ...good, extra: 1 }))).toBeNull();
  expect(parseAnnouncement(JSON.stringify({ ...good, phase: 'open' }))).toBeNull();
  expect(parseAnnouncement(JSON.stringify({ ...good, operationId: 'x' }))).toBeNull();
  expect(parseAnnouncement('{')).toBeNull();
  expect(parseAnnouncement('x'.repeat(300))).toBeNull();
  storeAnnouncement(good as never);
  expect(readAnnouncement()).toEqual(good);
  storeAnnouncement(null);
  expect(readAnnouncement()).toBeNull();
});

function Reads() {
  const api = useApi();
  return (
    <>
      <button type="button" onClick={() => void api.getUpgradeStatus()}>
        Status
      </button>
      <button type="button" onClick={() => void api.listOrganizations({ query: { limit: 1 } })}>
        Read
      </button>
    </>
  );
}

it('says offline for the upgrade, then still offline after ten minutes, never success', async () => {
  vi.useFakeTimers();
  let serving = true;
  const reply = <T,>(value: T) => Promise.resolve(serving ? { ok: true as const, value } : down);
  const getUpgradeStatus = vi.fn(() => reply(status({ phase: 'fenced' })));
  const fake = {
    getUpgradeStatus,
    listOrganizations: () => reply({ scope: { kind: 'installation' }, items: [], nextCursor: null }),
  } as unknown as ApiClient;
  render(
    <MemoryRouter>
      <ApiContext.Provider value={fake}>
        <UpgradeWatch>
          <QueryClientProvider client={new QueryClient()}>
            <Reads />
            <UpgradeOffline>
              <p>Lost connection</p>
            </UpgradeOffline>
          </QueryClientProvider>
        </UpgradeWatch>
      </ApiContext.Provider>
    </MemoryRouter>,
  );
  const step = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  // A stop before any announcement stays an ordinary lost connection.
  serving = false;
  fireEvent.click(screen.getByRole('button', { name: 'Read' }));
  await step(0);
  expect(screen.getByText('Lost connection')).toBeVisible();
  // Announced: the tab reads the fenced phase, then Beetle stops.
  serving = true;
  fireEvent.click(screen.getByRole('button', { name: 'Status' }));
  await step(0);
  serving = false;
  fireEvent.click(screen.getByRole('button', { name: 'Read' }));
  await step(0);
  expect(screen.getByText('Beetle is offline for the upgrade')).toBeVisible();
  // Kept for a reload while the backend is down.
  expect(readAnnouncement()).toMatchObject({ phase: 'fenced', offlineSince: expect.any(Number) });
  expect(screen.queryByText('Lost connection')).not.toBeInTheDocument();
  const calls = getUpgradeStatus.mock.calls.length;
  await step(2_000);
  expect(getUpgradeStatus.mock.calls.length).toBe(calls + 1);
  await step(4_000);
  expect(getUpgradeStatus.mock.calls.length).toBe(calls + 2);
  for (let waited = 6_000; waited <= stillOfflineAfterMs; waited += 30_000) await step(30_000);
  expect(screen.getByText('Still offline')).toBeVisible();
  expect(screen.getByText('docker compose run --rm setup upgrade status')).toBeVisible();
  expect(screen.queryByText(/activated|succeeded|complete/i)).not.toBeInTheDocument();
  // Only a status read from a serving backend ends it.
  serving = true;
  fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
  await step(0);
  expect(screen.queryByText('Still offline')).not.toBeInTheDocument();
  expect(screen.getByText('Lost connection')).toBeVisible();
});

it('starts more than two reasons collapsed, each a keyboard-operable disclosure', async () => {
  const many = status({ unfinished: { runs: 2, exports: 1, uploads: 0, removals: 3 }, backup: lowSpace });
  mount(serve(many).client, routes.upgradeSettings);
  expect(await screen.findByText('Draining for upgrade')).toBeVisible();
  expect(screen.getByText('New work is paused. The upgrade waits on 4 reasons below.')).toBeVisible();
  const runs = screen.getByText('2 runs not finished');
  expect(runs.tagName).toBe('SUMMARY');
  expect(runs.closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText(/Let them finish or cancel them/)).not.toBeVisible();
  fireEvent.click(runs);
  expect(runs.closest('details')).toHaveAttribute('open');
  // The action sits in the panel's footer, not beside the list.
  const cancel = screen.getByRole('button', { name: 'Cancel upgrade' });
  expect(cancel.closest('footer')).toHaveClass('upgrade-panel-actions');
});
