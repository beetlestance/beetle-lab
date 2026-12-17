import { afterEach, expect, it, vi } from 'vitest';
import { createResourceObserver } from '../../src/observation/index.js';
import type { HostCounters, ResourceObserver, ThermalSource } from '../../src/observation/index.js';
import type { DockerReply, DockerTransport } from '../../src/backends/docker/index.js';
import type { RuntimeObservation } from '../../src/admission/index.js';
import { fixture, operation } from '../staging/fixtures.js';
import { admissionFixture, configuration, now, observation } from '../admission/fixtures.js';

const f = fixture();
const admission = admissionFixture();
const observers: ResourceObserver[] = [];
const memory = 16 * 1024 ** 3;
const version: DockerReply = { ok: true, status: 200, body: { MinAPIVersion: '1.24', ApiVersion: '1.47' } };
const info: DockerReply = {
  ok: true,
  status: 200,
  body: {
    ID: 'synthetic-daemon', OSType: 'linux', KernelVersion: '6.6.0', NCPU: 4, MemTotal: memory, MemoryLimit: true,
    SwapLimit: true, CpuCfsPeriod: true, CpuCfsQuota: true, PidsLimit: true,
  },
};
const transport = (): DockerTransport => ({ request: vi.fn(async (input) => (input.path === '/version' ? version : info)) });
/** Cumulative counters: each step adds `busy` of 100 ticks on 4 CPUs (so 25 busy ticks is 25%). */
function counters(steps: (number | null)[], cpus = 4): () => Promise<HostCounters | null> {
  let busyTicks = 0;
  let totalTicks = 0;
  return async () => {
    const busy = steps.shift();
    if (busy === null || busy === undefined) return null;
    busyTicks += busy;
    totalTicks += 100;
    return { cpus, totalTicks, busyTicks, memoryTotalBytes: memory, memoryAvailableBytes: memory / 2 };
  };
}
async function observe(hostCounters: () => Promise<HostCounters | null>, thermal?: ThermalSource) {
  const e = await f.environment(false);
  let wall = now;
  const observer = createResourceObserver({
    root: e.options.root, transport: transport(), configuration: configuration(), wallNow: () => ++wall,
    hostCounters, ...(thermal ? { thermal } : {}),
  });
  observers.push(observer);
  return observer;
}
afterEach(async () => {
  await Promise.all(observers.splice(0).map((observer) => observer.close()));
});

it('publishes idle from matching procfs reads and the hottest thermal zone, stamped with the sample time', async () => {
  const thermal = vi.fn<ThermalSource>(async () => 61.5);
  const observer = await observe(counters([0, 10, 10, 10, 60]), thermal);
  const samples: RuntimeObservation[] = [];
  for (let index = 0; index < 5; index++) samples.push(await observer.sample(operation()));
  // The first read has no CPU baseline; three quiet shares later the host is idle; one busy share ends it.
  expect(samples.map((sample) => sample.idle?.value)).toEqual([null, null, null, true, false]);
  expect(samples[3]).toMatchObject({
    status: 'known',
    idle: { source: 'procfs-cpu', observedAt: samples[3]!.observedAt },
    thermal: { source: 'sysfs-thermal', observedAt: samples[3]!.observedAt, celsius: 61.5 },
  });
  expect(thermal).toHaveBeenCalledTimes(5);
});

it('publishes null for both sensors when procfs is missing or describes another host', async () => {
  const thermal = vi.fn<ThermalSource>(async () => 40);
  const missing = await observe(counters([null, null]), thermal);
  const sample = await missing.sample(operation());
  expect(sample).toMatchObject({ status: 'known', idle: { value: null }, thermal: { celsius: null } });
  expect(sample).not.toHaveProperty('hostUsage');
  const other = await observe(counters([0, 0, 0, 0], 8), thermal);
  for (let index = 0; index < 4; index++) {
    expect(await other.sample(operation())).toMatchObject({ idle: { value: null }, thermal: { celsius: null } });
  }
  // Thermal is read only beside a matching procfs read: sysfs of another kernel proves nothing.
  expect(thermal).not.toHaveBeenCalled();
});

it('restarts the idle count after an unmeasured read and treats a failing thermal source as unknown', async () => {
  const thermal: ThermalSource = () => Promise.reject(new Error('synthetic'));
  const observer = await observe(counters([0, 0, 0, null, 0, 0, 0]), thermal);
  const samples: RuntimeObservation[] = [];
  for (let index = 0; index < 7; index++) samples.push(await observer.sample(operation()));
  expect(samples.map((sample) => sample.idle?.value)).toEqual([null, null, null, null, null, null, null]);
  expect(samples[2]).toMatchObject({ hostUsage: { cpuUsedMillis: 0 }, thermal: { celsius: null } });
});

it('leaves sensors absent without host counters, so nothing is invented', async () => {
  const e = await f.environment(false);
  const observer = createResourceObserver({ root: e.options.root, transport: transport(), configuration: configuration() });
  observers.push(observer);
  const sample = await observer.sample(operation());
  expect(sample).not.toHaveProperty('idle');
  expect(sample).not.toHaveProperty('thermal');
});

it('V24: produced readings that are missing, stale or future never count as idle or cool', async () => {
  const journal = await admission.configured();
  const config = configuration();
  config.requiredSensors = ['idle', 'thermal'];
  await journal.admission({ kind: 'configure', configuration: config });
  const job = admission.job();
  await admission.enqueue(journal, job);
  const producer = await observe(counters([null]), async () => 30);
  const unmeasured = await producer.sample(operation());
  const missing = { ...observation(now + 1), idle: unmeasured.idle!, thermal: unmeasured.thermal! };
  missing.idle.observedAt = now + 1;
  missing.thermal.observedAt = now + 1;
  await journal.admission({ kind: 'observe', observation: missing });
  expect(await admission.admit(journal, job, now + 1)).toEqual({ kind: 'defer', reason: 'idle_unknown' });
  const stale = observation(now + 2000);
  stale.thermal = { source: 'sysfs-thermal', observedAt: now + 2, celsius: 30 };
  await journal.admission({ kind: 'observe', observation: stale });
  expect(await admission.admit(journal, job, now + 2000)).toEqual({ kind: 'defer', reason: 'thermal_unknown' });
  const future = observation(now + 2001);
  future.idle = { source: 'procfs-cpu', observedAt: now + 2002, value: true };
  future.thermal = { source: 'sysfs-thermal', observedAt: now + 2001, celsius: 30 };
  await journal.admission({ kind: 'observe', observation: future });
  expect(await admission.admit(journal, job, now + 2001)).toEqual({ kind: 'defer', reason: 'idle_unknown' });
});
