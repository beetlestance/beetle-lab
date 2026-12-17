/**
 * The backend's OTLP export, built as its own bundle file (`otel-export.js`) and imported by main.ts
 * only when export is selected. Metrics (decision 045) come from the installation status snapshot
 * that `getInstallationStatus` already returns; nothing new is measured. Traces and logs (decision
 * 054) come from the request hooks and the structured stderr lines that already exist.
 */
import type { InstallationStatus } from '@beetle/contracts/api';
import type { OtelSignals } from '@beetle/contracts/otel-export';
import { startTelemetry } from '@beetle/contracts/otel-export/sdk';
import type { GaugeDescriptor, GaugeReading, TelemetryExport } from '@beetle/contracts/otel-export/sdk';
import { METADATA_FLOOR_BYTES } from './metadata-floor.js';

type Quantity = InstallationStatus['host']['cpuCores'];
type Field = readonly [
  name: string,
  unit: string,
  description: string,
  read: (status: InstallationStatus) => number | null,
];
const measured = (quantity: Quantity): number | null => (quantity.status === 'measured' ? quantity.value : null);

/** Measured values only: unknown and not-measured quantities report nothing rather than zero. */
const fields: readonly Field[] = [
  ['beetle.pool.slots.used', '{slot}', 'Execution slots in use', (s) => s.pool.slots.used],
  ['beetle.pool.slots.runs', '{slot}', 'Execution slots held by runs', (s) => s.pool.slots.runs],
  ['beetle.pool.slots.exports', '{slot}', 'Execution slots held by exports', (s) => s.pool.slots.exports],
  ['beetle.pool.slots.configured', '{slot}', 'Configured execution slots', (s) => s.pool.slots.configured],
  ['beetle.pool.slots.effective', '{slot}', 'Execution slots the agent can hold now', (s) => s.pool.slots.effective],
  ['beetle.pool.cpu.reserved', '{millicpu}', 'CPU reserved by admitted work', (s) => s.pool.reservedCpuMillis],
  ['beetle.pool.memory.reserved', 'By', 'Memory reserved by admitted work', (s) => s.pool.reservedMemoryBytes],
  ['beetle.pool.cpu.limit', '{millicpu}', 'Installed CPU pool', (s) => s.pool.poolCpuMillis],
  ['beetle.pool.memory.limit', 'By', 'Installed memory pool', (s) => s.pool.poolMemoryBytes],
  ['beetle.queue.runs', '{run}', 'Runs waiting for capacity', (s) => s.pool.queuedRuns],
  ['beetle.queue.exports', '{export}', 'Exports waiting for capacity', (s) => s.pool.queuedExports],
  ['beetle.host.cpu.cores', '{cpu}', 'Docker daemon CPU cores', (s) => measured(s.host.cpuCores)],
  ['beetle.host.cpu.used', '{millicpu}', 'Docker host CPU in use', (s) => measured(s.host.cpuUsedMillis)],
  ['beetle.host.memory.total', 'By', 'Docker daemon memory', (s) => measured(s.host.memoryTotalBytes)],
  ['beetle.host.memory.available', 'By', 'Docker host memory available', (s) => measured(s.host.memoryAvailableBytes)],
  ['beetle.disk.backend.free', 'By', 'Free bytes on the backend data disk', (s) => measured(s.disk.backendFreeBytes)],
  ['beetle.disk.backend.total', 'By', 'Size of the backend data disk', (s) => measured(s.disk.backendTotalBytes)],
  ['beetle.disk.staging.free', 'By', 'Free bytes on the agent staging disk', (s) => measured(s.disk.stagingFreeBytes)],
  ['beetle.storage.reserve', 'By', 'Free-space reserve kept for storage', (s) => s.disk.freeSpaceReserveBytes],
  ['beetle.disk.backend.floor', 'By', 'Free space kept for metadata below the reserve', () => METADATA_FLOOR_BYTES],
  ['beetle.storage.allocation', 'By', 'Storage allocation for run outputs', (s) => s.disk.storageAllocationBytes],
  ['beetle.storage.charged', 'By', 'Storage charged to run outputs', (s) => s.disk.storageChargedBytes],
  ['beetle.storage.stalled', '1', '1 while new work is refused for a storage stall', (s) => (s.storageStall ? 1 : 0)],
  [
    'beetle.storage.metadata.samples',
    '{operation}',
    'Metadata operations in the latency window',
    (s) => (s.storageLatency ? s.storageLatency.metadata.samples : null),
  ],
];
const LATENCY = 'beetle.storage.metadata.latency';
const AGENT_STATE = 'beetle.agent.state';
const STORAGE_LOW = 'beetle.storage.low';

export const backendGauges: readonly GaugeDescriptor[] = [
  ...fields.map(([name, unit, description]) => ({ name, unit, description })),
  { name: LATENCY, unit: 'ms', description: 'Metadata operation time over the last five minutes, by quantile' },
  { name: AGENT_STATE, unit: '1', description: '1 for the agent state the backend last saw' },
  { name: STORAGE_LOW, unit: '1', description: '1 for the low-space level the backend data disk is at, by level' },
];

/** Maps one status snapshot to gauge readings; pure. */
export function backendReadings(status: InstallationStatus): GaugeReading[] {
  const readings: GaugeReading[] = [{ name: AGENT_STATE, value: 1, attributes: { state: status.agent.state } }];
  // Decision 053: both levels every collection, so a series reads 0 rather than vanishing.
  for (const level of ['reserve', 'floor'] as const)
    readings.push({ name: STORAGE_LOW, value: status.storageLow === level ? 1 : 0, attributes: { level } });
  for (const [name, , , read] of fields) {
    const value = read(status);
    if (value !== null) readings.push({ name, value });
  }
  return [...readings, ...latencyReadings(status)];
}
function latencyReadings(status: InstallationStatus): GaugeReading[] {
  const latency = status.storageLatency?.metadata;
  const readings: GaugeReading[] = [];
  for (const [quantile, value] of [
    ['p50', latency?.p50Ms],
    ['p99', latency?.p99Ms],
    ['max', latency?.maxMs],
  ] as const)
    if (typeof value === 'number') readings.push({ name: LATENCY, value, attributes: { quantile } });
  return readings;
}

export function startBackendExport(
  signals: OtelSignals,
  status: () => Promise<InstallationStatus>,
  version: string | undefined,
): Promise<TelemetryExport> {
  return Promise.resolve(
    startTelemetry(signals, {
      component: 'backend',
      version,
      metrics: { gauges: backendGauges, read: async () => backendReadings(await status()) },
    }),
  );
}
