import { selectOtelExport } from './config.js';
import type { OtelEnvironment, OtelSignal, SignalSelection } from './config.js';
import { selectLogExport, selectTraceExport } from './signals.js';
import type { OtelSignals } from './signals.js';
import { installTraceSink } from './trace-sink.js';
import type { TraceSink } from './trace-sink.js';
export { selectOtelExport, parseKeyValueList } from './config.js';
export type {
  OtelEnvironment,
  OtelExportConfig,
  OtelExportSelection,
  OtelRefusal,
  OtelSignal,
  OtlpProtocol,
  OtlpTarget,
  SignalSelection,
} from './config.js';
export { selectLogExport, selectTraceExport, MAX_EXPORT_BATCH_SIZE, MAX_QUEUE_SIZE } from './signals.js';
export type {
  BatchExportConfig,
  BatchLimits,
  LogExportConfig,
  OtelSignals,
  TraceExportConfig,
  TraceSampler,
} from './signals.js';
export { allowedSpanAttributes, endSpan, idAttributes, startSpan } from './trace-sink.js';
export type { SpanAttributes, SpanEnd, SpanHandle, SpanStart, TraceSink } from './trace-sink.js';
export { agentPhase, agentTemplate, requestTracing, startAgentCallSpan } from './request-tracing.js';
export type { RequestTracing, RequestTracingOptions, TracedRequest } from './request-tracing.js';

export interface OtelExportHandle {
  /** Bounded and never rejects; export failures never reach the caller. */
  close(): Promise<void>;
  /** Present when trace export started; `startOtelExport` installs it for the request hooks. */
  readonly traces?: TraceSink | undefined;
}
type Write = (line: string) => void;
const stderr: Write = (line) => {
  process.stderr.write(line);
};

function refusalLine(signal: OtelSignal, reason: string): string {
  // The metrics line predates traces and logs and is kept as it was.
  const name = signal === 'metrics' ? '' : ` ${signal}`;
  return `Beetle Lab OpenTelemetry${name} export is off: ${reason}.\n`;
}
/** Every signal's selection; each refusal is logged with its fixed reason only. */
export function selectOtelSignals(env: OtelEnvironment, write: Write = stderr): OtelSignals {
  const selections: readonly (readonly [OtelSignal, SignalSelection<unknown>])[] = [
    ['metrics', selectOtelExport(env)],
    ['traces', selectTraceExport(env)],
    ['logs', selectLogExport(env)],
  ];
  const signals: Record<string, unknown> = {};
  for (const [signal, selection] of selections) {
    if (selection.kind === 'refused') write(refusalLine(signal, selection.reason));
    if (selection.kind === 'on') signals[signal] = selection.config;
  }
  return signals as OtelSignals;
}

/**
 * Starts OTLP export only when the environment selects at least one signal. With no endpoint set
 * this reads the environment once and returns: `start` is never called, so the caller's SDK module
 * is never loaded. A refused setting or a failed start is logged once with a fixed message and the
 * service carries on.
 */
export async function startOtelExport(
  env: OtelEnvironment,
  start: (signals: OtelSignals) => Promise<OtelExportHandle>,
  write: Write = stderr,
): Promise<OtelExportHandle | undefined> {
  const signals = selectOtelSignals(env, write);
  if (!signals.metrics && !signals.traces && !signals.logs) return undefined;
  let handle: OtelExportHandle;
  try {
    handle = await start(signals);
  } catch {
    write('Beetle Lab OpenTelemetry export could not start; continuing without it.\n');
    return undefined;
  }
  if (!handle.traces) return handle;
  installTraceSink(handle.traces);
  return {
    traces: handle.traces,
    close: () => {
      installTraceSink(undefined);
      return handle.close();
    },
  };
}
