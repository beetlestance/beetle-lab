import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  selectLogExport,
  selectOtelSignals,
  selectTraceExport,
  startOtelExport,
  startSpan,
} from '../../src/otel-export/index.js';
import type { SpanHandle, TraceSink } from '../../src/otel-export/index.js';

const base = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' };
function traces(env: Record<string, string | undefined>) {
  const selection = selectTraceExport(env);
  if (selection.kind !== 'on') throw new Error(`expected on, got ${JSON.stringify(selection)}`);
  return selection.config;
}

describe('trace and log selection', () => {
  it.each([
    ['an empty environment', {}],
    ['only a metrics endpoint', { OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://collector:4318/v1/metrics' }],
    ['OTEL_SDK_DISABLED=true', { ...base, OTEL_SDK_DISABLED: 'true' }],
  ])('is off for both with %s', (_name, env) => {
    expect(selectTraceExport(env)).toEqual({ kind: 'off' });
    expect(selectLogExport(env)).toEqual({ kind: 'off' });
  });

  it('turns each signal off on its own with its exporter set to none', () => {
    const signals = selectOtelSignals({ ...base, OTEL_TRACES_EXPORTER: 'none' }, vi.fn());
    expect(Object.keys(signals).sort()).toEqual(['logs', 'metrics']);
    expect(selectLogExport({ ...base, OTEL_LOGS_EXPORTER: 'none' })).toEqual({ kind: 'off' });
  });

  it('uses the standard defaults and appends each signal path to the base endpoint', () => {
    expect(traces(base)).toEqual({
      endpoint: 'http://collector:4318/v1/traces',
      protocol: 'http/protobuf',
      headers: {},
      compression: 'none',
      timeoutMs: 10_000,
      serviceName: null,
      resourceAttributes: {},
      batch: { scheduledDelayMs: 5000, exportTimeoutMs: 30_000, maxQueueSize: 2048, maxExportBatchSize: 512 },
      sampler: { root: 'always_on', ratio: 1, parentBased: true },
    });
    const logs = selectLogExport(base);
    expect(logs).toMatchObject({ kind: 'on', config: { endpoint: 'http://collector:4318/v1/logs' } });
    expect(logs.kind === 'on' && logs.config.batch.scheduledDelayMs).toBe(1000);
  });

  it('prefers the signal-specific settings', () => {
    const config = traces({
      ...base,
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://traces.example/in',
      OTEL_EXPORTER_OTLP_HEADERS: 'x-team=one,x-key=a',
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-team=two',
      OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: 'gzip',
      OTEL_EXPORTER_OTLP_TRACES_TIMEOUT: '2500',
    });
    expect(config).toMatchObject({
      endpoint: 'https://traces.example/in',
      headers: { 'x-team': 'two', 'x-key': 'a' },
      compression: 'gzip',
      timeoutMs: 2500,
    });
  });

  it('refuses http/json for traces and logs only, so metrics carry on', () => {
    const write = vi.fn();
    const signals = selectOtelSignals({ ...base, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' }, write);
    expect(Object.keys(signals)).toEqual(['metrics']);
    expect(write.mock.calls).toEqual([
      ['Beetle Lab OpenTelemetry traces export is off: unsupported_protocol.\n'],
      ['Beetle Lab OpenTelemetry logs export is off: unsupported_protocol.\n'],
    ]);
    expect(
      traces({
        ...base,
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'http/protobuf',
      }),
    ).toMatchObject({ protocol: 'http/protobuf' });
  });
});

describe('sampling', () => {
  it.each([
    ['always_on', { root: 'always_on', ratio: 1, parentBased: false }],
    ['always_off', { root: 'always_off', ratio: 1, parentBased: false }],
    ['parentbased_always_off', { root: 'always_off', ratio: 1, parentBased: true }],
    ['traceidratio', { root: 'ratio', ratio: 0.25, parentBased: false }],
    ['parentbased_traceidratio', { root: 'ratio', ratio: 0.25, parentBased: true }],
  ])('reads %s', (name, sampler) => {
    expect(traces({ ...base, OTEL_TRACES_SAMPLER: name, OTEL_TRACES_SAMPLER_ARG: '0.25' }).sampler).toEqual(sampler);
  });

  it.each(['2', '-0.1', 'half', '1.5'])('keeps every trace for the ratio argument %s', (argument) => {
    expect(
      traces({ ...base, OTEL_TRACES_SAMPLER: 'traceidratio', OTEL_TRACES_SAMPLER_ARG: argument }).sampler.ratio,
    ).toBe(1);
  });

  it('refuses an unknown sampler', () => {
    expect(selectTraceExport({ ...base, OTEL_TRACES_SAMPLER: 'jaeger_remote' })).toEqual({
      kind: 'refused',
      reason: 'unsupported_sampler',
    });
    expect(selectTraceExport({ ...base, OTEL_TRACES_SAMPLER: 'toString' })).toMatchObject({ kind: 'refused' });
  });
});

describe('batch bounds', () => {
  it('can lower the queue and batch but never raise them above their ceilings', () => {
    const lowered = traces({ ...base, OTEL_BSP_MAX_QUEUE_SIZE: '100', OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '400' });
    expect(lowered.batch).toMatchObject({ maxQueueSize: 100, maxExportBatchSize: 100 });
    const raised = traces({ ...base, OTEL_BSP_MAX_QUEUE_SIZE: '100000', OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '9999' });
    expect(raised.batch).toMatchObject({ maxQueueSize: 2048, maxExportBatchSize: 512 });
  });

  it.each(['0', '99', 'abc', '3600001'])('takes the default delay for %s', (delay) => {
    expect(traces({ ...base, OTEL_BSP_SCHEDULE_DELAY: delay }).batch.scheduledDelayMs).toBe(5000);
  });

  it('reads the log batch settings from OTEL_BLRP_*', () => {
    const logs = selectLogExport({ ...base, OTEL_BLRP_MAX_QUEUE_SIZE: '64', OTEL_BLRP_EXPORT_TIMEOUT: '5000' });
    expect(logs.kind === 'on' && logs.config.batch).toMatchObject({ maxQueueSize: 64, exportTimeoutMs: 5000 });
    // One request never outlasts its batch deadline.
    expect(logs.kind === 'on' && logs.config.timeoutMs).toBe(5000);
  });
});

describe('the trace sink slot', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is empty unless trace export started, and empties again on close', async () => {
    const handle: SpanHandle = { traceparent: undefined, end: vi.fn() };
    const sink: TraceSink = { start: vi.fn(() => handle) };
    const close = vi.fn(() => Promise.resolve());
    expect(startSpan({ kind: 'server', name: 'GET /x', attributes: {} })).toBeUndefined();
    const started = await startOtelExport(
      { ...base, OTEL_METRICS_EXPORTER: 'none', OTEL_LOGS_EXPORTER: 'none' },
      () => Promise.resolve({ close, traces: sink }),
      vi.fn(),
    );
    expect(startSpan({ kind: 'server', name: 'GET /x', attributes: {} })).toBe(handle);
    await started?.close();
    expect(close).toHaveBeenCalledOnce();
    expect(startSpan({ kind: 'server', name: 'GET /x', attributes: {} })).toBeUndefined();
  });

  it('records nothing when the sink throws', async () => {
    const sink: TraceSink = {
      start: () => {
        throw new Error('sdk');
      },
    };
    const started = await startOtelExport(
      base,
      () => Promise.resolve({ close: () => Promise.resolve(), traces: sink }),
      vi.fn(),
    );
    expect(startSpan({ kind: 'client', name: 'agent GET /x', attributes: {} })).toBeUndefined();
    await started?.close();
  });
});
