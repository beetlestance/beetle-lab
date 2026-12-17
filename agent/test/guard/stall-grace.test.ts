import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { optionsCopy } from '../../src/guard/bounds.js';
import type { OutputGuardOptions } from '../../src/guard/types.js';
import type { OutputScanResult } from '../../src/staging/index.js';
import { deferred, flush, known, recovered, request, setup } from './fixtures.js';

// Decision 052: TTL 200 ms marks a watch unmeasured; the grace of 1000 ms bounds the stall.
const grace = { stallGraceMs: 1000 };
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
/** A scanner whose scans hang while `stalled` holds, as on a suspended device, then answer. */
function stallingScanner(result: () => OutputScanResult = () => known(performance.now())) {
  const held: ReturnType<typeof deferred<void>>[] = [];
  const state = { stalled: false, calls: 0, pending: 0 };
  const scan = vi.fn(async (): Promise<OutputScanResult> => {
    state.calls++;
    const startedAt = performance.now();
    if (state.stalled) {
      const gate = deferred<void>();
      held.push(gate);
      state.pending++;
      await gate.promise;
      state.pending--;
    }
    const value = result();
    return value.kind === 'known' ? { ...value, startedAt } : value;
  });
  const resume = () => {
    state.stalled = false;
    for (const gate of held.splice(0)) gate.resolve();
  };
  return { scan, state, resume };
}
async function measured(watches = 1, make: typeof request = request) {
  const scanner = stallingScanner();
  const guard = setup(scanner.scan, grace);
  const registered = Array.from({ length: watches }, (_, index) => guard.service.watch(make(index + 1)));
  guard.service.start();
  await flush();
  expect((await Promise.all(registered.map((watch) => watch.initial))).every((value) => value.ready)).toBe(true);
  return { ...guard, ...scanner, registered };
}

describe('output guard stall grace', () => {
  it('reports the oldest scan age: null with no watch, growing through a stall, renewed by a fresh scan', async () => {
    const empty = setup(stallingScanner().scan, grace);
    expect(empty.service.status().oldestScanAgeMs).toBeNull();
    await empty.service.close();
    const { service, state, resume } = await measured(2);
    expect(service.status().oldestScanAgeMs).toBeLessThan(100);
    state.stalled = true;
    await vi.advanceTimersByTimeAsync(700);
    expect(service.status().oldestScanAgeMs).toBeGreaterThanOrEqual(650);
    resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(service.status().oldestScanAgeMs).toBeLessThan(150);
    await service.close();
  });
  it('keeps a measured run through a stall shorter than the grace and renews on the first fresh scan', async () => {
    const { service, stop, state, resume, registered } = await measured();
    const [watch] = registered;
    state.stalled = true;
    await vi.advanceTimersByTimeAsync(900);
    // Stale for 700 ms past the TTL, yet nothing is stopped: enforcement is only suspended.
    expect(stop).not.toHaveBeenCalled();
    expect(watch!.status()).toMatchObject({ ready: true, stopRequested: false, lastKnownAt: 0 });
    resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(watch!.status().lastKnownAt).toBeGreaterThanOrEqual(900);
    await vi.advanceTimersByTimeAsync(900);
    expect(stop).not.toHaveBeenCalled();
    await service.close();
  });
  it('enforces an output limit exceeded during the stall on the first fresh scan', async () => {
    let charged = 0;
    const scanner = stallingScanner(() => ({ ...known(), chargedBytes: charged }));
    const { service, stop } = setup(scanner.scan, grace);
    const input = request();
    const watch = service.watch(input);
    service.start();
    await flush();
    expect(await watch.initial).toEqual({ ready: true });
    scanner.state.stalled = true;
    await vi.advanceTimersByTimeAsync(600);
    charged = input.outputBytes + 1;
    scanner.resume();
    await vi.advanceTimersByTimeAsync(100);
    // Delayed, never dropped: the limit is enforced as output_limit, not as a stall.
    expect(stop).toHaveBeenCalledExactlyOnceWith(input.key, 'output_limit');
    await vi.advanceTimersByTimeAsync(2000);
    expect(stop).toHaveBeenCalledTimes(1);
    await service.close();
  });
  it('requests artifact_incomplete once the stall outlasts the grace, and only once', async () => {
    const { service, stop, state, resume, registered } = await measured();
    state.stalled = true;
    await vi.advanceTimersByTimeAsync(999);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledExactlyOnceWith(request(1).key, 'artifact_incomplete');
    expect(registered[0]!.status()).toMatchObject({ ready: false, stopRequested: true });
    resume();
    await vi.advanceTimersByTimeAsync(2000);
    expect(stop).toHaveBeenCalledTimes(1);
    await service.close();
  });
  it('bounds scans, timers and stop requests for 64 recovered watches throughout the stall', async () => {
    const { service, stop, state, resume, registered } = await measured(64, recovered);
    const before = state.calls;
    const timers = vi.getTimerCount();
    state.stalled = true;
    for (let elapsed = 0; elapsed < 950; elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50);
      // Two originals at most; nothing queues behind them and no timer accumulates.
      expect(state.pending).toBeLessThanOrEqual(2);
      expect(vi.getTimerCount()).toBeLessThanOrEqual(timers + 2);
    }
    expect(state.calls - before).toBe(2);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(stop).toHaveBeenCalledTimes(64);
    expect(registered.every((watch) => watch.status().stopRequested)).toBe(true);
    resume();
    await vi.advanceTimersByTimeAsync(2000);
    expect(stop).toHaveBeenCalledTimes(64);
    await service.close();
  });
  it('gives a never-measured watch no grace: the TTL from registration still stops it', async () => {
    const held = deferred<OutputScanResult>();
    const { service, stop } = setup(
      vi.fn(() => held.promise),
      grace,
    );
    const watch = service.watch(request());
    service.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(await watch.initial).toEqual({ ready: false });
    expect(stop).toHaveBeenCalledExactlyOnceWith(request().key, 'artifact_incomplete');
    held.resolve(known());
    await service.close();
  });
});
describe('stall grace option', () => {
  const options = (extra: Partial<OutputGuardOptions>): OutputGuardOptions => ({
    root: {} as OutputGuardOptions['root'],
    minimumFreeBytes: 1,
    stop: async () => undefined,
    ...extra,
  });
  it('defaults to 30 s and accepts a grace equal to the TTL', () => {
    expect(optionsCopy(options({})).stallGraceMs).toBe(30_000);
    expect(optionsCopy(options({ ttlMs: 2000, stallGraceMs: 2000 })).stallGraceMs).toBe(2000);
  });
  it('rejects a grace below the TTL, out of range or not an integer', () => {
    for (const stallGraceMs of [1999, 99, 300_001, 1.5, Number.NaN])
      expect(() => optionsCopy(options({ ttlMs: 2000, stallGraceMs }))).toThrow('invalid_input');
  });
});
