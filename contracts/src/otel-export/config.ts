/**
 * Reads the standard OpenTelemetry environment (decisions 045 and 054). Pure: no SDK, no I/O.
 * A signal is off unless an OTLP endpoint is set, and a value it cannot honour turns that signal
 * off with a fixed reason rather than failing the service.
 */
export type OtelEnvironment = Readonly<Record<string, string | undefined>>;
export type OtlpProtocol = 'http/protobuf' | 'http/json';
export type OtelSignal = 'metrics' | 'traces' | 'logs';
export type OtelRefusal =
  | 'invalid_endpoint'
  | 'unsupported_protocol'
  | 'unsupported_exporter'
  | 'unsupported_sampler'
  | 'invalid_headers'
  | 'invalid_compression'
  | 'invalid_resource_attributes';

/** Where and how one signal is sent, shared by every signal. */
export interface OtlpTarget {
  /** Full signal URL: the signal endpoint as given, or the base endpoint plus `/v1/<signal>`. */
  readonly endpoint: string;
  readonly protocol: OtlpProtocol;
  readonly headers: Readonly<Record<string, string>>;
  readonly compression: 'gzip' | 'none';
  /** One export request's deadline. */
  readonly timeoutMs: number;
  readonly serviceName: string | null;
  readonly resourceAttributes: Readonly<Record<string, string>>;
}
export interface OtelExportConfig extends OtlpTarget {
  readonly intervalMs: number;
  /** One collection-and-export deadline; never longer than the interval. */
  readonly collectTimeoutMs: number;
}
export type SignalSelection<T> =
  | { readonly kind: 'off' }
  | { readonly kind: 'refused'; readonly reason: OtelRefusal }
  | { readonly kind: 'on'; readonly config: T };
export type OtelExportSelection = SignalSelection<OtelExportConfig>;

export class Refused extends Error {
  constructor(readonly reason: OtelRefusal) {
    super(reason);
  }
}
const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_COLLECT_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;

/** Empty and blank values count as unset, as Compose passes an unset variable through empty. */
export function value(env: OtelEnvironment, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}
function upper(signal: OtelSignal): string {
  return signal.toUpperCase();
}
function signalValue(env: OtelEnvironment, signal: OtelSignal, name: string): string | undefined {
  return value(env, `OTEL_EXPORTER_OTLP_${upper(signal)}_${name}`) ?? value(env, `OTEL_EXPORTER_OTLP_${name}`);
}
function httpUrl(text: string): URL {
  if (!URL.canParse(text)) throw new Refused('invalid_endpoint');
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Refused('invalid_endpoint');
  return url;
}
function endpoint(env: OtelEnvironment, signal: OtelSignal): string {
  const specific = value(env, `OTEL_EXPORTER_OTLP_${upper(signal)}_ENDPOINT`);
  if (specific) return httpUrl(specific).href;
  const url = httpUrl(value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT') ?? '');
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1/${signal}`;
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
function headers(env: OtelEnvironment, signal: OtelSignal): Record<string, string> {
  return {
    ...parseKeyValueList(value(env, 'OTEL_EXPORTER_OTLP_HEADERS'), 'invalid_headers'),
    ...parseKeyValueList(value(env, `OTEL_EXPORTER_OTLP_${upper(signal)}_HEADERS`), 'invalid_headers'),
  };
}
function protocol(env: OtelEnvironment, signal: OtelSignal): OtlpProtocol {
  const selected = signalValue(env, signal, 'PROTOCOL') ?? 'http/protobuf';
  if (selected === 'http/protobuf' || selected === 'http/json') return selected;
  throw new Refused('unsupported_protocol');
}
function compression(env: OtelEnvironment, signal: OtelSignal): 'gzip' | 'none' {
  const selected = signalValue(env, signal, 'COMPRESSION') ?? 'none';
  if (selected === 'gzip' || selected === 'none') return selected;
  throw new Refused('invalid_compression');
}
/** A whole number within bounds; anything else takes the default. */
export function wholeNumber(text: string | undefined, fallback: number, minimum: number, maximum = 86_400_000): number {
  if (text === undefined || !/^\d+$/.test(text)) return fallback;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}
/** Only the OTLP exporter is offered; `none` is the standard way to switch one signal off. */
function signalExporter(env: OtelEnvironment, signal: OtelSignal): 'otlp' | 'none' {
  const selected = value(env, `OTEL_${upper(signal)}_EXPORTER`) ?? 'otlp';
  if (selected === 'otlp' || selected === 'none') return selected;
  throw new Refused('unsupported_exporter');
}
function target(env: OtelEnvironment, signal: OtelSignal): OtlpTarget {
  return {
    endpoint: endpoint(env, signal),
    protocol: protocol(env, signal),
    headers: headers(env, signal),
    compression: compression(env, signal),
    timeoutMs: wholeNumber(signalValue(env, signal, 'TIMEOUT'), DEFAULT_TIMEOUT_MS, 1),
    serviceName: value(env, 'OTEL_SERVICE_NAME') ?? null,
    resourceAttributes: parseKeyValueList(value(env, 'OTEL_RESOURCE_ATTRIBUTES'), 'invalid_resource_attributes'),
  };
}

/**
 * Never throws. Off when no endpoint is set for the signal, when the SDK is disabled or when the
 * signal's exporter is `none`; refused, with a fixed reason, when a value cannot be honoured.
 */
export function selectSignal<T>(
  env: OtelEnvironment,
  signal: OtelSignal,
  build: (common: OtlpTarget) => T,
): SignalSelection<T> {
  try {
    if (value(env, 'OTEL_SDK_DISABLED')?.toLowerCase() === 'true') return { kind: 'off' };
    const configured =
      value(env, `OTEL_EXPORTER_OTLP_${upper(signal)}_ENDPOINT`) ?? value(env, 'OTEL_EXPORTER_OTLP_ENDPOINT');
    if (configured === undefined || signalExporter(env, signal) === 'none') return { kind: 'off' };
    return { kind: 'on', config: Object.freeze(build(target(env, signal))) };
  } catch (error) {
    if (error instanceof Refused) return { kind: 'refused', reason: error.reason };
    throw error;
  }
}

/** The metrics signal (decision 045): both timeouts are capped at the export interval. */
export function selectOtelExport(env: OtelEnvironment): OtelExportSelection {
  return selectSignal(env, 'metrics', (common) => {
    const intervalMs = wholeNumber(value(env, 'OTEL_METRIC_EXPORT_INTERVAL'), DEFAULT_INTERVAL_MS, 1000);
    const collect = wholeNumber(value(env, 'OTEL_METRIC_EXPORT_TIMEOUT'), DEFAULT_COLLECT_TIMEOUT_MS, 1);
    return {
      ...common,
      timeoutMs: Math.min(common.timeoutMs, intervalMs),
      intervalMs,
      collectTimeoutMs: Math.min(collect, intervalMs),
    };
  });
}
