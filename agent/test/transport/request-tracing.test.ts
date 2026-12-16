import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { startOtelExport } from '@beetle/contracts/otel-export';
import type { OtelExportHandle, SpanStart } from '@beetle/contracts/otel-export';
import { registerRequestTracing } from '../../src/transport/request-tracing.js';

const attempt = '7f1c2a40-3d1e-4b7a-9c55-0a1b2c3d4e5f';
const handles: OtelExportHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

it('joins the backend trace through traceparent and tags the lifecycle phase', async () => {
  const started: SpanStart[] = [];
  const end = vi.fn();
  const handle = await startOtelExport(
    { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9', OTEL_METRICS_EXPORTER: 'none', OTEL_LOGS_EXPORTER: 'none' },
    () =>
      Promise.resolve({
        close: () => Promise.resolve(),
        traces: { start: (span) => (started.push(span), { traceparent: undefined, end }) },
      }),
    vi.fn(),
  );
  handles.push(handle!);
  const server = Fastify({ logger: false });
  registerRequestTracing(server);
  server.get('/healthz', () => ({ ok: true }));
  server.post('/runner/v1/attempts/:attemptId/ack', () => ({ ok: true }));
  const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
  await server.inject({
    method: 'POST',
    url: `/runner/v1/attempts/${attempt}/ack`,
    headers: { traceparent },
    payload: {},
  });
  await server.inject({ method: 'GET', url: '/healthz' });
  await server.close();
  expect(started).toEqual([
    {
      kind: 'server',
      name: 'POST /runner/v1/attempts/{attemptId}/ack',
      attributes: {
        'http.request.method': 'POST',
        'http.route': '/runner/v1/attempts/{attemptId}/ack',
        'beetle.component': 'agent',
        'beetle.attempt.id': attempt,
        'beetle.phase': 'acknowledge',
      },
      traceparent,
    },
  ]);
  expect(end.mock.calls).toEqual([[{ statusCode: 200 }]]);
});
