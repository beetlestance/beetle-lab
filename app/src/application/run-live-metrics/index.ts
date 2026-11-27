import { encodeCanonicalJson } from '@beetle/contracts';
import { captureLiveMetricSnapshot, liveMetricScopeMatches, LIVE_METRIC_FRESH_MS } from '@beetle/contracts/api';
import type { LiveMetricHash, LiveMetricSnapshot } from '@beetle/contracts/api';
import type {
  RunExecutionReader,
  RunLiveMetricQuery,
  RunLiveMetricsService,
  RunLiveMetricValue,
  RunnerLiveMetricGateway,
} from '../../ports/run-live-metrics.js';
import type { MetricReadContext } from '../../ports/run-metrics.js';
import { MetricReadError } from '../../ports/run-metrics.js';
import { captureLiveAttemptQuery, captureLiveAttemptBinding } from '../live-attempt/index.js';
import { MetricReadOperation } from '../metric-read-lifetime/index.js';
interface Options {
  executions: RunExecutionReader;
  gateway?: Pick<RunnerLiveMetricGateway, 'liveMetrics'>;
  hash: LiveMetricHash;
  monotonic(): number;
}
function assertFresh(
  frame: LiveMetricSnapshot,
  expected: LiveMetricSnapshot['scope'],
  expires: number,
  now: number,
): void {
  if (
    !liveMetricScopeMatches(frame.scope, expected) ||
    !Number.isFinite(expires) ||
    !Number.isFinite(now) ||
    now < 0 ||
    expires <= now ||
    expires - now > LIVE_METRIC_FRESH_MS ||
    frame.publishedAtMs - Math.min(frame.capturedAtMs, frame.endTimeMs) > 6000
  )
    throw new MetricReadError('unavailable');
}
interface LiveReadTrace {
  stage: 'start' | 'binding' | 'agent' | 'fresh' | 'rebinding' | 'final';
  started: number;
  remote?: { kind: string; status?: number | undefined; protocol?: { reason?: string } | undefined };
  freshLeftMs?: number;
}
/** Diagnostic codes only: no identifiers, tokens, frames or payloads. */
function logLiveReadFailure(trace: LiveReadTrace, error: unknown, now: number): void {
  const code = error instanceof MetricReadError ? error.code : error instanceof Error ? error.name : 'unknown';
  const remote = trace.remote
    ? { kind: trace.remote.kind, status: trace.remote.status, reason: trace.remote.protocol?.reason }
    : undefined;
  const line = { component: 'backend', event: 'live_read_failed', stage: trace.stage, code, remote };
  process.stderr.write(
    `${JSON.stringify({ ...line, freshLeftMs: trace.freshLeftMs, ms: Math.round(now - trace.started) })}\n`,
  );
}
async function traced<T>(monotonic: () => number, run: (trace: LiveReadTrace) => Promise<T>): Promise<T> {
  const trace: LiveReadTrace = { stage: 'start', started: monotonic() };
  try {
    return await run(trace);
  } catch (error) {
    logLiveReadFailure(trace, error, monotonic());
    throw error;
  }
}
/** Two finite originals; no corpus, background loop, mutation or retry. */
export function createRunLiveMetricsService(options: Options): RunLiveMetricsService {
  const read = options.executions.getRunExecution.bind(options.executions);
  const remote = options.gateway?.liveMetrics.bind(options.gateway);
  const hash = options.hash;
  const monotonic = options.monotonic.bind(options);
  const active = new Map<MetricReadOperation, Promise<unknown>>();
  let closed = false;
  let closing: Promise<void> | undefined;
  const capture = (q: RunLiveMetricQuery, owner: MetricReadOperation) =>
    traced(monotonic, (trace) => captureTraced(q, owner, trace));
  async function captureTraced(
    q: RunLiveMetricQuery,
    owner: MetricReadOperation,
    trace: LiveReadTrace,
  ): Promise<RunLiveMetricValue> {
    owner.check();
    trace.stage = 'binding';
    const before = captureLiveAttemptBinding(await read({ id: q.id, scope: q.scope }), q);
    owner.check();
    if (!remote) throw new MetricReadError('unavailable');
    trace.stage = 'agent';
    const result = await remote({ ...before.key.attempt, journalAuthority: before.journalAuthority }, owner.signal);
    owner.check();
    if (!result.ok) {
      trace.remote = result.error;
      throw new MetricReadError('unavailable');
    }
    trace.stage = 'fresh';
    const frame = captureLiveMetricSnapshot(result.value, hash);
    const receivedMonotonic = monotonic();
    const expected = { ...before.key.attempt };
    trace.freshLeftMs = Math.floor(result.freshUntilMonotonicMs - receivedMonotonic);
    assertFresh(frame, expected, result.freshUntilMonotonicMs, receivedMonotonic);
    trace.stage = 'rebinding';
    const after = captureLiveAttemptBinding(await read({ id: q.id, scope: q.scope }), q);
    owner.check();
    if (encodeCanonicalJson(after, 1024) !== encodeCanonicalJson(before, 1024))
      throw new MetricReadError('unavailable');
    trace.stage = 'final';
    const finalMonotonic = monotonic();
    if (finalMonotonic < receivedMonotonic) throw new MetricReadError('unavailable');
    assertFresh(frame, expected, result.freshUntilMonotonicMs, finalMonotonic);
    return { frame, freshUntilMonotonicMs: result.freshUntilMonotonicMs, observedMonotonicMs: finalMonotonic };
  }
  return Object.freeze({
    reader: Object.freeze({
      getRunLiveMetrics(input: RunLiveMetricQuery, context: MetricReadContext) {
        if (closed || active.size >= 2) {
          if (!closed)
            process.stderr.write('{"component":"backend","event":"live_read_failed","stage":"admit","code":"busy"}\n');
          return Promise.reject(new MetricReadError(closed ? 'closed' : 'busy'));
        }
        let q: RunLiveMetricQuery;
        let owner: MetricReadOperation;
        try {
          q = captureLiveAttemptQuery(input);
          owner = new MetricReadOperation(context, 5000);
        } catch (error) {
          return Promise.reject(error);
        }
        const original = Promise.resolve()
          .then(() => capture(q, owner))
          .finally(() => {
            owner.dispose();
            active.delete(owner);
          });
        active.set(owner, original);
        return owner.race(original);
      },
    }),
    close() {
      closed = true;
      for (const owner of active.keys()) owner.controller.abort();
      closing ??= Promise.allSettled([...active.values()]).then(() => undefined);
      return closing;
    },
  });
}
