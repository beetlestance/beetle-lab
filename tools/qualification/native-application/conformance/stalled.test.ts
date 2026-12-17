import { expect, it } from 'vitest';
import { publicFailure } from './failure.js';
import { publicStalled } from './stalled.js';
const revision = 'a'.repeat(40);
const canary = 'PRIVATE-CANARY';
const stalled = {
  state: 'active',
  reason: null,
  startedAt: '2026-12-01T00:00:00.000Z',
  waiting: 'not_waiting',
  capacityBlockReason: null,
  runId: canary,
};
function failed(results: Record<string, unknown>) {
  return { revision, architecture: 'arm64', status: 'failed', phase: 'settlement', cleanupVerified: true, results };
}
it('publishes only the closed enums of a parallel run stalled at settlement', () => {
  const value = publicFailure(
    failed({ firstStalled: stalled, completed: canary }),
    'parallel-isolated',
    revision,
    'arm64',
  );
  expect(value.stalled).toEqual({
    first: { state: 'active', reason: null, waiting: 'not_waiting', capacityBlockReason: null },
    second: null,
  });
  expect(JSON.stringify(value)).not.toContain(canary);
  expect(JSON.stringify(value)).not.toContain('2026-12-01');
});
it('keeps declared reasons, waits and capacity blocks for both runs', () => {
  const second = { ...stalled, state: 'queued', waiting: 'backend_queue', capacityBlockReason: 'isolated' };
  const errored = { ...stalled, state: 'errored', reason: 'execution_lost' };
  expect(publicStalled('parallel-shared', { firstStalled: errored, secondStalled: second })).toEqual({
    first: { state: 'errored', reason: 'execution_lost', waiting: 'not_waiting', capacityBlockReason: null },
    second: { state: 'queued', reason: null, waiting: 'backend_queue', capacityBlockReason: 'isolated' },
  });
});
it('refuses any value outside the declared enums rather than passing it through', () => {
  for (const patch of [
    { state: canary },
    { state: undefined },
    { reason: canary },
    { reason: 'Run lost its engine at 10:00' },
    { waiting: null },
    { waiting: canary },
    { capacityBlockReason: canary },
    { capacityBlockReason: 3 },
  ]) {
    const value = publicStalled('parallel-isolated', { firstStalled: { ...stalled, ...patch } });
    expect(value).toBeNull();
  }
  for (const input of [null, canary, [stalled], 7])
    expect(publicStalled('parallel-isolated', { firstStalled: input })).toBeNull();
});
it('publishes stalled facts for parallel cases only, and only after source binding', () => {
  const source = failed({ firstStalled: stalled });
  expect(publicFailure(source, 'engine-executors', revision, 'arm64').stalled).toBeNull();
  expect(publicFailure(source, 'idle-busy-host', revision, 'arm64').stalled).toBeNull();
  expect(publicFailure(source, 'parallel-isolated', revision, 'amd64').stalled).toBeNull();
  expect(publicFailure({ ...source, revision: 'c'.repeat(40) }, 'parallel-isolated', revision, 'arm64').stalled).toBeNull();
  expect(publicFailure(failed({}), 'parallel-isolated', revision, 'arm64').stalled).toBeNull();
});
