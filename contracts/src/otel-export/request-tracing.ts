/**
 * Which requests become spans and what they carry (decision 054). No SDK: the hooks start spans
 * only while a sink is installed, and every value goes through the attribute allow-list.
 */
import { endSpan, idAttributes, startSpan } from './trace-sink.js';
import type { SpanAttributeValue, SpanHandle } from './trace-sink.js';

/** The request fields the hooks read; Fastify's request satisfies it. */
export interface TracedRequest {
  readonly method: string;
  readonly routeOptions: { readonly url?: string | undefined };
  readonly params: unknown;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}
export interface RequestTracingOptions {
  readonly component: 'backend' | 'agent';
  /** Route templates that never become spans, such as health probes. */
  readonly skip: readonly string[];
}
export interface RequestTracing {
  onRequest(request: TracedRequest): void;
  onResponse(request: TracedRequest, statusCode: number): void;
  onAbort(request: TracedRequest): void;
}

const phases: readonly (readonly [RegExp, string])[] = [
  [/^\/runner\/v1\/(capabilities|capacity-policy)$/, 'capacity'],
  [/\/(cancel|cancel-original)$/, 'cancel'],
  [/\/events$/, 'events'],
  [/\/ack$/, 'acknowledge'],
  [/\/source(\/chunk|\/absence)?$/, 'collection'],
  [/\/output-settlement$/, 'finalization'],
  [/\/output-retirement$/, 'retirement'],
  [/\/export$/, 'export'],
  [/\/live-(metrics|history)$/, 'live'],
  [/\/inputs(\/[^/]+\/[^/]+)?$/, 'dispatch'],
];
/**
 * The run lifecycle phase of one backend-to-agent call, from its route template: dispatch
 * (an offer and the inputs sent ahead of it), status, events, acknowledge, cancel, collection, finalization, retirement, export,
 * live reads and capacity. Anything else is `other`.
 */
export function agentPhase(method: string, template: string): string {
  if (template === '/runner/v1/attempts/{attemptId}') return method === 'PUT' ? 'dispatch' : 'status';
  return phases.find(([pattern]) => pattern.test(template))?.[1] ?? 'other';
}
/** A concrete agent path as its route template, with the attempt id taken out. */
export function agentTemplate(path: string): { readonly template: string; readonly attemptId?: string } {
  const bare = path.split('?', 1)[0]!;
  const match = /^\/runner\/v1\/attempts\/([^/]+)(\/.*)?$/.exec(bare);
  if (!match) return { template: bare };
  let attemptId: string;
  try {
    attemptId = decodeURIComponent(match[1]!);
  } catch {
    attemptId = '';
  }
  const rest = (match[2] ?? '').replace(/^\/inputs\/\d+\/\d+$/, '/inputs/{position}/{offset}');
  return { template: `/runner/v1/attempts/{attemptId}${rest}`, attemptId };
}
function headerValue(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Server spans for one Fastify instance: one per request, named by method and route template. */
export function requestTracing(options: RequestTracingOptions): RequestTracing {
  const spans = new WeakMap<TracedRequest, SpanHandle>();
  const skip = new Set(options.skip);
  const finish = (request: TracedRequest, end: Parameters<typeof endSpan>[1]) => {
    const span = spans.get(request);
    if (!span) return;
    spans.delete(request);
    endSpan(span, end);
  };
  return {
    onRequest(request) {
      const raw = request.routeOptions.url;
      if (raw !== undefined && skip.has(raw)) return;
      const route = raw === undefined ? 'unmatched' : raw.replace(/:([A-Za-z]+)/g, '{$1}');
      const attributes: Record<string, SpanAttributeValue> = {
        'http.request.method': request.method,
        'http.route': route,
        'beetle.component': options.component,
        ...idAttributes(request.params),
      };
      if (options.component === 'agent') attributes['beetle.phase'] = agentPhase(request.method, route);
      const span = startSpan({
        kind: 'server',
        name: `${request.method} ${route}`,
        attributes,
        traceparent: headerValue(request.headers.traceparent),
      });
      if (span) spans.set(request, span);
    },
    onResponse: (request, statusCode) => finish(request, { statusCode }),
    onAbort: (request) => finish(request, { error: 'aborted' }),
  };
}

/** A client span for one backend-to-agent call, or undefined while trace export is off. */
export function startAgentCallSpan(method: string, path: string): SpanHandle | undefined {
  const { template, attemptId } = agentTemplate(path);
  return startSpan({
    kind: 'client',
    name: `agent ${method} ${template}`,
    attributes: {
      'http.request.method': method,
      'http.route': template,
      'beetle.component': 'backend',
      'beetle.phase': agentPhase(method, template),
      ...(attemptId ? idAttributes({ attemptId }) : {}),
    },
  });
}
