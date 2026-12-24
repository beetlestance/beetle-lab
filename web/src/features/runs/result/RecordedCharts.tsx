import { historyEndText } from '@beetle/contracts/api';
import { useMemo, useState } from 'react';
import type { Run, RunChartHistory } from '@beetle/contracts/api';
import { Button } from '../../../components/Button.js';
import { SeriesPicker } from '../charts/SeriesPicker.js';
import {
  DEFAULT_SERIES,
  onlyP95,
  plotSeries,
  resolveSelection,
  selectionFormat,
  selectionLimit,
  selectionTitle,
  seriesOptions,
} from '../charts/series.js';
import type { SeriesOption } from '../charts/series.js';
import { MetricWindows } from '../charts/MetricWindows.js';
import { LiveChart } from '../live/LiveChart.js';
import { RunMetrics } from '../metrics/index.js';
import type { RunPlan } from '../live/plan.js';
import { recordedPlot, recordedBands, sourceClock } from './chart-model.js';
import type { ResultReads } from './useResultReads.js';
import '../live/live.css';
import './charts.css';
export function readyChartHistory(query: ResultReads['chartHistory']): RunChartHistory | null {
  return query.isSuccess && query.data.reason === null ? query.data : null;
}
export function useRecordedCharts(query: ResultReads['chartHistory'], totalMs: number | null, state: Run['state']) {
  const data = readyChartHistory(query);
  const plannedDurationMs = state === 'cancelled' || state === 'errored' ? totalMs : null;
  const plot = useMemo(() => (data ? recordedPlot(data, plannedDurationMs) : null), [data, plannedDurationMs]);
  const [hoverT, onHover] = useState<number | null>(null);
  return { data, plot, hover: { hoverT, onHover }, query };
}
type View = ReturnType<typeof useRecordedCharts>;
export function RecordedWhole({
  view,
  p95Limit,
  plan,
  phone = false,
}: {
  view: View;
  p95Limit: number | null;
  plan: RunPlan;
  phone?: boolean;
}) {
  const [keys, setKeys] = useState<readonly string[]>([DEFAULT_SERIES]);
  const { data, plot, query } = view;
  const options = useMemo(() => seriesOptions(plot?.points ?? []), [plot]);
  const selected = resolveSelection(keys, options);
  return (
    <section id="result-whole" className="result-section" aria-label="The whole run">
      {query.isPending ? (
        <p role="status">Reading recorded chart history…</p>
      ) : !data || !plot ? (
        <ChartUnavailable query={query} />
      ) : plot.points.length === 0 ? (
        <p role="status">No recorded source windows.</p>
      ) : (
        <>
          <div className="live-whole">
            <header className="live-section-head">
              <h2>{phone ? `${selectionTitle(selected)}, whole run` : 'The whole run'}</h2>
              <SeriesPicker
                label="Recorded whole-run chart series"
                options={options}
                selected={selected}
                onChange={setKeys}
                note="Recorded history keeps run totals; endpoint and checks series are live only."
              />
            </header>
            <WholeChart view={view} selected={selected} p95Limit={p95Limit} plan={plan} phone={phone} />
          </div>
          {plot.lastWindowBeforePlanEnd !== null && (
            <p className="result-muted">
              Last recorded window at {sourceClock(plot.lastWindowBeforePlanEnd)} · Planned end at{' '}
              {sourceClock(plot.domain[1])}.
            </p>
          )}
          <Coverage data={data} phone={phone} />
        </>
      )}
    </section>
  );
}
function WholeChart({
  view,
  selected,
  p95Limit,
  plan,
  phone,
}: {
  view: View;
  selected: readonly SeriesOption[];
  p95Limit: number | null;
  plan: RunPlan;
  phone: boolean;
}) {
  const plot = view.plot!;
  return (
    <LiveChart
      {...view.hover}
      title={recordedTitle(selected)}
      tall={!phone}
      className={phone ? 'result-whole-compact' : undefined}
      xs={plot.points.map((point) => point.t)}
      breaks={plot.points.map((point) => point.gapBefore)}
      domain={plot.domain}
      strictHoverRange={plot.lastWindowBeforePlanEnd !== null}
      ticks={phone ? plot.ticks.filter((_, index) => index % 2 === 0) : plot.ticks}
      bands={phone ? undefined : recordedBands(plan, plot.domain)}
      series={plotSeries(selected, plot.points)}
      format={selectionFormat(selected)}
      limit={selectionLimit(selected, p95Limit)}
      tightLimitScale={phone && onlyP95(selected)}
    />
  );
}
/** Recorded latencies are histogram estimates; request series count one-second windows. */
function recordedTitle(selected: readonly SeriesOption[]): string {
  if (selected.length === 1 && selected[0]!.key === 'rps') return 'Recorded requests per one-second window';
  const names = selected.map((option) => option.label.toLowerCase()).join(', ');
  return selected[0]?.unit === 'latency'
    ? `Recorded ${names}, histogram estimates`
    : `Recorded ${names} per one-second window`;
}
export function RecordedMetrics({ view, p95Limit }: { view: View; p95Limit: number | null }) {
  const plot = view.plot;
  if (!plot || plot.points.length === 0) return null;
  return (
    <section id="result-charts" aria-label="Requests and virtual users">
      <MetricWindows
        points={plot.points}
        domain={plot.domain}
        ticks={plot.ticks}
        hover={view.hover}
        p95Limit={p95Limit}
        strictHoverRange={plot.lastWindowBeforePlanEnd !== null}
      />
    </section>
  );
}
export function AdvancedMetrics({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="result-advanced-metrics" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Browse individual recorded metrics</summary>
      {open && <RunMetrics run={run} terminal />}
    </details>
  );
}
function Coverage({ data, phone }: { data: RunChartHistory; phone: boolean }) {
  const text = (
    <p className="result-muted">
      {data.points.length} of {data.windows} recorded windows shown
      {data.sampled ? ' · sampled with first and last retained' : ''}. Latencies are histogram estimates; breaks mark
      missing source time. The axis follows the native measurement marker.
      {data.source &&
        !data.source.coverage.complete &&
        ` ${historyEndText(data.source.coverage) ?? 'Source-window coverage is partial.'}`}
    </p>
  );
  return phone ? (
    <details className="result-chart-coverage">
      <summary>
        {data.points.length} of {data.windows} windows{data.sampled ? ' · sampled' : ''}
        {data.source &&
          !data.source.coverage.complete &&
          (historyEndText(data.source.coverage) ? ' · cut' : ' · partial source')}
      </summary>
      {text}
    </details>
  ) : (
    text
  );
}
function ChartUnavailable({ query }: { query: ResultReads['chartHistory'] }) {
  const reason = query.isError ? 'unavailable' : query.data?.reason;
  const text =
    reason === 'too_large'
      ? 'This recorded history is larger than the chart view supports. Browse individual metrics below.'
      : reason === 'pending'
        ? 'Chart publication is pending.'
        : reason === 'not_recorded'
          ? 'No chart history was recorded.'
          : reason === 'unsupported_format'
            ? 'This recorded history format is not supported.'
            : 'Recorded chart history could not be loaded.';
  return (
    <div>
      <p role={query.isError ? 'alert' : 'status'}>{text}</p>
      {(reason === 'unavailable' || reason === 'pending') && (
        <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch({ cancelRefetch: false })}>
          Retry recorded charts
        </Button>
      )}
    </div>
  );
}
