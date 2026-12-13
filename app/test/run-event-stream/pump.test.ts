import { expect, it } from 'vitest';
import { captureRunEventCursor, encodeRunEventCursor } from '@beetle/contracts/api';
import type { ApiError, Run, RunEventPage } from '@beetle/contracts/api';
import { pumpRunEvents } from '../../src/adapters/inbound/http/run-event-stream/pump.js';
import type { PumpDependencies } from '../../src/adapters/inbound/http/run-event-stream/pump.js';

const ids = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  workspaceId: '00000000-0000-4000-8000-000000000002',
  runId: '00000000-0000-4000-8000-000000000070',
  attemptId: '00000000-0000-4000-8000-000000000071',
};
const cursor = (afterSeq: number) => encodeRunEventCursor({ ...ids, generation: 1, afterSeq });
/** A synthetic page after `after` holding events through `through`, durable to `durable`. */
function page(after: number, through: number, durable = through): RunEventPage {
  const items = Array.from({ length: through - after }, (_, index) => ({ seq: after + index + 1, kind: 'synthetic' }));
  return {
    id: ids.runId,
    scope: { kind: 'workspace', organizationId: ids.organizationId, workspaceId: ids.workspaceId },
    activeAttemptId: ids.attemptId,
    generation: 1,
    afterSeq: after,
    durableThrough: durable,
    coverage: durable === 0 ? 'pending' : 'contiguous',
    blockedReason: null,
    retainedStartSeq: null,
    items,
    resumeCursor: cursor(through),
    nextCursor: through < durable ? cursor(through) : null,
  } as unknown as RunEventPage;
}
class Refusal extends Error {
  constructor(readonly code: ApiError['code']) {
    super(code);
  }
}
interface Script {
  /** Each read takes the next entry: a page or a refusal. */
  reads: (RunEventPage | Refusal)[];
  states: Run['state'][];
  limits?: Partial<PumpDependencies['limits']>;
}
async function pump(first: RunEventPage, script: Script) {
  const frames: string[] = [];
  const reads: string[] = [];
  let clock = 0;
  let runReads = 0;
  const controller = new AbortController();
  const dependencies: PumpDependencies = {
    page: async (after) => {
      reads.push(String(captureRunEventCursor(after).afterSeq));
      const next = script.reads.shift();
      if (next === undefined) controller.abort();
      if (next === undefined || next instanceof Refusal) throw next ?? new Refusal('internal_error');
      return next;
    },
    run: async () => ({ state: script.states[Math.min(runReads++, script.states.length - 1)] }) as Run,
    write: async (frame) => void frames.push(frame),
    code: (error) => (error instanceof Refusal ? error.code : 'internal_error'),
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    signal: controller.signal,
    limits: { pollMs: 1000, lifetimeMs: 300_000, busyTicks: 20, ...script.limits },
  };
  await pumpRunEvents(first, dependencies);
  return { frames, reads, clock };
}
const named = (frames: string[], event: string) => frames.filter((frame) => frame.includes(`event: ${event}\n`));
const idOf = (frame: string) => /^id: (.+)$/m.exec(frame)![1]!;

it('ids every event with the cursor after it and follows from the last cursor without gaps or repeats', async () => {
  const { frames, reads } = await pump(page(0, 2, 5), { reads: [page(2, 5), page(5, 5), page(5, 5)], states: ['active', 'finished'] });
  const events = named(frames, 'run_event');
  expect(events.map((frame) => captureRunEventCursor(idOf(frame)).afterSeq)).toEqual([1, 2, 3, 4, 5]);
  expect(events.map((frame) => JSON.parse(/^data: (.+)$/m.exec(frame)![1]!).seq)).toEqual([1, 2, 3, 4, 5]);
  expect(reads).toEqual(['2', '5', '5']);
});

it('ends only after two caught-up reads a poll apart see a terminal Run at the same high-water', async () => {
  const { frames, clock } = await pump(page(0, 1), {
    reads: [page(1, 2), page(2, 2), page(2, 2)],
    states: ['active', 'finished', 'finished', 'finished'],
  });
  const [end] = named(frames, 'end');
  expect(JSON.parse(/^data: (.+)$/m.exec(end!)![1]!)).toEqual({
    state: 'finished',
    coverage: 'contiguous',
    durableThrough: 2,
    resumeCursor: cursor(2),
  });
  expect(frames.at(-1)).toBe(end);
  expect(clock).toBe(2000);
  // A late event after the terminal state resets the settle window instead of being dropped.
  const late = await pump(page(0, 1), { reads: [page(1, 2), page(2, 2)], states: ['errored'] });
  expect(named(late.frames, 'run_event')).toHaveLength(2);
  expect(named(late.frames, 'end')).toHaveLength(1);
});

it('skips retryable busy refusals without counting them as settle reads, then gives up with one error frame', async () => {
  const busy = new Refusal('storage_unavailable');
  const tolerated = await pump(page(0, 1), { reads: [busy, busy, page(1, 1)], states: ['finished'] });
  expect(named(tolerated.frames, 'error')).toEqual([]);
  expect(named(tolerated.frames, 'end')).toHaveLength(1);
  const exhausted = await pump(page(0, 0), { reads: [busy, busy, busy], states: ['active'], limits: { busyTicks: 3 } });
  expect(named(exhausted.frames, 'error').map((frame) => /^data: (.+)$/m.exec(frame)![1])).toEqual([
    '{"code":"storage_unavailable","retryable":true}',
  ]);
  expect(exhausted.frames.at(-1)).toContain('event: error');
  const fatal = await pump(page(0, 0), { reads: [new Refusal('malformed_request')], states: ['active'] });
  expect(named(fatal.frames, 'error')).toEqual(['event: error\ndata: {"code":"malformed_request","retryable":false}\n\n']);
  const other = await pump(page(0, 0), { reads: [new Refusal('forbidden')], states: ['active'] });
  expect(named(other.frames, 'error')[0]).toContain('"code":"internal_error"');
});

it('ends without an end frame after its lifetime so the client reconnects through the guard', async () => {
  const reads = Array.from({ length: 10 }, () => page(0, 0));
  const { frames } = await pump(page(0, 0), { reads, states: ['queued'], limits: { lifetimeMs: 3000 } });
  expect(frames).toEqual([': reconnect\n\n']);
});
