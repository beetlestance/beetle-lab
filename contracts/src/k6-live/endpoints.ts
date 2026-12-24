import { distributionPercentile, mergeDistributions } from '../metrics/index.js';
import type { DurationDistribution, SeriesTotal } from '../metrics/index.js';
import { ENDPOINT_MAXIMUM } from '../api/endpoint-rows.js';
import type { EndpointFigures, EndpointTotal } from '../api/endpoint-rows.js';

interface Tally {
  requests: number;
  failures: number;
  duration: DurationDistribution | null;
}
interface Running extends Tally {
  worstP95: number | null;
}
const empty = (): Tally => ({ requests: 0, failures: 0, duration: null });
const label = /^r(0|[1-9][0-9]?)$/;

function percentiles(duration: DurationDistribution | null) {
  const at = (rank: 50 | 95 | 99) => (duration ? (distributionPercentile(duration, rank)?.estimate ?? null) : null);
  return { p50: at(50), p95: at(95), p99: at(99) };
}
function merged(left: DurationDistribution | null, right: DurationDistribution | null): DurationDistribution | null {
  if (!left) return right;
  return right ? mergeDistributions(left, right) : left;
}
function add(tally: Tally, row: SeriesTotal): void {
  const total = row.total;
  if (row.metric === 'http_reqs' && total.kind === 'counter') tally.requests += total.sum;
  else if (row.metric === 'http_req_failed' && total.kind === 'rate') tally.failures += total.numerator;
  else if (row.metric === 'http_req_duration' && total.kind === 'trend')
    tally.duration = merged(tally.duration, total.distribution);
}
/** This window's figures by request index, over execute requests only. */
function byEndpoint(series: readonly SeriesTotal[], maximum: number): Map<number, Tally> {
  const found = new Map<number, Tally>();
  for (const row of series) {
    const { phase, request, assertion } = row.tags;
    const match = row.scope === 'execute' && phase === 'execute' && !assertion ? label.exec(request ?? '') : null;
    if (!match || Number(match[1]) >= maximum) continue;
    const index = Number(match[1]);
    const tally = found.get(index) ?? empty();
    add(tally, row);
    found.set(index, tally);
  }
  return found;
}

/**
 * Figures for each endpoint, window by window and so far. Percentiles so far come from the merged
 * distributions of every window added, never from the windows' percentiles.
 */
export class EndpointTally {
  private readonly running = new Map<number, Running>();
  constructor(private readonly maximum = ENDPOINT_MAXIMUM) {}
  /** Adds one complete window and returns its rows, ascending by index. */
  add(series: readonly SeriesTotal[]): EndpointFigures[] {
    const found = [...byEndpoint(series, this.maximum)].sort(([a], [b]) => a - b);
    return found.flatMap(([index, tally]) => {
      if (!tally.requests) return [];
      const row = { index, requests: tally.requests, failures: tally.failures, ...percentiles(tally.duration) };
      const total = this.running.get(index) ?? { ...empty(), worstP95: null };
      total.requests += tally.requests;
      total.failures += tally.failures;
      total.duration = merged(total.duration, tally.duration);
      if (row.p95 !== null) total.worstP95 = Math.max(total.worstP95 ?? 0, row.p95);
      this.running.set(index, total);
      return [row];
    });
  }
  totals(): EndpointTotal[] {
    return [...this.running]
      .sort(([a], [b]) => a - b)
      .map(([index, total]) => ({
        index,
        requests: total.requests,
        failures: total.failures,
        ...percentiles(total.duration),
        worstP95: total.worstP95,
      }));
  }
}
