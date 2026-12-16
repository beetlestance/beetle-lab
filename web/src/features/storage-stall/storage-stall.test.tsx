// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApiClient, ApiClientFailure } from '@beetle/contracts/api';
import { ApiContext, errorMessage, unknownOutcome, useApi } from '../../app/api.js';
import { installationStatus } from '../engines/test-fixtures.js';
import { StorageStallBanner } from './StorageStallBanner.js';
import { STALL_POLL_MS, StorageStallWatch, lowAfter, stallAfter, storeAfter } from './watch.js';

const TITLE = 'Storage is stalled; new runs are paused until it recovers';
const refusal: ApiClientFailure = {
  kind: 'protocol',
  status: 503,
  protocol: {
    code: 'storage_stalled',
    message: 'Storage stalled',
    requestId: '12345678-1234-4234-8234-123456789012',
    retryable: true,
    fields: [],
  },
};
const stalledStatus = installationStatus('ready', { storageStall: 'storage_stalled' });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('raises on a refusal or a stalled status, and clears on a clear status or admitted work', () => {
  expect(stallAfter(false, 'createRun', { ok: false, error: refusal })).toBe(true);
  expect(stallAfter(false, 'getInstallationStatus', { ok: true, value: stalledStatus })).toBe(true);
  expect(stallAfter(true, 'getInstallationStatus', { ok: true, value: installationStatus() })).toBe(false);
  expect(stallAfter(true, 'createExport', { ok: true, value: {} })).toBe(false);
  expect(stallAfter(true, 'listRuns', { ok: true, value: {} })).toBe(true);
  expect(stallAfter(true, 'cancelRun', { ok: false, error: { kind: 'transport' } })).toBe(true);
  expect(stallAfter(false, 'listRuns', { ok: false, error: { kind: 'protocol', status: 503 } })).toBe(false);
});

it('treats a stall refusal as a known refusal that wrote nothing, with its own message', () => {
  expect(unknownOutcome(refusal)).toBe(false);
  expect(errorMessage(refusal)).toBe(
    'Storage is stalled, so nothing was started. New runs, exports and uploads start again on their own once storage recovers.',
  );
});

function Caller() {
  const api = useApi();
  return (
    <button type="button" onClick={() => void api.createRun({} as Parameters<ApiClient['createRun']>[0])}>
      Start
    </button>
  );
}

it('shows the banner after a refusal, polls the status while stalled, and leaves once storage recovers', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const statuses = [stalledStatus, installationStatus()];
  const getInstallationStatus = vi.fn(() => Promise.resolve({ ok: true, value: statuses.shift() }));
  const fake = {
    createRun: () => Promise.resolve({ ok: false, error: refusal }),
    getInstallationStatus,
  } as unknown as ApiClient;
  render(
    <ApiContext.Provider value={fake}>
      <StorageStallWatch>
        <Caller />
        <StorageStallBanner />
      </StorageStallWatch>
    </ApiContext.Provider>,
  );
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  expect(getInstallationStatus).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(await screen.findByText(TITLE)).toBeVisible();
  expect(screen.getByRole('status')).toHaveClass('banner-warning');
  // Still stalled at the first read; the second read reports none and the banner leaves.
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS));
  expect(getInstallationStatus).toHaveBeenCalledTimes(1);
  expect(screen.getByText(TITLE)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS));
  expect(getInstallationStatus).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  // No polling once it cleared.
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS * 3));
  expect(getInstallationStatus).toHaveBeenCalledTimes(2);
});

const STORE_TITLE = 'The artefact store is unreachable; new runs are paused until it answers';
const unavailable: ApiClientFailure = {
  kind: 'protocol',
  status: 503,
  protocol: { ...refusal.protocol!, code: 'storage_unavailable', message: 'Storage unavailable' },
};
const unreachableStatus = installationStatus('ready', {
  storeStatus: { artefacts: 'unreachable', checkedAt: '2026-01-01T00:00:04.000Z' },
});
const reachableStatus = installationStatus('ready', {
  storeStatus: { artefacts: 'reachable', checkedAt: '2026-01-01T00:00:14.000Z' },
});

it('knows the artefact store is unreachable only from the status; a refusal makes it a suspicion', () => {
  expect(storeAfter('clear', 'createRun', { ok: false, error: unavailable })).toBe('suspect');
  expect(storeAfter('clear', 'listRuns', { ok: false, error: unavailable })).toBe('clear');
  expect(storeAfter('suspect', 'getInstallationStatus', { ok: true, value: unreachableStatus })).toBe('unreachable');
  expect(storeAfter('suspect', 'getInstallationStatus', { ok: true, value: installationStatus() })).toBe('clear');
  expect(storeAfter('unreachable', 'createRun', { ok: false, error: unavailable })).toBe('unreachable');
  expect(storeAfter('unreachable', 'getInstallationStatus', { ok: true, value: reachableStatus })).toBe('clear');
  expect(storeAfter('unreachable', 'createExport', { ok: true, value: {} })).toBe('clear');
  expect(storeAfter('unreachable', 'listRuns', { ok: true, value: {} })).toBe('unreachable');
});

it('checks the status at once after a store refusal, shows the store banner, and leaves once the store answers', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const statuses = [unreachableStatus, reachableStatus];
  const getInstallationStatus = vi.fn(() => Promise.resolve({ ok: true, value: statuses.shift() }));
  const fake = {
    createRun: () => Promise.resolve({ ok: false, error: unavailable }),
    getInstallationStatus,
  } as unknown as ApiClient;
  render(
    <ApiContext.Provider value={fake}>
      <StorageStallWatch>
        <Caller />
        <StorageStallBanner />
      </StorageStallWatch>
    </ApiContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(await screen.findByText(STORE_TITLE)).toBeVisible();
  expect(getInstallationStatus).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveClass('banner-warning');
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS));
  expect(getInstallationStatus).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(STORE_TITLE)).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS * 3));
  expect(getInstallationStatus).toHaveBeenCalledTimes(2);
});

it('shows no store banner when a refusal had another cause', async () => {
  const getInstallationStatus = vi.fn(() => Promise.resolve({ ok: true, value: installationStatus() }));
  const fake = {
    createRun: () => Promise.resolve({ ok: false, error: unavailable }),
    getInstallationStatus,
  } as unknown as ApiClient;
  render(
    <ApiContext.Provider value={fake}>
      <StorageStallWatch>
        <Caller />
        <StorageStallBanner />
      </StorageStallWatch>
    </ApiContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await vi.waitFor(() => expect(getInstallationStatus).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(STORE_TITLE)).not.toBeInTheDocument();
});

// Decision 053: low space on the data root.
const LOW_TITLE = 'Disk space is low; new runs are paused until space is freed';
const lowStatus = installationStatus('ready', { storageLow: 'reserve' });
const capacityRefusal: ApiClientFailure = {
  ...refusal,
  protocol: { ...refusal.protocol!, code: 'capacity_unavailable', message: 'Capacity unavailable' },
};

it('knows the data root is low only from the status; a capacity refusal makes it a suspicion', () => {
  expect(lowAfter('clear', 'createRun', { ok: false, error: capacityRefusal })).toBe('suspect');
  expect(lowAfter('clear', 'createSuite', { ok: false, error: capacityRefusal })).toBe('suspect');
  expect(lowAfter('clear', 'listRuns', { ok: false, error: capacityRefusal })).toBe('clear');
  expect(lowAfter('suspect', 'getInstallationStatus', { ok: true, value: lowStatus })).toBe('low');
  expect(lowAfter('suspect', 'getInstallationStatus', { ok: true, value: installationStatus() })).toBe('clear');
  expect(lowAfter('low', 'createSuite', { ok: true, value: {} })).toBe('low');
  expect(lowAfter('low', 'createRun', { ok: true, value: {} })).toBe('clear');
});

it('checks the status at once after a capacity refusal, shows the low-space banner, and leaves once space is freed', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const statuses = [lowStatus, installationStatus()];
  const getInstallationStatus = vi.fn(() => Promise.resolve({ ok: true, value: statuses.shift() }));
  const fake = {
    createRun: () => Promise.resolve({ ok: false, error: capacityRefusal }),
    getInstallationStatus,
  } as unknown as ApiClient;
  render(
    <ApiContext.Provider value={fake}>
      <StorageStallWatch>
        <Caller />
        <StorageStallBanner />
      </StorageStallWatch>
    </ApiContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  expect(await screen.findByText(LOW_TITLE)).toBeVisible();
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(STALL_POLL_MS));
  expect(getInstallationStatus).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(LOW_TITLE)).not.toBeInTheDocument();
});
