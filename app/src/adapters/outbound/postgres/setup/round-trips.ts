/**
 * Decision 044's condition: the supported round-trip time to the metadata database is 1 ms or
 * less, and setup warns above it (plan P6). The measurement times `SELECT 1` through the same path
 * every backend statement takes (the bridge, the helper thread and `pg`), after one warm-up
 * statement, and reports the median: one slow sample does not trip the warning, a slow link does.
 */
export const SUPPORTED_ROUND_TRIP_MS = 1;
export const ROUND_TRIP_SAMPLES = 20;

export interface RoundTrips {
  readonly samples: number;
  readonly medianMs: number;
  readonly maxMs: number;
  readonly limitMs: number;
  /** True when the median is above the supported limit: setup warns, it does not refuse. */
  readonly exceeded: boolean;
}

export interface RoundTripTarget {
  queryNative(sql: string): unknown;
}

const rounded = (ms: number) => Math.round(ms * 1000) / 1000;

export function measureRoundTrips(
  db: RoundTripTarget,
  samples = ROUND_TRIP_SAMPLES,
  now: () => number = () => performance.now(),
): RoundTrips {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 1000) throw new Error('Invalid sample count');
  db.queryNative('SELECT 1');
  const times: number[] = [];
  for (let index = 0; index < samples; index++) {
    const start = now();
    db.queryNative('SELECT 1');
    times.push(now() - start);
  }
  times.sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[middle]! : (times[middle - 1]! + times[middle]!) / 2;
  return Object.freeze({
    samples,
    medianMs: rounded(median),
    maxMs: rounded(times.at(-1)!),
    limitMs: SUPPORTED_ROUND_TRIP_MS,
    exceeded: median > SUPPORTED_ROUND_TRIP_MS,
  });
}
