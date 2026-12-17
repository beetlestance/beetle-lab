import { expect, it } from 'vitest';
import type { InstallationStatus } from '@beetle/contracts/api';
import { backendGauges, backendReadings } from './otel-export.js';

const measured = (value: number) => ({ status: 'measured' as const, value });
const unknown = { status: 'unknown' as const, value: null };
const status = {
  scope: { kind: 'installation' },
  generatedAt: '2026-12-13T10:00:00.000Z',
  agent: { state: 'ready', lastSeenAt: null, checkedAt: null },
  host: {
    source: 'docker-daemon',
    cpuCores: measured(8),
    memoryTotalBytes: measured(16_000),
    cpuUsedMillis: unknown,
    memoryAvailableBytes: measured(9000),
  },
  disk: {
    backendFreeBytes: measured(500),
    backendTotalBytes: measured(1000),
    stagingFreeBytes: unknown,
    freeSpaceReserveBytes: 50,
    storageAllocationBytes: 400,
    storageChargedBytes: 120,
  },
  engines: [],
  pool: {
    slots: { used: 1, runs: 1, exports: 0, configured: 2, effective: null },
    reservedCpuMillis: 1000,
    reservedMemoryBytes: 2048,
    poolCpuMillis: 4000,
    poolMemoryBytes: null,
    queuedRuns: 3,
    queuedExports: 0,
  },
  storageLatency: { metadata: { samples: 12, p50Ms: 2, p99Ms: null, maxMs: 9 } },
} as unknown as InstallationStatus;

it('maps the installation status snapshot to declared gauges, measured values only', () => {
  const readings = backendReadings(status);
  const declared = new Set(backendGauges.map((gauge) => gauge.name));
  expect(readings.every((reading) => declared.has(reading.name))).toBe(true);
  const value = (name: string) => readings.filter((reading) => reading.name === name).map((reading) => reading.value);
  expect(value('beetle.queue.runs')).toEqual([3]);
  expect(value('beetle.pool.cpu.limit')).toEqual([4000]);
  expect(value('beetle.host.cpu.cores')).toEqual([8]);
  expect(value('beetle.storage.stalled')).toEqual([0]);
  // Unknown, not-measured and null quantities report nothing rather than zero.
  for (const name of [
    'beetle.host.cpu.used',
    'beetle.disk.staging.free',
    'beetle.pool.memory.limit',
    'beetle.pool.slots.effective',
  ])
    expect(value(name)).toEqual([]);
  expect(readings.filter((reading) => reading.name === 'beetle.storage.metadata.latency')).toEqual([
    { name: 'beetle.storage.metadata.latency', value: 2, attributes: { quantile: 'p50' } },
    { name: 'beetle.storage.metadata.latency', value: 9, attributes: { quantile: 'max' } },
  ]);
  expect(readings).toContainEqual({ name: 'beetle.agent.state', value: 1, attributes: { state: 'ready' } });
  expect(value('beetle.disk.backend.floor')).toEqual([256 * 1024 * 1024]);
  expect(readings.filter((reading) => reading.name === 'beetle.storage.low')).toEqual([
    { name: 'beetle.storage.low', value: 0, attributes: { level: 'reserve' } },
    { name: 'beetle.storage.low', value: 0, attributes: { level: 'floor' } },
  ]);
});

it.each(['reserve', 'floor'] as const)('reports the %s low-space level as 1 and the other as 0', (level) => {
  const readings = backendReadings({ ...status, storageLow: level }).filter((reading) => reading.name === 'beetle.storage.low');
  expect(readings).toContainEqual({ name: 'beetle.storage.low', value: 1, attributes: { level } });
  expect(readings.filter((reading) => reading.value === 1)).toHaveLength(1);
});

it('reports a storage stall and omits latency the snapshot does not carry', () => {
  const stalled: InstallationStatus = { ...status, storageStall: 'storage_stalled' };
  delete stalled.storageLatency;
  const readings = backendReadings(stalled);
  expect(readings).toContainEqual({ name: 'beetle.storage.stalled', value: 1 });
  expect(readings.some((reading) => reading.name.startsWith('beetle.storage.metadata'))).toBe(false);
});
