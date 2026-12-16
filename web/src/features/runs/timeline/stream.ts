import { captureRunEventCursor, runEventStreamPath, validateApi } from '@beetle/contracts/api';
import type { RunEventPage, RunEventStreamEnd, RunEventStreamError } from '@beetle/contracts/api';
import { project, type Event, type Timeline } from './projection.js';
import type { Owner } from './read.js';

/**
 * Where the run event stream (decision 047) stands. `connecting` keeps the polling fallback
 * running; `live`, `reconnecting` and `busy` replace it; `ended`, `refused` and `failed` are final
 * for this view and hand the reads back to `listRunEvents`.
 */
export type StreamPhase = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'busy' | 'ended' | 'refused' | 'failed';
export interface StreamStatus {
  phase: StreamPhase;
  /** The Run state the `end` frame reported. */
  runState?: RunEventStreamEnd['state'];
}
export interface StreamHandlers {
  event(event: Event, id: string): void;
  end(value: RunEventStreamEnd): void;
  status(status: StreamStatus): void;
}
/** The stream is the polling replacement only in these phases. */
export const streamDrives = (phase: StreamPhase): boolean =>
  phase === 'live' || phase === 'reconnecting' || phase === 'busy';
export const streamFinal = (phase: StreamPhase): boolean =>
  phase === 'ended' || phase === 'refused' || phase === 'failed';

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
function parse(data: unknown): unknown {
  if (typeof data !== 'string') throw new Error('Stream frame without data');
  return JSON.parse(data) as unknown;
}

function ownedByAttempt(owner: Owner, event: Event, id: string): boolean {
  const position = captureRunEventCursor(id);
  return (
    same(event.organizationId, owner.scope.organizationId) &&
    same(event.workspaceId, owner.scope.workspaceId) &&
    same(event.attemptId, owner.attemptId) &&
    same(position.runId, owner.runId) &&
    same(position.attemptId, owner.attemptId) &&
    position.afterSeq === event.seq
  );
}
/** One `run_event` frame as a one-event page, checked against the owner before it is folded. */
export function foldStreamEvent(previous: Timeline, owner: Owner, event: Event, id: string): Timeline | 'gap' {
  if (!ownedByAttempt(owner, event, id)) throw new Error('Stream event outside this run attempt');
  if (event.seq <= previous.through) return previous;
  if (event.seq !== previous.through + 1) return 'gap';
  const page: RunEventPage = {
    id: owner.runId,
    scope: owner.scope,
    activeAttemptId: owner.attemptId,
    generation: 1,
    afterSeq: previous.through,
    durableThrough: event.seq,
    coverage: previous.coverage === 'pending' ? 'contiguous' : previous.coverage,
    blockedReason: previous.blocked,
    retainedStartSeq: previous.retainedStart,
    items: [event],
    resumeCursor: id,
    nextCursor: null,
  };
  if (!validateApi('RunEventPage', page).ok) throw new Error('Invalid stream event');
  return project(page, previous);
}

interface SourceLike {
  readonly readyState: number;
  onopen: ((event: globalThis.Event) => void) | null;
  addEventListener(type: string, listener: (event: globalThis.Event) => void): void;
  close(): void;
}
type SourceConstructor = new (url: string) => SourceLike;
const CLOSED = 2;

/** Opens one EventSource from `cursor`; the returned function closes it. Never throws. */
export function openRunEventStream(input: { owner: Owner; cursor: string; handlers: StreamHandlers }): () => void {
  const { owner, cursor, handlers } = input;
  const Source = (globalThis as { EventSource?: SourceConstructor }).EventSource;
  if (Source === undefined) {
    handlers.status({ phase: 'refused' });
    return () => undefined;
  }
  const params = {
    organizationId: owner.scope.organizationId,
    workspaceId: owner.scope.workspaceId,
    runId: owner.runId,
  };
  const source = new Source(`${runEventStreamPath(params)}?cursor=${encodeURIComponent(cursor)}`);
  let phase: StreamPhase = 'connecting';
  const report = (status: StreamStatus) => {
    phase = status.phase;
    handlers.status(status);
  };
  const finish = (status: StreamStatus) => {
    source.close();
    if (!streamFinal(phase)) report(status);
  };
  const guard = (frame: globalThis.Event, use: (data: unknown, message: MessageEvent) => void) => {
    try {
      use(parse((frame as MessageEvent).data), frame as MessageEvent);
    } catch {
      finish({ phase: 'failed' });
    }
  };
  report({ phase: 'connecting' });
  source.onopen = () => report({ phase: 'live' });
  source.addEventListener('run_event', (frame) =>
    guard(frame, (data, message) => handlers.event(data as Event, message.lastEventId)),
  );
  source.addEventListener('end', (frame) =>
    guard(frame, (data) => {
      const checked = validateApi('RunEventStreamEnd', data);
      if (!checked.ok) throw new Error('Invalid end frame');
      finish({ phase: 'ended', runState: checked.value.state });
      handlers.end(checked.value);
    }),
  );
  source.addEventListener('error', (frame) => {
    if (streamFinal(phase)) return;
    if (frame instanceof MessageEvent) return guard(frame, (data) => errorFrame(data));
    if (source.readyState === CLOSED) finish({ phase: 'refused' });
    else if (phase !== 'busy') report({ phase: 'reconnecting' });
  });
  function errorFrame(data: unknown) {
    const checked = validateApi('RunEventStreamError', data);
    if (!checked.ok || !(checked.value satisfies RunEventStreamError).retryable) throw new Error('Stream failed');
    report({ phase: 'busy' });
  }
  return () => {
    source.onopen = null;
    phase = 'ended';
    source.close();
  };
}
