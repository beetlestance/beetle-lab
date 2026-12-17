/**
 * The agent's OTLP export, built as its own bundle file (`otel-export.js`) and imported by serve.ts
 * only when export is selected. Metrics (decision 045) come from `AgentRuntime.status()`, the
 * in-memory runtime status that already exists (scheduler, guard, published observation and its
 * sensors); nothing new is measured and no Docker call is made.
 * Traces and logs (decision 054) come from the control request hooks and the structured stderr lines.
 */
import type { OtelSignals } from '@beetle/contracts/otel-export';
import { startTelemetry } from '@beetle/contracts/otel-export/sdk';
import type { GaugeDescriptor, GaugeReading, TelemetryExport } from '@beetle/contracts/otel-export/sdk';
import { version } from '../../package.json';
import type { AgentRuntime } from './types.js';

type Status = ReturnType<AgentRuntime['status']>;
const READY = 'beetle.agent.ready';
const ACTORS = 'beetle.agent.actors.retained';
const RUNNING = 'beetle.agent.scheduler.running';
const OUTSTANDING = 'beetle.agent.scheduler.outstanding';
const LAST_ERROR = 'beetle.agent.scheduler.last_error';
const flag = (value: boolean) => (value ? 1 : 0);
const sensor = (value: boolean | null) => (value === null ? null : flag(value));
/** Resources plan R6: aggregate guard, observation and sensor readings; never per attempt (decision 045). */
const resourceFields: readonly (readonly [string, string, string, (status: Status) => number | null])[] = [
  ['beetle.agent.guard.watched', '{watch}', 'Output watches the guard holds', (s) => s.guard.watched],
  ['beetle.agent.guard.ready', '1', '1 while every output watch has a fresh scan', (s) => flag(s.guard.ready)],
  ['beetle.agent.guard.oldest_scan_age', 'ms', 'Age of the oldest output watch scan', (s) => s.guard.oldestScanAgeMs],
  ['beetle.agent.observation.age', 'ms', 'Age of the published capacity observation', (s) => s.observation.ageMs],
  [
    'beetle.agent.observation.known',
    '1',
    '1 while a known capacity observation is published',
    (s) => flag(s.observation.known),
  ],
  ['beetle.agent.sensor.idle', '1', '1 while the host reads idle, 0 while busy', (s) => sensor(s.sensors.idle)],
  ['beetle.agent.sensor.thermal', 'Cel', 'Hottest thermal zone of the host', (s) => s.sensors.thermalCelsius],
];
export const agentGauges: readonly GaugeDescriptor[] = [
  { name: READY, unit: '1', description: '1 while the agent runtime is ready to admit work' },
  { name: ACTORS, unit: '{actor}', description: 'Attempt supervisors the runtime still holds' },
  { name: RUNNING, unit: '1', description: '1 while the scheduler loop runs' },
  { name: OUTSTANDING, unit: '{operation}', description: 'Scheduler operations in flight' },
  { name: LAST_ERROR, unit: '1', description: '1 for the kind of the last scheduler error, if any' },
  ...resourceFields.map(([name, unit, description]) => ({ name, unit, description })),
];

/** Maps one runtime status to gauge readings; pure. Unknown readings report nothing rather than zero. */
export function agentReadings(status: Status): GaugeReading[] {
  const readings: GaugeReading[] = [
    { name: READY, value: status.ready && !status.closed ? 1 : 0 },
    { name: ACTORS, value: status.retainedActors },
    { name: RUNNING, value: status.scheduler.running ? 1 : 0 },
    { name: OUTSTANDING, value: status.scheduler.outstanding },
  ];
  const error = status.scheduler.lastError;
  if (error !== null) readings.push({ name: LAST_ERROR, value: 1, attributes: { kind: error } });
  for (const [name, , , read] of resourceFields) {
    const value = read(status);
    if (value !== null) readings.push({ name, value });
  }
  return readings;
}

export function startAgentExport(
  signals: OtelSignals,
  runtime: Pick<AgentRuntime, 'status'>,
): Promise<TelemetryExport> {
  return Promise.resolve(
    startTelemetry(signals, {
      component: 'agent',
      version,
      metrics: { gauges: agentGauges, read: () => agentReadings(runtime.status()) },
    }),
  );
}
