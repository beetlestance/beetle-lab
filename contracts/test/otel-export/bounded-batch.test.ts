import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoundedBatch } from '../../src/otel-export/bounded-batch.js';
import type { BatchLimits } from '../../src/otel-export/signals.js';

const limits: BatchLimits = { scheduledDelayMs: 1000, exportTimeoutMs: 500, maxQueueSize: 4, maxExportBatchSize: 2 };
function deferred() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((done) => (resolve = done));
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());

describe('bounded batch', () => {
  it('drops and counts records that meet a full queue, without blocking or throwing', async () => {
    vi.useFakeTimers();
    const pending = deferred();
    const send = vi.fn(() => pending.promise);
    const report = { dropped: vi.fn(), failed: vi.fn() };
    const batch = new BoundedBatch<number>(limits, send, report);
    // Pushes are synchronous: four fill the queue and the other six are dropped at once.
    for (let item = 0; item < 10; item++) batch.push(item);
    expect(batch.status()).toMatchObject({ queued: 4, dropped: 6 });
    expect(report.dropped).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledOnce();
    expect(batch.status()).toMatchObject({ queued: 2, dropped: 6 });
    pending.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    // A full batch left behind goes next, without waiting for the delay.
    expect(send).toHaveBeenCalledTimes(2);
    expect(batch.status()).toMatchObject({ queued: 0, sent: 4, dropped: 6 });
  });

  it('keeps one batch in flight at a time', async () => {
    vi.useFakeTimers();
    let inFlight = 0;
    let most = 0;
    const send = vi.fn(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 100));
      inFlight -= 1;
      return true;
    });
    const batch = new BoundedBatch<number>(limits, send, { dropped: vi.fn(), failed: vi.fn() });
    for (let item = 0; item < 4; item++) batch.push(item);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
    expect(batch.status()).toMatchObject({ queued: 0, sent: 4 });
  });

  it('drops and counts a batch that is refused, rejects or outlasts its deadline', async () => {
    vi.useFakeTimers();
    const report = { dropped: vi.fn(), failed: vi.fn() };
    const outcomes = [
      () => Promise.resolve(false),
      () => Promise.reject(new Error('ECONNREFUSED')),
      () => new Promise<boolean>(() => {}),
    ];
    const batch = new BoundedBatch<number>(limits, () => outcomes.shift()!(), report);
    for (let item = 0; item < 3; item++) {
      batch.push(item);
      batch.push(item);
      await vi.advanceTimersByTimeAsync(600);
    }
    expect(batch.status()).toMatchObject({ failed: 3, sent: 0, queued: 0 });
    expect(report.failed).toHaveBeenCalledTimes(3);
  });

  it('sends a partial batch after the delay, flushes on demand and refuses records after close', async () => {
    const send = vi.fn<(items: readonly number[]) => Promise<boolean>>(() => Promise.resolve(true));
    const batch = new BoundedBatch<number>({ ...limits, maxQueueSize: 10 }, send, {
      dropped: vi.fn(),
      failed: vi.fn(),
    });
    for (let item = 0; item < 5; item++) batch.push(item);
    await batch.close();
    expect(send.mock.calls.map(([items]) => items)).toEqual([[0, 1], [2, 3], [4]]);
    batch.push(9);
    expect(batch.status()).toMatchObject({ queued: 0, sent: 5, dropped: 0 });
  });

  it('survives a report that throws', () => {
    const batch = new BoundedBatch<number>({ ...limits, maxQueueSize: 1 }, () => new Promise(() => {}), {
      dropped: () => {
        throw new Error('stderr closed');
      },
      failed: vi.fn(),
    });
    batch.push(1);
    expect(() => batch.push(2)).not.toThrow();
  });
});
