// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReleaseNotice, UpdateCheckSetting } from './index.js';
import { checkView, upgradeKnown } from './check.js';
import {
  CHECK_INTERVAL_MS,
  bundledVersion,
  cachedLatest,
  checkNow,
  setChecksEnabled,
  compareVersions,
  fetchLatest,
  latestRelease,
  latestReleaseUrl,
  pendingWhatsNew,
} from './model.js';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const release = (tag: string, extra: object = {}) =>
  new Response(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, body: 'notes', ...extra }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
function fakeFetch(reply: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(() => Promise.resolve(reply()));
}
const signal = () => new AbortController().signal;

it('orders versions by semver with prereleases before their release', () => {
  expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  expect(compareVersions('2.0.10', '2.0.9')).toBe(1);
  expect(compareVersions('1.9.9', '2.0.0')).toBe(-1);
  expect(compareVersions('2.1.0-dev', '2.1.0')).toBe(-1);
  expect(compareVersions('2.1.0', '2.1.0-rc.1')).toBe(1);
  expect(compareVersions('2.1.0-rc.2', '2.1.0-rc.10')).toBe(-1);
  expect(compareVersions('2.1.0-alpha', '2.1.0-alpha.1')).toBe(-1);
  expect(compareVersions('2.1.0-1', '2.1.0-alpha')).toBe(-1);
  expect(compareVersions('2.1.0+build', '2.1.0')).toBe(0);
  expect(compareVersions('v2.1.0', '2.0.0')).toBeNull();
  expect(compareVersions('2.1', '2.0.0')).toBeNull();
  expect(bundledVersion).toBeNull();
});

it('asks GitHub with only an Accept header, no credentials and no referrer', async () => {
  const fetcher = fakeFetch(() => release('v2.1.0'));
  expect(await fetchLatest(fetcher, signal())).toBe('2.1.0');
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(latestReleaseUrl);
  expect(init).toMatchObject({
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  expect(Object.keys(init!.headers as object)).toEqual(['Accept']);
});

it('ignores drafts, prereleases, odd tags, oversized and failed replies', async () => {
  expect(await fetchLatest(fakeFetch(() => release('v2.1.0', { prerelease: true })), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => release('v2.1.0', { draft: true })), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => release('2.1.0')), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => release('v2.1.0-rc.1')), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => new Response('{}', { status: 403 })), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => new Response('not json')), signal())).toBeNull();
  expect(await fetchLatest(fakeFetch(() => new Response('x'.repeat(600 * 1024))), signal())).toBeNull();
  expect(await fetchLatest(vi.fn<typeof fetch>(() => Promise.reject(new TypeError('offline'))), signal())).toBeNull();
});

it('checks at most once per 24 hours, caching failures too', async () => {
  const now = Date.UTC(2026, 11, 11);
  const fetcher = fakeFetch(() => release('v2.1.0'));
  expect(await latestRelease(fetcher, signal(), now)).toBe('2.1.0');
  expect(await latestRelease(fetcher, signal(), now + CHECK_INTERVAL_MS - 1)).toBe('2.1.0');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('offline')));
  expect(await latestRelease(failing, signal(), now + CHECK_INTERVAL_MS)).toBe('2.1.0');
  expect(await latestRelease(failing, signal(), now + CHECK_INTERVAL_MS + 1000)).toBe('2.1.0');
  expect(failing).toHaveBeenCalledTimes(1);
});

it('does not record a check the caller abandoned', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
  );
  const pending = latestRelease(fetcher, controller.signal, 1000);
  controller.abort();
  expect(await pending).toBeNull();
  const next = fakeFetch(() => release('v2.1.0'));
  expect(await latestRelease(next, signal(), 2000)).toBe('2.1.0');
  expect(next).toHaveBeenCalledTimes(1);
});

it('shows a dismissable update card per version, with release notes', async () => {
  const fetcher = fakeFetch(() => release('v2.1.0'));
  render(<ReleaseNotice installed="2.0.0" fetcher={fetcher} />);
  expect(await screen.findByText('Update available')).toBeVisible();
  expect(screen.getByText(/Version 2\.1\.0 is ready to install/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'View release notes' })).toHaveAttribute(
    'href',
    'https://github.com/beetlestance/beetle-lab/releases/tag/v2.1.0',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss update 2.1.0' }));
  expect(screen.queryByText('Update available')).not.toBeInTheDocument();
  cleanup();
  render(<ReleaseNotice installed="2.0.0" fetcher={fetcher} />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('Update available')).not.toBeInTheDocument();
  localStorage.setItem('beetle.updates.latest', JSON.stringify({ checkedAt: Date.now(), version: '2.2.0' }));
  cleanup();
  render(<ReleaseNotice installed="2.0.0" fetcher={fetcher} />);
  expect(await screen.findByText(/Version 2\.2\.0 is ready to install/)).toBeVisible();
});

it('offers a newer release to a prerelease install and nothing when already current', async () => {
  render(<ReleaseNotice installed="2.1.0-dev" fetcher={fakeFetch(() => release('v2.1.0'))} />);
  expect(await screen.findByText(/Version 2\.1\.0 is ready to install/)).toBeVisible();
  cleanup();
  localStorage.clear();
  const current = fakeFetch(() => release('v2.1.0'));
  const { container } = render(<ReleaseNotice installed="2.1.0" fetcher={current} />);
  await waitFor(() => expect(current).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
});

it('stays silent when the check fails', async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('Failed to fetch')));
  const { container } = render(<ReleaseNotice installed="2.0.0" fetcher={fetcher} />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
});

it('makes no request when turned off or for a development build', async () => {
  render(<UpdateCheckSetting />);
  const box = screen.getByRole('checkbox', { name: 'Check for updates' });
  expect(box).toBeChecked();
  fireEvent.click(box);
  expect(box).not.toBeChecked();
  expect(localStorage.getItem('beetle.updates.check')).toBe('off');
  const fetcher = fakeFetch(() => release('v2.1.0'));
  render(<ReleaseNotice installed="2.0.0" fetcher={fetcher} />);
  render(<ReleaseNotice installed={null} fetcher={fetcher} />);
  localStorage.clear();
  render(<ReleaseNotice installed="development" fetcher={fetcher} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetcher).not.toHaveBeenCalled();
});

it("records the first visit silently, then shows What's new once the install moves forward", async () => {
  const quiet = fakeFetch(() => new Response('{}', { status: 404 }));
  expect(pendingWhatsNew('2.0.0')).toBeNull();
  expect(localStorage.getItem('beetle.release.seen')).toBe('2.0.0');
  expect(pendingWhatsNew('2.0.0')).toBeNull();
  render(<ReleaseNotice installed="2.1.0" fetcher={quiet} />);
  expect(await screen.findByText("What's new in 2.1.0")).toBeVisible();
  expect(screen.getByRole('link', { name: 'Read the release notes' })).toHaveAttribute(
    'href',
    '/docs/reference/release-notes/',
  );
  cleanup();
  render(<ReleaseNotice installed="2.1.0" fetcher={quiet} />);
  expect(await screen.findByText("What's new in 2.1.0")).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: "Dismiss what's new in 2.1.0" }));
  expect(screen.queryByText("What's new in 2.1.0")).not.toBeInTheDocument();
  expect(pendingWhatsNew('2.1.0')).toBeNull();
  expect(pendingWhatsNew('2.0.0')).toBeNull();
  expect(pendingWhatsNew('2.2.0-dev')).toBeNull();
});

it('checks now on request, past the daily limit and the setting, and records the outcome', async () => {
  const now = Date.UTC(2026, 11, 11);
  setChecksEnabled(false);
  const fetcher = fakeFetch(() => release('v2.1.0'));
  // Off stops the daily notice from asking; Check for upgrade is an explicit request.
  expect(await checkNow(fetcher, signal(), now)).toEqual({ checkedAt: now, version: '2.1.0', failed: false, succeededAt: now });
  expect(await checkNow(fetcher, signal(), now + 1000)).toMatchObject({ checkedAt: now + 1000 });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('offline')));
  expect(await checkNow(failing, signal(), now + 2000)).toEqual({
    checkedAt: now + 2000,
    version: '2.1.0',
    failed: true,
    succeededAt: now + 1000,
  });
  expect(cachedLatest()).toMatchObject({ failed: true, succeededAt: now + 1000 });
  expect(localStorage.getItem('beetle.updates.check')).toBe('off');
});

it('reads records written before failures were marked', () => {
  localStorage.setItem('beetle.updates.latest', JSON.stringify({ checkedAt: 5, version: '2.0.2' }));
  expect(cachedLatest()).toEqual({ checkedAt: 5, version: '2.0.2', failed: false, succeededAt: 5 });
  localStorage.setItem('beetle.updates.latest', JSON.stringify({ checkedAt: 5, version: null }));
  expect(cachedLatest()).toEqual({ checkedAt: 5, version: null, failed: true, succeededAt: null });
  localStorage.setItem('beetle.updates.latest', '{}');
  expect(cachedLatest()).toBeNull();
});

it('describes each check outcome against the installed release', () => {
  const ok = (version: string) => ({ checkedAt: 1, version, failed: false, succeededAt: 1 });
  expect(checkView('2.1.0', null)).toEqual({ kind: 'none' });
  expect(checkView('2.1.0', ok('2.1.0'))).toMatchObject({ kind: 'current', latest: '2.1.0' });
  expect(checkView('2.1.0', ok('2.0.2'))).toMatchObject({ kind: 'current', latest: '2.0.2' });
  expect(checkView('2.1.0', ok('2.1.1'))).toEqual({ kind: 'available', latest: '2.1.1', checkedAt: 1 });
  expect(checkView('2.1.0', ok('2.4.0'))).toEqual({ kind: 'available', latest: '2.4.0', checkedAt: 1 });
  expect(checkView(null, ok('2.1.0'))).toMatchObject({ kind: 'development' });
  const failed = { checkedAt: 2, version: '2.2.0', failed: true, succeededAt: 1 };
  expect(checkView('2.1.0', failed)).toEqual({ kind: 'failed', checkedAt: 2, succeededAt: 1, known: '2.2.0' });
  expect(upgradeKnown('2.1.0', failed)).toBe(true);
  expect(upgradeKnown('2.1.0', ok('2.1.0'))).toBe(false);
  expect(upgradeKnown(null, ok('2.2.0'))).toBe(false);
  expect(upgradeKnown('2.1.0', null)).toBe(false);
});
