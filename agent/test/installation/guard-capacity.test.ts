import { afterEach, expect, it, vi } from 'vitest';
import { MAX_CONCURRENT_RUNS } from '../../src/admission/index.js';
import { GuardError } from '../../src/guard/index.js';
import type { OutputWatch, OutputWatchRequest } from '../../src/guard/index.js';
import { OutputGuardService } from '../../src/guard/service.js';
import type { OutputGuardOptions } from '../../src/guard/types.js';
import { known, request } from '../guard/fixtures.js';
import { controlled } from '../supervisor/fixtures.js';
import { fixture, operation, scope } from './fixtures.js';

// Decision 063: admission caps runs at eight; the guard's own cap is a backstop that never fails a launch.
const f = fixture();
const services: OutputGuardService[] = [];
afterEach(async () => { await Promise.allSettled(services.splice(0).map((service) => service.close())); });
function readyWatch(): OutputWatch {
  let closed = false;
  return { initial: Promise.resolve({ ready: true }), close: async () => { closed = true; },
    status: () => ({ ready: !closed, closed, stopRequested: false, lastKnownAt: 0 }) };
}
/** A real guard already holding eight fresh launches' watches; its scans always succeed. */
function fullGuard() {
  const service = new OutputGuardService({ root: {} as OutputGuardOptions['root'], minimumFreeBytes: 1,
    stop: async () => undefined }, async () => known(performance.now()));
  services.push(service);
  const held = Array.from({ length: MAX_CONCURRENT_RUNS }, (_, index) => service.watch(request(index + 100)));
  service.start();
  return { service, held };
}

it('defers an unclaimed launch that finds the guard full, keeps its charge, then launches once a watch closes', async () => {
  const e = await f.setup(); const { service, held } = fullGuard();
  const requests: OutputWatchRequest[] = [];
  const manager = e.create({ guard: { watch: (input) => { requests.push(input); return service.watch(input); } } });
  await e.accepted(manager);
  expect(await manager.drive(scope(e.offer), operation())).toEqual({ kind: 'deferred', reason: 'concurrency' });
  expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ recovered: false });
  expect(e.backend.creates).toBe(0);
  expect((await manager.inspect(scope(e.offer))).allocation).toMatchObject({ status: 'charged', aborted: false });
  await held[0]!.close();
  expect(await manager.drive(scope(e.offer), operation())).toMatchObject({ kind: 'runtime' });
  expect(e.backend.starts).toBe(1); expect(service.status().watched).toBe(MAX_CONCURRENT_RUNS);
});

it('still stops an unclaimed launch whose registration fails for any other reason', async () => {
  const e = await f.setup();
  const manager = e.create({ guard: { watch: () => { throw new GuardError('invalid_input'); } } });
  await e.accepted(manager);
  expect(await manager.drive(scope(e.offer), operation())).toEqual({ kind: 'released', collection: 'failed' });
  expect(e.backend.creates).toBe(0);
});

it('reattaches claimed work after restart past the cap without stopping it', async () => {
  const e = await f.setup(); const first = e.create({ guard: { watch: () => readyWatch() } }); await e.accepted(first);
  await first.drive(scope(e.offer), operation()); expect(e.backend.starts).toBe(1); e.time.advance(1);
  await f.close(e.owner); const journal = await f.open(e.journalPath);
  const recovered = controlled(journal, e.time, e.backend); const { service } = fullGuard();
  const watch = vi.fn((input: OutputWatchRequest) => service.watch(input)); const prepare = vi.fn();
  const manager = e.create({ journal, supervisor: recovered.manager, guard: { watch }, stagerFor: () => ({ prepare }) });
  await manager.drive(scope(e.offer), operation());
  expect(watch).toHaveBeenCalledOnce(); expect(watch.mock.calls[0]![0]).toMatchObject({ recovered: true });
  expect(service.status().watched).toBe(MAX_CONCURRENT_RUNS + 1);
  expect(await journal.supervision({ key: scope(e.offer), now: e.time.wall() })).toMatchObject({ cancelReason: null });
  expect(e.backend.starts).toBe(1); expect(prepare).not.toHaveBeenCalled();
});
