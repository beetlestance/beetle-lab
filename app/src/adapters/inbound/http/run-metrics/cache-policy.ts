import type { RunChartHistory, RunLatencyAttribution } from '@beetle/contracts/api';

/**
 * Decision 068: a chart read derived from a finished attempt's published archive never changes,
 * so the browser may keep its own copy; `private` keeps shared caches out. Anything else (pending,
 * unavailable, not recorded) may still change and is never stored.
 */
export const FINISHED_CHART_CACHE = 'private, max-age=31536000, immutable';
export const UNFINISHED_CHART_CACHE = 'no-store';
const ARCHIVE_REASONS: ReadonlySet<string> = new Set([
  'too_large',
  'incomplete_coverage',
  'too_few_windows',
  'no_rise',
]);

/** Read from the published archive: `source` is set only once the archive was opened. */
export function chartHistoryCache(reply: RunChartHistory): string {
  return reply.source !== null && (reply.reason === null || ARCHIVE_REASONS.has(reply.reason))
    ? FINISHED_CHART_CACHE
    : UNFINISHED_CHART_CACHE;
}
/** Decided from the published archive: a manifest and either a rise or an archive-derived reason. */
export function latencyAttributionCache(reply: RunLatencyAttribution): string {
  return reply.manifestDigest !== null && (reply.reason === null || ARCHIVE_REASONS.has(reply.reason))
    ? FINISHED_CHART_CACHE
    : UNFINISHED_CHART_CACHE;
}
