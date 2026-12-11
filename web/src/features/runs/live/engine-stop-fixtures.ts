import { captureRunEventCursor, encodeRunEventCursor, type Run, type RunEventPage } from '@beetle/contracts/api';
import { event } from '../timeline/fixtures.js';

/** The synthetic run's budget is 1,024 bytes; a sampled peak of 1,020 sits at the limit. */
export function engineStopEvents(current: Run, exited: boolean, path: string): RunEventPage {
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
