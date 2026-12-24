import { PhoneHistorySummary } from './PhoneSummary.js';
import type { EngineResult } from '@beetle/contracts';
import type { Run, RunHistorySummary, Suite, SuiteRevision } from '@beetle/contracts/api';
import { Link } from 'react-router-dom';
import { routes } from '../../../app/routes.js';
import { useSessionAccess } from '../../../app/session.js';
import { ThresholdReading } from './ThresholdReading.js';
import type { PlanRule } from '../live/plan.js';
import { buttonClass } from '../../../components/Button.js';
import {
  formatLatency,
  formatDuration,
  formatNumber,
  formatPercent,
  formatTime,
  shortId,
} from '../../run-results/format.js';
import { summaryStatus } from '../HistorySummaryCells.js';
import type { Variant } from './headline.js';

/** Whole-run tiles from the run's stored history summary; unknown values are left out. */
export function SummaryTiles({
  summary,
  status,
  phone = false,
}: {
  summary: RunHistorySummary | null;
  status: string;
  phone?: boolean;
}) {
  if (status === 'loading') return <p className="result-muted">Loading whole-run figures…</p>;
  if (!summary)
    return (
      <p className="result-muted">
        {status === 'error' ? 'Whole-run figures could not be loaded.' : 'No whole-run figures were recorded.'}
      </p>
    );
  const note = summaryStatus(summary);
  if (phone) return <PhoneHistorySummary summary={summary} note={note} />;
  const tiles = [
    { value: formatNumber(summary.requestsPerSecond, 'integer'), label: 'a second on average' },
    { value: formatLatency(summary.httpP95?.estimate), label: 'p95, histogram estimate' },
    {
      value: formatPercent(summary.httpFailureRatio),
      label:
        summary.httpSamples === null
          ? 'of requests failed'
          : `failed of ${formatNumber(summary.httpSamples, 'integer')} requests`,
    },
    { value: formatNumber(summary.requestCount, 'integer'), label: 'requests' },
    { value: formatDuration(summary.testDurationMs), label: 'test length' },
  ].filter((tile) => tile.value !== null);
  return (
    <>
      {tiles.length > 0 ? (
        <dl className="result-tiles">
          {tiles.map((tile) => (
            <div key={tile.label}>
              <dt>{tile.label}</dt>
              <dd>{tile.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="result-muted">Whole-run figures are not available.</p>
      )}
      {note && <p className="result-muted">Figures: {note.toLowerCase()}.</p>}
    </>
  );
}

const stoppedEarly: readonly Variant[] = ['cancelled', 'out-of-memory', 'output-full', 'errored'];
export function Thresholds({
  result,
  status,
  variant,
  rules = [],
}: {
  result: EngineResult | null;
  status: string;
  variant: Variant;
  rules?: readonly PlanRule[];
}) {
  if (!result)
    return (
      <p className="result-muted">
        {status === 'loading'
          ? 'Loading thresholds…'
          : status === 'error'
            ? 'Thresholds could not be loaded.'
            : 'No engine result was published, so thresholds are unavailable.'}
      </p>
    );
  const assertions = result.requiredAssertions;
  const stopped = stoppedEarly.includes(variant);
  return (
    <>
      {stopped && (
        <p className="result-muted">The run stopped early. These are the engine's readings on a partial run.</p>
      )}
      {result.thresholds.length === 0 ? (
        <p className="result-muted">No thresholds were declared.</p>
      ) : (
        <ul className="result-native-thresholds" aria-label="Thresholds">
          {result.thresholds.map((threshold, index) => (
            <ThresholdReading
              key={`${threshold.id}/${index}`}
              threshold={threshold}
              rules={rules}
              unjudged={stopped || variant === 'incomplete'}
            />
          ))}
        </ul>
      )}
      <p className="result-muted">
        {assertions.passed} of {assertions.required} required checks passed
        {assertions.failed ? `, ${assertions.failed} failed` : ''}
        {assertions.unknown ? `, ${assertions.unknown} unknown` : ''}. Evidence is {result.completeness}.
      </p>
    </>
  );
}

/** "Revision 3 of checkout, the latest": what is known of the revision this run used. */
function revisionTitle(run: Run, suite: Suite | undefined, revision: SuiteRevision | undefined): string {
  const name = revision ? `Revision ${revision.ordinal}` : 'Saved revision';
  if (!suite) return name;
  const latest = suite.currentRevisionId?.toLowerCase() === run.revisionId.toLowerCase();
  return `${name} of ${suite.name}${latest ? ', the latest' : ''}`;
}

/** ", saved <time> by Meera: message" after the config digest; parts left out when unknown. */
function savedLine(revision: SuiteRevision): string {
  const by = revision.savedBy ? ` by ${revision.savedBy}` : '';
  const saved = revision.savedAt ? `, saved ${formatTime(revision.savedAt)}${by}` : '';
  return `${saved}${revision.message ? `: ${revision.message}` : ''}`;
}

export function ScriptVersion({
  run,
  suite,
  revision,
  failed,
}: {
  run: Run;
  suite: Suite | undefined;
  revision: SuiteRevision | undefined;
  failed: boolean;
}) {
  const { readOnly } = useSessionAccess();
  const { organizationId, workspaceId } = run.scope;
  const script = routes.suiteScriptFromRun(organizationId, workspaceId, run.suiteId, run.revisionId, run.id);
  return (
    <section className="result-card result-script" aria-labelledby="result-script-title">
      <h2 id="result-script-title">Script version</h2>
      <p>{revisionTitle(run, suite, revision)}</p>
      <p className="result-muted">
        Config <span className="number">{run.revisionDigest.slice(0, 8)}</span>
        {revision ? savedLine(revision) : ''}
      </p>
      {failed && <p className="result-muted">Revision details could not be loaded.</p>}
      {run.environment && (
        <p className="result-muted">
          Ran in {run.environment.name}. Export script above uses exactly what ran; View script shows the revision for
          the environment as it is now.
        </p>
      )}
      <p className="result-muted">
        Engine {run.engine.id} ({run.engine.profileId}), run <span className="number">{shortId(run.id)}</span>.
      </p>
      <div className="result-row">
        <Link className={buttonClass('secondary', 'sm')} to={script}>
          View script
        </Link>
        {!readOnly && !run.environment && (
          <Link className={buttonClass('secondary', 'sm')} to={script + '&export=script'}>
            Export script
          </Link>
        )}
      </div>
    </section>
  );
}
