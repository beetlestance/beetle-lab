import { captureLiveMetricSnapshot, liveMetricScopeMatches } from '@beetle/contracts/api';
import type { LiveMetricHash } from '@beetle/contracts/api';
import type { LiveHistoryStore } from '../ports/live-history.js';
import type { RunnerLiveMetricGateway } from '../ports/run-live-metrics.js';
import type { EventBinding } from '../ports/events.js';

export interface LiveHistoryRecorderOptions {
  readonly store: LiveHistoryStore;
  readonly liveMetrics: RunnerLiveMetricGateway['liveMetrics'];
  readonly hash: LiveMetricHash;
  /** The agent publishes a frame about every 2 s; asking this often sees each one. */
  readonly intervalMs?: number;
}
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
/** Diagnostic code only: no identifiers, frames or payloads. */
function logFailure(error: unknown): void {
  const code = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`${JSON.stringify({ component: 'backend', event: 'live_history_failed', code })}\n`);
}

/**
 * Decision 076: keeps the interim history of every run that is still going, from the frame the agent
 * holds for it, and drops the history of runs whose recorded chart exists. It is advisory: a failed
 * turn is logged and the next one starts afresh, so a run is never held back by it.
 */
export function startLiveHistoryRecorder(options: LiveHistoryRecorderOptions): { close(): Promise<void> } {
  const abort = new AbortController();
  const seen = new Map<string, number>();
  async function record({ key, journalAuthority }: EventBinding): Promise<void> {
    const { attempt } = key;
    const reply = await options.liveMetrics({ ...attempt, journalAuthority }, abort.signal);
    if (!reply.ok) return;
    const frame = captureLiveMetricSnapshot(reply.value, options.hash);
    if (!liveMetricScopeMatches(frame.scope, attempt) || seen.get(attempt.attemptId) === frame.sourceSequence) return;
    await options.store.record(attempt.attemptId, frame, Date.now());
    seen.set(attempt.attemptId, frame.sourceSequence);
  }
  async function turn(): Promise<void> {
    const bindings = await options.store.attempts();
    const going = new Set(bindings.map((binding) => binding.key.attempt.attemptId));
    for (const id of seen.keys()) if (!going.has(id)) seen.delete(id);
    // One queue for each agent, so a slow one does not delay the others' frames.
    const agents = new Map<string, EventBinding[]>();
    for (const binding of bindings)
      agents.set(binding.journalAuthority, [...(agents.get(binding.journalAuthority) ?? []), binding]);
    await Promise.all(
      [...agents.values()].map(async (own) => {
        for (const binding of own) {
          if (abort.signal.aborted) return;
          await record(binding).catch(logFailure);
        }
      }),
    );
    await options.store.sweep();
  }
  const running = (async () => {
    while (!abort.signal.aborted) {
      await turn().catch(logFailure);
      await sleep(options.intervalMs ?? 2000, abort.signal);
    }
  })();
  return {
    close: async () => {
      abort.abort();
      await running;
    },
  };
}
