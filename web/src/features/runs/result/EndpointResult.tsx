import { useMemo } from 'react';
import type { LiveMetricHistory, RunEndpointChart, RunMetricOverview } from '@beetle/contracts/api';
import { EndpointPanel, endpointDomain, historyEndpoints, recordedEndpoints } from '../endpoints/index.js';
import { mergeHistory } from '../live/backfill.js';
import { emptyHistory } from '../live/history.js';
import type { RunPlan } from '../live/plan.js';
import type { ResultReads } from './useResultReads.js';

type Missing = Exclude<RunEndpointChart['state'], 'ready'>;
const missing: Record<Missing, string> = {
  pending: 'The endpoint chart is being rebuilt from the recorded data. This page updates when it is ready.',
  not_recorded: 'There is no endpoint chart over time: this run has no stored metric archive.',
  limit: 'There is no endpoint chart over time: the recorded data is too large to rebuild it.',
  malformed: 'There is no endpoint chart over time: the recorded data did not pass its checks.',
  unavailable: 'The endpoint chart could not be rebuilt now. Reload to try again.',
};

/** Why there is no chart over time, or nothing while the read is still going. */
export function endpointGap(reads: ResultReads): string | null {
  const query = reads.endpointChart;
  if (query.isError) return missing.unavailable;
  if (!query.data || query.data.state === 'ready') return null;
  return missing[query.data.state];
}

/** Every endpoint of a recorded or recovered run; null when neither has the endpoint figures. */
export function useResultEndpoints(
  reads: ResultReads,
  recovered: LiveMetricHistory | null | undefined,
  plan: RunPlan,
  overview: RunMetricOverview | null,
) {
  const chart = reads.endpointChart.data?.state === 'ready' ? reads.endpointChart.data : null;
  const durationMs = overview?.testDurationMs ?? null;
  return useMemo(() => {
    if (chart) return recordedEndpoints(chart, durationMs);
    return recovered ? historyEndpoints(mergeHistory(emptyHistory(null), recovered, plan, null)) : null;
  }, [chart, durationMs, recovered, plan]);
}

export function ResultEndpointPanel({
  data,
  plan,
  phone,
}: {
  data: NonNullable<ReturnType<typeof useResultEndpoints>>;
  plan: RunPlan;
  phone: boolean;
}) {
  return (
    <div id="result-endpoints" className="result-section">
      <EndpointPanel data={data} requests={plan.requests} domain={endpointDomain(data)} phone={phone} />
    </div>
  );
}
