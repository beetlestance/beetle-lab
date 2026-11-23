import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HostUsageMeter, parseHostCounters, procfsCounters } from '../../src/observation/host-usage.js';
import type { HostCounters } from '../../src/observation/host-usage.js';

const meminfo = (total: number, available: number) =>
  `MemTotal:       ${total} kB\nMemFree:          100 kB\nMemAvailable:   ${available} kB\n`;
const stat = (busy: number, idle: number, cpus = 2) =>
  [`cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0`, ...Array.from({ length: cpus }, (_, i) => `cpu${i} 1 0 0 1 0 0 0 0 0 0`), 'intr 1'].join('\n');
const daemon = { cpuMillis: 2000, memoryBytes: 1024 * 1024 };
const signal = new AbortController().signal;

it('parses busy and total ticks, CPU count and memory in bytes, refusing malformed or impossible text', () => {
  expect(parseHostCounters(stat(30, 70), meminfo(1024, 512))).toEqual({
    cpus: 2, totalTicks: 100, busyTicks: 30, memoryTotalBytes: 1024 * 1024, memoryAvailableBytes: 512 * 1024,
  });
  expect(parseHostCounters('cpu 1 2', meminfo(1024, 512))).toBeNull();
  expect(parseHostCounters(stat(30, 70), 'MemTotal: 1024 kB\n')).toBeNull();
  expect(parseHostCounters(stat(30, 70), meminfo(512, 1024))).toBeNull();
  expect(parseHostCounters(stat(30, 70, 0), meminfo(1024, 512))).toBeNull();
});

it('measures memory at once and CPU from the second matching read, scaled to the daemon CPUs', async () => {
  const reads: (HostCounters | null)[] = [
    parseHostCounters(stat(100, 100), meminfo(1024, 600)),
    parseHostCounters(stat(175, 125), meminfo(1024, 500)),
  ];
  const meter = new HostUsageMeter(() => Promise.resolve(reads.shift() ?? null));
  expect(await meter.measure(daemon, signal)).toEqual({ memoryAvailableBytes: 600 * 1024 });
  // 75 busy of 100 ticks on 2 CPUs.
  expect(await meter.measure(daemon, signal)).toEqual({ cpuUsedMillis: 1500, memoryAvailableBytes: 500 * 1024 });
  expect(await meter.measure(daemon, signal)).toBeNull();
});

it('publishes nothing when the kernel read does not describe the daemon host, and restarts the CPU baseline', async () => {
  const reads: (HostCounters | null)[] = [
    parseHostCounters(stat(100, 100), meminfo(1024, 600)),
    parseHostCounters(stat(150, 150, 4), meminfo(1024, 600)),
    parseHostCounters(stat(200, 200), meminfo(2048, 600)),
    parseHostCounters(stat(250, 250), meminfo(1024, 600)),
  ];
  const meter = new HostUsageMeter(() => Promise.resolve(reads.shift() ?? null));
  expect(await meter.measure(daemon, signal)).not.toBeNull();
  expect(await meter.measure(daemon, signal)).toBeNull();
  expect(await meter.measure(daemon, signal)).toBeNull();
  expect(await meter.measure(daemon, signal)).toEqual({ memoryAvailableBytes: 600 * 1024 });
  const failing = new HostUsageMeter(() => Promise.reject(new Error('synthetic')));
  expect(await failing.measure(daemon, signal)).toBeNull();
});

it('refuses counters that went backwards instead of reporting negative use', async () => {
  const reads = [parseHostCounters(stat(200, 200), meminfo(1024, 600)), parseHostCounters(stat(100, 100), meminfo(1024, 600))];
  const meter = new HostUsageMeter(() => Promise.resolve(reads.shift() ?? null));
  await meter.measure(daemon, signal);
  expect(await meter.measure(daemon, signal)).toEqual({ memoryAvailableBytes: 600 * 1024 });
});

it('reads procfs files from a root and treats a missing procfs as no reading', async () => {
  const root = await mkdtemp(join(tmpdir(), 'beetle-procfs-'));
  try {
    await writeFile(join(root, 'stat'), stat(30, 70));
    await writeFile(join(root, 'meminfo'), meminfo(1024, 512));
    expect(await procfsCounters(root)(signal)).toMatchObject({ cpus: 2, memoryAvailableBytes: 512 * 1024 });
    expect(await procfsCounters(join(root, 'missing'))(signal)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
