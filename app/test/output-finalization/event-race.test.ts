import { expect, it } from 'vitest';
import { finalizationFixture, uuid } from './fixture.js';
import { request } from '../storage/events/fixtures.js';
import { prepareEventBatch } from '../../src/domain/events/index.js';
import { ingested, progress, state } from '../../src/adapters/outbound/runner/events/state.js';

// The delivery event lane scans, loads, polls the agent and ingests in separate metadata calls; the
// output runtime can finalize the attempt between any two of them, which clears event_pending.
it('reads the finalized cursor when load or the empty final batch races output finalization', () => {
  const f = finalizationFixture(); f.ready();
  const pending = f.events.load(f.binding);
  expect(f.finalize().kind).toBe('finalized');
  expect(f.events.load(f.binding)).toEqual(pending);
  const empty = request(f.binding, 2, 0); const reply = f.events.ingest(empty);
  expect(reply).toEqual({ state: pending, inserted: 0, ackThrough: 2 });
  // The delivery lane accepts both replies, so it neither fails nor sends another ACK.
  const prior = state(pending, f.binding);
  expect(ingested(reply, prior, prepareEventBatch(empty))).toEqual({ state: prior, inserted: 0, ackThrough: 2 });
  expect(f.db.prepare('SELECT count(*) n FROM run_events').get()?.n).toBe(2);
});

it('still refuses late events, replays, stale cursors and a foreign binding after finalization', () => {
  const f = finalizationFixture(); f.ready(); expect(f.finalize().kind).toBe('finalized');
  for (const late of [request(f.binding, 2, 1), request(f.binding, 0, 2), request(f.binding, 1, 0)])
    expect(() => f.events.ingest(late)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
  const foreign = { ...f.binding, journalAuthority: uuid(88) };
  expect(() => f.events.load(foreign)).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(() => f.events.ingest(request(foreign, 2, 0))).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(f.db.prepare('SELECT count(*) n FROM run_events').get()?.n).toBe(2);
});

// After finalization the agent may forget or prune the attempt (decision 057), so the event lane can
// see attempt_not_found or cursor_expired for a log that is already complete.
it('records nothing for a missing receipt or expired cursor seen after finalization', () => {
  const f = finalizationFixture(); f.ready();
  const pending = f.events.load(f.binding);
  expect(f.finalize().kind).toBe('finalized');
  const missing = f.events.recordProblem({ binding: f.binding, after: 2, kind: 'missing_receipt' });
  expect(missing).toEqual(pending);
  const expired = f.events.recordProblem({ binding: f.binding, after: 2, kind: 'cursor_expired', retainedStartSeq: 4 });
  expect(expired).toEqual(pending);
  // The delivery lane validates the reply as progress over its loaded cursor, so it does not fail.
  const prior = state(pending, f.binding);
  expect(() => progress(state(missing, f.binding), prior)).not.toThrow();
  expect(f.db.prepare('SELECT blocked_reason FROM event_cursors').get()?.blocked_reason).toBeNull();
  expect(f.db.prepare('SELECT count(*) n FROM event_closures').get()?.n).toBe(0);
});

it('still refuses a problem past the final sequence or for a foreign binding after finalization', () => {
  const f = finalizationFixture(); f.ready(); expect(f.finalize().kind).toBe('finalized');
  expect(() => f.events.recordProblem({ binding: f.binding, after: 3, kind: 'missing_receipt' }))
    .toThrow(expect.objectContaining({ code: 'invalid_input' }));
  const foreign = { ...f.binding, journalAuthority: uuid(88) };
  expect(() => f.events.recordProblem({ binding: foreign, after: 2, kind: 'missing_receipt' }))
    .toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(f.db.prepare('SELECT blocked_reason FROM event_cursors').get()?.blocked_reason).toBeNull();
});
