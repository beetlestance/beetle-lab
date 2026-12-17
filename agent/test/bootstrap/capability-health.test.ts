import { afterEach, expect, it } from 'vitest';
import Fastify from 'fastify';
import { CapabilityHealth } from '../../src/bootstrap/capability-health.js';
import { createTimeoutGuard } from '../../src/timeout/index.js';
import type { TimeoutGuard } from '../../src/timeout/index.js';
import { registerStorageHealth } from '../../src/transport/storage-health.js';

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});
function setup(timeout: Pick<TimeoutGuard, 'status'>, publisherReady = true) {
  let now = 0;
  const lines: string[] = [];
  const health = new CapabilityHealth({
    publisher: {
      status: () => ({
        ready: publisherReady,
        running: true,
        closed: false,
        failed: false,
        sampling: false,
        publishing: false,
        lastKnownAt: null,
      }),
    },
    guards: [{ status: () => ({ ready: true, running: true, closed: false, watched: 0, oldestScanAgeMs: null }) }, timeout],
    now: () => now,
    write: (line) => lines.push(line),
    intervalMs: 60_000,
  });
  closing.push(() => health.close());
  return { health, lines, at: (value: number) => (now = value) };
}

it('reports a latched timeout guard after the grace, with its reason in the log and in /healthz', async () => {
  let wall = 1000;
  let mono = 100;
  const guard = createTimeoutGuard({ wallNow: () => wall, monotonicNow: () => mono, stop: async () => undefined });
  closing.push(() => guard.close());
  guard.start();
  // Monotonic time going back is the one clock failure the guard still latches on.
  mono = 50;
  wall = 1001;
  const e = setup(guard);
  e.at(0);
  expect(e.health.unhealthy()).toBeNull();
  e.at(29_000);
  e.health.check();
  expect(e.lines).toEqual([]);
  e.at(30_000);
  e.health.check();
  expect(e.lines.map((line) => JSON.parse(line))).toEqual([
    { component: 'agent', event: 'capabilities_unavailable', reason: 'timeout_guard_clock', forMs: 30_000 },
  ]);
  e.at(120_000);
  expect(e.health.unhealthy()).toBe('timeout_guard_clock');

  const server = Fastify();
  closing.push(() => server.close());
  registerStorageHealth(
    server,
    () => 'ready',
    () => e.health.unhealthy(),
  );
  const reply = await server.inject({ url: '/healthz' });
  expect(reply.statusCode).toBe(503);
  expect(reply.json()).toEqual({
    status: 'unavailable',
    storage: 'ready',
    storageLatency: { p99Ms: null },
    capabilities: 'timeout_guard_clock',
  });
});

it('logs a wall clock set back and recovery, and stays healthy through the recovery', async () => {
  let wall = 1000;
  let mono = 100;
  const guard = createTimeoutGuard({ wallNow: () => wall, monotonicNow: () => mono, stop: async () => undefined });
  closing.push(() => guard.close());
  guard.start();
  const e = setup(guard);
  wall = 999;
  mono = 110;
  e.health.check();
  expect(e.lines.map((line) => JSON.parse(line))).toEqual([{ component: 'agent', event: 'clock_rollback', count: 1 }]);
  e.at(200_000);
  expect(e.health.unhealthy()).toBeNull();
  expect(guard.status().ready).toBe(true);
});

it('logs recovery once after a logged gap, and nothing for a gap that clears within the delay', () => {
  let ready = false;
  const e = setup({
    status: () => ({
      ready,
      running: true,
      closed: false,
      watched: 0,
      stopRequested: false,
      reason: null,
      clockRollbacks: 0,
    }),
  });
  e.health.check();
  e.at(10_000);
  ready = true;
  e.health.check();
  expect(e.lines).toEqual([]);
  ready = false;
  e.at(20_000);
  e.health.check();
  e.at(60_000);
  e.health.check();
  ready = true;
  e.health.check();
  expect(e.lines.map((line) => JSON.parse(line).event)).toEqual(['capabilities_unavailable', 'capabilities_restored']);
});
