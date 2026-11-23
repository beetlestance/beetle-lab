// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureRunEventCursor, encodeRunEventCursor, type Run, type RunEventPage } from '@beetle/contracts/api';
import { HistoryReads } from '../live-history/read.js';
import { LiveMetricReads } from '../live-metrics/read.js';
import { event } from '../timeline/fixtures.js';
import { json, liveFrame, liveRun, mountLive, routesFor } from './fixtures.js';

const recent = () => liveRun({ startedAt: new Date(Date.now() - 103_000).toISOString() });

beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(HistoryReads.prototype, 'read').mockRejectedValue(Error('Synthetic history unavailable'));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The synthetic run's budget is 1,024 bytes; a sampled peak of 1,020 sits at the limit. */
function events(current: Run, exited: boolean, path: string): RunEventPage {
  const base = event(1, current);
  const summary = {
    ...base,
    kind: 'resource.summary' as const,
    payload: {
      scope: 'container' as const,
      cpuMillis: 900,
      peakMemoryBytes: 1020,
      peakPids: 4,
      outputBytes: 0,
      enforcedControls: [],
      source: 'docker-stats' as const,
      lastSampleAt: base.observedAt,
      samples: 12,
      missedSamples: 0,
      reason: null,
    },
  };
  const exit = {
    ...base,
    seq: 2,
    kind: 'runtime.exited' as const,
    payload: { exitCode: 1, oomKilled: true, reason: 'memory_limit' as const, observedAt: base.observedAt },
  };
  const all = exited ? [summary, exit] : [summary];
  const query = new URL(path, 'http://synthetic.invalid').searchParams;
  const cursor = query.get('cursor');
  const afterSeq = cursor ? captureRunEventCursor(cursor).afterSeq : 0;
  const items = all.slice(afterSeq, afterSeq + Number(query.get('limit') ?? 100));
  const last = afterSeq + items.length;
  const resumeCursor = encodeRunEventCursor({
    organizationId: current.scope.organizationId,
    workspaceId: current.scope.workspaceId,
    runId: current.id,
    attemptId: current.activeAttemptId,
    generation: 1,
    afterSeq: last,
  });
  return {
    id: current.id,
    scope: current.scope,
    activeAttemptId: current.activeAttemptId,
    generation: 1,
    afterSeq,
    durableThrough: all.length,
    coverage: 'contiguous',
    blockedReason: null,
    retainedStartSeq: null,
    items,
    resumeCursor,
    nextCursor: last < all.length ? resumeCursor : null,
  };
}

async function stall(exited: boolean) {
  let fail = false;
  let sequence = 0;
  const current = recent();
  vi.spyOn(LiveMetricReads.prototype, 'read').mockImplementation(async () => {
    if (fail) throw new Error('synthetic read failure');
    return liveFrame(current, ++sequence);
  });
  const fixture = routesFor(
    () => current,
    (request) => (request.path.includes('/events?') ? json(events(current, exited, request.path)) : undefined),
  );
  mountLive(fixture.client, { run: current });
  await screen.findByRole('heading', { name: 'Holding 1,200 a second' });
  fail = true;
}

it('names a memory-limit stop as soon as the sampled peak reaches the budget and live figures stop', async () => {
  await stall(false);
  const heading = await screen.findByRole('heading', { name: 'k6 reached its memory limit' }, { timeout: 5000 });
  expect(heading).toBeVisible();
  expect(screen.getByText('Engine stopped', { exact: true })).toBeVisible();
  expect(screen.getByText(/Container memory reached peak .+ of its .+ budget/)).toBeVisible();
  expect(screen.queryByText(/live window expired/i)).not.toBeInTheDocument();
});

it('confirms the stop from the agent exit record', async () => {
  await stall(true);
  const heading = await screen.findByRole('heading', { name: 'k6 ran out of memory and was stopped' }, { timeout: 5000 });
  expect(heading).toBeVisible();
  expect(screen.getByText(/The agent stopped k6 at the memory limit/)).toBeVisible();
});
