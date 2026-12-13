/**
 * Reads the standard OpenTelemetry environment (decision 045). Pure: no SDK, no I/O. Export is
 * off unless an OTLP endpoint is set, and a value it cannot honour turns export off with a fixed
 * reason rather than failing the service.
 */
export type OtelEnvironment = Readonly<Record<string, string | undefined>>;
export type OtlpProtocol = 'http/protobuf' | 'http/json';
export type OtelRefusal =
  | 'invalid_endpoint'
  | 'unsupported_protocol'
  | 'unsupported_exporter'
  | 'invalid_headers'
  | 'invalid_compression'
  | 'invalid_resource_attributes';

export interface OtelExportConfig {
  /** Full metrics URL: the signal endpoint as given, or the base endpoint plus `/v1/metrics`. */
  readonly endpoint: string;
  readonly protocol: OtlpProtocol;
  readonly headers: Readonly<Record<string, string>>;
  readonly compression: 'gzip' | 'none';
  /** One export request's deadline. */
  readonly timeoutMs: number;
  readonly intervalMs: number;
  /** One collection-and-export deadline; never longer than the interval. */
  readonly collectTimeoutMs: number;
  readonly serviceName: string | null;
  readonly resourceAttributes: Readonly<Record<string, string>>;
}
export type OtelExportSelection =
  | { readonly kind: 'off' }
  | { readonly kind: 'refused'; readonly reason: OtelRefusal }
  | { readonly kind: 'on'; readonly config: OtelExportConfig };

class Refused extends Error {
  constructor(readonly reason: OtelRefusal) {
    super(reason);
  }
}
const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_COLLECT_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;

/** Empty and blank values count as unset, as Compose passes an unset variable through empty. */
function value(env: OtelEnvironment, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}
function signal(env: OtelEnvironment, name: string): string | undefined {
  return value(env, `OTEL_EXPORTER_OTLP_METRICS_${name}`) ?? value(env, `OTEL_EXPORTER_OTLP_${name}`);
}
function httpUrl(text: string): URL {
  if (!URL.canParse(text)) throw new Refused('invalid_endpoint');
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Refused('invalid_endpoint');
  return url;
}
function endpoint(env: OtelEnvironment): string {
  const specific = value(env, 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT');
  if (specific) return httpUrl(specific).href;
  const url = httpUrl(value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT') ?? '');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/metrics`;
  return url.href;
}
function decode(text: string, reason: OtelRefusal): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new Refused(reason);
  }
}
/** `key=value` pairs separated by commas, values percent-decoded (W3C baggage form). */
export function parseKeyValueList(text: string | undefined, reason: OtelRefusal): Record<string, string> {
  const result: Record<string, string> = {};
  for (const item of (text ?? '').split(',')) {
    if (!item.trim()) continue;
    const at = item.indexOf('=');
    const key = decode(item.slice(0, Math.max(at, 0)).trim(), reason);
    if (at < 1 || !token.test(key)) throw new Refused(reason);
    result[key] = decode(item.slice(at + 1).trim(), reason);
  }
  return result;
}
function headers(env: OtelEnvironment): Record<string, string> {
  return {
    ...parseKeyValueList(value(env, 'OTEL_EXPORTER_OTLP_HEADERS'), 'invalid_headers'),
    ...parseKeyValueList(value(env, 'OTEL_EXPORTER_OTLP_METRICS_HEADERS'), 'invalid_headers'),
  };
}
function protocol(env: OtelEnvironment): OtlpProtocol {
  const selected = signal(env, 'PROTOCOL') ?? 'http/protobuf';
  if (selected === 'http/protobuf' || selected === 'http/json') return selected;
  throw new Refused('unsupported_protocol');
}
function compression(env: OtelEnvironment): 'gzip' | 'none' {
  const selected = signal(env, 'COMPRESSION') ?? 'none';
  if (selected === 'gzip' || selected === 'none') return selected;
  throw new Refused('invalid_compression');
}
/** A positive whole number of milliseconds within bounds; anything else takes the default. */
function milliseconds(text: string | undefined, fallback: number, minimum: number): number {
  if (text === undefined || !/^\d+$/.test(text)) return fallback;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= 86_400_000 ? parsed : fallback;
}
function timing(env: OtelEnvironment): Pick<OtelExportConfig, 'timeoutMs' | 'intervalMs' | 'collectTimeoutMs'> {
  const intervalMs = milliseconds(value(env, 'OTEL_METRIC_EXPORT_INTERVAL'), DEFAULT_INTERVAL_MS, 1000);
  const collect = milliseconds(value(env, 'OTEL_METRIC_EXPORT_TIMEOUT'), DEFAULT_COLLECT_TIMEOUT_MS, 1);
  const timeoutMs = milliseconds(signal(env, 'TIMEOUT'), DEFAULT_TIMEOUT_MS, 1);
  return { intervalMs, collectTimeoutMs: Math.min(collect, intervalMs), timeoutMs: Math.min(timeoutMs, intervalMs) };
}
/** Only the OTLP metrics exporter is offered; `none` is the standard way to switch metrics off. */
function metricsExporter(env: OtelEnvironment): 'otlp' | 'none' {
  const selected = value(env, 'OTEL_METRICS_EXPORTER') ?? 'otlp';
  if (selected === 'otlp' || selected === 'none') return selected;
  throw new Refused('unsupported_exporter');
}
function configure(env: OtelEnvironment): OtelExportSelection {
  if (value(env, 'OTEL_SDK_DISABLED')?.toLowerCase() === 'true') return { kind: 'off' };
  const configured = value(env, 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT') ?? value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT');
  if (configured === undefined || metricsExporter(env) === 'none') return { kind: 'off' };
  const config: OtelExportConfig = {
    endpoint: endpoint(env),
    protocol: protocol(env),
    headers: headers(env),
    compression: compression(env),
    ...timing(env),
    serviceName: value(env, 'OTEL_SERVICE_NAME') ?? null,
    resourceAttributes: parseKeyValueList(value(env, 'OTEL_RESOURCE_ATTRIBUTES'), 'invalid_resource_attributes'),
  };
  return { kind: 'on', config: Object.freeze(config) };
}

/** Never throws. Off when no endpoint is set; refused, with a fixed reason, when a value cannot be honoured. */
export function selectOtelExport(env: OtelEnvironment): OtelExportSelection {
  try {
    return configure(env);
  } catch (error) {
    if (error instanceof Refused) return { kind: 'refused', reason: error.reason };
    throw error;
  }
}
