import { afterEach, expect, it, vi } from 'vitest';
import { pendingRunHistoryMetrics } from '@beetle/contracts/api';
import { startRunHistoryIndexer } from '../../src/application/run-history-index/index.js';
import type { RunHistoryIndexer, RunHistoryJob, RunHistoryProjection, RunHistoryStore, RunHistoryMetricReader } from '../../src/ports/run-history.js';
import { MetricReadError } from '../../src/ports/run-metrics.js';
import { scope, uuid } from '../storage/fixture.js';
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
const job: RunHistoryJob = { id: uuid(70), scope, attemptId: uuid(170), manifestDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), absenceProofDigest: null, expectedDueMs: 0 };
const owners: RunHistoryIndexer[] = [];
afterEach(async () => { await Promise.allSettled(owners.splice(0).map(owner => owner.close())); vi.useRealTimers(); });
function setup(storePatch: Partial<RunHistoryStore> = {}, read: RunHistoryMetricReader['readRunHistorySummary'] = vi.fn(async (): Promise<RunHistoryProjection> => ({ ...pendingRunHistoryMetrics(), availability: 'unavailable' }))) {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const scan = vi.fn(async () => [job]); const defer = vi.fn(async () => null); const commit = vi.fn(async (request: Parameters<RunHistoryStore['commit']>[0]) => request.summary);
  const onFailure = vi.fn(async () => undefined);
  const owner = startRunHistoryIndexer({ store: { retirement:async()=>null, scan, defer, commit, ...storePatch }, metrics: { readRunHistorySummary: read }, onFailure }); owners.push(owner);
  return { owner, scan, defer, commit, read, onFailure };
}
it('fences a turn without progress, reports it without failing, and resumes once the held scan returns', async () => {
  const held = deferred<RunHistoryJob[]>(); const scan = vi.fn(() => held.promise); const f = setup({ scan });
  await vi.advanceTimersByTimeAsync(0); expect(scan).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(45000); expect(f.owner.state()).toEqual({ status: 'running', active: true, problem: 'deadline' });
  expect(f.onFailure).not.toHaveBeenCalled(); await vi.advanceTimersByTimeAsync(5000); expect(scan).toHaveBeenCalledTimes(1);
  held.resolve([job]); await vi.advanceTimersByTimeAsync(0);
  // The late reply is ignored: the fenced turn neither reads nor commits it.
  expect(f.read).not.toHaveBeenCalled(); expect(f.commit).not.toHaveBeenCalled();
  expect(f.owner.state()).toEqual({ status: 'running', active: false, problem: null });
  scan.mockImplementation(async () => [job]); await vi.advanceTimersByTimeAsync(1000);
  expect(scan).toHaveBeenCalledTimes(2); expect(f.commit).toHaveBeenCalledTimes(1); expect(f.onFailure).not.toHaveBeenCalled();
  await f.owner.close();
});
it('keeps a held commit original after expiry without replaying it, then re-indexes the same job', async () => {
  const held = deferred<Awaited<ReturnType<RunHistoryStore['commit']>>>(); const commit = vi.fn<RunHistoryStore['commit']>(() => held.promise); const f = setup({ commit });
  await vi.advanceTimersByTimeAsync(0); expect(commit).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(45000); expect(f.owner.state()).toMatchObject({ status: 'running', active: true, problem: 'deadline' });
  await vi.advanceTimersByTimeAsync(5000); expect(commit).toHaveBeenCalledTimes(1); expect(f.scan).toHaveBeenCalledTimes(1);
  held.resolve(commit.mock.calls[0]![0].summary); await vi.advanceTimersByTimeAsync(1000);
  // The next turn starts from the durable job again; a committed summary is idempotent.
  expect(f.scan).toHaveBeenCalledTimes(2); expect(f.onFailure).not.toHaveBeenCalled();
});
it('measures the bound since the last progress, not from the start of the turn', async () => {
  const slow = (value: unknown) => new Promise((resolve) => setTimeout(() => resolve(value), 30000));
  const commit = vi.fn<RunHistoryStore['commit']>((request) => slow(request.summary) as never);
  const f = setup({ scan: vi.fn(() => slow([job]) as Promise<RunHistoryJob[]>), commit });
  await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(30000); await vi.advanceTimersByTimeAsync(30000);
  expect(f.read).toHaveBeenCalledTimes(1); expect(commit).toHaveBeenCalledTimes(1);
  expect(f.owner.state()).toEqual({ status: 'running', active: false, problem: null }); expect(f.onFailure).not.toHaveBeenCalled();
});
it('aborts but drains an ignored-abort metric original through explicit close', async () => {
  const held = deferred<RunHistoryProjection>(); const read = vi.fn<RunHistoryMetricReader['readRunHistorySummary']>(() => held.promise); const f = setup({}, read);
  await vi.advanceTimersByTimeAsync(0); let closed = false; const closing = f.owner.close().then(() => { closed = true; });
  expect(read.mock.calls[0]![1].signal.aborted).toBe(true); await vi.advanceTimersByTimeAsync(1000); expect(closed).toBe(false);
  held.resolve({ ...pendingRunHistoryMetrics(), availability: 'unavailable' }); await closing;
  expect(f.commit).not.toHaveBeenCalled(); expect(f.onFailure).not.toHaveBeenCalled(); expect(f.owner.state()).toEqual({ status: 'closed', active: false, problem: null });
});
it('defers the same pending/busy subject without an unbounded discovery queue or execution', async () => {
  const read: RunHistoryMetricReader['readRunHistorySummary'] = vi.fn(async (): Promise<RunHistoryProjection> => { throw new MetricReadError('busy'); }); const f = setup({}, read);
  const now = Date.now(); await vi.advanceTimersByTimeAsync(0);
  expect(f.scan).toHaveBeenCalledWith({ nowMs: now, limit: 1 }); expect(f.defer).toHaveBeenCalledWith({ job, dueMs: now + 1000 }); expect(f.commit).not.toHaveBeenCalled();
  expect(f.owner.state()).toMatchObject({ status: 'running', active: false, problem: null });
});
it('defers a run whose archive sits in an unreachable external store for 30 s, never persisting it unavailable', async () => {
  const read: RunHistoryMetricReader['readRunHistorySummary'] = vi.fn(async (): Promise<RunHistoryProjection> => { throw new MetricReadError('store_unavailable'); }); const f = setup({}, read);
  const now = Date.now(); await vi.advanceTimersByTimeAsync(0);
  expect(f.defer).toHaveBeenCalledWith({ job, dueMs: now + 30000 }); expect(f.commit).not.toHaveBeenCalled(); expect(f.onFailure).not.toHaveBeenCalled();
});
it('persists known unavailable evidence while surfacing unexpected metadata failures', async () => {
  const error = new Error('Synthetic durable store failed'); const f = setup({ commit: async () => { throw error; } });
  await vi.advanceTimersByTimeAsync(0); expect(f.owner.state()).toMatchObject({ status: 'failed', active: false, problem: 'operation' });
  expect(f.onFailure).toHaveBeenCalledTimes(1); await expect(f.owner.close()).rejects.toBe(error);
});
it('drains an expired original through explicit close without reporting a failure', async () => {
  const held = deferred<RunHistoryJob[]>(); const f = setup({ scan: () => held.promise });
  await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(45000);
  let closed = false; const closing = f.owner.close().then(() => { closed = true; });
  await vi.advanceTimersByTimeAsync(1000); expect(closed).toBe(false);
  held.resolve([]); await closing; expect(f.read).not.toHaveBeenCalled(); expect(f.commit).not.toHaveBeenCalled();
  expect(f.onFailure).not.toHaveBeenCalled(); expect(f.owner.state()).toEqual({ status: 'closed', active: false, problem: null });
});
it.each([undefined, null, false, 0])('preserves a falsy indexing failure through close: %s', async reason => {
  const f = setup({ commit: async () => { throw reason; } });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.owner.state()).toMatchObject({ status: 'failed', problem: 'operation' });
  await expect(f.owner.close()).rejects.toBe(reason);
});
