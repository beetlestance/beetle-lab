/** Synthetic OTLP/JSON batches shaped like the collector's file exporter output; test-only. */
type Service = 'backend' | 'agent';
const string = (key: string, value: string) => ({ key, value: { stringValue: value } });
export function resource(service: Service, overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {
    'service.name': `beetle-lab-${service}`,
    'service.namespace': 'beetle-lab',
    'service.version': '2.4.0',
    'beetle.component': service,
    'deployment.environment.name': 'qualification',
    'telemetry.sdk.language': 'nodejs',
    ...overrides,
  };
  return { attributes: Object.entries(values).map(([key, value]) => string(key, value)) };
}
export function metrics(service: Service, name: string) {
  return {
    resourceMetrics: [
      {
        resource: resource(service),
        scopeMetrics: [
          { metrics: [{ name, gauge: { dataPoints: [{ asInt: '1', attributes: [string('state', 'ready')] }] } }] },
        ],
      },
    ],
  };
}
export interface SpanInput {
  traceId?: string;
  spanId: string;
  parentSpanId?: string;
  kind: number;
  attributes?: { key: string; value: unknown }[];
}
export function spans(service: Service, rows: SpanInput[], overrides: Record<string, string> = {}) {
  return {
    resourceSpans: [
      {
        resource: resource(service, overrides),
        scopeSpans: [
          {
            spans: rows.map((row) => ({
              traceId: row.traceId ?? 'a'.repeat(32),
              parentSpanId: row.parentSpanId ?? '',
              name: 'GET',
              ...row,
              attributes: row.attributes ?? [
                string('http.request.method', 'GET'),
                string('http.route', '/api/v2/runs/:runId'),
              ],
            })),
          },
        ],
      },
    ],
  };
}
export function logs(service: Service, event: string, body = event) {
  return {
    resourceLogs: [
      {
        resource: resource(service),
        scopeLogs: [
          {
            logRecords: [
              {
                body: { stringValue: body },
                severityText: 'INFO',
                attributes: [
                  string('beetle.component', service),
                  string('beetle.event', event),
                  { key: 'removed', value: { intValue: '1' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}
/** Every signal from the services that must send them, with one agent span joined to a backend call. */
export function complete(): unknown[] {
  return [
    metrics('backend', 'beetle.pool.slots.configured'),
    metrics('agent', 'beetle.agent.ready'),
    spans('backend', [
      { spanId: '1'.repeat(16), kind: 2 },
      { spanId: '2'.repeat(16), parentSpanId: '1'.repeat(16), kind: 3 },
    ]),
    spans('agent', [{ spanId: '3'.repeat(16), parentSpanId: '2'.repeat(16), kind: 2 }]),
    logs('agent', 'runtime_reaper'),
  ];
}
export const lines = (batches: unknown[]) => batches.map((batch) => JSON.stringify(batch)).join('\n') + '\n';
export const string_ = string;
