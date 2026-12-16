import { describe, expect, it } from 'vitest';
import type { SupervisionState } from '../../src/journal/index.js';
import { AttemptTime, CANCEL_GRACE_MS } from '../../src/supervisor/time.js';

const cancelAt = 1_700_000_000_000;

function cancelled(highWater: number): SupervisionState {
  return {
    clockHighWater: highWater,
    clockFenced: false,
    cancelRequestedAt: cancelAt,
    cancelRequested: true,
    cancelReason: 'cancelled',
    immediateStop: false,
  };
}

function timing(graceMs?: number): { time: AttemptTime; advance(ms: number): void; mono(): number } {
  let mono = 10_000;
  const clock = { wall: () => cancelAt, monotonic: () => mono };
  const time = graceMs === undefined ? new AttemptTime(clock) : new AttemptTime(clock, graceMs);
  return { time, advance: (ms) => (mono += ms), mono: () => mono };
}

describe('cancellation grace seam', () => {
  it('defaults to the fixed five-second grace from the first durable cancel', () => {
    const t = timing();
    t.time.update(cancelled(cancelAt), t.mono());
    expect(CANCEL_GRACE_MS).toBe(5000);
    expect(t.time.graceDeadline()).toBe(t.mono() + 5000);
  });
  it('uses a configured grace and subtracts time already spent since the durable cancel', () => {
    const t = timing(12_000);
    t.time.update(cancelled(cancelAt + 3000), t.mono());
    expect(t.time.graceDeadline()).toBe(t.mono() + 9000);
  });
  it('never extends the deadline on a repeated cancel or a later recovery sample', () => {
    const t = timing(12_000);
    t.time.update(cancelled(cancelAt), t.mono());
    const first = t.time.graceDeadline();
    t.advance(4000);
    t.time.update(cancelled(cancelAt), t.mono());
    expect(t.time.graceDeadline()).toBe(first);
  });
  it('reports grace elapsed only once the configured window has passed', () => {
    const t = timing(2000);
    t.time.update(cancelled(cancelAt), t.mono());
    t.advance(1999);
    expect(t.time.graceElapsed()).toBe(false);
    t.advance(1);
    expect(t.time.graceElapsed()).toBe(true);
  });
  it('gives no grace when the durable cancel is older than the window', () => {
    const t = timing(2000);
    t.time.update(cancelled(cancelAt + 2500), t.mono());
    expect(t.time.graceElapsed()).toBe(true);
  });
  it.each([0, 999, 60_001, 1500.5, Number.NaN, Infinity])('refuses grace %s ms', (graceMs) => {
    expect(() => timing(graceMs)).toThrow(RangeError);
  });
  it('accepts both bounds', () => {
    expect(() => timing(1000)).not.toThrow();
    expect(() => timing(60_000)).not.toThrow();
  });
});
