/**
 * Reads what the collector's file exporter wrote (one OTLP/JSON batch per line) into closed
 * counts. Pure. The rules are restated here from decisions 045 and 054 rather than imported from
 * the product, so the product is checked against the decision, not against itself.
 */
export type Service = 'backend' | 'agent';
export const services: readonly Service[] = ['backend', 'agent'];
export type Value = string | number | boolean | readonly Value[];
export type Attributes = ReadonlyMap<string, Value>;
export interface ServiceCounts {
  resources: number;
  metricPoints: number;
  metricNames: Set<string>;
  serverSpans: number;
  clientSpans: number;
  logRecords: number;
}
export interface Span {
  readonly service: Service;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string;
  readonly kind: number;
  readonly attributes: Attributes;
}
export interface Expected {
  readonly version: string;
  readonly environmentName: string;
}
/** What one export file holds; `problems` are fixed codes, never received values. */
export interface Received {
  lines: number;
  readonly counts: Record<Service, ServiceCounts>;
  readonly spans: Span[];
  readonly problems: Set<string>;
}
export const maximumLines = 100000;
const maximumSpans = 200000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** One OTLP/JSON `AnyValue`; 64-bit integers arrive as strings and stay numbers only when safe. */
export function anyValue(input: unknown): Value | undefined {
  if (!isObject(input)) return undefined;
  if (typeof input.stringValue === 'string') return input.stringValue;
  if (typeof input.boolValue === 'boolean') return input.boolValue;
  if (typeof input.doubleValue === 'number') return input.doubleValue;
  if (typeof input.intValue === 'string' || typeof input.intValue === 'number') {
    const parsed = Number(input.intValue);
    return Number.isSafeInteger(parsed) ? parsed : String(input.intValue);
  }
  if (isObject(input.arrayValue)) {
    const values = list(input.arrayValue.values).map(anyValue);
    return values.every((item) => item !== undefined) ? (values as Value[]) : undefined;
  }
  return undefined;
}
export function attributes(input: unknown, problems: Set<string>): Map<string, Value> {
  const result = new Map<string, Value>();
  for (const row of list(input)) {
    const key = isObject(row) ? text(row.key) : '';
    const value = isObject(row) ? anyValue(row.value) : undefined;
    if (!key || value === undefined) problems.add('attribute-shape');
    else result.set(key, value);
  }
  return result;
}

/** Keys that would name a credential, a header or a full URL; no signal may carry one. */
const forbiddenKey = /authori[sz]ation|cookie|token|secret|password|credential|header|url\.(?:full|query)|query/i;
/** Fixed text for codes, routes, phases and ids: no spaces, quotes or query strings. */
const fixedText = /^[A-Za-z0-9_.:/{}-]{1,128}$/;
function checkKeys(values: Attributes, problems: Set<string>): void {
  for (const key of values.keys()) if (forbiddenKey.test(key)) problems.add('forbidden-attribute-key');
}
function fixedValues(values: Attributes, code: string, problems: Set<string>): void {
  for (const value of values.values()) {
    const items = Array.isArray(value) ? value : [value];
    if (items.some((item) => typeof item === 'string' && !fixedText.test(item))) problems.add(code);
  }
}

/** The resource every signal of one service carries (decision 045): returns its service, or none. */
export function resourceService(values: Attributes, expected: Expected, problems: Set<string>): Service | undefined {
  checkKeys(values, problems);
  const service = services.find((name) => values.get('service.name') === `beetle-lab-${name}`);
  if (!service) {
    problems.add('unknown-service');
    return undefined;
  }
  if (values.get('beetle.component') !== service) problems.add(`resource-component:${service}`);
  if (values.get('service.namespace') !== 'beetle-lab') problems.add(`resource-namespace:${service}`);
  if (values.get('service.version') !== expected.version) problems.add(`resource-version:${service}`);
  if (values.get('deployment.environment.name') !== expected.environmentName)
    problems.add(`resource-attributes:${service}`);
  return service;
}

const spanKeys = new Set([
  'http.request.method',
  'http.route',
  'http.response.status_code',
  'error.type',
  'beetle.component',
  'beetle.phase',
  'beetle.request.aborted',
]);
const idKey = /^beetle\.[a-z]+(?:_[a-z]+)*\.id$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Decision 054's allow-list: anything else on a span is a leak path, whatever its value. */
export function checkSpanAttributes(values: Attributes, problems: Set<string>): void {
  if (values.size > 16) problems.add('span-attribute-count');
  for (const [key, value] of values) {
    if (idKey.test(key)) {
      if (typeof value !== 'string' || !uuid.test(value)) problems.add('span-id-value');
    } else if (!spanKeys.has(key)) problems.add('span-attribute-key');
    else if (typeof value === 'string' && !fixedText.test(value)) problems.add('span-attribute-value');
  }
}

function metricPoints(metric: Record<string, unknown>): unknown[] {
  const data = [metric.gauge, metric.sum, metric.histogram].find(isObject);
  return data ? list(data.dataPoints) : [];
}
function readMetrics(resource: Record<string, unknown>, counts: ServiceCounts, problems: Set<string>) {
  for (const scope of list(resource.scopeMetrics)) {
    for (const metric of list(isObject(scope) ? scope.metrics : undefined)) {
      if (!isObject(metric) || !text(metric.name).startsWith('beetle.')) {
        problems.add('metric-name');
        continue;
      }
      counts.metricNames.add(text(metric.name));
      for (const point of metricPoints(metric)) {
        const values = attributes(isObject(point) ? point.attributes : undefined, problems);
        checkKeys(values, problems);
        fixedValues(values, 'metric-attribute-value', problems);
        counts.metricPoints += 1;
      }
    }
  }
}
/** Decision 054 opens only server and client spans, without events or links. */
function readSpan(span: Record<string, unknown>, service: Service, received: Received) {
  const counts = received.counts[service];
  const values = attributes(span.attributes, received.problems);
  checkKeys(values, received.problems);
  checkSpanAttributes(values, received.problems);
  if (list(span.events).length || list(span.links).length) received.problems.add('span-events');
  const kind = typeof span.kind === 'number' ? span.kind : 0;
  if (kind === 2) counts.serverSpans += 1;
  else if (kind === 3) counts.clientSpans += 1;
  else received.problems.add('span-kind');
  if (received.spans.length < maximumSpans)
    received.spans.push({
      ...{ service, kind, attributes: values, traceId: text(span.traceId), spanId: text(span.spanId) },
      parentSpanId: text(span.parentSpanId),
    });
}
function readSpans(resource: Record<string, unknown>, service: Service, received: Received) {
  for (const scope of list(resource.scopeSpans)) {
    for (const span of list(isObject(scope) ? scope.spans : undefined))
      if (isObject(span)) readSpan(span, service, received);
  }
}
/** Log records are the services' fixed-code lines (decision 054): the body is the event name. */
function readLogs(resource: Record<string, unknown>, counts: ServiceCounts, problems: Set<string>) {
  for (const scope of list(resource.scopeLogs)) {
    for (const row of list(isObject(scope) ? scope.logRecords : undefined)) {
      if (!isObject(row)) continue;
      const values = attributes(row.attributes, problems);
      checkKeys(values, problems);
      fixedValues(values, 'log-attribute-value', problems);
      const event = values.get('beetle.event');
      if (typeof event !== 'string' || anyValue(row.body) !== event) problems.add('log-body');
      if (values.size > 16) problems.add('log-attribute-count');
      counts.logRecords += 1;
    }
  }
}

const resourceKeys = { resourceMetrics: 'metrics', resourceSpans: 'traces', resourceLogs: 'logs' } as const;
function readBatch(batch: Record<string, unknown>, expected: Expected, received: Received) {
  for (const [key, signal] of Object.entries(resourceKeys)) {
    for (const resource of list(batch[key])) {
      if (!isObject(resource)) continue;
      const values = attributes(
        isObject(resource.resource) ? resource.resource.attributes : undefined,
        received.problems,
      );
      const service = resourceService(values, expected, received.problems);
      if (!service) continue;
      const counts = received.counts[service];
      counts.resources += 1;
      if (signal === 'metrics') readMetrics(resource, counts, received.problems);
      else if (signal === 'traces') readSpans(resource, service, received);
      else readLogs(resource, counts, received.problems);
    }
  }
}

function emptyCounts(): ServiceCounts {
  return { resources: 0, metricPoints: 0, metricNames: new Set(), serverSpans: 0, clientSpans: 0, logRecords: 0 };
}
/** Parses the whole file; a line that is not one OTLP/JSON object is a problem, not skipped silently. */
export function readExport(content: string, expected: Expected): Received {
  const received: Received = {
    lines: 0,
    counts: { backend: emptyCounts(), agent: emptyCounts() },
    spans: [],
    problems: new Set(),
  };
  const lines = content.split('\n').filter((line) => line.trim());
  if (lines.length > maximumLines) received.problems.add('export-lines');
  for (const line of lines.slice(0, maximumLines)) {
    received.lines += 1;
    let batch: unknown;
    try {
      batch = JSON.parse(line);
    } catch {
      batch = undefined;
    }
    if (isObject(batch)) readBatch(batch, expected, received);
    else received.problems.add('export-line');
  }
  return received;
}
