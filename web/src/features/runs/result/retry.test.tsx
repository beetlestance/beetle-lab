// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { pendingRunHistorySummary } from '@beetle/contracts/api';
import type { ApiError, Run } from '@beetle/contracts/api';
import { routes } from '../../../app/routes.js';
import { suite } from '../history-fixtures.js';
import { apiError, ids, json, mount, resultSnapshot, revision, run, runId, testClient } from '../test-fixtures.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const retryId = '44444444-4444-4444-8444-444444444444';
const source: Run = { ...run(), state: 'errored', outcome: 'inconclusive', reason: 'engine_crash', retryOf: null };
const retried: Run = { ...run(), id: retryId, activeAttemptId: '55555555-5555-4555-8555-555555555555', retryOf: runId,
  state: 'finished', outcome: 'passed', validationStatus: 'passed' };

/** Answers the result view's reads for whichever Run the route names; `write` answers POSTs. */
function fixture(write: () => Response | Promise<Response>) {
  return testClient((request) => {
    if (request.method === 'POST' && request.path.endsWith('/retry')) return write();
    const current = request.path.includes(retryId) ? retried : source;
    if (request.path.endsWith('/result')) return json(resultSnapshot(current));
    if (request.path.includes('/runs?'))
      return json({ scope: current.scope, items: [current], summaries: [pendingRunHistorySummary(current)], nextCursor: null });
    if (request.path.includes('/suites/')) return json({ ...suite(), name: 'checkout-steady' });
    if (request.path.includes('/revisions/')) return json(revision());
    return json(current);
  });
}

it('retries an ended run and opens the new Run, which links back to its source', async () => {
  const f = fixture(() => json({ ...retried, state: 'queued', outcome: 'pending', validationStatus: 'pending' }, 202));
  mount(f.client, routes.run(ids.a, ids.workspace, runId));
  expect(screen.queryByRole('link', { name: /Retry of run/ })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Run again' }));
  const link = await screen.findByRole('link', { name: `Retry of run ${runId.slice(0, 4)}` }, { timeout: 4000 });
  expect(link).toHaveAttribute('href', routes.run(ids.a, ids.workspace, runId));
  const posts = f.records.filter((record) => record.path.endsWith('/retry'));
  expect(posts).toHaveLength(1);
  expect(posts[0]!.path).toBe(`/api/v2/organizations/${ids.a}/workspaces/${ids.workspace}/runs/${runId}/retry`);
  expect(posts[0]!.body).toEqual({ scope: source.scope, requestId: expect.any(String) });
  await waitFor(() => expect(f.records.some((record) => record.method === 'GET' && record.path.endsWith(`/runs/${retryId}`))).toBe(true));
});

it.each([
  ['active', 'This run has not ended yet.'],
  ['cleanup_in_progress', 'This run is being removed, so it cannot run again.'],
] as const)('explains a %s refusal and stays on the run', async (reason, text) => {
  const refusal: ApiError = { ...apiError('conflict'), reason };
  const f = fixture(() => json(refusal, 409));
  mount(f.client, routes.run(ids.a, ids.workspace, runId));
  fireEvent.click(await screen.findByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(text)).toHaveAttribute('role', 'alert');
  expect(screen.getByRole('button', { name: 'Run again' })).toBeEnabled();
  expect(f.records.some((record) => record.path.endsWith(`/runs/${retryId}`))).toBe(false);
});
