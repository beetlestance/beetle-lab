/**
 * Trace and log selection (decision 054), on the same standard environment as metrics. Pure.
 * Both signals use bounded batches and only the `http/protobuf` exporter.
 */
import { Refused, selectSignal, value, wholeNumber } from './config.js';
import type { OtelEnvironment, OtelExportConfig, OtlpTarget, SignalSelection } from './config.js';

/** Hard ceilings: an operator can lower these, never raise them. */
export const MAX_QUEUE_SIZE = 2048;
export const MAX_EXPORT_BATCH_SIZE = 512;

export interface BatchLimits {
  readonly scheduledDelayMs: number;
  /** One batch's export deadline; a batch still pending then is dropped. */
  readonly exportTimeoutMs: number;
  /** Records waiting to be sent; a record arriving at a full queue is dropped and counted. */
  readonly maxQueueSize: number;
  readonly maxExportBatchSize: number;
}
export interface BatchExportConfig extends OtlpTarget {
  readonly protocol: 'http/protobuf';
  readonly batch: BatchLimits;
}
export interface TraceSampler {
  readonly root: 'always_on' | 'always_off' | 'ratio';
  /** Only for `ratio`: the share of new traces kept, 0 to 1. */
  readonly ratio: number;
  /** A sampled or unsampled parent (a `traceparent` header) decides instead of the root rule. */
  readonly parentBased: boolean;
}
export interface TraceExportConfig extends BatchExportConfig {
  readonly sampler: TraceSampler;
}
export type LogExportConfig = BatchExportConfig;
export interface OtelSignals {
  readonly metrics?: OtelExportConfig;
  readonly traces?: TraceExportConfig;
  readonly logs?: LogExportConfig;
}

interface BatchDefaults {
  readonly prefix: 'OTEL_BSP' | 'OTEL_BLRP';
  readonly scheduledDelayMs: number;
}
function batch(env: OtelEnvironment, defaults: BatchDefaults): BatchLimits {
  const read = (name: string) => value(env, `${defaults.prefix}_${name}`);
  const maxQueueSize = wholeNumber(read('MAX_QUEUE_SIZE'), MAX_QUEUE_SIZE, 1, MAX_QUEUE_SIZE);
  const batchSize = wholeNumber(read('MAX_EXPORT_BATCH_SIZE'), MAX_EXPORT_BATCH_SIZE, 1, MAX_EXPORT_BATCH_SIZE);
  return {
    scheduledDelayMs: wholeNumber(read('SCHEDULE_DELAY'), defaults.scheduledDelayMs, 100, 3_600_000),
    exportTimeoutMs: wholeNumber(read('EXPORT_TIMEOUT'), 30_000, 1, 300_000),
    maxQueueSize,
    maxExportBatchSize: Math.min(batchSize, maxQueueSize),
  };
}
/** Protobuf only, and one request never outlasts its batch's deadline. */
function batched(common: OtlpTarget, limits: BatchLimits): BatchExportConfig {
  if (common.protocol !== 'http/protobuf') throw new Refused('unsupported_protocol');
  return {
    ...common,
    protocol: 'http/protobuf',
    timeoutMs: Math.min(common.timeoutMs, limits.exportTimeoutMs),
    batch: limits,
  };
}
const samplers: Readonly<Record<string, Omit<TraceSampler, 'ratio'>>> = {
  always_on: { root: 'always_on', parentBased: false },
  always_off: { root: 'always_off', parentBased: false },
  traceidratio: { root: 'ratio', parentBased: false },
  parentbased_always_on: { root: 'always_on', parentBased: true },
  parentbased_always_off: { root: 'always_off', parentBased: true },
  parentbased_traceidratio: { root: 'ratio', parentBased: true },
};
/** `OTEL_TRACES_SAMPLER`, default `parentbased_always_on`; an unknown sampler refuses traces. */
export function sampler(env: OtelEnvironment): TraceSampler {
  const name = value(env, 'OTEL_TRACES_SAMPLER') ?? 'parentbased_always_on';
  const chosen = Object.hasOwn(samplers, name) ? samplers[name] : undefined;
  if (!chosen) throw new Refused('unsupported_sampler');
  const argument = value(env, 'OTEL_TRACES_SAMPLER_ARG');
  const parsed = argument !== undefined && /^(0|1|0?\.\d+|1\.0*)$/.test(argument) ? Number(argument) : 1;
  return { ...chosen, ratio: chosen.root === 'ratio' ? parsed : 1 };
}

export function selectTraceExport(env: OtelEnvironment): SignalSelection<TraceExportConfig> {
  return selectSignal(env, 'traces', (common) => ({
    ...batched(common, batch(env, { prefix: 'OTEL_BSP', scheduledDelayMs: 5000 })),
    sampler: sampler(env),
  }));
}
export function selectLogExport(env: OtelEnvironment): SignalSelection<LogExportConfig> {
  return selectSignal(env, 'logs', (common) =>
    batched(common, batch(env, { prefix: 'OTEL_BLRP', scheduledDelayMs: 1000 })),
  );
}
