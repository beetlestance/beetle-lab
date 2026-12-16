import { expect, it } from 'vitest';
import { finalizationFixture } from './fixture.js';
import { ack } from '../storage/events/fixtures.js';
import { EventCustody } from '../../src/adapters/outbound/sqlite/event-custody/index.js';
import { RunEvents } from '../../src/adapters/outbound/sqlite/run-events/index.js';
import type { EventProblemRequest } from '../../src/ports/events.js';

// Decision 055: every blocked log closes once its final sequence is known, and the Run then ends.
type Problem = Omit<EventProblemRequest, 'binding'>;
const problems: readonly Problem[] = [
  { after: 0, kind: 'quota_exhausted' },
  { after: 0, kind: 'missing_receipt' },
  { after: 2, kind: 'replay_conflict' },
  { after: 0, kind: 'cursor_expired', retainedStartSeq: 3 },
];

function blocked(problem: Problem, ready = true) {
  const lines: string[] = [];
  const f = finalizationFixture();
  const events = new EventCustody(f.db, 'synthetic-installation', (line) => lines.push(line));
  if (ready) { f.adopt(); f.release(); }
  if (problem.after === 2) { f.ingest(); f.confirm(); }
  const state = events.recordProblem({ binding: f.binding, ...problem });
  return { f, events, state, lines };
}
const run = (f: ReturnType<typeof finalizationFixture>) => f.reads.get({ id: f.key.runId,
  scope: { kind: 'workspace', organizationId: f.key.attempt.organizationId, workspaceId: f.key.attempt.workspaceId } });

it.each(problems)('closes a $kind log at the final sequence, confirms the discard ACK and finalizes the Run', (problem) => {
  const { f, events, state } = blocked(problem);
  expect(f.finalize()).toEqual({ kind: 'pending', reason: 'events' });
  const closed = events.close(f.binding);
  expect(closed).toEqual({ binding: f.binding, closure: { reason: problem.kind, durableThrough: problem.after,
    closedThrough: 2, ackConfirmedThrough: 0 } });
  expect(events.close(f.binding)).toEqual(closed);
  if (problem.kind !== 'missing_receipt') {
    expect(f.finalize()).toEqual({ kind: 'pending', reason: 'events' });
    expect(events.confirmClosure({ binding: f.binding, receipt: ack(f.binding, 2) }).closure)
      .toMatchObject({ ackConfirmedThrough: 2 });
  } else expect(() => events.confirmClosure({ binding: f.binding, receipt: ack(f.binding, 2) })).toThrow();
  const result = f.finalize();
  expect(result).toMatchObject({ kind: 'finalized', receipt: { finalAgentSeq: 2, state: 'finished' } });
  expect(run(f).state).toBe('finished');
  expect(f.db.prepare('SELECT event_pending FROM execution_records').get()).toEqual({ event_pending: 0 });
  expect(f.db.prepare('SELECT count(*) n FROM run_events').get()?.n).toBe(problem.after);
  expect(events.load(f.binding)).toEqual(state);
  expect(events.close(f.binding).closure).toMatchObject({ reason: problem.kind, closedThrough: 2 });
  expect(f.events.scan({ limit: 32 }).items).toEqual([]);
});

it.each(problems)('waits for the final sequence before closing a $kind log, and never closes a clean one', (problem) => {
  const { f, events } = blocked(problem, false);
  expect(events.close(f.binding)).toEqual({ binding: f.binding, closure: null });
  expect(f.db.prepare('SELECT count(*) n FROM event_closures').get()?.n).toBe(0);
  const clean = finalizationFixture(); clean.adopt(); clean.release();
  expect(clean.events.close(clean.binding)).toEqual({ binding: clean.binding, closure: null });
});

it('logs a fixed warning only for fault reasons, and refuses a short or foreign discard receipt', () => {
  const logged = problems.map((problem) => { const { f, events, lines } = blocked(problem); events.close(f.binding); return lines; });
  expect(logged).toEqual([[], ...['missing_receipt', 'replay_conflict', 'cursor_expired'].map((reason) =>
    [`${JSON.stringify({ component: 'metadata', event: 'event_log_closed', reason })}\n`])]);
  const { f, events } = blocked(problems[0]!); events.close(f.binding);
  expect(() => events.confirmClosure({ binding: f.binding, receipt: ack(f.binding, 1) })).toThrow();
  expect(() => events.confirmClosure({ binding: f.binding, receipt: { ...ack(f.binding, 2), attemptId: f.binding.key.runId } }))
    .toThrow();
  expect(() => f.db.prepare('UPDATE event_closures SET closed_through=3').run()).toThrow(/immutable event closure/);
  expect(() => f.db.prepare('DELETE FROM event_closures').run()).toThrow(/retained event closure/);
  expect(f.finalize()).toEqual({ kind: 'pending', reason: 'events' });
});

it('refuses a closure row that does not match the blocked prefix or the final sequence', () => {
  const { f } = blocked(problems[0]!);
  const insert = (reason: string, durable: number, end: number) => () => f.db.prepare(`INSERT INTO event_closures
    (attempt_id,generation,reason,durable_through,closed_through) VALUES (?,1,?,?,?)`).run(f.key.attempt.attemptId, reason, durable, end);
  expect(insert('replay_conflict', 0, 2)).toThrow(/blocked log and its final sequence/);
  expect(insert('quota_exhausted', 0, 3)).toThrow(/blocked log and its final sequence/);
  expect(insert('quota_exhausted', 0, 2)).not.toThrow();
});

it('reads a closed log as partial through listRunEvents, keeping its blocked reason and stored prefix', () => {
  const { f, events } = blocked(problems[2]!);
  const reader = new RunEvents(f.db, f.reads);
  const query = { id: f.key.runId, scope: run(f).scope, limit: 100 };
  expect(reader.get(query)).toMatchObject({ coverage: 'contiguous', blockedReason: 'replay_conflict', durableThrough: 2 });
  events.close(f.binding);
  expect(reader.get(query)).toMatchObject({ coverage: 'partial', blockedReason: 'replay_conflict', durableThrough: 2,
    retainedStartSeq: null });
  expect(reader.get(query).items.map((item) => item.seq)).toEqual([1, 2]);
});
