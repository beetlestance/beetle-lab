// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HistoryReads } from '../live-history/read.js';
import { LiveMetricReads } from '../live-metrics/read.js';
import { liveFrame, liveRun, mountLive, routesFor } from './fixtures.js';

beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(HistoryReads.prototype, 'read').mockRejectedValue(Error('Synthetic history unavailable'));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('shows the final frame as "Run finished: collecting results" while the run collects (decision 048)', async () => {
  let final = false;
  let sequence = 0;
  const current = liveRun({ startedAt: new Date(Date.now() - 300_000).toISOString() });
  const read = vi.spyOn(LiveMetricReads.prototype, 'read').mockImplementation(async () => {
    if (!final) return liveFrame(current, ++sequence);
    const last = liveFrame(current, sequence);
    return { ...last, frame: { ...last.frame, final: true as const } };
  });
  mountLive(routesFor(() => current).client, { run: current });
  await screen.findByText('Running', { exact: true });
  final = true;
  expect(
    await screen.findByRole('heading', { name: 'Run finished: collecting results' }, { timeout: 5000 }),
  ).toBeVisible();
  expect(screen.getByText(/k6 has exited\. The figures below are its last live window/)).toBeVisible();
  expect(screen.getByText('Collecting', { exact: true })).toBeVisible();
  expect(within(screen.getByRole('region', { name: 'Progress' })).getByText('1,200')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Pause stream' })).not.toBeInTheDocument();
  expect(screen.queryByText('Reconnecting', { exact: true })).not.toBeInTheDocument();
  const calls = read.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(read.mock.calls.length).toBe(calls);
  expect(screen.getByRole('heading', { name: 'Run finished: collecting results' })).toBeVisible();
});
