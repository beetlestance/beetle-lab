import { expect, it } from 'vitest';
import { finalizationFixture } from './fixture.js';
import type { EventProblemRequest } from '../../src/ports/events.js';

// Baseline for docs/plans/events.md: a blocked event cursor is a permanent finalization prerequisite today.
type Problem = Omit<EventProblemRequest, 'binding'>;
const problems: readonly Problem[] = [
  { after: 2, kind: 'quota_exhausted' },
  { after: 2, kind: 'missing_receipt' },
  { after: 2, kind: 'replay_conflict' },
  { after: 0, kind: 'cursor_expired', retainedStartSeq: 3 },
];

function blocked(problem: Problem) {
  const f = finalizationFixture(); f.adopt(); f.release();
  if (problem.after === 2) { f.ingest(); f.confirm(); }
  const state = f.events.recordProblem({ binding: f.binding, ...problem });
  return { f, state };
}

it.each(problems)('keeps finalization pending on events once $kind is recorded, even with every other prerequisite ready', (problem) => {
  const { f, state } = blocked(problem);
  expect(state).toMatchObject({ blockedReason: problem.kind, durableThrough: problem.after, ackConfirmedThrough: problem.after,
    coverage: problem.kind === 'cursor_expired' ? 'partial' : 'contiguous' });
  expect(f.finalize()).toEqual({ kind: 'pending', reason: 'events' });
  expect(f.finalize()).toEqual({ kind: 'pending', reason: 'events' });
  expect(f.db.prepare('SELECT count(*) n FROM execution_output_finalizations').get()?.n).toBe(0);
  expect(f.db.prepare('SELECT event_pending FROM execution_records').get()).toEqual({ event_pending: 1 });
  const run = f.reads.get({ id: f.key.runId, scope: { kind: 'workspace', organizationId: f.key.attempt.organizationId,
    workspaceId: f.key.attempt.workspaceId } });
  expect(['queued', 'dispatching', 'active', 'finalizing']).toContain(run.state);
});

it.each(problems)('keeps a $kind cursor in pending discovery, ingests nothing more and never replaces the first problem', (problem) => {
  const { f, state } = blocked(problem);
  expect(f.events.scan({ limit: 32 }).items).toEqual([expect.objectContaining({ kind: 'ready', binding: f.binding })]);
  if (problem.kind !== 'cursor_expired') {
    const empty = { binding: f.binding, after: 2, batch: { ...replay(f), nextCursor: 2 } };
    expect(f.events.ingest(empty)).toMatchObject({ inserted: 0, ackThrough: 2, state: { blockedReason: problem.kind } });
  }
  const other = problem.kind === 'missing_receipt' ? 'replay_conflict' : 'missing_receipt';
  expect(f.events.recordProblem({ binding: f.binding, after: problem.after, kind: other })).toEqual(state);
  expect(f.events.load(f.binding)).toEqual(state);
});

function replay(f: ReturnType<typeof finalizationFixture>) {
  const a = f.binding.key.attempt;
  return { protocolVersion: '1.0' as const, organizationId: a.organizationId, workspaceId: a.workspaceId,
    attemptId: a.attemptId, generation: a.generation, retainedStartSeq: 1, events: [] };
}
