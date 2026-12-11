import type { EngineResult } from '@beetle/contracts';
import type { Run, RunMetricOverview } from '@beetle/contracts/api';
import { useTimeline } from '../timeline/useTimeline.js';
import { runCause } from './cause.js';
import type { Cause } from './cause.js';
import './cause.css';

export function CauseFacts({ cause, label }: { cause: Cause; label: string }) {
  return (
    <section className="result-cause" aria-label={label}>
      <p className="result-cause-lead">{cause.lead}</p>
      {cause.rows.length > 0 && (
        <dl className="result-cause-rows">
          {cause.rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.code ? <code>{row.value}</code> : row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/**
 * Why an errored or unjudged run ended as it did, ahead of the timeline. Shares the
 * timeline's scoped event query (same key), so it adds no read of its own.
 */
export function RunCause({
  run,
  result,
  overview,
  label = 'Cause',
}: {
  run: Run;
  result: EngineResult | null;
  overview: RunMetricOverview | null;
  label?: string;
}) {
  const timeline = useTimeline(run, true);
  const cause = runCause({ run, result, overview, evidence: timeline.data });
  return cause ? <CauseFacts cause={cause} label={label} /> : null;
}
