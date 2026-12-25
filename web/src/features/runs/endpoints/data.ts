import { decodeEndpointRows, decodeEndpointTotals, historyEndText } from '@beetle/contracts/api';
import type { RunEndpointChart, RunMetricCoverage } from '@beetle/contracts/api';
import type { LiveHistory } from '../live/history.js';
import type { EndpointData, EndpointWindow } from './model.js';

/** A run still going, or one whose chart was kept from its live frames. Null without an endpoint part. */
export function historyEndpoints(history: LiveHistory): EndpointData | null {
  const totals = history.endpointTotals;
  if (!totals) return null;
  return {
    windows: history.points.flatMap((point) =>
      point.endpointRows ? [{ t: point.t, gapBefore: point.gapBefore, rows: point.endpointRows }] : [],
    ),
    totals: totals.rows,
    seconds: totals.windows,
  };
}

/**
 * A finished run's chart, rebuilt from its archive. `durationMs` is the measured length of the test, and
 * `coverage` says whether the archive ends before it (decision 092); without it that is not known. A chart that covers
 * the whole run was kept beside a cut archive (decision 097), so that end is not its own.
 */
export function recordedEndpoints(
  chart: RunEndpointChart,
  durationMs: number | null,
  coverage: RunMetricCoverage | null,
): EndpointData {
  const samples = chart.samples ?? [];
  const origin = samples[0]?.startTimeMs ?? 0;
  const windows = samples.map((sample, at): EndpointWindow => {
    const previous = samples[at - 1];
    return {
      t: sample.endTimeMs - origin,
      gapBefore:
        !!previous && sample.startTimeMs - previous.endTimeMs !== (sample.sequence - previous.sequence - 1) * 1000,
      rows: decodeEndpointRows(sample.endpoints),
    };
  });
  return {
    windows,
    totals: decodeEndpointTotals(chart.totals ?? ''),
    ...(chart.coversWholeRun
      ? { seconds: wholeSeconds(chart.windows ?? null, durationMs) }
      : recordedSpan(chart.windows ?? null, durationMs, coverage)),
  };
}

const wholeSeconds = (windows: number | null, durationMs: number | null) => (durationMs ? durationMs / 1000 : windows);

function recordedSpan(
  windows: number | null,
  durationMs: number | null,
  coverage: RunMetricCoverage | null,
): Pick<EndpointData, 'seconds' | 'notice' | 'cut'> {
  const whole = wholeSeconds(windows, durationMs);
  if (!coverage) return { seconds: whole, notice: 'Whether this recording covers the whole run could not be read.' };
  const at = coverage.historyKeptMs;
  if (at === undefined) return { seconds: whole };
  return {
    // Requests a second over the recorded part only: its totals are all these figures count.
    seconds: at ? at / 1000 : windows,
    notice: `${historyEndText(coverage)} The lines and the figures here cover only the recorded part.`,
    cut: { at, until: Math.max(at, durationMs ?? 0) },
  };
}

export const endpointDomain = ({ windows, cut }: EndpointData): readonly [number, number] => [
  0,
  Math.max(1000, windows.at(-1)?.t ?? 0, cut?.until ?? 0),
];
