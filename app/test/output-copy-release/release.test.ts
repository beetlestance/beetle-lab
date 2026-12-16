import { expect, it } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import { captureSettlementRequest, settlementRequestDigest } from '@beetle/contracts/output-settlement';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { OutputCopyReleasePage } from '../../src/ports/output-deletion-metadata.js';
import type { BackendSettlementResult } from '../../src/ports/output-settlement-metadata.js';
import { copyReleaseId } from '../../src/domain/copy-release/index.js';
import {
  captureDeletionOperation,
  captureDeletionReply,
} from '../../src/adapters/outbound/sqlite/output-deletion/index.js';
import { ready, begin, file, plan, scope, command } from '../output-deletion/fixture.js';
import { cleaned, hash } from '../output-deletion/cleanup-ack/fixture.js';
import { absenceFixture } from '../output-absence/fixture.js';

type Fixture = {
  store: { execute(operation: unknown): unknown };
  key: { runId: string; attempt: { attemptId: string } };
};
function release(f: Fixture) {
  const key = { scope, runId: f.key.runId, attemptId: f.key.attempt.attemptId };
  return {
    key,
    scan: () => f.store.execute({ kind: 'scanOutputCopyReleases', query: { limit: 32 } }) as OutputCopyReleasePage,
    request: () => f.store.execute({ kind: 'getOutputCopyReleaseRequest', key }) as RetirementRequest,
    record: (reply: unknown) => f.store.execute({ kind: 'recordOutputCopyRelease', request: { key, reply } }),
  };
}
const rows = (f: { db: { prepare(sql: string): { all(): unknown[] } } }) =>
  f.db.prepare('SELECT release_id,state FROM output_copy_releases').all();

it('releases a finalised source under a deterministic release ID and records only a cleaned reply', () => {
  const f = ready(1);
  const r = release(f);
  const id = copyReleaseId(r.key.attemptId, hash);
  expect(validateApi('Uuid', id).ok).toBe(true);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(r.scan()).toEqual({ items: [r.key], after: null });
  expect(rows(f)).toEqual([]);
  const request = r.request();
  expect(request).toMatchObject({ deletionId: id, runId: r.key.runId, closure: { kind: 'source', finalAgentSeq: 2 } });
  expect(rows(f)).toEqual([{ release_id: id, state: 'pending' }]);
  expect(r.request()).toEqual(request);
  expect(rows(f)).toHaveLength(1);
  expect(() => r.record({ ...cleaned(request), state: 'pending' })).toThrow();
  expect(() => r.record({ ...cleaned(request), runId: '00000000-0000-4000-8000-000000000999' })).toThrow();
  expect(r.record(cleaned(request))).toEqual({ key: r.key, releaseId: id, state: 'cleaned' });
  expect(r.record(cleaned(request))).toEqual({ key: r.key, releaseId: id, state: 'cleaned' });
  expect(rows(f)).toEqual([{ release_id: id, state: 'cleaned' }]);
  expect(r.scan()).toEqual({ items: [], after: null });
});

it('releases a finalised absence with its proof closure', () => {
  const f = absenceFixture({ end: 2 });
  f.ready();
  expect(f.finalize()).toMatchObject({ kind: 'finalized' });
  const r = release(f);
  expect(r.scan().items).toEqual([r.key]);
  expect(r.request().closure).toEqual({ kind: 'absence', proofDigest: f.command().proofDigest, finalAgentSeq: 2 });
});

it('leaves a Run whose deletion began to the deletion lanes', () => {
  const f = ready(0);
  const r = release(f);
  begin(f);
  expect(r.scan()).toEqual({ items: [], after: null });
  expect(() => r.request()).toThrow('conflict');
  expect(rows(f)).toEqual([]);
});

it('binds worker operations and replies to their key and release ID', () => {
  const f = ready(0);
  const r = release(f);
  const operation = { kind: 'getOutputCopyReleaseRequest' as const, key: r.key };
  expect(captureDeletionOperation(operation)).toEqual(operation);
  const reply = r.request();
  expect(captureDeletionReply(operation, reply)).toEqual(reply);
  expect(() =>
    captureDeletionReply(operation, { ...reply, deletionId: '00000000-0000-4000-8000-000000000999' }),
  ).toThrow();
  expect(() => captureDeletionOperation({ ...operation, extra: 1 })).toThrow();
  const scan = { kind: 'scanOutputCopyReleases' as const, query: { limit: 1 } };
  expect(() => captureDeletionReply(scan, { items: [r.key], after: null })).toThrow();
  expect(captureDeletionReply(scan, { items: [r.key], after: r.key.attemptId })).toEqual({
    items: [r.key],
    after: r.key.attemptId,
  });
});

it('a later deletion reuses the release request, its cleaned reply and settles the release row away', () => {
  const f = ready(1);
  const r = release(f);
  const released = r.request();
  r.record(cleaned(released));
  const original = command(f);
  f.store.execute({ kind: 'beginOutputDeletion', command: original });
  const key = { scope, id: original.id, runId: f.key.runId };
  const native = plan(file(f, key, 0));
  f.store.execute({
    kind: 'recordOutputDeletionPlan',
    request: { key: { ...key, ordinal: 0 }, expectedVersion: 1, plan: native },
  });
  f.store.execute({
    kind: 'recordOutputDeletionAbsence',
    request: { key: { ...key, ordinal: 0 }, expectedVersion: 2, receipt: { ...native, phase: 'absent' } },
  });
  const request = f.store.execute({ kind: 'getOutputRetirementRequest', key }) as RetirementRequest;
  expect(request).toEqual(released);
  const ack = f.store.execute({ kind: 'recordOutputCleanupAck', request: { key, reply: cleaned(request) } }) as {
    replyDigest: string;
  };
  const settlement = captureSettlementRequest({ version: 1, retirement: request, cleanupReplyDigest: ack.replyDigest });
  const agentReply = {
    version: 1 as const,
    state: 'settled' as const,
    requestDigest: settlementRequestDigest(settlement, hash),
    cleanupReplyDigest: ack.replyDigest,
    tombstoneDigest: 'd'.repeat(64),
    chargedBytes: 4096 as const,
  };
  const result = f.store.execute({
    kind: 'settleBackendOutput',
    request: { key, agentReply },
  }) as BackendSettlementResult;
  expect(result).toMatchObject({ attemptId: f.key.attempt.attemptId, kind: 'source' });
  expect(rows(f)).toEqual([]);
  const tombstone = f.db.prepare('SELECT deletion_id FROM backend_retired_runs').get();
  expect(tombstone).toEqual({ deletion_id: original.id });
});

it('a deletion without a release keeps its own deletion ID', () => {
  const f = ready(0);
  const { key } = begin(f);
  expect((f.store.execute({ kind: 'getOutputRetirementRequest', key }) as RetirementRequest).deletionId).toBe(key.id);
});
