import {
  captureLiveMetricSnapshot,
  captureLiveMetricSubset,
  ENDPOINT_MAXIMUM,
  liveMetricSubsetText,
} from '@beetle/contracts/api';
import { LiveMetricPublisherError, type LiveMetricPublisherOptions } from './types.js';

export function captureOptions(options: LiveMetricPublisherOptions) {
  try {
    validateBudget(options);
    if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new Error();
    const timeoutMs = options.timeoutMs;
    const maximumProducedBytes = options.maximumProducedBytes;
    const subset = captureLiveMetricSubset(options.subset);
    const hash = options.hash;
    const subsetDigest = hash(liveMetricSubsetText(subset));
    const frame = captureLiveMetricSnapshot(
      {
        version: 1,
        scope: options.scope,
        producerEpoch: options.producerEpoch,
        subset,
        subsetDigest,
        sourceSequence: 1,
        publishedSequence: 1,
        coalescedWindows: 0,
        capturedAtMs: 0,
        publishedAtMs: 0,
        startTimeMs: 0,
        endTimeMs: 1000,
        upstreamCoverage: 'unknown',
        series: [],
      },
      hash,
    );
    const sink = { write: options.sink.write.bind(options.sink), close: options.sink.close.bind(options.sink) };
    const clock = options.clock
      ? { wall: options.clock.wall.bind(options.clock), monotonic: options.clock.monotonic.bind(options.clock) }
      : { wall: () => Date.now(), monotonic: () => performance.now() };
    const initial = { wall: clock.wall(), monotonic: clock.monotonic() };
    if (!validClock(initial)) throw new Error();
    const target = captureTarget(options.target);
    const archivePrefix = options.archivePrefix?.bind(options);
    const endpoints = captureEndpoints(options.endpoints);
    return {
      frame,
      hash,
      sink,
      clock,
      initial,
      timeoutMs,
      maximumProducedBytes,
      signal: options.signal,
      target,
      archivePrefix,
      endpoints,
    };
  } catch {
    throw new LiveMetricPublisherError('invalid_options');
  }
}
function captureEndpoints(endpoints: number | undefined): number {
  if (endpoints === undefined) return 0;
  if (!Number.isInteger(endpoints) || endpoints < 0 || endpoints > ENDPOINT_MAXIMUM) throw new Error();
  return endpoints;
}
function captureTarget(target: LiveMetricPublisherOptions['target']) {
  if (target === undefined) return undefined;
  const intervalMs = target.intervalMs;
  if (!Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000) throw new Error();
  return Object.freeze({
    intervalMs,
    recent: target.recent.bind(target),
    ...(target.archivePrefix ? { archivePrefix: target.archivePrefix.bind(target) } : {}),
  });
}
function validateBudget(options: LiveMetricPublisherOptions): void {
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 172800000) throw new Error();
  if (
    !Number.isInteger(options.maximumProducedBytes) ||
    options.maximumProducedBytes < 1 ||
    options.maximumProducedBytes > 4294967296
  )
    throw new Error();
}
export function validClock(value: { wall: number; monotonic: number }): boolean {
  return (
    Number.isInteger(value.wall) &&
    value.wall >= 0 &&
    value.wall <= 8640000000000000 &&
    Number.isFinite(value.monotonic) &&
    value.monotonic >= 0 &&
    value.monotonic <= Number.MAX_SAFE_INTEGER
  );
}
export type CapturedOptions = ReturnType<typeof captureOptions>;
