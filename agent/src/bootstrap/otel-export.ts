/**
 * The agent's OTLP export, built as its own bundle file (`otel-export.js`) and imported by serve.ts
 * only when export is selected. Metrics (decision 045) come from `AgentRuntime.status()`, the
 * in-memory runtime status that already exists; nothing new is measured and no Docker call is made.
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

export const agentGauges: readonly GaugeDescriptor[] = [
  { name: READY, unit: '1', description: '1 while the agent runtime is ready to admit work' },
  { name: ACTORS, unit: '{actor}', description: 'Attempt supervisors the runtime still holds' },
  { name: RUNNING, unit: '1', description: '1 while the scheduler loop runs' },
  { name: OUTSTANDING, unit: '{operation}', description: 'Scheduler operations in flight' },
  { name: LAST_ERROR, unit: '1', description: '1 for the kind of the last scheduler error, if any' },
];

/** Maps one runtime status to gauge readings; pure. */
export function agentReadings(status: Status): GaugeReading[] {
  const readings: GaugeReading[] = [
    { name: READY, value: status.ready && !status.closed ? 1 : 0 },
    { name: ACTORS, value: status.retainedActors },
    { name: RUNNING, value: status.scheduler.running ? 1 : 0 },
    { name: OUTSTANDING, value: status.scheduler.outstanding },
  ];
  const error = status.scheduler.lastError;
  if (error !== null) readings.push({ name: LAST_ERROR, value: 1, attributes: { kind: error } });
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
