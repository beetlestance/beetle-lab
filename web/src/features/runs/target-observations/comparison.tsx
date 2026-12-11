import type { TargetUnit } from '@beetle/contracts/target-runtime';
import { signedTargetValue, targetValue } from '../charts/target-format.js';
import type { TargetValueText } from '../charts/target-format.js';
import type { observationSummary } from './summary.js';

function Value({ value }: { value: TargetValueText | null }) {
  return <dd title={value?.exact}>{value === null ? 'Unavailable' : value.text}</dd>;
}

function signedPercent(percent: number | null): string {
  if (percent === null) return 'Unavailable';
  const sign = percent > 0 ? '+' : percent < 0 ? '−' : '';
  return `${sign}${Math.abs(percent).toFixed(1)}%`;
}

export function TargetPointComparison({
  summary,
  unit,
}: {
  summary: ReturnType<typeof observationSummary>;
  unit?: TargetUnit | undefined;
}) {
  const shown = (value: number | null) => (value === null ? null : targetValue(value, unit));
  return (
    <>
      {(!summary.clockOrdered || !summary.phaseOrdered) && (
        <p role="status">Observation times or phases are inconsistent; comparisons are unavailable.</p>
      )}
      <dl className="run-facts target-points" aria-label="Target point comparison">
        <div>
          <dt>Before point</dt>
          <Value value={shown(summary.baseline)} />
        </div>
        <div>
          <dt>Observed during peak</dt>
          <Value value={shown(summary.peak)} />
        </div>
        <div>
          <dt>Last after point</dt>
          <Value value={shown(summary.final)} />
        </div>
        <div>
          <dt>After minus before</dt>
          <Value value={summary.delta === null ? null : signedTargetValue(summary.delta, unit)} />
        </div>
        <div>
          <dt>Change from before</dt>
          <dd>{signedPercent(summary.percent)}</dd>
        </div>
      </dl>
      <p className="target-note">Before is one observation, not a steady baseline. Field names are as reported.</p>
      {summary.final === null && <p>No usable last after point was recorded; cooldown recovery is unknown.</p>}
      {summary.investigateMemory && (
        <p>
          The last after point remains above the before point. Treat this as a follow-up signal; repeatable baselines
          are needed to assess a leak.
        </p>
      )}
    </>
  );
}
