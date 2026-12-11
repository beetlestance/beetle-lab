import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import type { OutputFinalizationRequest } from '../../src/ports/output-finalization.js';
import { OutputFinalizations } from '../../src/adapters/outbound/sqlite/output-finalization/index.js';
import { RunArtifacts } from '../../src/adapters/outbound/sqlite/run-artifacts/index.js';
import { initialize } from '../../src/adapters/outbound/sqlite/schema.js';
import { command as deletionCommand } from '../output-deletion/fixture.js';
import { observed } from '../output-absence/stopped-history-fixture.js';
import { finalizationFixture } from './fixture.js';

// Source-backed stopped history faults (docs/system/contracts/active-history.md and
// outputs-settlement.md): history settles only inside the one finalisation receipt.
type Fixture = ReturnType<typeof finalizationFixture>;
type History = OutputFinalizationRequest['stoppedHistory'];
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fixture() {
  const f = finalizationFixture({
    maximum: 10_000,
    result: (value) => ({
      ...value,
      completeness: 'missing',
      outcome: 'inconclusive',
      execution: { status: 'error', reason: 'engine_crash', exitCode: null, stoppedAt: '2026-01-01T00:00:00Z' },
      requiredAssertions: { required: 2, passed: 0, failed: 0, unknown: 2 },
      thresholds: [],
    }),
  });
  f.adopt();
  f.release({ exitEvidence: { exitCode: 137, oomKilled: true, observedAt: '2026-01-01T00:01:00Z' } });
  f.ingest();
  f.confirm();
  return f;
}
const finish = (f: Fixture, history: History, store = f.finalizations, request = f.command()) =>
  store.execute({
    kind: 'outputFinalize',
    request: { ...request, ...(history === undefined ? {} : { stoppedHistory: history }) },
  });
const retained = (db: DatabaseSync) => db.prepare('SELECT * FROM execution_source_stopped_history').all();
const receipts = (db: DatabaseSync) => db.prepare('SELECT * FROM execution_output_finalizations').all();
const sample = (f: Fixture, observation = observed(f)) => ({
  finalAgentSeq: f.envelope.closure.finalAgentSeq,
  observation,
});
const otherAttempt = '00000000-0000-4000-8000-000000000099';

it('mismatched scope: history for another attempt or journal is refused before any receipt', () => {
  const f = fixture();
  expect(finish(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  const usage = f.usage();
  const attempt = { ...f.binding.key.attempt, attemptId: otherAttempt };
  const foreignAttempt = observed({ binding: { ...f.binding, key: { ...f.binding.key, attempt } } });
  expect(() => finish(f, sample(f, foreignAttempt))).toThrow();
  const binding = { ...f.binding, journalAuthority: '44444444-4444-4444-8444-444444444444' };
  expect(() => finish(f, sample(f), f.finalizations, { ...f.command(), binding })).toThrow();
  expect(retained(f.db)).toEqual([]);
  expect(receipts(f.db)).toEqual([]);
  expect(f.usage()).toBe(usage);
  expect(finish(f, sample(f))).toMatchObject({ kind: 'finalized', receipt: { reason: 'memory_limit' } });
  expect(retained(f.db)).toHaveLength(1);
});

it('stop during a checkpoint write: a failed history insert rolls back the whole receipt', () => {
  const f = fixture();
  const usage = f.usage();
  f.db.exec(`CREATE TRIGGER fail_history AFTER INSERT ON execution_source_stopped_history
    BEGIN SELECT RAISE(ABORT,'synthetic history persistence failure'); END;`);
  expect(() => finish(f, sample(f))).toThrow();
  expect(retained(f.db)).toEqual([]);
  expect(receipts(f.db)).toEqual([]);
  expect(f.usage()).toBe(usage);
  expect(finish(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  f.db.exec('DROP TRIGGER fail_history');
  const closed = finish(f, sample(f));
  expect(closed).toMatchObject({ kind: 'finalized' });
  expect(retained(f.db)).toHaveLength(1);
  expect(finish(f, 'fetch')).toEqual(closed);
});

it('restart before the receipt: a reopened database refetches and settles history exactly once', async () => {
  const f = fixture();
  expect(finish(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  const request = f.command();
  const directory = await mkdtemp(join(tmpdir(), 'beetle-stopped-restart-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'metadata.sqlite');
  f.db.prepare('VACUUM INTO ?').run(path);
  let db = initialize(path);
  cleanups.push(() => db.close());
  const usage = () =>
    Number(db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes);
  const before = usage();
  expect(receipts(db)).toEqual([]);
  expect(finish(f, 'fetch', new OutputFinalizations(db), request)).toEqual({ kind: 'pending', reason: 'history' });
  const closed = finish(f, sample(f), new OutputFinalizations(db), request);
  if (closed.kind !== 'finalized') throw new Error('Expected the source to finalize');
  expect(usage()).toBe(before - closed.receipt.refundedBytes);
  db.close();
  db = initialize(path);
  const replay = new OutputFinalizations(db);
  expect(finish(f, sample(f), replay, request)).toEqual(closed);
  expect(finish(f, 'fetch', replay, request)).toEqual(closed);
  expect(retained(db)).toHaveLength(1);
  expect(receipts(db)).toHaveLength(1);
  expect(usage()).toBe(before - closed.receipt.refundedBytes);
});

it('deletion during a read: deletion waits for the receipt and then withdraws the whole history', () => {
  const f = fixture();
  expect(finish(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  expect(() => f.store.execute({ kind: 'beginOutputDeletion', command: deletionCommand(f) })).toThrow(
    expect.objectContaining({ code: 'conflict' }),
  );
  const observation = observed(f);
  const closed = finish(f, sample(f, observation));
  if (closed.kind !== 'finalized') throw new Error('Expected the source to finalize');
  const { organizationId, workspaceId, attemptId } = f.binding.key.attempt;
  const scope = { kind: 'workspace' as const, organizationId, workspaceId };
  const read = () =>
    new RunArtifacts(f.db, f.reads).execute({
      kind: 'getRunStoppedHistory',
      key: { id: f.binding.key.runId, scope, attemptId },
    });
  expect(read()).toEqual(JSON.parse(observation.json));
  expect(f.store.execute({ kind: 'beginOutputDeletion', command: deletionCommand(f) })).toMatchObject({
    retainedPayloadBytes: closed.receipt.retainedPayloadBytes,
  });
  expect(() => read()).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(finish(f, 'fetch')).toEqual(closed);
});
