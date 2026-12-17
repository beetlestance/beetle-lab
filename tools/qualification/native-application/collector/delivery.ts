/** Did all three signals arrive, correlated and without secrets? Pure; returns closed facts only. */
import type { Expected, Received, Service } from './otlp.js';
import { readExport, services } from './otlp.js';
/** One gauge each service always reports while its producer is readable (telemetry export contract). */
const requiredGauges: Record<Service, string> = {
  backend: 'beetle.pool.slots.configured',
  agent: 'beetle.agent.ready',
};
/** Canaries shorter than this could match by chance and prove nothing. */
const minimumCanaryLength = 16;

/** Agent server spans whose parent is a backend client span: the `traceparent` crossed the call. */
export function linkedAgentSpans(received: Received): number {
  const clients = new Map(
    received.spans
      .filter((span) => span.service === 'backend' && span.kind === 3 && span.spanId)
      .map((span) => [span.spanId, span.traceId]),
  );
  return received.spans.filter(
    (span) =>
      span.service === 'agent' &&
      span.kind === 2 &&
      span.parentSpanId !== '' &&
      clients.get(span.parentSpanId) === span.traceId,
  ).length;
}

function coverage(received: Received, problems: Set<string>): void {
  for (const service of services) {
    const counts = received.counts[service];
    if (counts.metricPoints === 0) problems.add(`metrics-missing:${service}`);
    else if (!counts.metricNames.has(requiredGauges[service])) problems.add(`gauge-missing:${service}`);
    if (counts.serverSpans === 0) problems.add(`server-spans-missing:${service}`);
  }
  if (received.counts.backend.clientSpans === 0) problems.add('client-spans-missing:backend');
  if (services.every((service) => received.counts[service].logRecords === 0)) problems.add('logs-missing');
  if (linkedAgentSpans(received) === 0) problems.add('trace-link-missing');
}

/**
 * Every canary is a value the stack held during the profile: the session cookie and CSRF token,
 * the backend-to-agent credential, a header sent on every API call and a header in the suite.
 * None may appear anywhere in the exported bytes, in any field.
 */
export function canaryProblems(content: string, canaries: readonly string[]): string[] {
  const problems: string[] = [];
  if (canaries.length < 4 || canaries.some((canary) => canary.length < minimumCanaryLength))
    problems.push('canary-set');
  if (canaries.some((canary) => content.includes(canary))) problems.push('canary-exported');
  return problems;
}

function closedCounts(received: Received, service: Service) {
  const counts = received.counts[service];
  return {
    resources: counts.resources,
    metricPoints: counts.metricPoints,
    metricNames: counts.metricNames.size,
    serverSpans: counts.serverSpans,
    clientSpans: counts.clientSpans,
    logRecords: counts.logRecords,
  };
}
export function deliveryFacts(content: string, expected: Expected, canaries: readonly string[]) {
  const received = readExport(content, expected);
  const problems = new Set(received.problems);
  coverage(received, problems);
  for (const problem of canaryProblems(content, canaries)) problems.add(problem);
  return {
    lines: received.lines,
    bytes: Buffer.byteLength(content),
    services: { backend: closedCounts(received, 'backend'), agent: closedCounts(received, 'agent') },
    linkedAgentSpans: linkedAgentSpans(received),
    canaries: canaries.length,
    problems: [...problems].sort(),
  };
}
export type DeliveryFacts = ReturnType<typeof deliveryFacts>;
