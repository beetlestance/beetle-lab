import type { TargetMetricName, TargetRuntimeSample, TargetUnit } from '@beetle/contracts/target-runtime';
import { exact, localDateTime } from '../live/format.js';

/** Every retained observation with its exact source value; times are local with ISO kept in the title. */
export function TargetObservationTable({
  samples,
  metric,
  unit,
}: {
  samples: readonly TargetRuntimeSample[];
  metric: TargetMetricName;
  unit: TargetUnit | undefined;
}) {
  return (
    <details className="target-observation-table">
      <summary>Target observations</summary>
      <div className="metric-table" tabIndex={0} role="region" aria-label="Target observation samples">
        <table>
          <thead>
            <tr>
              <th scope="col">Observed at (local)</th>
              <th scope="col">Phase</th>
              <th scope="col">Status</th>
              <th scope="col" className="target-number">
                {metric}
                {unit ? ` (${unit})` : ''}
              </th>
              <th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((sample, index) => {
              const value = sample.values[metric];
              return (
                <tr key={index}>
                  <td>
                    <time dateTime={sample.observedAt} title={sample.observedAt}>
                      {localDateTime(sample.observedAt)}
                    </time>
                  </td>
                  <td>{sample.phase}</td>
                  <td>{sample.status}</td>
                  <td className="target-number">{value == null ? 'Unavailable' : exact(value)}</td>
                  <td>{sample.reason ?? 'None reported'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
