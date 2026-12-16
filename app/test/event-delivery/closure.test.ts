import { expect, it } from 'vitest';
import { binding, fixture, negative, receipt, state } from './fixture.js';
import type { EventClosure, EventProblem } from '../../src/ports/events.js';

// Decision 055: a blocked log closes at its final sequence, then one discard ACK lets the agent prune.
function closed(reason: EventProblem, patch: Partial<EventClosure> = {}) {
  const f = fixture();
  f.held.current = state({ durableThrough: 2, blockedReason: reason });
  f.held.closure = { reason, durableThrough: 2, closedThrough: 9, ackConfirmedThrough: 0, ...patch };
  return f;
}

it.each(['quota_exhausted', 'replay_conflict'] as const)('sends one discard ACK through the closure end for %s and confirms it', async (reason) => {
  const f = closed(reason);
  await f.collect();
  expect(f.calls).toEqual(['load', 'close', 'ACK', 'confirmClosure']);
  expect(f.client.ack.mock.calls[0]![0]).toMatchObject({ throughSeq: 9 });
  expect(f.store.confirmClosure.mock.calls[0]![0]).toEqual({ binding: binding(), receipt: receipt(9) });
  expect(f.held.closure).toMatchObject({ ackConfirmedThrough: 9 });
  expect(f.client.events).not.toHaveBeenCalled(); expect(f.store.recordProblem).not.toHaveBeenCalled();
  await f.collect();
  expect(f.calls.slice(4)).toEqual(['load', 'close']);
});

it('never ACKs a missing_receipt closure or one already confirmed', async () => {
  for (const f of [closed('missing_receipt'), closed('quota_exhausted', { ackConfirmedThrough: 9 })]) {
    await f.collect();
    expect(f.calls).toEqual(['load', 'close']); expect(f.attempt).not.toHaveBeenCalled();
  }
});

it('records nothing on a negative or uncertain discard ACK and issues nothing after stop', async () => {
  const f = closed('cursor_expired', {}); f.held.current = state({ durableThrough: 2, blockedReason: 'cursor_expired',
    coverage: 'partial', retainedStartSeq: 5 });
  f.client.ack.mockResolvedValueOnce(negative()).mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } });
  await f.collect(); await f.collect();
  expect(f.store.confirmClosure).not.toHaveBeenCalled(); expect(f.store.recordProblem).not.toHaveBeenCalled();
  const g = closed('quota_exhausted');
  g.store.close.mockImplementationOnce(async selected => { g.stop(); return { binding: selected, closure: g.held.closure }; });
  await g.collect();
  expect(g.client.ack).not.toHaveBeenCalled();
});

it('rejects a malformed closure reply or a short discard receipt', async () => {
  const f = closed('quota_exhausted');
  f.store.close.mockResolvedValueOnce({ binding: binding(), closure: { ...f.held.closure!, ackConfirmedThrough: 3 } });
  await expect(f.collect()).rejects.toThrow();
  const g = closed('quota_exhausted');
  g.client.ack.mockResolvedValueOnce({ ok: true, value: receipt(8) });
  await expect(g.collect()).rejects.toThrow(); expect(g.store.confirmClosure).not.toHaveBeenCalled();
});
