import type { MetricChartPoint } from '../charts/types.js';
import type { LiveMetricSnapshot } from '@beetle/contracts/api';
import { targetFrame } from './target-history.js';
import type { TargetHistory } from './target-history.js';
export type { TargetPoint } from './target-history.js';
import type { LiveFigures, MetricWindowView } from './model.js';
import { decodeEndpointRows, decodeEndpointTotals } from '@beetle/contracts/api';
import type { EndpointFigures, EndpointTotal } from '@beetle/contracts/api';

/**
 * Bounded actual live and recorded source windows, never interpolated values.
 * Source sequence domains stay distinct from live publication counters. Target
 * samples combine actual archive observations and live readings. Archive ordinals
 * remain distinct even when UTC timestamps repeat; omitted live readings break lines.
 */
export const HISTORY_LIMIT = 900;

export interface LivePoint extends MetricChartPoint {
  readonly archiveSequence: number | null;
  readonly feedSourceSequence: number | null;
  /** Every endpoint's figures for this window; absent from an agent that does not send them. */
  readonly endpointRows?: readonly EndpointFigures[];
}
/** Every endpoint over `windows` one-second windows of the run. */
export interface EndpointTotals {
  readonly rows: readonly EndpointTotal[];
  readonly windows: number;
}
export interface HistoryCoverage {
  readonly throughTimeMs: number;
  readonly windows: number;
  readonly producerEpoch: string;
  readonly subsetDigest: string;
  readonly dataArtifactId: string;
  readonly indexArtifactId: string;
}
export interface LiveHistory extends TargetHistory {
  readonly lastPublishedSequence: number;
  readonly liveSampled: boolean;
  readonly coverage: HistoryCoverage | null;
  readonly points: readonly LivePoint[];
  /** Null until a frame or a history with the endpoint part has arrived. */
  readonly endpointTotals: EndpointTotals | null;
  /** Wall time (ms) of the run origin used for `t`. */
  readonly originMs: number;
  /** True when the origin is the run's start; false when it is the first window this page saw. */
  readonly fromStart: boolean;
}

export function emptyHistory(startedAt: string | null | undefined): LiveHistory {
  const start = startedAt ? Date.parse(startedAt) : Number.NaN;
  return {
    points: [],
    lastPublishedSequence: 0,
    liveSampled: false,
    coverage: null,
    endpointTotals: null,
    target: [],
    targetCoverage: null,
    targetLimited: false,
    originMs: Number.isFinite(start) ? start : Number.NaN,
    fromStart: Number.isFinite(start),
    intervalMs: null,
  };
}

export function metricPoint(
  frame: MetricWindowView,
  figures: LiveFigures,
  originMs: number,
  archiveSequence: number | null,
  endpoints?: string,
): LivePoint {
  return {
    ...(endpoints === undefined ? {} : { endpointRows: decodeEndpointRows(endpoints) }),
    t: frame.endTimeMs - originMs,
    archiveSequence,
    feedSourceSequence: null,
    gapBefore: false,
    rps: figures.rps,
    p50: figures.p50?.value ?? null,
    p95: figures.p95?.value ?? null,
    p99: figures.p99?.value ?? null,
    failedPerSecond: figures.failedPerSecond,
    vus: figures.vus,
    vusMax: figures.vusMax,
    failedRatio: figures.failedRatio,
    checksRatio: figures.checksRatio,
    endpoints: figures.endpoints
      .filter((row) => row.live)
      .map((row) => ({
        label: row.label,
        name: row.request ? `${row.request.method} ${row.request.path}` : row.label,
        rps: row.rps,
        p95: row.p95,
        failed: row.failed,
      })),
  };
}

export function appendFrame(history: LiveHistory, frame: LiveMetricSnapshot, figures: LiveFigures): LiveHistory {
  if (frame.publishedSequence <= history.lastPublishedSequence) return history;
  const originMs = Number.isFinite(history.originMs) ? history.originMs : frame.startTimeMs;
  const archiveSequence = frame.archivePrefix?.endTimeMs === frame.endTimeMs ? frame.archivePrefix.windows : null;
  const point = {
    ...metricPoint(frame, figures, originMs, archiveSequence, frame.endpoints?.window),
    feedSourceSequence: frame.sourceSequence,
  };
  return {
    ...history,
    lastPublishedSequence: frame.publishedSequence,
    liveSampled:
      history.liveSampled ||
      frame.coalescedWindows > 0 ||
      frame.publishedSequence - history.lastPublishedSequence > 1 ||
      history.points.length >= HISTORY_LIMIT,
    points: mergePoints(history.points, [point]),
    endpointTotals: frame.endpoints
      ? { rows: decodeEndpointTotals(frame.endpoints.total), windows: frame.sourceSequence }
      : history.endpointTotals,
    ...targetFrame(history, frame, originMs),
    originMs,
    fromStart: history.fromStart,
  };
}
/** Deduplicate actual windows; any chart reduction preserves the first and final point. */
export function mergePoints(existing: readonly LivePoint[], incoming: readonly LivePoint[]): LivePoint[] {
  const byTime = new Map(existing.map((point) => [point.t, point]));
  for (const point of incoming) {
    const previous = byTime.get(point.t);
    const value =
      previous?.archiveSequence !== null && previous?.archiveSequence !== undefined && point.archiveSequence === null
        ? previous
        : point;
    byTime.set(point.t, {
      ...value,
      feedSourceSequence: point.feedSourceSequence ?? previous?.feedSourceSequence ?? null,
    });
  }
  const sorted = [...byTime.values()].sort((a, b) => a.t - b.t);
  const size = Math.min(HISTORY_LIMIT, sorted.length);
  const points = Array.from(
    { length: size },
    (_, index) => sorted[size === 1 ? 0 : Math.floor((index * (sorted.length - 1)) / (size - 1))]!,
  );
  return points.map((point, index) => ({ ...point, gapBefore: sourceGap(point, points[index - 1]) }));
}
function sourceGap(point: LivePoint, previous: LivePoint | undefined): boolean {
  if (!previous) return false;
  let delta = 1;
  if (point.archiveSequence !== null && previous.archiveSequence !== null)
    delta = point.archiveSequence - previous.archiveSequence;
  else if (point.feedSourceSequence !== null && previous.feedSourceSequence !== null)
    delta = point.feedSourceSequence - previous.feedSourceSequence;
  return delta <= 0 || point.t - previous.t > delta * 1000;
}
