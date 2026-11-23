import { useId, useState } from 'react';
import type { Artifact } from '@beetle/contracts';
import type { RunArtifactParams } from '@beetle/contracts/api';
import type { K6WarningArtifact } from '@beetle/contracts/k6-warnings';
import { useApi } from '../../../app/api.js';
import { useArtifactReport } from '../../../lib/use-artifact-report.js';
import { planningWithMedian } from '../load-advice/model.js';
import { warningReads } from './read.js';
import '../result/cause.css';
export function RunWarnings({
  params,
  artifact,
  cleanExit = false,
}: {
  params: RunArtifactParams;
  artifact: Artifact;
  cleanExit?: boolean;
}) {
  const { state, retry } = useArtifactReport({ params, artifact }, warningReads, useApi());
  return (
    <section aria-label="Native warnings">
      <h3>Warnings</h3>
      {state.status === 'loading' && <p role="status">Loading warning evidence…</p>}
      {state.status === 'error' && (
        <>
          <p role="alert">Warning evidence could not be verified.</p>
          <button onClick={retry}>Reload warnings</button>
        </>
      )}
      {state.status === 'ready' && <WarningSummary key={artifact.sha256} report={state.value} cleanExit={cleanExit} />}
    </section>
  );
}
type Native = K6WarningArtifact['native'];
const counted = [
  ['Insufficient VUs', 'insufficientVus'],
  ['High cardinality', 'highCardinality'],
  ['Maximum duration', 'maxDuration'],
  ['Other warnings', 'otherWarnings'],
  ['Discarded segments', 'discardedSegments'],
] as const;
const total = (native: Native) => counted.reduce((sum, [, key]) => sum + native[key], 0);

function warningLead(native: Native, cleanExit: boolean): string {
  const records = total(native);
  if (records > 0) return `k6 logged ${records} warning record${records === 1 ? '' : 's'}.`;
  if (native.coverage !== 'complete') return 'No warnings were captured, but capture was partial.';
  return cleanExit ? 'No warnings. k6 exited cleanly.' : 'No warnings recorded.';
}

/** Lead line first, then one row per warning class; zero rows stay visible so silence is explicit. */
export function WarningSummary({ report, cleanExit = false }: { report: K6WarningArtifact; cleanExit?: boolean }) {
  const { native } = report;
  return (
    <>
      <p className="result-cause-lead">{warningLead(native, cleanExit)}</p>
      <dl className="result-cause-rows">
        {counted.map(([label, key]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{native[key]}</dd>
          </div>
        ))}
        <div>
          <dt>Capture</dt>
          <dd>
            <code>{native.coverage}</code>
          </dd>
        </div>
      </dl>
      <p className="result-muted">Counts are observed log records, not unique incidents or dropped iterations.</p>
      {native.coverage === 'partial' && (
        <p className="result-muted">Missing or unclassified diagnostics may hide additional warnings.</p>
      )}
      <ConfiguredGuidance report={report} />
    </>
  );
}
function ConfiguredGuidance({ report }: { report: K6WarningArtifact }) {
  const [headroom, setHeadroom] = useState('20');
  const id = useId();
  const { arrival } = report.configuration;
  const median = report.iteration;
  if (!arrival || !median)
    return (
      <p className="result-muted">
        Configured VU guidance requires one arrival scenario and a complete global iteration-duration distribution.
      </p>
    );
  const plan = planningWithMedian(
    median,
    arrival.peakIterationsPerSecond,
    headroom.trim() === '' ? NaN : Number(headroom),
  );
  return (
    <>
      <h3>Configured arrival guidance</h3>
      <p>
        Configured peak: {arrival.peakIterationsPerSecond} iterations/s. Preallocated VUs: {arrival.preAllocatedVUs};
        maximum: {arrival.maxVUs}.
      </p>
      {arrival.executor !== 'constant-arrival-rate' && (
        <p>Ramping/discovery guidance assumes the configured peak rate, not the measured average.</p>
      )}
      <p>
        Completed iteration median: {median.estimate} ms (histogram bounds {median.lower}–{median.upper} ms;{' '}
        {median.count} samples).
      </p>
      <label htmlFor={id}>Headroom (%)</label>
      <input
        id={id}
        type="number"
        min="0"
        max="500"
        value={headroom}
        onChange={(event) => setHeadroom(event.target.value)}
      />
      {plan.status === 'ready' ? (
        <p>
          Planning estimate: {plan.vus} VUs.{' '}
          {plan.vus > arrival.maxVUs ? 'Above configured maximum.' : 'Within configured maximum.'}
        </p>
      ) : (
        <p>Enter valid headroom from 0 to 500; the estimate must fit a safe integer.</p>
      )}
      <p>
        This heuristic excludes unscheduled and interrupted work. It does not establish machine capacity or change your
        configuration.
      </p>
    </>
  );
}
