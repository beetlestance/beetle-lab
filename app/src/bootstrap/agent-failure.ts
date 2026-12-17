import type { RuntimePollerState } from './runtime-poller.js';

/** A failed agent runtime, carrying only its fixed reason. */
export class AgentRuntimeFailure extends Error {
  constructor(readonly reason: NonNullable<RuntimePollerState['reason']> | null) {
    super('Agent runtime failed');
  }
}

/**
 * One bounded log line naming why the agent connection stopped and the failing operation's
 * fixed error codes (`unknown` for anything outside the fixed set); no payload or text.
 */
export function reportAgentFailure(reason: RuntimePollerState['reason'], codes: readonly string[] = ['unknown']): void {
  try {
    const line = { component: 'backend', event: 'agent_runtime_failed', reason, codes };
    process.stderr.write(`${JSON.stringify(line)}\n`);
  } catch {
    /* Diagnostics must not prevent the failure exit. */
  }
}

/**
 * The agent runtime (capacity poller, run delivery, output publication) stops for good
 * after a failure and revokes capacity. Left alone the backend would stay healthy while
 * every run and capacity read is refused, so a failed runtime ends the process instead.
 */
export function watchAgentRuntime(
  state: () => RuntimePollerState | 'disabled',
  exit: (failure: AgentRuntimeFailure) => void,
  intervalMs = 1000,
): () => void {
  const timer = setInterval(() => {
    const current = state();
    if (current === 'disabled' || current.status !== 'failed') return;
    clearInterval(timer);
    reportAgentFailure(current.reason, current.codes);
    exit(new AgentRuntimeFailure(current.reason));
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
