import { decodeEndpointRows, decodeEndpointTotals } from '@beetle/contracts/api';
import type { RunEndpointChart } from '@beetle/contracts/api';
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

/** A finished run's chart, rebuilt from its archive. `durationMs` is the measured length of the test. */
export function recordedEndpoints(chart: RunEndpointChart, durationMs: number | null): EndpointData {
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
    seconds: durationMs ? durationMs / 1000 : (chart.windows ?? null),
  };
}

export const endpointDomain = ({ windows }: EndpointData): readonly [number, number] => [
  0,
  Math.max(1000, windows.at(-1)?.t ?? 0),
];
