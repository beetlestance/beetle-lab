/**
 * The OpenTelemetry SDK side of decision 045. Only a service's own export module imports this,
 * and that module is loaded only when `startOtelExport` selects export; nothing here runs when off.
 */
import type { BatchObservableResult, MetricAttributes, ObservableGauge } from '@opentelemetry/api';
import { setGlobalErrorHandler } from '@opentelemetry/core';
import { OTLPMetricExporter as JsonExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPMetricExporter as ProtobufExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { OtelExportConfig } from './config.js';
import type { OtelExportHandle } from './index.js';

export interface GaugeDescriptor {
  readonly name: string;
  readonly description: string;
  readonly unit: string;
}
/** One value of a declared gauge. A gauge with no reading this collection reports nothing. */
export interface GaugeReading {
  readonly name: string;
  readonly value: number;
  readonly attributes?: MetricAttributes;
}
export interface MetricsSource {
  readonly component: 'backend' | 'agent';
  readonly version?: string | undefined;
  readonly gauges: readonly GaugeDescriptor[];
  /** Called once per collection from producers that already exist; never on a hot path. */
  read(): readonly GaugeReading[] | Promise<readonly GaugeReading[]>;
}
export interface MetricsExport extends OtelExportHandle {
  /** Collects and exports now; for tests and shutdown. Never rejects. */
  flush(): Promise<void>;
}
type Write = (line: string) => void;
const CLOSE_LIMIT_MS = 2000;
const REPORT_WINDOW_MS = 60_000;

/**
 * At most one line per window, without error text: export errors can carry endpoint details or
 * collector replies, which stay out of service logs like other diagnostics.
 */
export function boundedFailureLog(write: Write, now: () => number = Date.now): () => void {
  let windowStart: number | undefined;
  let suppressed = 0;
  return () => {
    const time = now();
    if (windowStart !== undefined && time - windowStart < REPORT_WINDOW_MS) {
      suppressed = Math.min(suppressed + 1, Number.MAX_SAFE_INTEGER);
      return;
    }
    const more = suppressed > 0 ? ` (${suppressed} more since the last report)` : '';
    write(`Beetle Lab OpenTelemetry export failed; the data was dropped${more}.\n`);
    windowStart = time;
    suppressed = 0;
  };
}
function exporter(config: OtelExportConfig): PushMetricExporter {
  const options = {
    url: config.endpoint,
    headers: { ...config.headers },
    timeoutMillis: config.timeoutMs,
    compression: config.compression,
    // One request in flight: a slow collector holds one payload, never a growing queue.
    concurrencyLimit: 1,
  } as ConstructorParameters<typeof ProtobufExporter>[0];
  return config.protocol === 'http/json' ? new JsonExporter(options) : new ProtobufExporter(options);
}
function resource(config: OtelExportConfig, source: MetricsSource) {
  return resourceFromAttributes({
    'service.namespace': 'beetle-lab',
    ...config.resourceAttributes,
    'service.name': config.serviceName ?? config.resourceAttributes['service.name'] ?? `beetle-lab-${source.component}`,
    ...(source.version ? { 'service.version': source.version } : {}),
    'beetle.component': source.component,
  });
}
/** Single flight: a read still pending from an earlier collection makes this collection report nothing. */
function observer(source: MetricsSource, gauges: ReadonlyMap<string, ObservableGauge>, failed: () => void) {
  let pending = false;
  return async (result: BatchObservableResult) => {
    if (pending) return;
    pending = true;
    try {
      for (const reading of await source.read()) {
        const gauge = gauges.get(reading.name);
        if (gauge && Number.isFinite(reading.value)) result.observe(gauge, reading.value, reading.attributes);
      }
    } catch {
      failed();
    } finally {
      pending = false;
    }
  };
}
async function bounded(work: Promise<unknown>, failed: () => void): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CLOSE_LIMIT_MS);
  });
  await Promise.race([work.catch(failed), limit]);
  clearTimeout(timer);
}

/** Exports the source's gauges on the configured interval. Export failures are dropped and logged, bounded. */
export function startMetricsExport(
  config: OtelExportConfig,
  source: MetricsSource,
  write: Write = (line) => process.stderr.write(line),
): MetricsExport {
  const failed = boundedFailureLog(write);
  setGlobalErrorHandler(() => failed());
  const reader = new PeriodicExportingMetricReader({
    exporter: exporter(config),
    exportIntervalMillis: config.intervalMs,
    exportTimeoutMillis: config.collectTimeoutMs,
  });
  const provider = new MeterProvider({ resource: resource(config, source), readers: [reader] });
  const meter = provider.getMeter('beetle-lab', source.version);
  const gauges = new Map(
    source.gauges.map((gauge) => [
      gauge.name,
      meter.createObservableGauge(gauge.name, { description: gauge.description, unit: gauge.unit }),
    ]),
  );
  meter.addBatchObservableCallback(observer(source, gauges, failed), [...gauges.values()]);
  let closing: Promise<void> | undefined;
  return {
    flush: () => bounded(provider.forceFlush(), failed),
    close: () => (closing ??= bounded(provider.shutdown(), failed)),
  };
}
