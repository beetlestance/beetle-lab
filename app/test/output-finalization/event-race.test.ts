import { expect, it } from 'vitest';
import { finalizationFixture, uuid } from './fixture.js';
import { request } from '../storage/events/fixtures.js';
import { prepareEventBatch } from '../../src/domain/events/index.js';
import { ingested, state } from '../../src/adapters/outbound/runner/events/state.js';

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
