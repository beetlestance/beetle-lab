import { targetReading } from '@beetle/contracts/target-runtime';
import type { TargetMetricName, TargetRuntimeSample, TargetUnit } from '@beetle/contracts/target-runtime';
import { localClock } from '../../live/format.js';
import { targetValue } from '../../charts/target-format.js';

/** Plot box in viewBox units; the SVG stretches to the card width at a fixed CSS height. */
const LEFT = 0;
const RIGHT = 1000;
const TOP = 6;
const BOTTOM = 194;

type Phase = TargetRuntimeSample['phase'];
interface Plotted {
  readonly sample: TargetRuntimeSample;
  readonly value: number;
  readonly time: number;
}

export function TargetObservationChart({
  samples,
  metric,
  unit,
}: {
  samples: readonly TargetRuntimeSample[];
  metric: TargetMetricName;
  unit?: TargetUnit | undefined;
}) {
  const values = samples.map((sample) => targetReading(sample, metric));
  const times = samples.map((sample) => Date.parse(sample.observedAt));
  const measured = values.filter((value, index): value is number => value !== null && Number.isFinite(times[index]));
  if (measured.length === 0) return <NoReadings metric={metric} values={values} />;
  const finiteTimes = times.filter(Number.isFinite);
  const firstTime = Math.min(...finiteTimes);
  const lastTime = Math.max(...finiteTimes);
  const low = Math.min(0, ...measured);
  const high = Math.max(0, ...measured);
  // Halved operands keep the span finite for near-maximum readings.
  const span = high / 2 - low / 2;
  const x = (time: number) => LEFT + ((time - firstTime) / Math.max(1, lastTime - firstTime)) * (RIGHT - LEFT);
  const y = (value: number) => BOTTOM - (span === 0 ? 0 : (value / 2 - low / 2) / span) * (BOTTOM - TOP);
  const plotted = plottedPoints(samples, values, times);
  const label = (value: number) => targetValue(value, unit);
  return (
    <figure className="target-observation-chart" aria-label={`Target-reported ${metric}`}>
      <figcaption>
        <h3>Target-reported {metric}</h3>
      </figcaption>
      <TimestampNotice missing={finiteTimes.length < times.length} />
      <div className="target-observation-plot">
        <span className="target-observation-scale" data-edge="max" title={label(high).exact}>
          {label(high).text}
        </span>
        <svg
          viewBox={`0 0 ${RIGHT} 200`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Target-reported ${metric} observations over time`}
        >
          <line x1={LEFT} y1={TOP} x2={RIGHT} y2={TOP} className="target-observation-grid" />
          <line x1={LEFT} y1={y(0)} x2={RIGHT} y2={y(0)} className="target-observation-axis" />
          {linePaths(plotted, x, y).map((data, index) => (
            <path key={index} d={data} className="target-observation-line" />
          ))}
          {plotted.map(({ sample, value, time }, index) => (
            <line
              key={`${sample.observedAt}-${index}`}
              x1={x(time)}
              y1={y(value)}
              x2={x(time)}
              y2={y(value)}
              className="target-observation-dot"
            >
              <title>{`${sample.observedAt} · ${sample.phase} · target-reported ${metric}: ${label(value).exact}`}</title>
            </line>
          ))}
        </svg>
        <span className="target-observation-scale" data-edge="min" title={label(low).exact}>
          {label(low).text}
        </span>
        <span className="target-observation-times" aria-hidden="true">
          <span>{localClock(firstTime)}</span>
          <span>{localClock((firstTime + lastTime) / 2)}</span>
          <span>{localClock(lastTime)}</span>
        </span>
      </div>
    </figure>
  );
}

function plottedPoints(
  samples: readonly TargetRuntimeSample[],
  values: readonly (number | null)[],
  times: readonly number[],
): (Plotted & { readonly gap: boolean })[] {
  const points: (Plotted & { readonly gap: boolean })[] = [];
  let previous: { phase: Phase; time: number } | undefined;
  samples.forEach((sample, index) => {
    const value = values[index];
    const time = times[index];
    if (value == null || time === undefined || !Number.isFinite(time)) {
      previous = undefined;
      return;
    }
    const gap = previous === undefined || previous.phase !== sample.phase || time <= previous.time;
    points.push({ sample, value, time, gap });
    previous = { phase: sample.phase, time };
  });
  return points;
}

/** Paths split at missing readings, phase changes and non-increasing time; nothing is interpolated. */
function linePaths(
  points: readonly (Plotted & { readonly gap: boolean })[],
  x: (time: number) => number,
  y: (value: number) => number,
): string[] {
  const paths: string[] = [];
  for (const point of points) {
    const step = `${x(point.time)},${y(point.value)}`;
    if (point.gap || paths.length === 0) paths.push(`M${step}`);
    else paths[paths.length - 1] += ` L${step}`;
  }
  return paths;
}

function NoReadings({ metric, values }: { metric: TargetMetricName; values: readonly (number | null)[] }) {
  return (
    <section aria-label={`Target-reported ${metric}`}>
      <h3>Target-reported {metric}</h3>
      <p role="status">
        {values.some((value) => value !== null)
          ? 'Readings have no plottable observation timestamps.'
          : 'No readings available for this metric.'}
      </p>
    </section>
  );
}
function TimestampNotice({ missing }: { missing: boolean }) {
  return missing ? (
    <p role="status">Some observation timestamps cannot be plotted; raw values remain in the observation table.</p>
  ) : null;
}
