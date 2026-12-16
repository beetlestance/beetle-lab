import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectTraceExport, startOtelExport } from '@beetle/contracts/otel-export';
import type { OtelExportHandle, SpanStart, TraceSink } from '@beetle/contracts/otel-export';
import { startTraceExport } from '@beetle/contracts/otel-export/sdk';
import { nativeCall, nativeIo } from '../../src/adapters/outbound/runner/native.js';

const attempt = '7f1c2a40-3d1e-4b7a-9c55-0a1b2c3d4e5f';
const open: { handles: OtelExportHandle[]; servers: Server[] } = { handles: [], servers: [] };
afterEach(async () => {
  await Promise.all(open.handles.splice(0).map((handle) => handle.close()));
  await Promise.all(open.servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});
async function agent(): Promise<{ origin: URL; headers: IncomingHttpHeaders[] }> {
  const headers: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    headers.push(request.headers);
    request.resume();
    request.on('end', () => response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  open.servers.push(server);
  return { origin: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), headers };
}
async function install(sink: TraceSink): Promise<void> {
  const env = {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
  };
  const handle = await startOtelExport(
    env,
    () => Promise.resolve({ close: () => Promise.resolve(), traces: sink }),
    vi.fn(),
  );
  if (handle) open.handles.push(handle);
}
const call = (origin: URL, path: string) =>
  nativeCall(
    { origin, path, method: 'PUT', headers: {}, body: '{}', signal: new AbortController().signal, responseBytes: 1024 },
    nativeIo,
  );

describe('backend-to-agent calls under trace export', () => {
  it('adds no header and records nothing while trace export is off', async () => {
    const target = await agent();
    await expect(call(target.origin, `/runner/v1/attempts/${attempt}`)).resolves.toMatchObject({
      ok: true,
      status: 200,
    });
    expect(target.headers[0]!.traceparent).toBeUndefined();
  });

  it('sends one client span per call, named by its route template, with a traceparent', async () => {
    const target = await agent();
    const started: SpanStart[] = [];
    const end = vi.fn();
    const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    await install({ start: (span) => (started.push(span), { traceparent, end }) });
    await call(target.origin, `/runner/v1/attempts/${attempt}/output-settlement`);
    expect(target.headers[0]!.traceparent).toBe(traceparent);
    expect(started).toEqual([
      {
        kind: 'client',
        name: 'agent PUT /runner/v1/attempts/{attemptId}/output-settlement',
        attributes: {
          'http.request.method': 'PUT',
          'http.route': '/runner/v1/attempts/{attemptId}/output-settlement',
          'beetle.component': 'backend',
          'beetle.phase': 'finalization',
          'beetle.attempt.id': attempt,
        },
      },
    ]);
    expect(end.mock.calls).toEqual([[{ statusCode: 200 }]]);
  });

  it('returns the same result when the collector is unreachable and when the sink throws', async () => {
    const target = await agent();
    const selection = selectTraceExport({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
      OTEL_EXPORTER_OTLP_TIMEOUT: '100',
    });
    if (selection.kind !== 'on') throw new Error('expected traces on');
    const traces = startTraceExport(selection.config, {
      component: 'backend',
      version: undefined,
      report: { dropped: vi.fn(), failed: vi.fn() },
    });
    open.handles.push(traces);
    await install(traces.sink);
    await expect(call(target.origin, `/runner/v1/attempts/${attempt}`)).resolves.toMatchObject({
      ok: true,
      status: 200,
    });
    open.handles.splice(0).forEach((handle) => void handle.close());
    await install({
      start: () => ({
        traceparent: undefined,
        end: () => {
          throw new Error('sdk');
        },
      }),
    });
    await expect(call(target.origin, `/runner/v1/attempts/${attempt}`)).resolves.toMatchObject({
      ok: true,
      status: 200,
    });
    await expect(call(new URL('http://127.0.0.1:9'), '/runner/v1/capabilities')).resolves.toEqual({
      ok: false,
      kind: 'transport',
    });
  });
});
