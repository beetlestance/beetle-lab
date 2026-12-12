// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UpgradeStatus } from '@beetle/contracts/api';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { latestReleaseUrl } from '../release-notice/model.js';
import { checkedTime } from './check.js';
import { upgradeStatus } from './test-fixtures.js';

const NOW = Date.UTC(2026, 11, 12, 9, 30);
const HOUR = 60 * 60_000;
const YESTERDAY = NOW - 25 * HOUR;
/** Times as the viewer's locale and zone show them. */
const at = (time: number) => checkedTime(time, NOW);
const open = (name = '2.1.0') =>
  upgradeStatus({ phase: 'open', operationId: null, release: { name, metadataSchema: 47 } });
const release = (tag: string) =>
  new Response(JSON.stringify({ tag_name: tag, draft: false, prerelease: false }), { status: 200 });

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

/** GitHub as the browser sees it: only the latest release is ever asked for. */
function github(latest: string | 'down') {
  const fetcher = vi.fn<typeof fetch>((input) => {
    if (latest === 'down') return Promise.reject(new TypeError('Failed to fetch'));
    if (String(input) === latestReleaseUrl) return Promise.resolve(release(`v${latest}`));
    return Promise.resolve(new Response('{}', { status: 404 }));
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

function screenFor(status: UpgradeStatus) {
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(status);
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
}
const resultText = async () => {
  // The first mount loads the settings route; a loaded machine takes longer than the default 1 s.
  await screen.findByText('No upgrade is in progress.', {}, { timeout: 5000 });
  return document.querySelector('.upgrade-check-result')!;
};
const remember = (record: object) => localStorage.setItem('beetle.updates.latest', JSON.stringify(record));
const prepare = () => screen.getByRole('button', { name: 'Prepare upgrade…' });

it('shows a time today as a clock and an earlier one with its day', () => {
  expect(at(NOW)).toMatch(/^\d\d:\d\d$/u);
  expect(at(YESTERDAY)).toMatch(/\d\d:\d\d$/u);
  expect(at(YESTERDAY)).not.toBe(at(YESTERDAY + 24 * HOUR));
  expect(at(YESTERDAY).length).toBeGreaterThan(5);
});

it('says up to date after a check and keeps Prepare as a quiet link', async () => {
  const fetcher = github('2.1.0');
  screenFor(open());
  const live = await resultText();
  expect(live).toHaveAttribute('role', 'status');
  expect(live).toHaveTextContent('Not checked yet in this browser.');
  expect(prepare()).not.toHaveClass('btn-primary');
  expect(screen.getByText(/Upgrading from a downloaded release\?/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check for upgrade' }));
  await waitFor(() => expect(live).toHaveTextContent(`Up to date: 2.1.0 is the latest release (checked ${at(NOW)}).`), {
    timeout: 5000,
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![0]).toBe(latestReleaseUrl);
  expect(prepare()).not.toHaveClass('btn-primary');
  expect(JSON.parse(localStorage.getItem('beetle.updates.latest')!)).toMatchObject({ version: '2.1.0', failed: false });
});

it('shows a newer release with its notes and makes Prepare the primary action', async () => {
  const fetcher = github('2.2.0');
  screenFor(open());
  await resultText();
  fireEvent.click(screen.getByRole('button', { name: 'Check for upgrade' }));
  expect(await screen.findByText('2.2.0 is available')).toBeVisible();
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([latestReleaseUrl]);
  expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
    'href',
    'https://github.com/beetlestance/beetle-lab/releases/tag/v2.2.0',
  );
  expect(screen.getByText(/Prepare upgrade drains this installation, then the host commands install 2\.2\.0/)).toBeVisible();
  expect(prepare()).toHaveClass('btn-primary');
  expect(screen.queryByText(/Upgrading from a downloaded release/)).not.toBeInTheDocument();
});

it('words a release several versions ahead neutrally, leaving the path to its notes', async () => {
  // From the daily check alone: the screen is informative before any click.
  remember({ checkedAt: NOW - HOUR, version: '2.4.0', failed: false, succeededAt: NOW - HOUR });
  const fetcher = github('2.4.0');
  screenFor(open());
  const live = await resultText();
  expect(live).toHaveTextContent(`2.4.0 is available (checked ${at(NOW - HOUR)}) · Release notes`);
  expect(live).toHaveTextContent(
    'Upgrading from 2.1.0 is one step; see the release notes for the oldest version it upgrades from.',
  );
  expect(live).not.toHaveTextContent(/one release at a time|more than one release|release after/u);
  expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute(
    'href',
    'https://github.com/beetlestance/beetle-lab/releases/tag/v2.4.0',
  );
  expect(prepare()).toHaveClass('btn-primary');
  expect(fetcher).not.toHaveBeenCalled();
});

it('says GitHub could not be reached, with the last successful check', async () => {
  // A record from before `failed` existed: a version means it succeeded.
  remember({ checkedAt: YESTERDAY, version: '2.1.0' });
  github('down');
  screenFor(open());
  const live = await resultText();
  expect(live).toHaveTextContent(`Up to date: 2.1.0 is the latest release (checked ${at(YESTERDAY)}).`);
  fireEvent.click(screen.getByRole('button', { name: 'Check for upgrade' }));
  await waitFor(() =>
    expect(live).toHaveTextContent(
      `Couldn’t reach GitHub (tried ${at(NOW)}). Last successful check: ${at(YESTERDAY)}, when 2.1.0 was the latest release.`,
    ),
  );
  expect(prepare()).not.toHaveClass('btn-primary');
  cleanup();
  localStorage.clear();
  screenFor(open());
  fireEvent.click(await screen.findByRole('button', { name: 'Check for upgrade' }));
  expect(await screen.findByText(/No check has succeeded in this browser yet\./)).toBeVisible();
});

it('checks on request while the daily check is off, and shows nothing checked before', async () => {
  localStorage.setItem('beetle.updates.check', 'off');
  const fetcher = github('2.2.0');
  screenFor(open());
  const live = await resultText();
  expect(live).toHaveTextContent('Not checked: the daily check is off in this browser.');
  expect(screen.getByRole('checkbox', { name: 'Check for updates' })).not.toBeChecked();
  expect(screen.getByText(/even when Check for updates below is off\. Nothing about this installation is sent\./)).toBeVisible();
  expect(prepare()).not.toHaveClass('btn-primary');
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check for upgrade' }));
  expect(await screen.findByText('2.2.0 is available')).toBeVisible();
  expect(fetcher.mock.calls[0]![0]).toBe(latestReleaseUrl);
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  expect(localStorage.getItem('beetle.updates.check')).toBe('off');
  expect(prepare()).toHaveClass('btn-primary');
});
