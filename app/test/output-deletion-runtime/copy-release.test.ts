import { afterEach, expect, it, vi } from 'vitest';
import type { ClientResult } from '@beetle/contracts';
import type { RetirementReply, RetirementRequest } from '@beetle/contracts/output-retirement';
import type { CopyReleaseProgress } from '../../src/application/output-deletion-runtime/types.js';
import { CopyReleases, COPY_RELEASE_IDLE_MS } from '../../src/application/output-deletion-runtime/copy-releases.js';
import { deletionContext } from '../../src/application/output-deletion-runtime/step.js';
import { ready, scope, begin } from '../output-deletion/fixture.js';
import { cleaned, hash } from '../output-deletion/cleanup-ack/fixture.js';
afterEach(() => vi.useRealTimers());

function pending(request: RetirementRequest): RetirementReply {
  const { namespaceIdentity, preparationIdentity, cleanupReceiptDigest, ...rest } = cleaned(request) as Record<
    string,
    unknown
  >;
  void namespaceIdentity;
  void preparationIdentity;
  void cleanupReceiptDigest;
  return { ...rest, state: 'pending' } as unknown as RetirementReply;
}
type Reply = (request: RetirementRequest) => ClientResult<RetirementReply>;
function setup(reply: Reply) {
  const f = ready(0);
  const call = <T>(operation: unknown) => Promise.resolve(f.store.execute(operation as never) as T);
  const requests: RetirementRequest[] = [];
  const options: CopyReleaseProgress = {
    digest: hash,
    metadata: {
      scanCopyReleases: (query) => call({ kind: 'scanOutputCopyReleases', query }),
      copyReleaseRequest: (key) => call({ kind: 'getOutputCopyReleaseRequest', key }),
      recordCopyRelease: (request) => call({ kind: 'recordOutputCopyRelease', request }),
    },
    gateway: {
      retireOutput: (request) => {
        requests.push(request);
        return Promise.resolve(reply(request));
      },
    },
  };
  const lane = new CopyReleases(options);
  const step = () => lane.step(deletionContext(new AbortController().signal, 0, 30000));
  const state = () => f.db.prepare('SELECT state FROM output_copy_releases').all();
  return { f, lane, step, state, requests };
}

it('records a cleaned agent reply, then idles after a pass with nothing left', async () => {
  const s = setup((request) => ({ ok: true, value: cleaned(request) }));
  vi.useFakeTimers({ toFake: ['performance'] });
  await s.step();
  expect(s.requests).toHaveLength(1);
  expect(s.state()).toEqual([{ state: 'cleaned' }]);
  expect(s.lane.idle()).toBe(false);
  await s.step();
  expect(s.requests).toHaveLength(1);
  expect(s.lane.idle()).toBe(true);
  vi.advanceTimersByTime(COPY_RELEASE_IDLE_MS);
  expect(s.lane.idle()).toBe(false);
});

it('backs off on a pending reply, 1 s doubling, and keeps the row pending', async () => {
  const s = setup((request) => ({ ok: true, value: pending(request) }));
  vi.useFakeTimers({ toFake: ['performance'] });
  await s.step();
  expect(s.state()).toEqual([{ state: 'pending' }]);
  expect(s.lane.idle()).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(s.lane.idle()).toBe(false);
  await s.step();
  expect(s.requests).toHaveLength(2);
  expect(s.requests[1]).toEqual(s.requests[0]);
  vi.advanceTimersByTime(1999);
  expect(s.lane.idle()).toBe(true);
});

it('backs off on a transport failure without failing the runtime', async () => {
  const s = setup(() => ({ ok: false, error: { kind: 'transport' } }));
  vi.useFakeTimers({ toFake: ['performance'] });
  await s.step();
  expect(s.lane.idle()).toBe(true);
  expect(s.state()).toEqual([{ state: 'pending' }]);
});

function retries(write: { mock: { calls: unknown[][] } }): unknown[] {
  return write.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.includes('"copy_release_retry"'))
    .map((line) => JSON.parse(line) as unknown);
}

it('reports every wait with its outcome, so a release that never completes is visible', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  let reply: Reply = () => ({ ok: false, error: { kind: 'timeout' } });
  const s = setup((request) => reply(request));
  const attemptId = s.f.key.attempt.attemptId;
  vi.useFakeTimers({ toFake: ['performance'] });
  await s.step();
  reply = (request) => ({
    ok: false,
    error: {
      kind: 'protocol',
      status: 503,
      protocol: {
        protocolVersion: '1.0',
        organizationId: request.organizationId,
        workspaceId: request.workspaceId,
        attemptId: request.attemptId,
        reason: 'execution_lost',
        retry: 'transport',
        issues: [],
      },
    },
  });
  vi.advanceTimersByTime(1000);
  await s.step();
  reply = (request) => ({ ok: true, value: pending(request) });
  vi.advanceTimersByTime(2000);
  await s.step();
  expect(retries(write)).toEqual([
    { component: 'backend', event: 'copy_release_retry', attemptId, outcome: 'timeout', retryMs: 1000 },
    { component: 'backend', event: 'copy_release_retry', attemptId, outcome: 'execution_lost', retryMs: 2000 },
    { component: 'backend', event: 'copy_release_retry', attemptId, outcome: 'pending', retryMs: 4000 },
  ]);
  expect(s.state()).toEqual([{ state: 'pending' }]);
  write.mockRestore();
});

it('sets aside an item the agent refuses, for the rest of this start', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const s = setup(() => ({ ok: false, error: { kind: 'response', status: 409 } }));
  vi.useFakeTimers({ toFake: ['performance'] });
  await s.step();
  expect(write).toHaveBeenCalledWith(expect.stringContaining('copy_release_set_aside'));
  await s.step();
  expect(s.requests).toHaveLength(1);
  write.mockRestore();
});

it('sets aside a Run whose deletion began after discovery instead of failing', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const s = setup((request) => ({ ok: true, value: cleaned(request) }));
  vi.useFakeTimers({ toFake: ['performance'] });
  const page = await s.f.store.execute({ kind: 'scanOutputCopyReleases', query: { limit: 32 } } as never);
  expect(page).toMatchObject({ items: [{ scope, runId: s.f.key.runId }] });
  begin(s.f);
  await s.step();
  expect(s.requests).toHaveLength(0);
  expect(s.state()).toEqual([]);
  write.mockRestore();
});

it('sets an attempt with inconsistent records aside in metadata and does not offer it again (decision 064)', async () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const s = setup((request) => ({ ok: true, value: cleaned(request) }));
  // Task-owned synthetic corruption: one retained event row is gone.
  const guard = s.f.db.prepare("SELECT sql FROM sqlite_master WHERE name='run_event_retained'").get()?.sql;
  s.f.db.exec('DROP TRIGGER run_event_retained');
  s.f.db.prepare('DELETE FROM run_events WHERE seq=1').run();
  s.f.db.exec(String(guard));
  await s.step();
  expect(s.requests).toHaveLength(0);
  expect(s.state()).toEqual([]);
  const marker = s.f.db.prepare('SELECT attempt_id,reason,lane FROM attempt_set_asides').all();
  expect(marker).toEqual([{ attempt_id: s.f.key.attempt.attemptId, reason: 'event_history_mismatch', lane: 'copy_release' }]);
  const lines = write.mock.calls.map(([line]) => String(line));
  expect(lines.filter((line) => line.includes('"attempt_set_aside"') && line.includes('"lane":"copy_release"'))).toHaveLength(1);
  expect(lines.some((line) => line.includes('copy_release_set_aside') && line.includes('"code":"attempt_set_aside"'))).toBe(true);
  const page = await s.f.store.execute({ kind: 'scanOutputCopyReleases', query: { limit: 32 } } as never);
  expect(page).toEqual({ items: [], after: null });
  // Nor can a deletion begin: its outputs stay as they are.
  expect(() => begin(s.f)).toThrow('attempt_set_aside');
  expect(s.f.db.prepare('SELECT count(*) n FROM output_deletion_intents').get()).toEqual({ n: 0 });
  write.mockRestore();
});
