// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpgradeStatus } from '@beetle/contracts/api';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { releaseFloorUrl } from '../release-notice/index.js';
import { floorCheck, metadataCheck, spaceCheck } from './pre-checks.js';
import { upgradeStatus } from './test-fixtures.js';

// Decision 071: the pre-checks an upgrade would otherwise fail on, named before anything stops.
const NOW = Date.UTC(2026, 11, 18, 9, 30);
const GB = 1_000_000_000;
const checks = (overrides: Partial<NonNullable<UpgradeStatus['preChecks']>> = {}) => ({
  space: { outcome: 'pass' as const, code: null, requiredBytes: 3_300_000_000 },
  metadata: { outcome: 'pass' as const, path: 'sealed_copy' as const, rollback: 'automatic' as const },
  ...overrides,
});
const open = (preChecks: UpgradeStatus['preChecks'] = checks(), free = 50 * GB) =>
  upgradeStatus({
    phase: 'open',
    operationId: null,
    release: { name: '2.0.0', metadataSchema: 47 },
    backup: { atLeastBytes: 3 * GB, freeBytes: { status: 'measured', value: free } },
    ...(preChecks ? { preChecks } : {}),
  });

describe('floorCheck', () => {
  const input = { installed: '2.0.0', target: '2.2.0', floor: '2.0.0', status: 'known' as const };
  it('passes at or above the newer release’s floor', () => {
    expect(floorCheck(input)).toMatchObject({ outcome: 'pass', code: null });
    expect(floorCheck({ ...input, floor: '1.9.0' }).outcome).toBe('pass');
  });
  it('refuses release_not_supported below it, naming the floor', () => {
    expect(floorCheck({ ...input, floor: '2.1.0' })).toMatchObject({
      outcome: 'refused',
      code: 'upgrade_blocked release_not_supported',
      text: '2.2.0 upgrades from 2.1.0 or later; this is 2.0.0. Upgrade to 2.1.0 or later first.',
    });
    // A prerelease install sorts before its release.
    expect(floorCheck({ ...input, installed: '2.0.0-rc.1' }).outcome).toBe('refused');
  });
  it('stays unknown without a newer release, a floor or a release version', () => {
    expect(floorCheck({ ...input, target: null, floor: null, status: 'none' }).outcome).toBe('unknown');
    expect(floorCheck({ ...input, floor: null, status: 'unread' }).text).toMatch(/^Prepare upgrade reads/u);
    expect(floorCheck({ ...input, floor: null, status: 'reading' }).text).toMatch(/^Reading/u);
    expect(floorCheck({ ...input, floor: null, status: 'failed' }).text).toMatch(/release notes/u);
    expect(floorCheck({ ...input, installed: null }).outcome).toBe('unknown');
  });
});

describe('spaceCheck and metadataCheck', () => {
  const backup = (free: number | null) => ({
    atLeastBytes: 3 * GB,
    freeBytes:
      free === null ? { status: 'unknown' as const, value: null } : { status: 'measured' as const, value: free },
  });
  it('maps the backend’s space outcome, with insufficient_space for a refusal', () => {
    expect(spaceCheck(checks().space, backup(50 * GB)).outcome).toBe('pass');
    const refused = { outcome: 'refused' as const, code: 'insufficient_space' as const, requiredBytes: 3_300_000_000 };
    expect(spaceCheck(refused, backup(GB))).toMatchObject({
      outcome: 'refused',
      code: 'upgrade_blocked insufficient_space',
    });
    const unknown = { outcome: 'unknown' as const, code: null, requiredBytes: 3_300_000_000 };
    expect(spaceCheck(unknown, backup(null)).outcome).toBe('unknown');
  });
  it('warns that an in-place PostgreSQL migration needs the operator’s backup', () => {
    expect(metadataCheck(checks().metadata).outcome).toBe('pass');
    expect(metadataCheck({ outcome: 'pass', path: 'schema_copy', rollback: 'automatic' }).outcome).toBe('pass');
    expect(metadataCheck({ outcome: 'pass', path: 'in_place', rollback: 'operator_backup' })).toMatchObject({
      outcome: 'warning',
      text: expect.stringMatching(/Back up the database first\.$/u) as string,
    });
    expect(metadataCheck({ outcome: 'unknown', path: null, rollback: null }).outcome).toBe('unknown');
  });
});

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function screenFor(status: UpgradeStatus) {
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(status);
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
}
const list = async () => {
  await screen.findByText('No upgrade is in progress.', {}, { timeout: 5000 });
  return screen.getByRole('list', { name: 'Pre-checks' });
};
const row = (items: HTMLElement, label: string) =>
  within(items)
    .getAllByRole('listitem')
    .find((item) => item.textContent?.startsWith(label))!;
/** A newer release this browser already knows of, from an earlier check. */
const knowNewer = (version = '2.2.0') =>
  localStorage.setItem(
    'beetle.updates.latest',
    JSON.stringify({ checkedAt: NOW, version, failed: false, succeededAt: NOW }),
  );
function github(floor: string | 'down') {
  const fetcher = vi.fn<typeof fetch>(() =>
    floor === 'down'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(new Response(JSON.stringify({ version: '2.2.0', beetle: { upgradesFrom: floor } }))),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

it('names a refused space check and an in-place metadata path, with the host code under Details', async () => {
  const refused = { outcome: 'refused' as const, code: 'insufficient_space' as const, requiredBytes: 3_300_000_000 };
  const inPlace = { outcome: 'pass' as const, path: 'in_place' as const, rollback: 'operator_backup' as const };
  screenFor(open(checks({ space: refused, metadata: inPlace }), 3_100_000_000));
  const items = await list();
  expect(row(items, 'Free space')).toHaveTextContent('Refused');
  expect(row(items, 'Free space')).toHaveTextContent('needs 3.3 GB with its margin; only 3.1 GB is free');
  expect(within(row(items, 'Free space')).getByText('upgrade_blocked insufficient_space')).toBeInTheDocument();
  expect(row(items, 'Metadata')).toHaveTextContent('Back up first');
  // The blocker panel uses the same margin, and the separate Backup fact gives way to the check.
  expect(screen.getByText('Not enough space for the backup')).toBeInTheDocument();
  expect(screen.queryByText('Backup')).not.toBeInTheDocument();
});

it('asks nothing of GitHub until Prepare, then reads the newer release’s floor and refuses below it', async () => {
  knowNewer();
  const fetcher = github('2.1.0');
  screenFor(open());
  const items = await list();
  expect(row(items, 'Release floor')).toHaveTextContent(
    'Prepare upgrade reads the oldest release 2.2.0 upgrades from.',
  );
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare upgrade…' }));
  await waitFor(() => expect(row(items, 'Release floor')).toHaveTextContent('Refused'));
  expect(row(items, 'Release floor')).toHaveTextContent('Upgrade to 2.1.0 or later first.');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(releaseFloorUrl('2.2.0'));
  expect(init).toMatchObject({
    headers: { Accept: 'application/vnd.github.raw+json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  expect(JSON.parse(localStorage.getItem('beetle.updates.floor')!)).toEqual({ version: '2.2.0', floor: '2.1.0' });
});

it('passes at the floor and reuses a recorded floor without asking again', async () => {
  knowNewer();
  localStorage.setItem('beetle.updates.floor', JSON.stringify({ version: '2.2.0', floor: '1.9.0' }));
  const fetcher = github('1.9.0');
  screenFor(open());
  const items = await list();
  expect(row(items, 'Release floor')).toHaveTextContent('Passed');
  fireEvent.click(screen.getByRole('button', { name: 'Prepare upgrade…' }));
  expect(fetcher).not.toHaveBeenCalled();
});

it('stays unknown when GitHub does not answer, and records nothing', async () => {
  knowNewer();
  github('down');
  screenFor(open());
  const items = await list();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare upgrade…' }));
  await waitFor(() => expect(row(items, 'Release floor')).toHaveTextContent('Couldn’t read the oldest release'));
  expect(row(items, 'Release floor')).toHaveTextContent('Not known');
  expect(localStorage.getItem('beetle.updates.floor')).toBeNull();
});
