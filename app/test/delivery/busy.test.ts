import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixture as eventFixture, binding, events } from '../event-delivery/fixture.js';
import { fixture, tick } from './fixture.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const busy = () => Object.assign(new Error('Storage queue_full'), { code: 'queue_full' });

it('skips a turn whose Offer read the metadata worker refused as busy, then delivers on a later turn', async () => {
  const f = fixture(); f.store.readOffer.mockRejectedValueOnce(busy());
  const runtime = f.start(); await tick(1000);
  expect(runtime.state().status).toBe('running'); expect(f.onFailure).not.toHaveBeenCalled();
  expect(f.store.readOffer.mock.calls.length).toBeGreaterThan(1); expect(f.client.offer).toHaveBeenCalled();
  await runtime.close();
});

it('skips a refused event ingest without ACK and ingests the same batch on a later turn', async () => {
  const f = fixture(); const e = eventFixture();
  f.events.scan.mockResolvedValue({ items: [{ kind: 'ready', binding: binding(), order: 1, after: 'event-1' }], nextCursor: null });
  f.events.load.mockImplementation(e.store.load); f.events.confirmAck.mockImplementation(e.store.confirmAck);
  f.events.recordProblem.mockImplementation(e.store.recordProblem);
  f.events.ingest.mockRejectedValueOnce(busy()).mockImplementation(e.store.ingest);
  f.client.events.mockImplementation(async after => ({ ok: true, value: events(1, after) }));
  f.client.ack.mockImplementation(e.client.ack);
  const runtime = f.start(); await tick(50);
  expect(f.events.ingest).toHaveBeenCalledTimes(1); expect(f.client.ack).not.toHaveBeenCalled();
  await tick(200); await runtime.close();
  expect(f.onFailure).not.toHaveBeenCalled(); expect(f.events.ingest.mock.calls[1]![0].after).toBe(0);
  expect(e.held.current.ackConfirmedThrough).toBeGreaterThanOrEqual(1);
});

it('still fails on any other Offer read error', async () => {
  const f = fixture(); const error = Object.assign(new Error('closed'), { code: 'closed' });
  f.store.readOffer.mockRejectedValue(error);
  const runtime = f.start(); await tick(1000);
  expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error); await expect(runtime.close()).rejects.toBe(error);
});
