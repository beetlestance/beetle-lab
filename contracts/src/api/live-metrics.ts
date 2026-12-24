import { encodeCanonicalJson } from '../json.js';
import { metricSeriesIdentity } from '../metrics/index.js';
import { metricDescriptorMatches } from './client/metric-values.js';
import { validateApi } from './validate.js';
import { decodeEndpointRows, decodeEndpointTotals } from './endpoint-rows.js';
import type {
  LiveMetricScope,
  LiveMetricSnapshot,
  LiveMetricSubset,
  LiveMetricArchivePrefix,
} from './generated/types.js';

export const LIVE_METRIC_FRAME_BYTES = 65_536;
/**
 * How long a live frame counts as current, from its source time on the agent's clock.
 * It covers publication lag (about 2.5 s), the 2 s publish cadence and a browser poll
 * cycle with one failed read; 6 s expired frames between polls and the page flickered.
 * Every hop carries the remainder as `X-Beetle-Live-Fresh-For-Ms` (1..this value).
 */
export const LIVE_METRIC_FRESH_MS = 10_000;
/** Newest target samples carried per frame; older ones are the browser's to keep. */
export const LIVE_TARGET_SAMPLES = 8;
/** A carried target sample is at most this old relative to the frame's publication time. */
export function liveTargetLookbackMs(intervalMs: number): number {
  return LIVE_TARGET_SAMPLES * intervalMs + 5000;
}
export type LiveMetricHash = (canonicalSubset: string) => string;
export class LiveMetricError extends Error {
  constructor(readonly code: 'invalid_subset' | 'invalid_snapshot') {
    super('Live metric data rejected');
    this.name = 'LiveMetricError';
  }
}
function requireValue(value: unknown, code: LiveMetricError['code']): asserts value {
  if (!value) throw new LiveMetricError(code);
}
function detached(input: unknown, maximum: number, code: LiveMetricError['code']): unknown {
  try {
    return JSON.parse(encodeCanonicalJson(input, maximum)) as unknown;
  } catch {
    throw new LiveMetricError(code);
  }
}
export function captureLiveMetricSubset(input: unknown): LiveMetricSubset {
  const result = validateApi('LiveMetricSubset', detached(input, 16_384, 'invalid_subset'));
  requireValue(result.ok, 'invalid_subset');
  const subset = result.value;
  const keys = subset.selected.map(metricSeriesIdentity);
  requireValue(
    subset.selected.length + subset.excludedSeries <= 4600 &&
      new Set(keys).size === keys.length &&
      subset.selected.every((s, i) => s.ordinal === i && s.tags.phase !== 'prepare'),
    'invalid_subset',
  );
  return subset;
}
export function liveMetricSubsetText(input: unknown): string {
  return encodeCanonicalJson(captureLiveMetricSubset(input), 16_384);
}
export function liveMetricScopeMatches(actual: LiveMetricScope, expected: LiveMetricScope): boolean {
  return (
    actual.generation === expected.generation &&
    actual.organizationId.toLowerCase() === expected.organizationId.toLowerCase() &&
    actual.workspaceId.toLowerCase() === expected.workspaceId.toLowerCase() &&
    actual.attemptId.toLowerCase() === expected.attemptId.toLowerCase()
  );
}
export function liveMetricSeriesMatch(
  value: Pick<LiveMetricSnapshot, 'series' | 'subset' | 'startTimeMs' | 'endTimeMs'>,
): boolean {
  const ordinals = new Set<number>();
  return value.series.every((row) => {
    const selected = value.subset.selected[row.ordinal];
    if (
      !selected ||
      ordinals.has(row.ordinal) ||
      !metricDescriptorMatches(row) ||
      metricSeriesIdentity(row) !== metricSeriesIdentity(selected)
    )
      return false;
    ordinals.add(row.ordinal);
    return (
      row.total.kind !== 'gauge' ||
      (row.total.sourceTimeMs >= value.startTimeMs && row.total.sourceTimeMs < value.endTimeMs)
    );
  });
}
/** Ascending, never after publication, inside the lookback; unavailable readings are all null. */
function targetMatch(value: LiveMetricSnapshot): boolean {
  const target = value.target;
  if (!target) return true;
  const oldest = value.publishedAtMs - liveTargetLookbackMs(target.intervalMs);
  return target.samples.every(
    (sample, index) =>
      sample.observedAtMs <= value.publishedAtMs &&
      sample.observedAtMs >= oldest &&
      (index === 0 || sample.observedAtMs > target.samples[index - 1]!.observedAtMs) &&
      (index === 0 || sample.phase === 'during' || target.samples[index - 1]!.phase === 'before') &&
      (sample.status === 'ready' || Object.values(sample.values).every((reading) => reading === null)),
  );
}
function archiveMatch(value: LiveMetricSnapshot): boolean {
  const prefix = value.archivePrefix;
  if (!prefix) return true;
  return (
    liveMetricArchivePrefixMatches(prefix, value.scope) &&
    prefix.windows >= value.sourceSequence &&
    prefix.endTimeMs >= value.endTimeMs &&
    prefix.endTimeMs <= value.publishedAtMs &&
    (!prefix.target || !value.target || prefix.target.intervalMs === value.target.intervalMs)
  );
}
function endpointsMatch({ endpoints }: LiveMetricSnapshot): boolean {
  // Decoding throws on any row outside the format.
  return !endpoints || (!!decodeEndpointRows(endpoints.window) && !!decodeEndpointTotals(endpoints.total));
}
/** Hostile JSON boundary; the caller supplies its trusted synchronous SHA256 implementation. */
export function captureLiveMetricSnapshot(input: unknown, hash: LiveMetricHash): LiveMetricSnapshot {
  try {
    const result = validateApi('LiveMetricSnapshot', detached(input, LIVE_METRIC_FRAME_BYTES, 'invalid_snapshot'));
    requireValue(result.ok, 'invalid_snapshot');
    const value = result.value;
    const subset = captureLiveMetricSubset(value.subset);
    requireValue(
      value.sourceSequence >= value.publishedSequence &&
        value.coalescedWindows === value.sourceSequence - value.publishedSequence &&
        value.endTimeMs - value.startTimeMs === 1000 &&
        value.publishedAtMs >= value.capturedAtMs &&
        value.subsetDigest === hash(liveMetricSubsetText(subset)) &&
        liveMetricSeriesMatch(value) &&
        targetMatch(value) &&
        archiveMatch(value) &&
        endpointsMatch(value),
      'invalid_snapshot',
    );
    return { ...value, subset };
  } catch {
    throw new LiveMetricError('invalid_snapshot');
  }
}
export function encodeLiveMetricSnapshot(input: unknown, hash: LiveMetricHash): Uint8Array {
  return new TextEncoder().encode(encodeCanonicalJson(captureLiveMetricSnapshot(input, hash), LIVE_METRIC_FRAME_BYTES));
}
export function decodeLiveMetricSnapshot(bytes: Uint8Array, hash: LiveMetricHash): LiveMetricSnapshot {
  try {
    requireValue(bytes.byteLength <= LIVE_METRIC_FRAME_BYTES, 'invalid_snapshot');
    return captureLiveMetricSnapshot(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), hash);
  } catch {
    throw new LiveMetricError('invalid_snapshot');
  }
}

export function liveMetricArchivePrefixMatches(prefix: LiveMetricArchivePrefix, scope: LiveMetricScope): boolean {
  return (
    liveMetricScopeMatches(prefix.scope, scope) &&
    prefix.data.artifactId.toLowerCase() !== prefix.index.artifactId.toLowerCase() &&
    prefix.data.bytes + prefix.index.bytes <= 268435456 &&
    targetArchiveMatches(prefix, scope)
  );
}

function targetArchiveMatches(prefix: LiveMetricArchivePrefix, scope: LiveMetricScope): boolean {
  const target = prefix.target;
  return (
    !target ||
    (liveMetricScopeMatches(target.scope, scope) &&
      [prefix.data.artifactId, prefix.index.artifactId].every(
        (id) => id.toLowerCase() !== target.data.artifactId.toLowerCase(),
      ))
  );
}
