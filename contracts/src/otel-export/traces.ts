/**
 * The trace half of the SDK side (decision 054). It builds a private tracer provider (never the
 * global one), sends ended spans through one bounded batch, and hands back a `TraceSink` that the
 * service's request hooks and agent client use. Loaded only when trace export is selected.
 */
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api';
import type { Context, Span, Tracer } from '@opentelemetry/api';
import { ExportResultCode, parseTraceParent } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { ReadableSpan, Sampler, SpanProcessor } from '@opentelemetry/sdk-trace';
import { BoundedBatch } from './bounded-batch.js';
import type { BatchCounts, BatchReport } from './bounded-batch.js';
import { exporterAgentOptions } from './collector-lookup.js';
import { boundedWait } from './reporting.js';
import { telemetryResource } from './resource.js';
import type { TelemetryComponent } from './resource.js';
import type { TraceExportConfig, TraceSampler } from './signals.js';
import { allowedSpanAttributes, MAX_SPAN_ATTRIBUTES } from './trace-sink.js';
import type { SpanEnd, SpanHandle, SpanStart, TraceSink } from './trace-sink.js';

export interface TraceExport {
  readonly sink: TraceSink;
  flush(): Promise<void>;
  close(): Promise<void>;
  status(): BatchCounts;
}
export interface TraceExportOptions {
  readonly component: TelemetryComponent;
  readonly version: string | undefined;
  readonly report: BatchReport;
}

export function sampler(config: TraceSampler): Sampler {
  const root =
    config.root === 'always_off'
      ? new AlwaysOffSampler()
      : config.root === 'ratio'
        ? new TraceIdRatioBasedSampler(config.ratio)
        : new AlwaysOnSampler();
  return config.parentBased ? new ParentBasedSampler({ root }) : root;
}
/** Only sampled spans enter the queue; the processor never blocks `span.end()`. */
class BatchedSpans implements SpanProcessor {
  constructor(private readonly batch: BoundedBatch<ReadableSpan>) {}
  onStart(): void {}
  onEnd(span: ReadableSpan): void {
    if ((span.spanContext().traceFlags & TraceFlags.SAMPLED) !== 0) this.batch.push(span);
  }
  forceFlush(): Promise<void> {
    return this.batch.flush();
  }
  shutdown(): Promise<void> {
    return this.batch.close();
  }
}
function parent(traceparent: string | undefined): Context {
  const context = traceparent && traceparent.length <= 128 ? parseTraceParent(traceparent) : null;
  return context ? trace.setSpanContext(ROOT_CONTEXT, context) : ROOT_CONTEXT;
}
function traceparentOf(span: Span): string {
  const context = span.spanContext();
  const sampled = (context.traceFlags & TraceFlags.SAMPLED) !== 0 ? '01' : '00';
  return `00-${context.traceId}-${context.spanId}-${sampled}`;
}
function finish(span: Span, result: SpanEnd): void {
  if (result.statusCode !== undefined && Number.isSafeInteger(result.statusCode)) {
    span.setAttribute('http.response.status_code', result.statusCode);
    if (result.statusCode >= 500) {
      span.setAttribute('error.type', String(result.statusCode));
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
  }
  if (result.error) {
    span.setAttribute('error.type', result.error);
    if (result.error === 'aborted') span.setAttribute('beetle.request.aborted', true);
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end();
}
/** The sink the service sees: allow-listed attributes in, an idempotent end out. */
export function traceSink(tracer: Tracer): TraceSink {
  return {
    start(input: SpanStart): SpanHandle {
      const kind = input.kind === 'server' ? SpanKind.SERVER : SpanKind.CLIENT;
      const attributes = allowedSpanAttributes(input.attributes);
      const span = tracer.startSpan(input.name, { kind, attributes }, parent(input.traceparent));
      let ended = false;
      return {
        traceparent: traceparentOf(span),
        end(result) {
          if (ended) return;
          ended = true;
          finish(span, result);
        },
      };
    },
  };
}

export function startTraceExport(config: TraceExportConfig, options: TraceExportOptions): TraceExport {
  const exporter = new OTLPTraceExporter({
    url: config.endpoint,
    headers: { ...config.headers },
    timeoutMillis: config.timeoutMs,
    compression: config.compression,
    concurrencyLimit: 1,
    // One shared, failure-holding name lookup: an absent collector never fills the thread pool.
    httpAgentOptions: exporterAgentOptions(),
  } as ConstructorParameters<typeof OTLPTraceExporter>[0]);
  const batch = new BoundedBatch<ReadableSpan>(
    config.batch,
    (items) =>
      new Promise((resolve) => {
        exporter.export([...items], (result) => resolve(result.code === ExportResultCode.SUCCESS));
      }),
    options.report,
  );
  const provider = new TracerProvider({
    resource: telemetryResource(config, options.component, options.version),
    sampler: sampler(config.sampler),
    spanLimits: {
      attributeCountLimit: MAX_SPAN_ATTRIBUTES,
      attributeValueLengthLimit: 128,
      eventCountLimit: 0,
      linkCountLimit: 0,
    },
    spanProcessors: [new BatchedSpans(batch)],
  });
  const tracer = provider.getTracer('beetle-lab', options.version);
  let closing: Promise<void> | undefined;
  return {
    sink: traceSink(tracer),
    flush: () => boundedWait(provider.forceFlush(), () => options.report.failed()),
    close: () => (closing ??= boundedWait(provider.shutdown(), () => options.report.failed())),
    status: () => batch.status(),
  };
}
