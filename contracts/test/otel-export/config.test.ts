import { describe, expect, it, vi } from 'vitest';
import { selectOtelExport, startOtelExport } from '../../src/otel-export/index.js';

const base = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' };
function on(env: Record<string, string | undefined>) {
  const selection = selectOtelExport(env);
  if (selection.kind !== 'on') throw new Error(`expected on, got ${JSON.stringify(selection)}`);
  return selection.config;
}

describe('off by default', () => {
  it.each([
    ['an empty environment', {}],
    ['a blank endpoint, as Compose passes an unset variable', { OTEL_EXPORTER_OTLP_ENDPOINT: '  ' }],
    ['other OTEL settings without an endpoint', { OTEL_SERVICE_NAME: 'x', OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }],
    ['an unsupported exporter without an endpoint', { OTEL_METRICS_EXPORTER: 'prometheus' }],
    ['OTEL_SDK_DISABLED=true', { ...base, OTEL_SDK_DISABLED: 'TRUE' }],
    ['OTEL_METRICS_EXPORTER=none', { ...base, OTEL_METRICS_EXPORTER: 'none' }],
  ])('is off with %s', (_name, env) => {
    expect(selectOtelExport(env)).toEqual({ kind: 'off' });
  });

  it('never calls start, so no SDK module is loaded, and writes nothing', async () => {
    const start = vi.fn();
    const write = vi.fn();
    await expect(startOtelExport({}, start, write)).resolves.toBeUndefined();
    await expect(startOtelExport({ OTEL_EXPORTER_OTLP_ENDPOINT: '' }, start, write)).resolves.toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('configuration', () => {
  it('uses the standard defaults and appends the metrics path to the base endpoint', () => {
    expect(on(base)).toEqual({
      endpoint: 'http://collector:4318/v1/metrics',
      protocol: 'http/protobuf',
      headers: {},
      compression: 'none',
      timeoutMs: 10_000,
      intervalMs: 60_000,
      collectTimeoutMs: 30_000,
      serviceName: null,
      resourceAttributes: {},
    });
    expect(on({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example/prefix/' }).endpoint).toBe(
      'https://otel.example/prefix/v1/metrics',
    );
  });

  it('prefers the metrics-specific settings and uses that endpoint as given', () => {
    const config = on({
      ...base,
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'https://metrics.example/custom',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
      OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer%20a,x-team=one',
      OTEL_EXPORTER_OTLP_METRICS_HEADERS: 'x-team=two',
      OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
      OTEL_EXPORTER_OTLP_METRICS_TIMEOUT: '2500',
    });
    expect(config).toMatchObject({
      endpoint: 'https://metrics.example/custom',
      protocol: 'http/json',
      headers: { authorization: 'Bearer a', 'x-team': 'two' },
      compression: 'gzip',
      timeoutMs: 2500,
    });
  });

  it('reads the service name, resource attributes and export timing', () => {
    const config = on({
      ...base,
      OTEL_SERVICE_NAME: ' lab-prod ',
      OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=prod, host.name=box%201',
      OTEL_METRIC_EXPORT_INTERVAL: '15000',
      OTEL_METRIC_EXPORT_TIMEOUT: '20000',
    });
    expect(config.serviceName).toBe('lab-prod');
    expect(config.resourceAttributes).toEqual({ 'deployment.environment': 'prod', 'host.name': 'box 1' });
    // The collection deadline never exceeds the interval.
    expect([config.intervalMs, config.collectTimeoutMs]).toEqual([15_000, 15_000]);
  });

  it.each(['abc', '-1', '1.5', '999', '86400001'])('takes the default interval for %s', (interval) => {
    expect(on({ ...base, OTEL_METRIC_EXPORT_INTERVAL: interval }).intervalMs).toBe(60_000);
  });
});

describe('refusals', () => {
  it.each([
    [{ OTEL_EXPORTER_OTLP_ENDPOINT: 'collector:4318' }, 'invalid_endpoint'],
    [{ OTEL_EXPORTER_OTLP_ENDPOINT: 'ftp://collector' }, 'invalid_endpoint'],
    [{ ...base, OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'not a url' }, 'invalid_endpoint'],
    [{ ...base, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, 'unsupported_protocol'],
    [{ ...base, OTEL_METRICS_EXPORTER: 'console' }, 'unsupported_exporter'],
    [{ ...base, OTEL_EXPORTER_OTLP_HEADERS: 'novalue' }, 'invalid_headers'],
    [{ ...base, OTEL_EXPORTER_OTLP_HEADERS: 'bad key=1' }, 'invalid_headers'],
    [{ ...base, OTEL_EXPORTER_OTLP_HEADERS: 'k=%E0%A4%A' }, 'invalid_headers'],
    [{ ...base, OTEL_EXPORTER_OTLP_COMPRESSION: 'brotli' }, 'invalid_compression'],
    [{ ...base, OTEL_RESOURCE_ATTRIBUTES: '=x' }, 'invalid_resource_attributes'],
  ])('refuses %j with %s', (env, reason) => {
    expect(selectOtelExport(env)).toEqual({ kind: 'refused', reason });
  });

  it('logs a refusal with its fixed reason only and never starts', async () => {
    const start = vi.fn();
    const write = vi.fn();
    const secret = { ...base, OTEL_EXPORTER_OTLP_HEADERS: 'authorization secret-token' };
    await expect(startOtelExport(secret, start, write)).resolves.toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(write.mock.calls).toEqual([
      ['Beetle Lab OpenTelemetry export is off: invalid_headers.\n'],
      ['Beetle Lab OpenTelemetry traces export is off: invalid_headers.\n'],
      ['Beetle Lab OpenTelemetry logs export is off: invalid_headers.\n'],
    ]);
  });

  it('carries on without export when start fails, logging no error text', async () => {
    const write = vi.fn();
    const start = vi.fn().mockRejectedValue(new Error('http://user:pass@collector'));
    await expect(startOtelExport(base, start, write)).resolves.toBeUndefined();
    expect(start).toHaveBeenCalledOnce();
    expect(write.mock.calls).toEqual([['Beetle Lab OpenTelemetry export could not start; continuing without it.\n']]);
  });
});
