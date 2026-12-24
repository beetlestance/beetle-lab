import { EngineStartLabel, EngineVersionNotice } from './EngineVersionNotice.js';
import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { Run, RunQueueStatus, SuiteRevision } from '@beetle/contracts/api';
import { routes } from '../../../app/routes.js';
import { Button } from '../../../components/Button.js';
import type { Row } from '../timeline/projection.js';
import { useTimeline } from '../timeline/useTimeline.js';
import type { QueueRead, EngineVersionRead } from './data.js';
import { shortId, wallTime } from './format.js';
import { formatBytes, runSize } from '../../run-results/format.js';

/** Queued: who holds the run slots and where this run stands (035 getRunQueue). */
export function Waiting({ run, revision, query }: { run: Run; revision: SuiteRevision | undefined; query: QueueRead }) {
  const queue = query.isError ? undefined : query.data;
  return (
    <section className="live-phase live-early-phase" aria-labelledby="live-phase">
      <h2 id="live-phase" className="sr-only">
        Waiting for capacity
      </h2>
      {query.isPending && <p role="status">Reading the run queue…</p>}
      {query.isError && (
        <p role="alert">
          The queue could not be read.{' '}
          <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch({ cancelRefetch: false })}>
            Retry
          </Button>
        </p>
      )}
      {queue && <QueueFacts run={run} queue={queue} revision={revision} />}
    </section>
  );
}

function slotsText(queue: RunQueueStatus): string {
  const slots = queue.slots.effective ?? queue.slots.configured;
  const all = queue.slots.used >= slots;
  if (all) {
    const lead = slots === 1 ? 'The run slot is' : slots === 2 ? 'Both run slots are' : `All ${slots} run slots are`;
    return `${lead} busy.`;
  }
  return `${queue.slots.used} of ${slots} run ${slots === 1 ? 'slot' : 'slots'} in use.`;
}

function positionText(queue: RunQueueStatus): string {
  if (queue.waiting === 'agent_admission') return 'Sent to the agent, waiting for it to admit the run.';
  if (queue.waiting === 'not_waiting') return 'No longer waiting.';
  if (queue.position === null) return 'Queued; position not reported.';
  return queue.position === 1 ? 'Queued, first in line.' : `Queued, number ${queue.position} in line.`;
}

const capacityReasons: Record<NonNullable<RunQueueStatus['capacityBlockReason']>, string> = {
  capacity_unknown:
    'Waiting for a current capacity reading from the agent. An agent on another release than Beetle Lab never sends a usable one: update it (Agents shows its release).',
  profile_unavailable: 'The requested engine profile is not currently available.',
  per_run_ceiling:
    'This run needs more time, output or resources than the agent allows. Update that agent, or review installation capacity and settings.',
  budget_unavailable: 'Waiting for enough capacity in the execution pool.',
  staging_unavailable: 'Waiting for enough engine staging space.',
  storage_unavailable: 'Waiting for enough storage capacity.',
  ownership_unknown: 'Dispatch is paused until existing execution ownership is reconciled.',
  isolated: 'Waiting for isolated execution.',
  organization_capacity: "Waiting for this organisation's other runs to free CPU or memory within its cap.",
  no_matching_agent: 'Waiting for an agent that has the required label, is connected and is not draining.',
  chosen_agent_offline:
    'Waiting for the agent this run was started on: it is offline, not ready yet, or on another release than Beetle Lab and needs updating.',
  chosen_agent_draining: 'Waiting for the agent this run was started on: it is paused and takes no new runs.',
  chosen_agent_unavailable:
    'The agent this run was started on can no longer take it: it was revoked, became someone else’s or lost a required label, you lost access, or the workspace stopped allowing personal agents. Cancel the run and start it again.',
  secrets_unsupported: 'Waiting for an agent that can receive secrets: a Docker agent on this release of Beetle Lab.',
  agents_too_small: 'No agent that may run this suite is large enough for this run.',
  same_target: 'Waiting for another run against the same target to finish, so the two do not skew each other.',
  output_unavailable:
    'Waiting for output space on the agent. Results it still holds fill the output pool; remove old runs or raise the pool.',
  disk_unavailable: 'Waiting for enough free disk on the agent host.',
  retention_capacity: 'Waiting while the agent holds the most finished results it can keep.',
  earlier_run: 'Waiting for an earlier run to be admitted first.',
  host_busy: 'Waiting for the agent host to be idle or cool enough to start.',
  clock_rollback: 'Waiting for the agent host clock to catch up with its last recorded time.',
  cpu_unavailable: 'Waiting for CPU: the runs already admitted leave too little for this one.',
  engine_image_missing:
    "The engine image is missing from the agent's Docker host, probably removed by an image cleanup. Run `docker compose pull` there (on a remote agent's host `docker compose -f compose.agent.yml pull`) and this run starts by itself. If you built the images from source, see Troubleshooting, A run stays queued.",
};

/** A run no agent can hold names both sizes and what to do; it stays queued until then. */
function tooSmall({ needs, largest }: NonNullable<RunQueueStatus['agentSize']>): string {
  return `This run cannot start: it needs ${runSize(needs)}, and the largest agent that may run it has ${runSize(largest)}. Cancel it and start a new run from the suite, which is sized to fit, or connect, resume or relabel an agent that is large enough.`;
}

function noOutputSpace({ needsBytes, freeBytes }: NonNullable<RunQueueStatus['outputSpace']>): string {
  const needs = formatBytes(needsBytes, needsBytes);
  return `Waiting for output space: this run reserves ${needs} and ${formatBytes(freeBytes, needsBytes)} of the output pool is free. Running runs hold the rest; it starts when they finish.`;
}

function reasonText(queue: RunQueueStatus): string | null {
  if (queue.agentSize) return tooSmall(queue.agentSize);
  if (queue.outputSpace) return noOutputSpace(queue.outputSpace);
  return queue.capacityBlockReason ? capacityReasons[queue.capacityBlockReason] : null;
}

function waitLabel(queue: RunQueueStatus): string {
  return reasonText(queue) ?? 'Waiting for execution capacity.';
}

/** Who holds the run slots; other workspaces are only counted. */
function Holders({ run, queue }: { run: Run; queue: RunQueueStatus }) {
  const { organizationId, workspaceId } = run.scope;
  return (
    <>
      {queue.holders.length > 0 && (
        <>
          {' '}
          {queue.holders.map((holder, index) => (
            <span key={holder.runId}>
              {index > 0 && (index === queue.holders.length - 1 ? ' and ' : ', ')}
              <Link to={routes.run(organizationId, workspaceId, holder.runId)}>
                {holder.suiteName ?? `suite ${shortId(holder.suiteId)}`} {shortId(holder.runId)}
              </Link>
            </span>
          ))}{' '}
          {queue.holders.length === 1 ? 'holds one.' : 'hold them.'}
        </>
      )}
      {queue.otherWorkspaceRuns > 0 &&
        ` ${queue.otherWorkspaceRuns} more ${queue.otherWorkspaceRuns === 1 ? 'run' : 'runs'} from other workspaces.`}
    </>
  );
}

function QueueFacts({
  run,
  queue,
  revision,
}: {
  run: Run;
  queue: RunQueueStatus;
  revision: SuiteRevision | undefined;
}) {
  return (
    <>
      <Steps
        showTimes={false}
        steps={[
          {
            label:
              revision?.preflightStatus === 'passed'
                ? `Checked revision ${revision.ordinal} against the ${run.engine.id} schema`
                : 'Saved revision validation is not available yet',
            at: null,
            done: revision?.preflightStatus === 'passed',
          },
          { label: positionText(queue), at: null, done: queue.position !== null },
          {
            label: (
              <span>
                {waitLabel(queue)}
                {!queue.agentSize && <Holders run={run} queue={queue} />}
              </span>
            ),
            at: null,
            done: false,
          },
          { label: `The agent accepts it and starts ${run.engine.id}`, at: null, done: false },
        ]}
      />
      {queue.slots.exports > 0 && (
        <p className="live-note">
          {queue.slots.exports} of the busy slots {queue.slots.exports === 1 ? 'is' : 'are'} script exports.
        </p>
      )}
    </>
  );
}

interface Step {
  label: ReactNode;
  at: string | null;
  done: boolean;
}

function firstAt(rows: readonly Row[], kind: Row['kind']): string | null {
  return rows.find((row) => row.kind === kind)?.at ?? null;
}

/** Dispatching or active before the first live window: the start-up steps reported so far. */
export function Starting({
  run,
  revision,
  engineVersion,
}: {
  run: Run;
  revision: SuiteRevision | undefined;
  engineVersion?: EngineVersionRead;
}) {
  const timeline = useTimeline(run, false);
  const rows = timeline.data?.rows ?? [];
  const admitted = firstAt(rows, 'admitted');
  const started = firstAt(rows, 'runtime.started');
  const compiled =
    rows.find((row) => row.kind === 'phase.started' && (row.phase === 'prepare' || row.phase === 'execute'))?.at ??
    null;
  const steps: Step[] = [
    { label: 'Accepted by the agent', at: admitted, done: admitted !== null || run.state === 'active' },
    {
      label: revision
        ? `Compiled revision ${revision.ordinal} to a ${run.engine.id} plan`
        : 'Compiling the saved revision',
      at: compiled,
      done: compiled !== null,
    },
    {
      label: <EngineStartLabel id={run.engine.id} version={engineVersion?.value} />,
      at: started,
      done: started !== null,
    },
    { label: 'First metrics arrive', at: null, done: false },
  ];
  return (
    <section className="live-phase live-early-phase" aria-labelledby="live-phase">
      <h2 id="live-phase" className="sr-only">
        Starting
      </h2>
      <Steps steps={steps} showTimes={false} />
      <EngineVersionNotice read={engineVersion} />
      {timeline.isError && <p className="live-note">Start-up events could not be read; the steps may lag.</p>}
    </section>
  );
}

function Steps({ steps, showTimes = true }: { steps: readonly Step[]; showTimes?: boolean }) {
  const pending = steps.findIndex((step) => !step.done);
  return (
    <ol className="live-steps">
      {steps.map((step, index) => (
        <li
          key={index}
          aria-current={index === pending ? 'step' : undefined}
          className={step.done ? 'is-done' : 'is-pending' + (index === pending ? ' is-current' : '')}
        >
          <span aria-hidden="true">{step.done ? '✓' : '○'}</span>
          <span className="sr-only">{step.done ? 'Completed: ' : 'Pending: '}</span>
          <span className="live-step-label">{step.label}</span>
          {showTimes && step.at && (
            <time className="live-muted" dateTime={step.at}>
              {' '}
              {wallTime(step.at)}
            </time>
          )}
        </li>
      ))}
    </ol>
  );
}

export function queueSentence(queue: RunQueueStatus | undefined, mode: Run['executionPolicy']['mode']): string {
  if (!queue) return 'Reading capacity and queue position…';
  if (queue.waiting === 'not_waiting') return 'No longer queued; refreshing the run state.';
  if (queue.waiting === 'agent_admission')
    return queue.capacityBlockReason
      ? `Sent to the agent. ${capacityReasons[queue.capacityBlockReason]}`
      : 'Sent to the agent and waiting for admission.';
  if (queue.agentSize) return 'No agent that may run it is large enough, so it cannot start. It stays queued.';
  if (queue.capacityBlockReason === 'isolated') {
    const reason =
      mode === 'isolated'
        ? 'This run is set to run alone and needs an idle pool.'
        : 'Another job has reserved the pool for isolated execution.';
    return `${slotsText(queue)} ${reason}`;
  }
  if (queue.slots.used < (queue.slots.effective ?? queue.slots.configured))
    return `${slotsText(queue)} This run is queued until its execution budget is available.`;
  return `${slotsText(queue).replace(/\.$/, '')}, so this run is queued and starts by itself when one frees up. Nothing has been sent to the target yet.`;
}
