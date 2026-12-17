import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixture as eventFixture, binding, events, negative, receipt, state } from '../event-delivery/fixture.js';
import { fixture, positive, tick } from './fixture.js';

// Every delivery metadata call, as `run-delivery.md` "Turn failure review" lists them.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const refusal = (code: string) => Object.assign(new Error(`Storage ${code}`), { code });
const dispatchCalls = ['scan', 'readOffer', 'claim', 'observe', 'getRun'] as const;
const eventCalls = ['scan', 'load', 'ingest', 'confirmAck', 'recordProblem', 'close', 'confirmClosure'] as const;
type Call = `dispatch.${(typeof dispatchCalls)[number]}` | `events.${(typeof eventCalls)[number]}`;
const calls: Call[] = [...dispatchCalls.map(c => `dispatch.${c}` as const), ...eventCalls.map(c => `events.${c}` as const)];

/** A runtime whose first turns reach `call`, backed by the in-memory event custody fixture. */
function reach(call: Call) {
  const f = fixture(); const e = eventFixture();
  f.events.scan.mockResolvedValue({ items: [{ kind: 'ready', binding: binding(), order: 1, after: 'event-1' }], nextCursor: null });
  for (const name of ['load', 'ingest', 'confirmAck', 'recordProblem', 'close', 'confirmClosure'] as const)
    (f.events[name] as typeof e.store.load).mockImplementation(e.store[name] as typeof e.store.load);
  f.client.events.mockImplementation(async after => ({ ok: true, value: events(1, after) }));
  f.client.ack.mockImplementation(e.client.ack);
  if (call === 'events.recordProblem') f.client.events.mockResolvedValue(negative());
  if (call === 'events.close' || call === 'events.confirmClosure') {
    e.held.current = state({ blockedReason: 'replay_conflict' });
    e.held.closure = { reason: 'replay_conflict', durableThrough: 0, closedThrough: 2, ackConfirmedThrough: 0 };
  }
  const [owner, name] = call.split('.') as ['dispatch' | 'events', string];
  const mock = (name === 'getRun' ? f.getRun : owner === 'dispatch' ? f.store[name as 'scan'] : f.events[name as 'load']) as
    unknown as { mockRejectedValueOnce(error: Error): void; mockRejectedValue(error: Error): void; mock: { calls: unknown[] } };
  return { f, e, mock };
}

it.each(calls)('skips a turn whose %s the metadata mailbox refused as queue_full, then retries it', async call => {
  const { f, mock } = reach(call); mock.mockRejectedValueOnce(refusal('queue_full'));
  const runtime = f.start(); await tick(250);
  expect(f.onFailure).not.toHaveBeenCalled(); expect(runtime.state().status).toBe('running');
  expect(mock.mock.calls.length).toBeGreaterThan(1);
  await runtime.close();
});

it.each(calls.flatMap(call => ['unavailable', 'not_found', 'invalid_input', 'conflict', 'owned', 'closed']
  .map(code => [call, code] as const)))('still stops the runtime when %s fails with %s', async (call, code) => {
  const { f, mock } = reach(call); const error = refusal(code); mock.mockRejectedValue(error);
  const runtime = f.start(); await tick(250);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error); expect(runtime.state().status).toBe('failed');
  await expect(runtime.close()).rejects.toBe(error);
});

it('recovers an observation refused after the PUT through the reconcile GET, without a second PUT', async () => {
  const f = fixture(); f.store.observe.mockRejectedValueOnce(refusal('queue_full'));
  f.store.claim.mockResolvedValueOnce({ kind: 'claimed', key: f.key, journalAuthority: '33333333-3333-4333-8333-333333333333' })
    .mockResolvedValue({ kind: 'replay', key: f.key, journalAuthority: '33333333-3333-4333-8333-333333333333' });
  f.client.snapshot.mockImplementation(async () => { f.calls.push('GET'); return positive(); });
  const runtime = f.start(); await tick(25); await runtime.close();
  expect(f.calls.slice(0, 7)).toEqual(['read', 'run', 'PUT', 'read', 'GET', 'observe', 'run']);
  expect(f.client.offer).toHaveBeenCalledTimes(1); expect(f.onFailure).not.toHaveBeenCalled();
});

it('repeats an ACK whose confirmation was refused instead of ingesting or ACKing past it', async () => {
  const { f, e, mock } = reach('events.confirmAck'); mock.mockRejectedValueOnce(refusal('queue_full'));
  const runtime = f.start(); await tick(150); await runtime.close();
  expect(f.events.ingest).toHaveBeenCalledTimes(1); expect(f.client.ack.mock.calls.map(([body]) => body.throughSeq)).toEqual([1, 1]);
  expect(e.held.current).toMatchObject({ durableThrough: 1, ackConfirmedThrough: 1 });
});

it('repeats the discard ACK when its closure confirmation was refused', async () => {
  const { f, e, mock } = reach('events.confirmClosure'); mock.mockRejectedValueOnce(refusal('queue_full'));
  const runtime = f.start(); await tick(150); await runtime.close();
  expect(f.client.ack.mock.calls.map(([body]) => body.throughSeq)).toEqual([2, 2]);
  expect(e.held.closure).toMatchObject({ ackConfirmedThrough: 2 }); expect(f.onFailure).not.toHaveBeenCalled();
});

it('records the same matched problem on the next turn when its first record was refused', async () => {
  const { f, e, mock } = reach('events.recordProblem'); mock.mockRejectedValueOnce(refusal('queue_full'));
  const runtime = f.start(); await tick(150); await runtime.close();
  expect(f.client.events).toHaveBeenCalledTimes(2); expect(e.held.current.blockedReason).toBe('missing_receipt');
});

it('still stops the runtime on an agent ACK receipt beyond the stored prefix', async () => {
  const { f } = reach('events.confirmAck');
  f.client.ack.mockImplementation(async request => ({ ok: true, value: receipt(request.throughSeq + 1) }));
  const runtime = f.start(); await tick(100);
  expect(f.onFailure).toHaveBeenCalledTimes(1); await expect(runtime.close()).rejects.toThrow('Invalid event custody reply');
});
