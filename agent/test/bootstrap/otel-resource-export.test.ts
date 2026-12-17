import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { selectOtelExport } from '@beetle/contracts/otel-export';
import { startMetricsExport } from '@beetle/contracts/otel-export/sdk';
import type { MetricsExport } from '@beetle/contracts/otel-export/sdk';
import { agentGauges, agentReadings } from '../../src/bootstrap/otel-export.js';

interface JsonMetric {
  name: string;
  gauge?: { dataPoints: { asDouble?: number; asInt?: number | string; attributes?: unknown[] }[] };
}
const open: { exports: MetricsExport[]; servers: Server[] } = { exports: [], servers: [] };
afterEach(async () => {
  await Promise.all(open.exports.splice(0).map((handle) => handle.close()));
  await Promise.all(open.servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});
/** An in-process OTLP/HTTP receiver that records each request body. */
async function receiver(): Promise<{ url: string; bodies: Buffer[] }> {
  const bodies: Buffer[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      bodies.push(Buffer.concat(chunks));
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  open.servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
}

it('sends the agent resource gauges, aggregate and without attempt identifiers, to an OTLP receiver', async () => {
  const collector = await receiver();
  const selection = selectOtelExport({ OTEL_EXPORTER_OTLP_ENDPOINT: collector.url, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' });
  if (selection.kind !== 'on') throw new Error('expected export on');
  const status = {
    ready: true, closed: false, retainedActors: 1,
    scheduler: { running: true, closed: false, outstanding: 0, lastError: null },
    guard: { watched: 2, ready: true, oldestScanAgeMs: 310 },
    observation: { known: true, ageMs: 120 },
    sensors: { idle: true, thermalCelsius: 48.5 },
  };
  const handle = startMetricsExport(
    selection.config,
    { component: 'agent', version: '9.9.9', gauges: agentGauges, read: () => agentReadings(status) },
    vi.fn(),
  );
  open.exports.push(handle);
  await handle.flush();
  expect(collector.bodies).toHaveLength(1);
  const text = collector.bodies[0]!.toString('utf8');
  const body = JSON.parse(text) as { resourceMetrics: { scopeMetrics: { metrics: JsonMetric[] }[] }[] };
  const metrics = body.resourceMetrics.flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
  const value = (name: string) => {
    const point = metrics.find((metric) => metric.name === name)?.gauge?.dataPoints[0];
    return point === undefined ? undefined : Number(point.asDouble ?? point.asInt);
  };
  expect(value('beetle.agent.guard.watched')).toBe(2);
  expect(value('beetle.agent.guard.ready')).toBe(1);
  expect(value('beetle.agent.guard.oldest_scan_age')).toBe(310);
  expect(value('beetle.agent.observation.age')).toBe(120);
  expect(value('beetle.agent.observation.known')).toBe(1);
  expect(value('beetle.agent.sensor.idle')).toBe(1);
  expect(value('beetle.agent.sensor.thermal')).toBe(48.5);
  expect(text).not.toMatch(/attempt|organization|workspace/u);
});
