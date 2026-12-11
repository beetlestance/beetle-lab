import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { OutputAbsences } from '../../src/adapters/outbound/sqlite/output-absence/index.js';
import { initialize } from '../../src/adapters/outbound/sqlite/schema.js';
import { command as deletionCommand } from '../output-deletion/fixture.js';
import { scope } from '../storage/fixture.js';
import { absenceFixture } from './fixture.js';
import { observed } from './stopped-history-fixture.js';

// Absence-backed stopped history faults (docs/system/contracts/active-history.md and
// outputs-settlement.md): history settles only inside the one absence receipt.
type Fixture = ReturnType<typeof absenceFixture>;
type Request = ReturnType<Fixture['command']>;
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fixture() {
  const f = absenceFixture();
  f.adopt();
  f.release({ exitEvidence: { exitCode: 137, oomKilled: true, observedAt: '2026-01-01T00:01:00Z' } });
  f.ingest();
  f.confirm();
  return f;
}
type History = 'fetch' | ReturnType<typeof observed>;
const finalize = (f: Fixture, history: History, store = f.absences, request: Request = f.command()) =>
  store.execute({ kind: 'absenceFinalize', request: { ...request, stoppedHistory: history } });
const retained = (db: DatabaseSync) => db.prepare('SELECT * FROM execution_stopped_history').all();
const receipts = (db: DatabaseSync) => db.prepare('SELECT * FROM execution_output_absence_finalizations').all();
const usage = (db: DatabaseSync) =>
  Number(db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes);

it('mismatched scope: history for another attempt is refused before any receipt', () => {
  const f = fixture();
  const before = usage(f.db);
  const attempt = { ...f.binding.key.attempt, attemptId: '00000000-0000-4000-8000-000000000099' };
  const foreign = observed({ binding: { ...f.binding, key: { ...f.binding.key, attempt } } });
  expect(() => finalize(f, foreign)).toThrow();
  expect(retained(f.db)).toEqual([]);
  expect(receipts(f.db)).toEqual([]);
  expect(usage(f.db)).toBe(before);
  expect(finalize(f, observed(f))).toMatchObject({ kind: 'finalized', receipt: { reason: 'memory_limit' } });
  expect(retained(f.db)).toHaveLength(1);
});

it('stop during a checkpoint write: a failed history insert rolls back the whole receipt', () => {
  const f = fixture();
  const before = usage(f.db);
  f.db.exec(`CREATE TRIGGER fail_history AFTER INSERT ON execution_stopped_history
    BEGIN SELECT RAISE(ABORT,'synthetic history persistence failure'); END;`);
  expect(() => finalize(f, observed(f))).toThrow();
  expect(retained(f.db)).toEqual([]);
  expect(receipts(f.db)).toEqual([]);
  expect(usage(f.db)).toBe(before);
  expect(finalize(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  f.db.exec('DROP TRIGGER fail_history');
  const closed = finalize(f, observed(f));
  expect(closed).toMatchObject({ kind: 'finalized' });
  expect(retained(f.db)).toHaveLength(1);
  expect(finalize(f, 'fetch')).toEqual(closed);
});

it('restart before the receipt: a reopened database refetches and settles history exactly once', async () => {
  const f = fixture();
  expect(finalize(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  const request = f.command();
  const directory = await mkdtemp(join(tmpdir(), 'beetle-stopped-absence-restart-'));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'metadata.sqlite');
  f.db.prepare('VACUUM INTO ?').run(path);
  let db = initialize(path);
  cleanups.push(() => db.close());
  const before = usage(db);
  expect(receipts(db)).toEqual([]);
  expect(finalize(f, 'fetch', new OutputAbsences(db), request)).toEqual({ kind: 'pending', reason: 'history' });
  const closed = finalize(f, observed(f), new OutputAbsences(db), request);
  if (!closed || !('kind' in closed) || closed.kind !== 'finalized')
    throw new Error('Expected the absence to finalize');
  expect(usage(db)).toBe(before - closed.receipt.refundedBytes);
  db.close();
  db = initialize(path);
  const replay = new OutputAbsences(db);
  expect(finalize(f, observed(f), replay, request)).toEqual(closed);
  expect(finalize(f, 'fetch', replay, request)).toEqual(closed);
  expect(retained(db)).toHaveLength(1);
  expect(receipts(db)).toHaveLength(1);
  expect(usage(db)).toBe(before - closed.receipt.refundedBytes);
});

it('deletion during a read: deletion waits for the receipt and then withdraws the whole history', () => {
  const f = fixture();
  expect(finalize(f, 'fetch')).toEqual({ kind: 'pending', reason: 'history' });
  expect(() => f.store.execute({ kind: 'beginOutputDeletion', command: deletionCommand(f) })).toThrow(
    expect.objectContaining({ code: 'conflict' }),
  );
  const sample = observed(f);
  const closed = finalize(f, sample);
  expect(closed).toMatchObject({ kind: 'finalized' });
  const key = { id: f.key.runId, scope, attemptId: f.key.attempt.attemptId };
  const read = () => f.store.execute({ kind: 'getRunStoppedHistory', key });
  expect(read()).toEqual(JSON.parse(sample.json));
  f.store.execute({ kind: 'beginOutputDeletion', command: deletionCommand(f) });
  expect(() => read()).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(finalize(f, 'fetch')).toEqual(closed);
});
