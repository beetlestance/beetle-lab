// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { pendingRunHistorySummary } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import { routes } from '../../../app/routes.js';
import { suite } from '../history-fixtures.js';
import { ids, json, mount, resultSnapshot, revision, run, runId, testClient } from '../test-fixtures.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const finished: Run = { ...run(), state: 'finished', outcome: 'passed', validationStatus: 'passed' };

function fixture(current: Run) {
  return testClient((request) => {
    if (request.path.endsWith('/result')) return json(resultSnapshot(current));
    if (request.path.includes('/runs?'))
      return json({ scope: current.scope, items: [current], summaries: [pendingRunHistorySummary(current)], nextCursor: null });
    if (request.path.includes('/suites/')) return json({ ...suite(), name: 'checkout-steady' });
    if (request.path.includes('/revisions/')) return json(revision());
    return json(current);
  });
}

it('says plainly that a set-aside run was set aside, why, by which work and when', async () => {
  const setAside = { reason: 'charge_mismatch', lane: 'copy_release', setAsideAt: '2026-12-18T04:00:00.000Z' } as const;
  mount(fixture({ ...finished, setAside }).client, routes.run(ids.a, ids.workspace, runId));
  expect(await screen.findByText('This run was set aside', {}, { timeout: 4000 })).toBeInTheDocument();
  expect(screen.getByText(/the storage it is charged for does not match what it holds/)).toBeInTheDocument();
  expect(screen.getByText(/releasing the agent’s copy/)).toBeInTheDocument();
  expect(screen.getByText('charge_mismatch')).toBeInTheDocument();
  expect(document.querySelector('time[datetime="2026-12-18T04:00:00.000Z"]')).not.toBeNull();
});

it('shows no notice for a run that was never set aside', async () => {
  mount(fixture(finished).client, routes.run(ids.a, ids.workspace, runId));
  expect(await screen.findByRole('heading', { level: 1 }, { timeout: 4000 })).toBeInTheDocument();
  expect(screen.queryByText('This run was set aside')).not.toBeInTheDocument();
});
