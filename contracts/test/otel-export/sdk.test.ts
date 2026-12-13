import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectOtelExport } from '../../src/otel-export/index.js';
import type { OtelExportConfig } from '../../src/otel-export/index.js';
import { boundedFailureLog, startMetricsExport } from '../../src/otel-export/sdk.js';
import type { MetricsExport, MetricsSource } from '../../src/otel-export/sdk.js';

interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}
/** An in-process OTLP/HTTP receiver: records each request and answers with the given status. */
async function receiver(status = 200): Promise<{ url: string; received: Received[]; server: Server }> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ path: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks) });
      response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received, server };
}
function config(env: Record<string, string>): OtelExportConfig {
  const selection = selectOtelExport(env);
  if (selection.kind !== 'on') throw new Error('expected export on');
  return selection.config;
}
const source: MetricsSource = {
  component: 'backend',
  version: '9.9.9',
  gauges: [
    { name: 'beetle.queue.runs', unit: '{run}', description: 'Runs waiting' },
    { name: 'beetle.agent.state', unit: '1', description: 'Agent state' },
  ],
  read: () => [
    { name: 'beetle.queue.runs', value: 3 },
    { name: 'beetle.agent.state', value: 1, attributes: { state: 'ready' } },
    { name: 'undeclared', value: 5 },
  ],
};
interface JsonAttribute {
  key: string;
  value: { stringValue?: string };
}
interface JsonMetric {
  name: string;
  gauge?: { dataPoints: { asDouble?: number; asInt?: number | string; attributes?: JsonAttribute[] }[] };
}
interface JsonExport {
  resourceMetrics: { resource: { attributes: JsonAttribute[] }; scopeMetrics: { metrics: JsonMetric[] }[] }[];
}
const attributes = (list: JsonAttribute[] = []) =>
  Object.fromEntries(list.map((attribute) => [attribute.key, attribute.value.stringValue]));

const open: { exports: MetricsExport[]; servers: Server[] } = { exports: [], servers: [] };
afterEach(async () => {
  await Promise.all(open.exports.splice(0).map((handle) => handle.close()));
  await Promise.all(open.servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe('metrics arrive at an OTLP receiver', () => {
  it('sends declared gauges with the resource and headers over http/json', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const write = vi.fn();
    const handle = startMetricsExport(
      config({
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
        OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=k1',
        OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=test',
      }),
      source,
      write,
    );
    open.exports.push(handle);
    await handle.flush();
    expect(collector.received).toHaveLength(1);
    const [request] = collector.received;
    expect(request!.path).toBe('/v1/metrics');
    expect(request!.headers['x-api-key']).toBe('k1');
    const body = JSON.parse(request!.body.toString('utf8')) as JsonExport;
    const [resourceMetrics] = body.resourceMetrics;
    expect(attributes(resourceMetrics!.resource.attributes)).toMatchObject({
      'service.name': 'beetle-lab-backend',
      'service.namespace': 'beetle-lab',
      'service.version': '9.9.9',
      'beetle.component': 'backend',
      'deployment.environment': 'test',
    });
    const metrics = resourceMetrics!.scopeMetrics.flatMap((scope) => scope.metrics);
    expect(metrics.map((metric) => metric.name).sort()).toEqual(['beetle.agent.state', 'beetle.queue.runs']);
    const point = (name: string) => metrics.find((metric) => metric.name === name)!.gauge!.dataPoints[0]!;
    expect(Number(point('beetle.queue.runs').asDouble ?? point('beetle.queue.runs').asInt)).toBe(3);
    expect(attributes(point('beetle.agent.state').attributes)).toEqual({ state: 'ready' });
    expect(write).not.toHaveBeenCalled();
  });

  it('sends http/protobuf by default, with OTEL_SERVICE_NAME as the service name', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const handle = startMetricsExport(
      config({ OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${collector.url}/ingest`, OTEL_SERVICE_NAME: 'lab-one' }),
      source,
      vi.fn(),
    );
    open.exports.push(handle);
    await handle.flush();
    expect(collector.received).toHaveLength(1);
    expect(collector.received[0]!.path).toBe('/ingest');
    expect(collector.received[0]!.headers['content-type']).toBe('application/x-protobuf');
    const body = collector.received[0]!.body.toString('latin1');
    expect(body).toContain('beetle.queue.runs');
    expect(body).toContain('lab-one');
  });
});

describe('failures never reach the caller', () => {
  it('drops a refused export and logs one fixed line', async () => {
    const collector = await receiver(400);
    open.servers.push(collector.server);
    const write = vi.fn();
    const handle = startMetricsExport(config({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }), source, write);
    open.exports.push(handle);
    await expect(handle.flush()).resolves.toBeUndefined();
    await expect(handle.flush()).resolves.toBeUndefined();
    expect(collector.received.length).toBeGreaterThanOrEqual(1);
    expect(write.mock.calls).toEqual([['Beetle Lab OpenTelemetry export failed; the data was dropped.\n']]);
  });

  it('reports nothing for a collection whose source read fails', async () => {
    const collector = await receiver();
    open.servers.push(collector.server);
    const write = vi.fn();
    const failing: MetricsSource = { ...source, read: () => Promise.reject(new Error('storage')) };
    const handle = startMetricsExport(config({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url }), failing, write);
    open.exports.push(handle);
    await handle.flush();
    expect(write).toHaveBeenCalledOnce();
    expect(collector.received.every((request) => !request.body.toString('latin1').includes('beetle.queue'))).toBe(true);
  });

  it('closes within its bound even when the collector never answers', async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    open.servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const handle = startMetricsExport(config({ OTEL_EXPORTER_OTLP_ENDPOINT: url }), source, vi.fn());
    const started = performance.now();
    await handle.close();
    expect(performance.now() - started).toBeLessThan(3000);
    server.closeAllConnections();
  });
});

describe('bounded failure log', () => {
  it('writes at most one line a minute and counts the rest', () => {
    let now = 0;
    const write = vi.fn();
    const failed = boundedFailureLog(write, () => now);
    failed();
    failed();
    failed();
    now = 59_999;
    failed();
    now = 60_000;
    failed();
    expect(write.mock.calls).toEqual([
      ['Beetle Lab OpenTelemetry export failed; the data was dropped.\n'],
      ['Beetle Lab OpenTelemetry export failed; the data was dropped (3 more since the last report).\n'],
    ]);
  });
});
