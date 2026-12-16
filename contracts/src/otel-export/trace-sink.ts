/**
 * The service side of trace export (decision 054), with no SDK. Request hooks and the agent client
 * read one slot; it stays empty unless trace export started, so with export off a hook costs one
 * property read and records nothing. The SDK module fills the slot through `startOtelExport`.
 */
export type SpanAttributeValue = string | number | boolean;
export type SpanAttributes = Readonly<Record<string, SpanAttributeValue>>;
export interface SpanStart {
  readonly kind: 'server' | 'client';
  readonly name: string;
  readonly attributes: SpanAttributes;
  /** An incoming W3C `traceparent` header; used as the parent only when well formed. */
  readonly traceparent?: string | undefined;
}
export interface SpanEnd {
  readonly statusCode?: number;
  readonly error?: 'transport' | 'response' | 'aborted';
}
export interface SpanHandle {
  /** The `traceparent` value to send with an outgoing call, if any. */
  readonly traceparent: string | undefined;
  end(result: SpanEnd): void;
}
export interface TraceSink {
  start(span: SpanStart): SpanHandle;
}

let active: TraceSink | undefined;
/** Fills or empties the slot; only `startOtelExport` and its handle's close call this. */
export function installTraceSink(sink: TraceSink | undefined): void {
  active = sink;
}
/** Starts a span when trace export is on. Never throws: a sink failure records nothing. */
export function startSpan(span: SpanStart): SpanHandle | undefined {
  const sink = active;
  if (!sink) return undefined;
  try {
    return sink.start(span);
  } catch {
    return undefined;
  }
}
/** Ends a span; never throws. */
export function endSpan(handle: SpanHandle | undefined, result: SpanEnd): void {
  try {
    handle?.end(result);
  } catch {
    /* Trace export never reaches a request or a run. */
  }
}

const allowedKeys = new Set([
  'http.request.method',
  'http.route',
  'http.response.status_code',
  'error.type',
  'beetle.component',
  'beetle.phase',
  'beetle.request.aborted',
]);
const idKey = /^beetle\.[a-z]+(?:_[a-z]+)*\.id$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Methods, route templates, phases and fixed codes: no spaces, quotes, query strings or free text. */
const fixedText = /^[A-Za-z0-9_.:/{}-]{1,128}$/;
export const MAX_SPAN_ATTRIBUTES = 16;

function allowedValue(key: string, value: unknown): SpanAttributeValue | undefined {
  if (idKey.test(key)) return typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : undefined;
  if (!allowedKeys.has(key)) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  return typeof value === 'string' && fixedText.test(value) ? value : undefined;
}
/**
 * The span attribute allow-list. Identifiers pass only as UUIDs under `beetle.<name>.id`; every
 * other key must be named here, and its value must be a whole number, a boolean or fixed text.
 * User payloads, script content, headers, URLs, secrets and k6 output have no key to travel under.
 */
export function allowedSpanAttributes(input: Readonly<Record<string, unknown>>): Record<string, SpanAttributeValue> {
  const result: Record<string, SpanAttributeValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(input)) {
    if (count >= MAX_SPAN_ATTRIBUTES) break;
    const allowed = allowedValue(key, value);
    if (allowed === undefined) continue;
    result[key] = allowed;
    count += 1;
  }
  return result;
}
/** Route parameters named `<name>Id` with a UUID value become `beetle.<name>.id`; nothing else does. */
export function idAttributes(params: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (typeof params !== 'object' || params === null) return result;
  for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
    const match = /^([a-z]+(?:[A-Z][a-z]+)*)Id$/.exec(name);
    if (!match || typeof value !== 'string' || !uuid.test(value)) continue;
    result[`beetle.${match[1]!.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}.id`] = value.toLowerCase();
  }
  return result;
}
