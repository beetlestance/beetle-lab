import { useId, useState } from 'react';
import type { Artifact } from '@beetle/contracts';
import type { RunArtifactParams } from '@beetle/contracts/api';
import { targetMetricNames, targetReading } from '@beetle/contracts/target-runtime';
import type { TargetMetricName, TargetRuntimeReport } from '@beetle/contracts/target-runtime';
import { useTargetReport } from './useReport.js';
import type { TargetReportReads } from './read.js';
import { TargetPointComparison } from './comparison.js';
import { observationSummary } from './summary.js';
import { TargetObservationChart } from './chart/index.js';
import { TargetObservationTable } from './table.js';
import { Button } from '../../../components/Button.js';
import './target.css';
export function RunTargetObservations({
  params,
  artifact,
  reads,
}: {
  params: RunArtifactParams;
  artifact: Artifact;
  reads?: Pick<TargetReportReads, 'read'>;
}) {
  const heading = useId();
  const { state, retry } = useTargetReport({ params, artifact }, reads);
  return (
    <section className="target-observations" aria-labelledby={heading}>
      <header className="section-header">
        <div>
          <h2 id={heading}>Target-reported runtime</h2>
          <p>Point observations from the target endpoint, separate from engine resource measurements.</p>
        </div>
        <button disabled={state.status === 'loading'} onClick={retry}>
          Reload target report
        </button>
      </header>
      {state.status === 'loading' && <p role="status">Loading target observations…</p>}
      {state.status === 'error' && (
        <p role="alert">Target observations could not be verified or loaded. Reload to retry.</p>
      )}
      {state.status === 'ready' && <TargetReportDetails key={artifact.sha256} report={state.report} />}
    </section>
  );
}
function initialMetric(report: TargetRuntimeReport): TargetMetricName {
  return (
    targetMetricNames.find((name) => report.samples.some((sample) => targetReading(sample, name) !== null)) ?? 'rss'
  );
}
/** Pure view of one verified report: toolbar, coverage facts, point comparison, chart and table. */
export function TargetReportDetails({ report, onReload }: { report: TargetRuntimeReport; onReload?: () => void }) {
  const [metric, setMetric] = useState<TargetMetricName>(() => initialMetric(report));
  const id = useId();
  const summary = observationSummary(report, metric);
  const unit = report.units?.[metric];
  return (
    <div className="target-details">
      <div className="target-toolbar">
        <label className="target-toolbar-field" htmlFor={id}>
          <span>Target metric</span>
          <select
            id={id}
            value={metric}
            onChange={(event) => {
              const next = targetMetricNames.find((name) => name === event.target.value);
              if (next) setMetric(next);
            }}
          >
            {targetMetricNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {onReload && (
          <Button size="sm" onClick={onReload}>
            Reload target report
          </Button>
        )}
      </div>
      <dl className="target-facts" aria-label="Target metric source">
        <div>
          <dt>Source unit</dt>
          <dd>{unit ?? 'Not declared; values are shown as reported'}</dd>
        </div>
        <div>
          <dt>Coverage</dt>
          <dd>
            {summary.known} of {report.samples.length} observations contain this metric · {report.missed} missed
          </dd>
        </div>
      </dl>
      {report.limited && <p role="status">Collection reached its limit; later target activity may be absent.</p>}
      <TargetPointComparison summary={summary} unit={unit} />
      <TargetObservationChart samples={report.samples} metric={metric} unit={unit} />
      <TargetObservationTable samples={report.samples} metric={metric} unit={unit} />
    </div>
  );
}
