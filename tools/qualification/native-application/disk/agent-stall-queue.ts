import assert from 'node:assert/strict';
import type { ApiClient, Run } from '@beetle/contracts/api';
import { readReadyPublic } from '../compose/public.js';
import { outputBlocked } from './agent-stall-values.js';
import type { QueueSample } from './agent-stall-values.js';

/** Run and queue reads for the agent-stall case (agent-stall.ts): where the offered run waits. */
const now = () => performance.now();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const runParams = (run: Run) => ({
  organizationId: run.scope.organizationId,
  workspaceId: run.scope.workspaceId,
  runId: run.id,
});

export async function runState(api: ApiClient, run: Run): Promise<Run> {
  return readReadyPublic((signal) => api.getRun({ params: runParams(run), signal }));
}
/** The run's queue position as the backend reports it (`GET …/runs/{id}/queue`). */
export async function queueSample(api: ApiClient, run: Run): Promise<QueueSample> {
  const queue = await readReadyPublic((signal) => api.getRunQueue({ params: runParams(run), signal }));
  return { waiting: queue.waiting, capacityBlockReason: queue.capacityBlockReason ?? null };
}
export function queueReasons(queue: readonly QueueSample[]) {
  return { capacityBlockReasons: [...new Set(queue.map((sample) => sample.capacityBlockReason))] };
}
/** The #103 failure: the agent deferred the offered run for output space it never got back. */
export function assertNoOutputWait(queue: readonly QueueSample[]): void {
  const blocked = outputBlocked(queue);
  assert(
    blocked === undefined,
    `the offered run waited with output_unavailable (${String(blocked?.waiting)}): retained output filled the agent pool`,
  );
}
/**
 * Waits for the offered run to pass, reading its queue while it waits: an `output_unavailable`
 * deferral fails at once, and the deadline names the state and reason the run was left in.
 */
export async function offeredPassed(
  api: ApiClient,
  run: Run,
  deadlineMs: number,
  record: (facts: Record<string, unknown>) => void,
) {
  const queue: QueueSample[] = [];
  const end = now() + deadlineMs;
  for (;;) {
    const current = await runState(api, run);
    if (['finished', 'cancelled', 'errored'].includes(current.state)) {
      record(queueReasons(queue));
      assert.equal(current.state, 'finished', `offered run ended ${current.state}`);
      assert.equal(current.outcome, 'passed', `offered run outcome ${String(current.outcome)}`);
      return { state: current.state, outcome: current.outcome };
    }
    const sample = await queueSample(api, run);
    queue.push(sample);
    record({ ...queueReasons(queue), last: sample });
    assertNoOutputWait([sample]);
    const where = `${current.state}, ${sample.waiting}, ${String(sample.capacityBlockReason)}`;
    assert(now() < end, `offered run deadline: ${where}`);
    await pause(1000);
  }
}
