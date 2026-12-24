import type { RunMetricCoverage } from './generated/types.js';

/** Complete means nothing is missing: no late points, no dropped buckets and a history that was not cut. */
export function coverageConsistent(coverage: RunMetricCoverage): boolean {
  const { complete, latePoints, markerDelayDroppedBuckets, historyKeptMs } = coverage;
  return complete === (latePoints === 0 && markerDelayDroppedBuckets === 0 && historyKeptMs === undefined);
}

/** Where a cut per-second history ends, in one sentence; null when its space was not filled. */
export function historyEndText(coverage: RunMetricCoverage | null | undefined): string | null {
  const kept = coverage?.historyKeptMs;
  if (kept === undefined) return null;
  const where = kept < 60_000 ? `after ${Math.floor(kept / 1000)} s` : `at minute ${Math.floor(kept / 60_000)}`;
  return `Per-second history ends ${where} because its space was full.`;
}
