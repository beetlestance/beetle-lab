import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectLogExport, selectTraceExport } from '../../src/otel-export/index.js';
import type { LogExportConfig, TraceExportConfig } from '../../src/otel-export/index.js';
import { startLogExport, startTelemetry, startTraceExport } from '../../src/otel-export/sdk.js';
import type { LogExport, TraceExport } from '../../src/otel-export/sdk.js';
import { closeServer, receiver, unreachableUrl } from './receiver.js';

function traceConfig(env: Record<string, string>): TraceExportConfig {
  const selection = selectTraceExport(env);
  if (selection.kind !== 'on') throw new Error('expected traces on');
  return selection.config;
}
function logConfig(env: Record<string, string>): LogExportConfig {
  const selection = selectLogExport(env);
  if (selection.kind !== 'on') throw new Error('expected logs on');
  return selection.config;
}
const report = () => ({ dropped: vi.fn(), failed: vi.fn() });
const run = '7f1c2a40-3d1e-4b7a-9c55-0a1b2c3d4e5f';
const open: { handles: (TraceExport | LogExport)[]; servers: Server[] } = { handles: [], servers: [] };
afterEach(async () => {
  await Promise.all(open.handles.splice(0).map((handle) => handle.close()));
  await Promise.all(open.servers.splice(0).map(closeServer));
});

describe('traces arrive at an OTLP receiver', () => {
  it('sends allow-listed span attributes over http/protobuf with the resource', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const traces = startTraceExport(traceConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }), {
      component: 'agent',
      version: '9.9.9',
      report: report(),
    });
    open.handles.push(traces);
    const span = traces.sink.start({
      kind: 'server',
      name: 'PUT /runner/v1/attempts/{attemptId}',
      attributes: { 'beetle.attempt.id': run, 'beetle.phase': 'dispatch', 'beetle.script': 'secret-script-body' },
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    });
    expect(span.traceparent).toMatch(/^00-0af7651916cd43dd8448eb211c80319c-[0-9a-f]{16}-01$/);
    span.end({ statusCode: 200 });
    span.end({ statusCode: 500 });
    await traces.flush();
    expect(collector.received).toHaveLength(1);
    const [request] = collector.received;
    expect(request!.path).toBe('/v1/traces');
    expect(request!.headers['content-type']).toBe('application/x-protobuf');
    const body = request!.body.toString('latin1');
    for (const expected of ['beetle-lab-agent', '9.9.9', 'dispatch', run, 'PUT /runner/v1/attempts/{attemptId}'])
      expect(body).toContain(expected);
    expect(body).not.toContain('secret-script-body');
    expect(traces.status()).toMatchObject({ sent: 1, failed: 0 });
  });

  it('keeps no unsampled span', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const traces = startTraceExport(
      traceConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url, OTEL_TRACES_SAMPLER: 'parentbased_always_on' }),
      { component: 'backend', version: undefined, report: report() },
    );
    open.handles.push(traces);
    const span = traces.sink.start({
      kind: 'server',
      name: 'GET /x',
      attributes: {},
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00',
    });
    expect(span.traceparent).toMatch(/-00$/);
    span.end({ statusCode: 200 });
    await traces.flush();
    expect(collector.received).toHaveLength(0);
  });
});

describe('logs arrive at an OTLP receiver', () => {
  it('sends structured stderr lines only and leaves the stream as it was', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const written: string[] = [];
    const stream = { write: (chunk: string) => (written.push(chunk), true) };
    const original = stream.write;
    const logs = startLogExport(logConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }), {
      component: 'backend',
      version: '9.9.9',
      report: report(),
      stream: stream as never,
    });
    stream.write('{"component":"backend","event":"agent_runtime_failed","reason":"closed","detail":"a b c"}\n');
    stream.write('Beetle Lab local startup token: do-not-export\n');
    await logs.flush();
    await logs.close();
    expect(stream.write).toBe(original);
    expect(written).toHaveLength(2);
    expect(collector.received).toHaveLength(1);
    expect(collector.received[0]!.path).toBe('/v1/logs');
    const body = collector.received[0]!.body.toString('latin1');
    expect(body).toContain('agent_runtime_failed');
    expect(body).toContain('closed');
    expect(body).not.toContain('a b c');
    expect(body).not.toContain('do-not-export');
  });
});

describe('an unreachable collector never reaches the service', () => {
  it('drops and counts spans and log records, and closes within its bound', async () => {
    const url = await unreachableUrl();
    const write = vi.fn();
    const stream = { write: vi.fn<(chunk: unknown) => boolean>(() => true) };
    const telemetry = startTelemetry(
      {
        traces: traceConfig({
          OTEL_EXPORTER_OTLP_ENDPOINT: url,
          OTEL_EXPORTER_OTLP_TIMEOUT: '200',
          OTEL_BSP_MAX_QUEUE_SIZE: '2',
          OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '2',
        }),
        logs: logConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: url, OTEL_EXPORTER_OTLP_TIMEOUT: '200' }),
      },
      { component: 'backend', version: undefined, metrics: { gauges: [], read: () => [] }, write, logStream: stream },
    );
    for (let index = 0; index < 10; index++) {
      const span = telemetry.traces!.start({
        kind: 'client',
        name: 'agent GET /runner/v1/capabilities',
        attributes: {},
      });
      expect(() => span.end({ error: 'transport' })).not.toThrow();
      expect(stream.write('{"component":"backend","event":"live_read_failed","code":"busy"}\n')).toBe(true);
    }
    await telemetry.flush();
    expect(telemetry.tracing!.status().dropped).toBeGreaterThan(0);
    expect(telemetry.tracing!.status().failed).toBeGreaterThan(0);
    expect(telemetry.logs!.status().failed).toBeGreaterThan(0);
    const started = performance.now();
    await telemetry.close();
    expect(performance.now() - started).toBeLessThan(3000);
    // Bounded, fixed lines only: no endpoint, port or error text.
    const lines = write.mock.calls.map(([line]) => String(line));
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.join('')).not.toContain('127.0.0.1');
    expect(lines.every((line) => line.startsWith('Beetle Lab OpenTelemetry export'))).toBe(true);
  });

  it('closes within its bound when the collector never answers', async () => {
    const collector = await receiver();
    collector.server.removeAllListeners('request');
    open.servers.push(collector.server);
    const traces = startTraceExport(traceConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }), {
      component: 'agent',
      version: undefined,
      report: report(),
    });
    traces.sink.start({ kind: 'server', name: 'GET /x', attributes: {} }).end({ statusCode: 200 });
    const started = performance.now();
    await traces.close();
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
