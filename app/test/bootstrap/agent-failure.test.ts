import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentRuntimeFailure, watchAgentRuntime } from '../../src/bootstrap/agent-failure.js';
import type { RuntimePollerState } from '../../src/bootstrap/runtime-poller.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const published: RuntimePollerState = { status: 'published', sampling: false, reason: null };

it('exits once, with a bounded log line, when the agent runtime fails', async () => {
  const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  let state: RuntimePollerState | 'disabled' = published; const exit = vi.fn();
  watchAgentRuntime(() => state, exit, 100);
  await vi.advanceTimersByTimeAsync(500); expect(exit).not.toHaveBeenCalled();
  state = { status: 'failed', sampling: false, reason: 'publication_failure' };
  await vi.advanceTimersByTimeAsync(500);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(exit.mock.calls[0]![0]).toBeInstanceOf(AgentRuntimeFailure);
  expect(log).toHaveBeenCalledWith(`${JSON.stringify({ component: 'backend', event: 'agent_runtime_failed', reason: 'publication_failure', codes: ['unknown'] })}\n`);
});
it('logs the failing operation\'s fixed codes with the reason', async () => {
  const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true); const exit = vi.fn();
  const state: RuntimePollerState = { status: 'failed', sampling: false, reason: 'dispatch_failure', codes: ['not_found'] };
  watchAgentRuntime(() => state, exit, 100);
  await vi.advanceTimersByTimeAsync(100);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(`${JSON.stringify({ component: 'backend', event: 'agent_runtime_failed', reason: 'dispatch_failure', codes: ['not_found'] })}\n`);
});
it('ignores a disabled runtime, an unknown sample and a closed runtime', async () => {
  const exit = vi.fn();
  for (const state of ['disabled', { status: 'unknown', sampling: true, reason: 'unavailable' },
    { status: 'closed', sampling: false, reason: null }] as const) {
    const stop = watchAgentRuntime(() => state, exit, 100);
    await vi.advanceTimersByTimeAsync(300); stop();
  }
  expect(exit).not.toHaveBeenCalled();
});
