import { useMemo, useState } from 'react';
import type { LiveMetricHistory, RunMetricOverview, RunStoppedHistory } from '@beetle/contracts/api';
import { SegmentedFilter } from '../../../components/SegmentedFilter.js';
import { Button } from '../../../components/Button.js';
import { MetricWindows } from '../charts/MetricWindows.js';
import { Endpoints } from '../live/Tables.js';
import { liveFigures } from '../live/model.js';
import { chartDomain, TargetRuntime } from '../live/Charts.js';
import { mergeHistory, recordedCount } from '../live/backfill.js';
import { LiveChart } from '../live/LiveChart.js';
import type { ChartTick } from '../live/LiveChart.js';
import type { ChartHover } from '../charts/types.js';
import { clock, ms, whole } from '../live/format.js';
import type { LivePoint } from '../live/history.js';
import { emptyHistory } from '../live/history.js';
import type { RunPlan } from '../live/plan.js';
import type { ResultReads } from './useResultReads.js';
import { ResultEndpoints } from './Overview.js';
import { endpointGap, ResultEndpointPanel, useResultEndpoints } from './EndpointResult.js';

/** The rebuilt history, once the chart worker has finished it. */
export function readyHistory(value: RunStoppedHistory | null | undefined): LiveMetricHistory | null {
  return value?.state === 'ready' ? value.history : null;
}

const failureText: Record<Extract<RunStoppedHistory, { state: 'failed' }>['reason'], string> = {
  timeout: 'Rebuilding the chart took longer than its time limit, so no chart was recovered for this run.',
  limit:
    'The recorded data was too large to rebuild the chart with the space it is allowed, so no chart was recovered.',
  malformed: 'The recorded data did not pass its checks, so no chart was recovered for this run.',
  queue_full: 'Too many charts were waiting to be rebuilt, so this run was skipped.',
  missing: 'The recorded data was no longer available when the chart was to be rebuilt.',
  interrupted: 'Rebuilding the chart was cut short by a restart, so no chart was recovered for this run.',
};

export function recoveredHistoryState(reads: ResultReads) {
  if (!reads.chartHistory.isSuccess || reads.chartHistory.data.reason !== 'not_recorded') return;
  const query = reads.stoppedHistory;
  if (query.isError || query.isFetching || query.data) return query;
}

export function stoppedResultUnavailable(reads: ResultReads): boolean {
  return (
    reads.result.status === 'unavailable' &&
    reads.result.matchesAttempt &&
    !reads.result.query.isFetching &&
    reads.overview.isSuccess &&
    reads.overview.data.availability === 'not_recorded' &&
    reads.chartHistory.isSuccess &&
    reads.chartHistory.data.reason === 'not_recorded' &&
    reads.stoppedHistory.isSuccess
  );
}

export function stoppedMeasurementsAbsent(reads: ResultReads): boolean {
  return stoppedResultUnavailable(reads) && reads.stoppedHistory.data === null;
}

export function resultSections(reads: ResultReads, showTarget: boolean, recordedTarget: boolean) {
  const recovered = recoveredHistoryState(reads);
  const target = !recordedTarget && Boolean(readyHistory(recovered?.data)?.targetSamples?.length);
  return {
    recoveredCharts: Boolean(recovered),
    recoveredTarget: target,
    hideTarget: !showTarget && !target,
    sealedTarget: showTarget && !target,
  };
}

export function RecoveredHistory({
  query,
  plan,
  phone,
  showTarget,
}: {
  query: ResultReads['stoppedHistory'];
  plan: RunPlan;
  phone: boolean;
  showTarget: boolean;
}) {
  return (
    <section id="result-charts" className="result-section" aria-label="Recovered charts">
      {query.isError ? (
        <p role="status">
          Recovered history could not be read.{' '}
          <Button variant="text" size="sm" onClick={() => void query.refetch()}>
            Retry history
          </Button>
        </p>
      ) : query.data?.state === 'ready' ? (
        <RecoveredCharts data={query.data.history} plan={plan} phone={phone} showTarget={showTarget} />
      ) : query.data?.state === 'failed' ? (
        <p role="status">{failureText[query.data.reason]}</p>
      ) : query.data?.state === 'pending' ? (
        <p role="status">Chart being rebuilt from the recorded data. This page updates when it is ready.</p>
      ) : (
        <p role="status">Reading recovered history…</p>
      )}
    </section>
  );
}

function RecoveredCharts({
  data,
  plan,
  phone,
  showTarget,
}: {
  data: LiveMetricHistory;
  plan: RunPlan;
  phone: boolean;
  showTarget: boolean;
}) {
  const [hoverT, onHover] = useState<number | null>(null);
  const hover = { hoverT, onHover };
  const history = useMemo(() => mergeHistory(emptyHistory(null), data, plan, null), [data, plan]);
  const domain = chartDomain(history, plan);
  const ticks = domain.map((at) => ({ at, label: clock(at) }));
  return (
    <>
      <h2 className="result-section-title">Recovered before the stop</h2>
      <RecoveredCoverage shown={recordedCount(history)} data={data} />
      <RecoveredOverview points={history.points} domain={domain} ticks={ticks} hover={hover} phone={phone} />
      <MetricWindows points={history.points} domain={domain} hover={hover} ticks={ticks} strictHoverRange />
      {showTarget && history.target.length > 0 && (
        <div id="result-target">
          <TargetRuntime
            history={history}
            domain={domain}
            origin={null}
            hover={hover}
            units={plan.targetUnits}
            recovered
          />
        </div>
      )}
    </>
  );
}

const utcClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function RecoveredCoverage({ shown, data }: { shown: number; data: LiveMetricHistory }) {
  const end = new Date(data.prefix.endTimeMs);
  const through = end.toISOString();
  return (
    <div className="recovered-coverage">
      <p>
        Retained through{' '}
        <time dateTime={through} title={through}>
          {utcClock.format(end)} UTC
        </time>
        {' · '}
        {shown} of {data.prefix.windows} recorded windows shown
      </p>
      <p className="result-muted">Chart time starts at the first retained window.</p>
    </div>
  );
}

export function ResultEndpointEvidence({
  reads,
  overview,
  plan,
  phone,
  archiveMissing,
  recovered,
}: {
  reads: ResultReads;
  overview: RunMetricOverview | null;
  plan: RunPlan;
  phone: boolean;
  archiveMissing: boolean;
  recovered: ReturnType<typeof recoveredHistoryState>;
}) {
  const kept = recovered?.isSuccess ? readyHistory(recovered.data) : undefined;
  const panel = useResultEndpoints(reads, kept, plan, overview);
  if (panel)
    return (
      <>
        <ResultEndpointPanel data={panel} plan={plan} phone={phone} />
        {panel.cut && overview && (
          <ResultEndpoints overview={overview} requests={plan.requests} phone={phone} belowChart />
        )}
      </>
    );
  // Without the figures over time: the table this page had before, and why the chart is missing.
  return (
    <EndpointFallback
      gap={endpointGap(reads)}
      kept={!overview ? kept : undefined}
      archiveMissing={archiveMissing}
      stopped={!!recovered}
      overview={overview}
      plan={plan}
      phone={phone}
    />
  );
}

function EndpointFallback({
  gap,
  kept,
  archiveMissing,
  stopped,
  overview,
  plan,
  phone,
}: {
  gap: string | null;
  kept: ReturnType<typeof readyHistory> | undefined;
  archiveMissing: boolean;
  stopped: boolean;
  overview: RunMetricOverview | null;
  plan: RunPlan;
  phone: boolean;
}) {
  const figures = kept ? liveFigures({ ...kept.samples.at(-1)!, subset: kept.subset }, plan) : null;
  if (figures?.endpoints.some((row) => row.p95 !== null || (row.requests ?? 0) > 0))
    return (
      <div id="result-endpoints" className="result-section">
        <Endpoints figures={figures} recovered />
      </div>
    );
  if (archiveMissing)
    return (
      <p className="result-muted">
        {stopped ? 'Endpoint detail requires' : 'Charts and endpoint detail require'} a verified metrics archive.
        Diagnostics and published artifacts remain available below.
      </p>
    );
  return (
    <>
      {gap && <p className="result-muted">{gap}</p>}
      <ResultEndpoints overview={overview} requests={plan.requests} phone={phone} />
    </>
  );
}

function RecoveredOverview({
  points,
  domain,
  ticks,
  hover,
  phone,
}: {
  points: readonly LivePoint[];
  domain: readonly [number, number];
  ticks: readonly ChartTick[];
  hover: ChartHover;
  phone: boolean;
}) {
  const [metric, selectMetric] = useState<'p95' | 'rps'>('p95');
  const latency = metric === 'p95';
  return (
    <div className="live-whole">
      <header className="live-section-head">
        <h3>{latency ? 'Latency before the stop' : 'Requests before the stop'}</h3>
        <SegmentedFilter
          label="Recovered overview chart"
          value={metric}
          onChange={selectMetric}
          options={[
            { value: 'p95', label: 'p95' },
            { value: 'rps', label: 'Requests' },
          ]}
        />
      </header>
      <LiveChart
        {...hover}
        title={latency ? 'Recovered p95 latency' : 'Recovered requests a second'}
        tall={!phone}
        domain={domain}
        ticks={ticks}
        strictHoverRange
        xs={points.map((point) => point.t)}
        breaks={points.map((point) => point.gapBefore)}
        format={latency ? ms : whole}
        series={[
          {
            key: metric,
            label: latency ? 'p95' : 'requests',
            tone: 'amber',
            area: true,
            values: points.map((point) => point[metric]),
          },
        ]}
      />
    </div>
  );
}
