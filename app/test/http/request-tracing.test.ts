import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectTraceExport, startOtelExport } from '@beetle/contracts/otel-export';
import type { OtelExportHandle, SpanStart } from '@beetle/contracts/otel-export';
import { startTraceExport } from '@beetle/contracts/otel-export/sdk';
import { createApiServer } from '../../src/adapters/inbound/http/api-errors.js';

const organization = '11111111-2222-4333-8444-555555555555';
const handles: OtelExportHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});
function server() {
  const app = createApiServer();
  app.get('/api/v2/organizations/:organizationId', () => ({ ok: true }));
  app.get('/healthz', () => ({ status: 'ok' }));
  app.get('/api/v2/broken', () => {
    throw new Error('boom');
  });
  return app;
}

describe('public API request spans', () => {
  it('records one span per request by route template, without health probes or URLs', async () => {
    const started: SpanStart[] = [];
    const end = vi.fn();
    const env = {
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
    };
    const handle = await startOtelExport(
      env,
      () =>
        Promise.resolve({
          close: () => Promise.resolve(),
          traces: { start: (span) => (started.push(span), { traceparent: undefined, end }) },
        }),
      vi.fn(),
    );
    handles.push(handle!);
    const app = server();
    await app.inject({ method: 'GET', url: `/api/v2/organizations/${organization}?token=secret` });
    await app.inject({ method: 'GET', url: '/healthz' });
    await app.inject({ method: 'GET', url: '/api/v2/broken' });
    await app.inject({ method: 'GET', url: '/nowhere/secret-path' });
    await app.close();
    expect(started.map((span) => span.name)).toEqual([
      'GET /api/v2/organizations/{organizationId}',
      'GET /api/v2/broken',
      'GET unmatched',
    ]);
    expect(started[0]!.attributes).toMatchObject({ 'beetle.organization.id': organization });
    expect(JSON.stringify(started)).not.toContain('secret');
    expect(end.mock.calls.map(([result]) => result)).toEqual([
      { statusCode: 200 },
      { statusCode: 500 },
      { statusCode: 404 },
    ]);
  });

  it('answers every request as before when the collector is unreachable', async () => {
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
    const handle = await startOtelExport(
      { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' },
      () => Promise.resolve({ close: () => traces.close(), traces: traces.sink }),
      vi.fn(),
    );
    handles.push(handle!);
    const app = server();
    for (let index = 0; index < 50; index++) {
      const reply = await app.inject({ method: 'GET', url: `/api/v2/organizations/${organization}` });
      expect(reply.statusCode).toBe(200);
    }
    await app.close();
    await traces.flush();
    expect(traces.status()).toMatchObject({ queued: 0, sent: 0 });
    expect(traces.status().failed).toBeGreaterThan(0);
  });
});
