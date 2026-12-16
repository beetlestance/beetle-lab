import type { ReactNode } from 'react';
import { Milestones } from './Milestones.js';
import { Button } from '../../../components/Button.js';
import { useId } from 'react';
import type { Run } from '@beetle/contracts/api';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../../../app/queries.js';
import { useTimeline } from './useTimeline.js';
import { useStreamStatus } from './useEventStream.js';
import type { Progress, Timeline } from './projection.js';
import type { StreamStatus } from './stream.js';
function coverage(data: Timeline) {
  // Decision 055: a blocked log closes as partial once the run's final sequence is known.
  if (data.coverage === 'partial')
    return data.blocked ? `Activity log partial: ${data.blocked.replaceAll('_', ' ')}.` : 'Activity log partial.';
  if (data.blocked) return `Delivery blocked: ${data.blocked.replaceAll('_', ' ')}.`;
  if (data.coverage === 'pending') return 'Event capture pending; no activity reported yet.';
  return data.backlog
    ? 'More durable activity remains; reading in bounded intervals.'
    : 'Caught up with currently durable activity; this does not establish complete capture.';
}
function streamNote(status: StreamStatus, terminal: boolean): string | null {
  switch (status.phase) {
    case 'live':
      return 'Live: new activity appears as it is recorded.';
    case 'reconnecting':
      return 'Live activity reconnecting; it resumes after the last event shown.';
    case 'busy':
      return 'Live activity paused while storage is busy; reconnecting.';
    case 'ended':
      return `Live activity ended: the run ${status.runState ?? 'stopped'}. Activity was read once more from the event history.`;
    case 'refused':
      return terminal ? null : 'Live activity is unavailable; refreshing every 2 seconds instead.';
    case 'failed':
      return 'Live activity stopped on an unreadable update; refreshing every 2 seconds instead.';
    default:
      return null;
  }
}
function StreamNote({ run, terminal }: { run: Run; terminal: boolean }) {
  const key = queryKeys.runEvents(run.scope.organizationId, run.scope.workspaceId, run.id, run.activeAttemptId);
  const note = streamNote(useStreamStatus(useQueryClient(), key), terminal);
  return note === null ? null : (
    <p role="status" className="timeline-stream">
      {note}
    </p>
  );
}
export function ExecutionActivity({
  run,
  terminal,
  narrative,
}: {
  run: Run;
  terminal: boolean;
  narrative?: ReactNode;
}) {
  const heading = useId();
  const query = useTimeline(run, terminal);
  const data = query.data;
  return (
    <section className="execution-activity" aria-labelledby={heading}>
      <header className="section-header">
        <div>
          <h2 id={heading}>{narrative ? 'What happened' : 'Execution activity'}</h2>
        </div>
        <Button
          variant="text"
          size="sm"
          disabled={query.isFetching}
          onClick={() => void query.refetch({ cancelRefetch: false })}
        >
          Refresh activity
        </Button>
      </header>
      {narrative}
      {query.isPending && <p role="status">Loading execution activity…</p>}
      {query.isError && (
        <p role="alert">
          Activity read failed. Recent activity is retained. Automatic refresh stopped; use Refresh activity to retry.
        </p>
      )}
      {data && (
        <>
          <div className="timeline-notes">
            <StreamNote run={run} terminal={terminal} />
            <p role="status">{coverage(data)}</p>
            {data.retainedStart !== null && (
              <p>Retained activity starts at sequence {data.retainedStart}; earlier coverage has a gap.</p>
            )}
            {data.omitted && <p>Recent history only: earlier activity was omitted to keep this view bounded.</p>}
          </div>
          {narrative ? (
            <details className="timeline-details">
              <summary>Inspect recorded activity and resource observations</summary>
              <p className="timeline-clock">Activity timestamps use the source clock.</p>
              <Milestones rows={data.rows} />
              <ActivityFacts data={data} />
            </details>
          ) : (
            <ActivityFacts data={data} />
          )}
        </>
      )}
    </section>
  );
}

function ProgressFact({ progress }: { progress: Progress | null }) {
  if (!progress) return <>Not reported</>;
  return (
    <>
      {progress.phase}: {progress.completed} completed units
      {progress.total > 0 && ` of ${progress.total}`}; last useful observation{' '}
      <time dateTime={progress.usefulAt ?? undefined}>{progress.usefulAt ?? 'not reported'}</time>
    </>
  );
}

function ActivityFacts({ data }: { data: Timeline }) {
  return (
    <>
      <dl className="run-facts">
        <div>
          <dt>Latest useful progress</dt>
          <dd>
            <ProgressFact progress={data.progress} />
          </dd>
        </div>
        <div>
          <dt>Reported resources</dt>
          <dd>{data.resources ?? 'Not reported'}</dd>
        </div>
      </dl>
      {data.rows.length === 0 ? (
        <p>No activity rows reported.</p>
      ) : (
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- A scrollable list takes focus so keyboard users can scroll it.
        <ol tabIndex={0} className="activity-rows" aria-label="Recent execution observations">
          {data.rows.map((row) => (
            <li key={row.seq}>
              <span className="number">#{row.seq}</span> <time dateTime={row.at}>{row.at}</time>
              <span>{row.phase}</span>
              <span>{row.text}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
