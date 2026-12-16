/**
 * Starts every selected signal of one service on one handle (decisions 045 and 054). Failures of
 * one signal share the service's bounded diagnostics and never stop another signal or the service.
 */
import { setGlobalErrorHandler } from '@opentelemetry/core';
import type { OtelExportHandle } from './index.js';
import { startLogExport } from './logs.js';
import type { LogExport } from './logs.js';
import { startMetricsExport } from './metrics.js';
import type { MetricsExport, MetricsSource } from './metrics.js';
import { boundedDropLog, boundedFailureLog } from './reporting.js';
import type { TelemetryComponent } from './resource.js';
import type { OtelSignals } from './signals.js';
import { startTraceExport } from './traces.js';
import type { TraceExport } from './traces.js';

type Write = (line: string) => void;
export interface TelemetryOptions {
  readonly component: TelemetryComponent;
  readonly version: string | undefined;
  /** Read only when metrics are selected. */
  readonly metrics: Omit<MetricsSource, 'component' | 'version'>;
  readonly write?: Write;
  /** Whose structured lines become log records; the service's stderr by default. */
  readonly logStream?: Pick<NodeJS.WriteStream, 'write'>;
}
export interface TelemetryExport extends OtelExportHandle {
  readonly metrics?: MetricsExport | undefined;
  readonly tracing?: TraceExport | undefined;
  readonly logs?: LogExport | undefined;
  /** Sends what each signal holds now; for tests. Never rejects. */
  flush(): Promise<void>;
}

export function startTelemetry(signals: OtelSignals, options: TelemetryOptions): TelemetryExport {
  const write = options.write ?? ((line: string) => process.stderr.write(line));
  const failed = boundedFailureLog(write);
  const report = { failed, dropped: boundedDropLog(write) };
  const { component, version } = options;
  const metrics = signals.metrics
    ? startMetricsExport(signals.metrics, { ...options.metrics, component, version }, write, failed)
    : undefined;
  const tracing = signals.traces ? startTraceExport(signals.traces, { component, version, report }) : undefined;
  const logs = signals.logs
    ? startLogExport(signals.logs, {
        component,
        version,
        report,
        ...(options.logStream ? { stream: options.logStream } : {}),
      })
    : undefined;
  // One handler for the process: SDK-internal errors count as export failures, never as log text.
  setGlobalErrorHandler(() => failed());
  const parts = [metrics, tracing, logs].filter((part) => part !== undefined);
  let closing: Promise<void> | undefined;
  return {
    metrics,
    tracing,
    logs,
    traces: tracing?.sink,
    flush: async () => {
      await Promise.all(parts.map((part) => part.flush()));
    },
    close: () => (closing ??= Promise.all(parts.map((part) => part.close())).then(() => undefined)),
  };
}
