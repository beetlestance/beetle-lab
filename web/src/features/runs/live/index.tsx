import { EarlyArt, EarlyMeter, EarlyMetricsSkeleton } from './EarlyState.js';
import { RunResultView } from '../result/index.js';
import { useHistoryBootstrap } from '../live-history/index.js';
import type { BootstrapState } from '../live-history/index.js';
import { Banner } from '../../../components/Banner.js';
import { Button } from '../../../components/Button.js';
import { useMemo, useState } from 'react';
import type { Run, Suite, SuiteRevision } from '@beetle/contracts/api';
import type { RunSnapshotProps } from '../RunSnapshot.js';
import { RunReads } from '../RunReads.js';
import { EndedBanner } from './Banners.js';
import { WholeRun, MetricsGrid, TargetRuntime, chartDomain } from './Charts.js';
import { headlineOf, sentenceOf, statusOf, isEarlyPhase, isStoppingPhase, reconnectSentence } from './copy.js';
import type { Phase } from './copy.js';
import { useSessionAccess } from '../../../app/session.js';
import { useRevision, useSuite, usePhaseReads } from './data.js';
import type { QueueRead, PhaseReads } from './data.js';
import { RestoredBanner, ScriptPicker } from './Extras.js';
import { LiveFeed } from './Feed.js';
import { clock, pauseNote, shortId } from './format.js';
import { provisionalSnapshot } from './provisional-download.js';
import { LiveHeader, LiveCancelButton } from './Header.js';
import type { Cancellation } from './Header.js';
import type { LiveHistory } from './history.js';
import type { LiveFigures, RuleReading } from './model.js';
import { Starting, Waiting, queueSentence } from './Phases.js';
import { loadEndMs, readPlan, stageAt, type RunPlan } from './plan.js';
import { Progress } from './Progress.js';
import { Finalizing } from './Finalizing.js';
import { positions, useLiveStream } from './stream.js';
import type { LiveStream } from './stream.js';
import { Thresholds } from './Tables.js';
import { LiveEndpoints, OlderEndpoints } from './LiveEndpoints.js';
import { useEngineStop } from './useEngineStop.js';
import type { EngineStop } from '../engine-stop.js';
import { engineStopSentence, engineStopTitle } from '../engine-stop.js';
import './live.css';
import './responsive.css';

export type LiveRunViewProps = RunSnapshotProps & {
  /** Hands off to the result view (remounts and re-reads). Call only for a terminal run. */
  showResult: () => void;
  /**
   * RunDetail's cancellation owner. When given, Cancel run lives in this header;
   * when omitted, RunDetail's own cancellation section stays the only control.
   */
  cancel?: Cancellation | undefined;
};

/**
 * Live run view (Penpot "Live run" boards) for a nonterminal run: waiting,
 * starting, running, paused, reconnecting, cancelling and finalizing. A run that
 * ends while watched keeps its last live figures here with an "Open result"
 * hand-off. The live download menu offers provisional snapshots.
 */
export function LiveRunView(props: LiveRunViewProps) {
  const { scope, runId, run } = props;
  const { readOnly } = useSessionAccess();
  if (readOnly) return <RunResultView {...props} />;
  return (
    <RunReads key={`${scope.organizationId}/${scope.workspaceId}/${runId}/${run.activeAttemptId}`}>
      <LiveRun {...props} />
    </RunReads>
  );
}

const ruleLimit = (plan: RunPlan, metric: string, stat: string) =>
  plan.rules.find((r) => r.metric === metric && r.stat === stat)?.value ?? null;

type Positions = ReturnType<typeof positions>;

function LiveRun({ run, scope, runId, showResult, cancel }: LiveRunViewProps) {
  const revision = useRevision(run);
  const suite = useSuite(run);
  const plan = useMemo(() => readPlan(revision.data?.config), [revision.data]);
  const stream = useLiveStream(run, cancel?.accepted === true, plan, !revision.isPending);
  const bootstrap = useHistoryBootstrap(
    { organizationId: scope.organizationId, workspaceId: scope.workspaceId, runId, attemptId: run.activeAttemptId },
    stream.historyTrigger,
    stream.historyEnabled,
    stream.acceptHistory,
  );
  const phaseReads = usePhaseReads(run, stream.phase === 'starting', stream.phase === 'waiting');
  const [picker, setPicker] = useState(false);
  const at = positions(run, stream);
  const stop = useEngineStop(run, stream.phase === 'running' && (stream.stalled || stream.collecting));
  return (
    <div className={`live-run${isEarlyPhase(stream.phase) ? ' is-early' : ''}`}>
      <RestoredBanner />
      <LiveFeed
        key={stream.feedKey}
        run={run}
        scope={scope}
        runId={runId}
        enabled={stream.feedEnabled}
        onState={stream.onState}
      />
      <RunHeader
        run={run}
        plan={plan}
        stream={stream}
        at={at}
        revision={revision.data}
        suite={suite.data}
        queue={phaseReads.queue}
        stop={stop}
        cancel={cancel}
        onScript={() => setPicker(true)}
      />
      <RevisionProblem revision={revision} />
      {picker && (
        <ScriptPicker
          run={run}
          suite={suite.isError ? undefined : suite.data}
          runRevision={revision.data}
          onClose={() => setPicker(false)}
        />
      )}
      {isEarlyPhase(stream.phase) && <EarlyArt />}
      <EndedBanner run={run} requests={plan.requests} showResult={showResult} />
      {isStoppingPhase(stream.phase) && (
        <Finalizing
          run={run}
          plan={plan}
          figures={stream.figures}
          lastT={at.stoppedAtMs}
          visible={stream.phase === 'finalizing'}
        />
      )}
      <PhaseBody phase={stream.phase} run={run} revision={revision.data} cancel={cancel} reads={phaseReads} />
      {isEarlyPhase(stream.phase) && <EarlyMetricsSkeleton />}
      <LiveBoard plan={plan} stream={stream} at={at} bootstrap={bootstrap} />
    </div>
  );
}

function RevisionProblem({ revision }: { revision: ReturnType<typeof useRevision> }) {
  if (!revision.isError) return null;
  return (
    <Banner
      tone="danger"
      title="Saved revision unavailable"
      actions={
        <Button
          size="sm"
          disabled={revision.isFetching}
          onClick={() => void revision.refetch({ cancelRefetch: false })}
        >
          Retry revision
        </Button>
      }
    >
      {revision.data
        ? 'Last verified revision details are kept.'
        : 'Configuration details cannot be verified. Live measurements remain bound to this attempt.'}
    </Banner>
  );
}

function RunHeader(props: {
  run: Run;
  plan: RunPlan;
  stream: LiveStream;
  at: Positions;
  revision: SuiteRevision | undefined;
  suite: Suite | undefined;
  queue: QueueRead;
  stop: EngineStop | null;
  cancel: Cancellation | undefined;
  onScript: () => void;
}) {
  const { run, stream } = props;
  const session = useSessionAccess();
  const suiteName = props.suite?.name ?? null;
  return (
    <LiveHeader
      early={isEarlyPhase(stream.phase)}
      run={run}
      suiteName={suiteName}
      revisionOrdinal={props.revision?.ordinal ?? null}
      {...headerText(props, suiteName)}
      stream={
        stream.streaming && !stream.finished && !stream.cooling && stream.latest
          ? { paused: stream.paused, toggle: stream.togglePause }
          : null
      }
      cancel={props.cancel}
      readOnly={session.readOnly}
      snapshot={provisionalSnapshot(run.id, stream.latest, stream.history)}
      onScript={props.onScript}
    />
  );
}

function headerText(props: Parameters<typeof RunHeader>[0], suiteName: string | null) {
  const { run, plan, stream, at } = props;
  const stopped = stoppedHeader(props.stop, at);
  if (stopped) return stopped;
  const reconnect = reconnectHeader(stream, at, plan);
  if (reconnect) return reconnect;
  const collecting = collectingHeader(stream, plan);
  if (collecting) return collecting;
  const elapsed = stream.paused ? at.stoppedAtMs : at.elapsedMs;
  const stage = elapsed === null ? null : stageAt(plan, elapsed);
  return {
    headline: headlineOf(stream.phase, suiteName ?? `Run ${shortId(run.id)}`, stage, run),
    sentence: headerSentence(run, stream, at, plan, props.queue),
    status: { ...statusOf(stream.phase, run), note: pauseNote(stream.paused, at.stoppedAtMs) },
  };
}

/** The engine stopped mid-run: say so and why instead of waiting on a reconnect. */
function stoppedHeader(stop: EngineStop | null, at: Positions) {
  if (!stop) return null;
  const lastUpdate = at.stoppedAtMs === null ? '' : ` The figures below end at ${clock(at.stoppedAtMs)}.`;
  return {
    headline: engineStopTitle(stop),
    sentence: `${engineStopSentence(stop)}${lastUpdate}`,
    status: { label: 'Engine stopped', tone: 'fail' as const },
  };
}

function reconnectHeader(stream: LiveStream, at: Positions, plan: RunPlan) {
  if (stream.phase !== 'running' || !stream.stalled || !stream.latest) return null;
  const seconds = Math.max(0, Math.round((stream.now - stream.latest.receivedWall) / 1000));
  const lastUpdate = at.stoppedAtMs === null ? 'the last received window' : clock(at.stoppedAtMs);
  return {
    headline: `No word from the agent for ${seconds} s`,
    sentence: reconnectSentence(lastUpdate, plan.cooldownMs),
    status: { label: 'Reconnecting', tone: 'warn' as const },
    retryStream: stream.retry,
  };
}

/** After the planned length, a quiet feed means k6 finished sending; say what happens next. */
function collectingHeader(stream: LiveStream, plan: RunPlan) {
  if (stream.phase !== 'running' || !stream.collecting) return null;
  const cooldown = plan.cooldownMs
    ? `The target is sampled for ${Math.round(plan.cooldownMs / 1000)} s after the load, then the results are sealed.`
    : 'The results are sealed once the agent finishes collecting.';
  if (stream.finished)
    return {
      headline: 'Run finished: collecting results',
      sentence: `k6 has exited. The figures below are its last live window. ${cooldown}`,
      status: { label: 'Collecting', tone: 'running' as const },
    };
  if (stream.cooling)
    return {
      headline: plan.cooldownMs ? 'Load finished: cooling down' : 'Load finished: collecting results',
      sentence: `k6 sends no more load. The figures below are its last live window. ${cooldown}`,
      status: { label: plan.cooldownMs ? 'Cooling down' : 'Collecting', tone: 'running' as const },
    };
  const planned = loadEndMs(plan);
  if (planned === null) return null;
  return {
    headline: 'Load plan finished',
    sentence: `The planned ${clock(planned)} of load has elapsed, so k6 has stopped sending live figures. ${cooldown}`,
    status: { label: 'Collecting', tone: 'running' as const },
  };
}

function headerSentence(run: Run, stream: LiveStream, at: Positions, plan: RunPlan, queue: QueueRead) {
  if (stream.phase === 'waiting')
    return queueSentence(queue.isError ? undefined : queue.data, run.executionPolicy.mode);
  return sentenceOf(stream.phase, stream.readings, at.stoppedAtMs, plan, run);
}

/** The figures board, once a frame has arrived; dimmed whenever it is not the current running window. */
function LiveBoard({
  plan,
  stream,
  at,
  bootstrap,
}: {
  plan: RunPlan;
  stream: LiveStream;
  at: Positions;
  bootstrap: BootstrapState;
}) {
  const { figures, phase } = stream;
  if (!figures) return null;
  const elapsed = boardElapsed(stream, at);
  const lastUpdate = stream.stalled ? { elapsed: at.stoppedAtMs } : undefined;
  return (
    <Board
      plan={plan}
      figures={figures}
      history={stream.history}
      bootstrap={bootstrap}
      historyEnabled={stream.historyEnabled}
      finalizing={phase === 'finalizing'}
      readings={stream.readings}
      elapsedMs={lastUpdate ? lastUpdate.elapsed : elapsed}
      lastUpdate={lastUpdate}
      origin={at.origin}
      p95Limit={ruleLimit(plan, 'http_req_duration', 'p95')}
      failedLimit={ruleLimit(plan, 'http_req_failed', 'rate')}
      paused={stream.paused}
      stale={stream.stalled || stream.collecting || stream.paused || phase !== 'running'}
    />
  );
}

/** Where the progress bar stands: frozen at the last window when paused or collecting. */
function boardElapsed(stream: LiveStream, at: Positions): number | null {
  if (stream.paused || stream.collecting) return at.stoppedAtMs;
  return stream.phase === 'running' || stream.phase === 'cancelling' ? at.elapsedMs : at.lastT;
}

function PhaseBody({
  phase,
  run,
  revision,
  cancel,
  reads,
}: {
  phase: Phase;
  reads: PhaseReads;
  run: Run;
  revision: SuiteRevision | undefined;
  cancel: Cancellation | undefined;
}) {
  const session = useSessionAccess();
  if (phase !== 'waiting' && phase !== 'starting') return null;
  return (
    <div className="live-early-body">
      <EarlyMeter />
      {phase === 'waiting' ? (
        <Waiting run={run} revision={revision} query={reads.queue} />
      ) : (
        <Starting run={run} revision={revision} engineVersion={reads.engineVersion} />
      )}
      <div className="live-early-actions">
        <LiveCancelButton run={run} cancel={cancel} readOnly={session.readOnly} early />
      </div>
    </div>
  );
}

function Board(props: {
  plan: RunPlan;
  finalizing: boolean;
  figures: LiveFigures;
  history: LiveHistory;
  bootstrap: BootstrapState;
  historyEnabled: boolean;
  readings: RuleReading[];
  elapsedMs: number | null;
  lastUpdate?: { elapsed: number | null } | undefined;
  origin: number | null;
  p95Limit: number | null;
  failedLimit: number | null;
  paused: boolean;
  stale: boolean;
}) {
  const domain = chartDomain(props.history, props.plan);
  const [hoverT, onHover] = useState<number | null>(null);
  const hover = { hoverT, onHover };
  return (
    <div
      className={`live-board${props.stale ? ' is-stale' : ''}`}
      data-paused={props.paused || undefined}
      data-reconnecting={props.lastUpdate !== undefined || undefined}
    >
      {!props.finalizing && (
        <Progress
          plan={props.plan}
          elapsedMs={props.elapsedMs}
          originMs={props.origin}
          stalled={props.lastUpdate !== undefined}
          figures={props.figures}
          p95Limit={props.p95Limit}
          failedLimit={props.failedLimit}
        />
      )}
      <div className="live-overview">
        <WholeRun
          history={props.history}
          hover={hover}
          bootstrap={props.bootstrap}
          historyEnabled={props.historyEnabled}
          plan={props.plan}
          domain={domain}
          p95Limit={props.p95Limit}
          slowest={props.figures.p95?.slowest ?? false}
        />
        <div className="live-split">
          <Thresholds readings={props.readings} lastUpdate={props.lastUpdate} />
          {!props.history.endpointTotals && <OlderEndpoints figures={props.figures} />}
        </div>
        <LiveEndpoints history={props.history} plan={props.plan} domain={domain} />
      </div>
      <MetricsGrid history={props.history} domain={domain} hover={hover} />
      <TargetRuntime
        history={props.history}
        domain={domain}
        origin={props.plan.targetOrigin}
        hover={hover}
        units={props.plan.targetUnits}
      />
    </div>
  );
}
