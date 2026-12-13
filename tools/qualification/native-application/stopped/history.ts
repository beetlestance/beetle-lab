/** Bounded public reads of live and stopped history, and the waits that order them. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateApi } from '@beetle/contracts/api';
import type { LiveMetricHistory, Run } from '@beetle/contracts/api';
import type { automaticSession } from '../compose/public.js';
import { pause, value } from '../public-api.js';
import { params } from '../../resources/lifecycle/observations.js';
import { stoppedBounds } from './cases.js';

type Session = Awaited<ReturnType<typeof automaticSession>>;
export interface HistoryRead {
  readonly status: number;
  readonly durationMs: number;
  readonly bytes: number;
  readonly digest: string | null;
  readonly code: string | null;
  readonly history: LiveMetricHistory | null;
}

async function body(response: Response, maximum: number): Promise<Buffer> {
  assert(response.body);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (let calls = 0; calls < 4096; calls++) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, bytes);
      bytes += part.value.length;
      assert(bytes <= maximum, 'History reply exceeded its bound');
      chunks.push(Buffer.from(part.value));
    }
    throw Error('History reply fragment bound');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** One original per call, never retried: the route's own 30 s lifetime plus 5 s transport slack. */
export async function readHistory(
  session: Session,
  origin: string,
  run: Run,
  kind: 'live-history' | 'stopped-history',
): Promise<HistoryRead> {
  const { organizationId, workspaceId, runId } = params(run);
  const path = `/api/v2/organizations/${organizationId}/workspaces/${workspaceId}/runs/${runId}/attempts/${run.activeAttemptId}/metrics/${kind}`;
  const started = performance.now();
  const signal = AbortSignal.timeout(stoppedBounds.readMs + 5000);
  const response = await session.transport(new URL(path, origin), { signal });
  const raw = await body(response, stoppedBounds.historyBytes + 65536);
  const durationMs = Math.ceil(performance.now() - started);
  const parsed = JSON.parse(raw.toString('utf8')) as unknown;
  if (response.status !== 200) {
    const error = validateApi('ApiError', parsed);
    assert(error.ok, 'Unexpected history refusal body');
    return {
      status: response.status,
      durationMs,
      bytes: raw.length,
      digest: null,
      code: error.value.code,
      history: null,
    };
  }
  const checked = validateApi('LiveMetricHistory', parsed);
  assert(checked.ok, 'Invalid history reply');
  assert.equal(checked.value.scope.attemptId, run.activeAttemptId);
  assert.equal(checked.value.prefix.scope.attemptId, run.activeAttemptId);
  const digest = createHash('sha256').update(raw).digest('hex');
  return { status: 200, durationMs, bytes: raw.length, digest, code: null, history: checked.value };
}

/** Captured archive bytes the read re-hashed: metric data, index and optional target prefix. */
export function archiveBytes(history: LiveMetricHistory): number {
  const { data, index, target } = history.prefix;
  return data.bytes + index.bytes + (target?.data.bytes ?? 0);
}

export async function waitActive(session: Session, queued: Run): Promise<Run> {
  const deadline = performance.now() + 90000;
  for (let n = 0; n < 360 && performance.now() < deadline; n++) {
    const run = value(await session.api.getRun({ params: params(queued) }));
    assert(!['finished', 'errored', 'cancelled'].includes(run.state), 'Run ended before its stop');
    if (run.state === 'active') return run;
    await pause();
  }
  throw Error('Run did not become active within budget');
}

export async function waitTerminal(session: Session, queued: Run): Promise<Run> {
  const deadline = performance.now() + 120000;
  for (let n = 0; n < 480 && performance.now() < deadline; n++) {
    const result = await session.api.getRun({ params: params(queued) });
    if (result.ok && ['finished', 'errored', 'cancelled'].includes(result.value.state)) return result.value;
    await pause();
  }
  throw Error('Stopped run did not settle within budget');
}

/**
 * Public sign of finalisation: the run's retained logical bytes are known and the refund has been
 * applied, so they fall below the run's output reservation (short runs never fill it). Before
 * finalisation the summary already reports the unrefunded reservation.
 */
export async function waitFinalised(session: Session, run: Run, timeoutMs = 90000): Promise<number | null> {
  const { organizationId, workspaceId } = run.scope;
  const deadline = performance.now() + timeoutMs;
  let last: number | null = null;
  for (let n = 0; n < 360 && performance.now() < deadline; n++) {
    const page = await session.api.listRuns({ params: { organizationId, workspaceId }, query: { limit: 100 } });
    const row = page.ok ? page.value.summaries.find((item) => item.runId === run.id) : undefined;
    last = row?.retainedLogicalBytes ?? last;
    if (last !== null && last < run.budget.outputBytes) return last;
    await pause();
  }
  return timeoutMs < 90000 ? last : null;
}
