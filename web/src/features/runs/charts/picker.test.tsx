// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { WholeRun } from '../live/Charts.js';
import { emptyHistory } from '../live/history.js';
import type { LiveHistory, LivePoint } from '../live/history.js';
import type { RunPlan } from '../live/plan.js';

afterEach(cleanup);
const plan: RunPlan = {
  stages: [],
  totalMs: 4000,
  unit: 'vus',
  maxVus: 8,
  requests: [],
  rules: [],
  targetOrigin: null,
  samplingIntervalMs: null,
};
const live = (t: number, p95: number, endpointP95: number | null): LivePoint => ({
  t,
  gapBefore: false,
  archiveSequence: null,
  feedSourceSequence: t / 1000 + 1,
  rps: 12,
  p50: 20,
  p95,
  p99: 90,
  failedPerSecond: 0,
  failedRatio: 0,
  checksRatio: 1,
  vus: 4,
  vusMax: 8,
  endpoints: [{ label: 'r0', name: 'GET /checkout', rps: 12, p95: endpointP95, failed: 0 }],
});
const history: LiveHistory = {
  ...emptyHistory('2026-11-07T23:00:00Z'),
  points: [live(0, 40, 41), live(1000, 60, null)],
  lastPublishedSequence: 2,
};
const draw = (value: LiveHistory) => (
  <WholeRun
    history={value}
    plan={plan}
    domain={[0, 4000]}
    p95Limit={250}
    slowest={false}
    hover={{ hoverT: null, onHover: () => {} }}
  />
);

it('plots chosen live series, including a followed endpoint, without losing the choice on new windows', () => {
  const view = render(draw(history));
  expect(screen.getByRole('heading', { name: 'p95 latency, whole run' })).toBeVisible();
  const summary = screen.getByRole('button', { name: 'Series' });
  expect(summary).toHaveAccessibleDescription('Whole-run chart series: p95 latency');
  fireEvent.click(summary);
  expect(screen.getByRole('checkbox', { name: 'p95 latency' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'GET /checkout p95' }));
  expect(screen.getByRole('heading', { name: 'Latency, whole run' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Series 2' })).toHaveAccessibleDescription(
    'Whole-run chart series: p95 latency, GET /checkout p95',
  );
  expect(screen.getByRole('img')).toHaveAccessibleName(/p95 60 ms, GET \/checkout p95 no reading$/);
  expect(view.container.querySelector('.live-limit')).not.toBeNull();
  view.rerender(draw({ ...history, points: [...history.points, live(2000, 70, 72)], lastPublishedSequence: 3 }));
  expect(screen.getByRole('img')).toHaveAccessibleName(/p95 70 ms, GET \/checkout p95 72 ms$/);
});

it('replaces the selection with another unit and keeps checks as a live-only share', () => {
  render(draw(history));
  fireEvent.click(screen.getByRole('button', { name: 'Series' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Checks passing' }));
  expect(screen.getByRole('heading', { name: 'Checks passing, whole run' })).toBeVisible();
  expect(screen.getByRole('img')).toHaveAccessibleName(/checks passing 100%$/);
  expect(screen.getByRole('checkbox', { name: 'p95 latency' })).not.toBeChecked();
  expect(document.querySelector('.live-limit')).toBeNull();
  fireEvent.keyDown(screen.getByRole('group', { name: 'Whole-run chart series' }), { key: 'Escape' });
  expect(screen.getByRole('button', { name: 'Series' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Series' })).toHaveAccessibleDescription(
    'Whole-run chart series: Checks passing',
  );
});
