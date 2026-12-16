/**
 * Which service log lines become OTLP log records, and what they carry (decision 054). Pure apart
 * from `teeProductLogs`, which only observes what the service already writes.
 *
 * Only structured product lines qualify: one JSON object per write with a fixed `component` and
 * `event`, as the services' diagnostics already emit after their own redaction (fixed codes, no
 * error text, paths, commands or k6 output). Each field is checked again here: a value that is
 * not a number, a boolean or fixed text has no way through.
 */
export type LogSeverity = 9 | 13 | 17;
export type LogAttributeValue = string | number | boolean | readonly string[];
export interface ProductLogRecord {
  readonly event: string;
  readonly severity: LogSeverity;
  readonly severityText: 'INFO' | 'WARN' | 'ERROR';
  readonly attributes: Readonly<Record<string, LogAttributeValue>>;
}

export const MAX_LOG_LINE_BYTES = 4096;
export const MAX_LOG_ATTRIBUTES = 16;
const name = /^[a-z][a-z0-9_]{0,63}$/;
const key = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
/** Codes, ids, states and kinds: no spaces, slashes, quotes or other free-text characters. */
const fixedText = /^[A-Za-z0-9_.:-]{1,128}$/;

function scalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  return typeof value === 'string' && fixedText.test(value) ? value : undefined;
}
function attributeValue(value: unknown): LogAttributeValue | undefined {
  if (!Array.isArray(value)) return scalar(value);
  if (value.length > 8 || !value.every((item) => typeof item === 'string' && fixedText.test(item))) return undefined;
  return value as string[];
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Top-level fields, and one level of nested objects as `parent.child`. */
function* fields(source: Readonly<Record<string, unknown>>, prefix: string): Generator<[string, LogAttributeValue]> {
  for (const [field, value] of Object.entries(source)) {
    if (!key.test(field) || (!prefix && (field === 'component' || field === 'event'))) continue;
    if (!prefix && isRecord(value)) {
      yield* fields(value, `${field}.`);
      continue;
    }
    const allowed = attributeValue(value);
    if (allowed !== undefined) yield [`${prefix}${field}`, allowed];
  }
}
function severity(event: string): Pick<ProductLogRecord, 'severity' | 'severityText'> {
  if (/(_failed|_deadline)$/.test(event)) return { severity: 17, severityText: 'ERROR' };
  if (/(unavailable|stall|set_aside|refused)/.test(event)) return { severity: 13, severityText: 'WARN' };
  return { severity: 9, severityText: 'INFO' };
}
function parseObject(chunk: string): Record<string, unknown> | undefined {
  if (chunk.length > MAX_LOG_LINE_BYTES || !chunk.startsWith('{') || !chunk.trimEnd().endsWith('}')) return undefined;
  try {
    const parsed: unknown = JSON.parse(chunk);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** One written chunk as a log record, or undefined when it is not a structured product line. */
export function productLogRecord(chunk: string): ProductLogRecord | undefined {
  const line = parseObject(chunk);
  if (!line) return undefined;
  const { component, event } = line;
  if (typeof component !== 'string' || typeof event !== 'string' || !name.test(component) || !name.test(event))
    return undefined;
  const attributes: Record<string, LogAttributeValue> = { 'beetle.component': component, 'beetle.event': event };
  let count = 2;
  for (const [field, value] of fields(line, '')) {
    if (count >= MAX_LOG_ATTRIBUTES) break;
    attributes[field] = value;
    count += 1;
  }
  return { event, ...severity(event), attributes };
}

type Writable = Pick<NodeJS.WriteStream, 'write'>;
/**
 * Observes each string written to `stream` after the write itself, so the service's own output,
 * ordering and back-pressure are unchanged. `observe` failures are swallowed. Returns the undo.
 */
export function teeProductLogs(stream: Writable, observe: (chunk: string) => void): () => void {
  const original = stream.write;
  const tee = function (this: unknown, ...args: unknown[]): boolean {
    const written = Reflect.apply(original, stream, args) as boolean;
    const chunk = args[0];
    if (typeof chunk === 'string') {
      try {
        observe(chunk);
      } catch {
        /* Log export never reaches the service's own logging. */
      }
    }
    return written;
  };
  stream.write = tee as Writable['write'];
  return () => {
    if (stream.write === tee) stream.write = original;
  };
}
