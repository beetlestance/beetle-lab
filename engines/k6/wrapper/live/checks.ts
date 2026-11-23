import { K6_LIVE_CHECKS, K6_LIVE_FAILED, K6_LIVE_REQUESTS } from '@beetle/contracts/k6-live';
import { projectMetricSeries } from '@beetle/contracts/metrics';
import type { SeriesTotal } from '@beetle/contracts/metrics';
import type { LiveMetricSubset } from '@beetle/contracts/api';

function nativeCheck(row: SeriesTotal): boolean {
  return (
    row.metric === 'checks' &&
    row.scope === 'execute' &&
    row.tags.phase === 'execute' &&
    row.tags.assertion !== undefined &&
    row.tags.request === undefined
  );
}

/** Pool the complete native window before the display subset discards assertion series. */
export function projectChecks(window: readonly SeriesTotal[], subset: LiveMetricSubset) {
  const approved = subset.selected.find((row) => row.metric === K6_LIVE_CHECKS);
  if (!approved) return undefined;
  let numerator = 0;
  let sampleCount = 0;
  const assertions = new Set<string>();
  for (const row of window) {
    if (!nativeCheck(row)) continue;
    const total = row.total;
    const assertion = row.tags.assertion!;
    if (total.kind !== 'rate' || assertions.has(assertion)) throw new Error('Invalid native check series');
    assertions.add(assertion);
    numerator += total.numerator;
    sampleCount += total.sampleCount;
  }
  if (!sampleCount) return undefined;
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(sampleCount) || numerator > sampleCount)
    throw new Error('Invalid pooled check rate');
  return projectMetricSeries({ ...approved, total: { kind: 'rate', numerator, sampleCount } }, approved.ordinal);
}

function executeRequest(row: SeriesTotal, metric: string): boolean {
  return (
    row.metric === metric &&
    row.scope === 'execute' &&
    row.tags.phase === 'execute' &&
    row.tags.request !== undefined &&
    row.tags.assertion === undefined
  );
}
function pooledRequests(window: readonly SeriesTotal[]) {
  let requests = 0;
  let failed = 0;
  let samples = 0;
  for (const row of window) {
    const total = row.total;
    if (executeRequest(row, 'http_reqs')) {
      if (total.kind !== 'counter') throw new Error('Invalid native request series');
      requests += total.sum;
    } else if (executeRequest(row, 'http_req_failed')) {
      if (total.kind !== 'rate') throw new Error('Invalid native failure series');
      failed += total.numerator;
      samples += total.sampleCount;
    }
  }
  if (![requests, failed, samples].every(Number.isSafeInteger) || failed > samples)
    throw new Error('Invalid pooled request totals');
  return { requests, failed, samples };
}

/** Run totals over every execute request in the complete native window, before the subset drops rows. */
export function projectTotals(window: readonly SeriesTotal[], subset: LiveMetricSubset) {
  const requestsRow = subset.selected.find((row) => row.metric === K6_LIVE_REQUESTS);
  const failedRow = subset.selected.find((row) => row.metric === K6_LIVE_FAILED);
  if (!requestsRow && !failedRow) return [];
  const pooled = pooledRequests(window);
  const series = [];
  // Like a native series, an empty window carries no value; the selection says the total is followed.
  if (requestsRow && pooled.requests > 0)
    series.push(
      projectMetricSeries({ ...requestsRow, total: { kind: 'counter', sum: pooled.requests } }, requestsRow.ordinal),
    );
  if (failedRow && pooled.samples > 0)
    series.push(
      projectMetricSeries(
        { ...failedRow, total: { kind: 'rate', numerator: pooled.failed, sampleCount: pooled.samples } },
        failedRow.ordinal,
      ),
    );
  return series;
}
