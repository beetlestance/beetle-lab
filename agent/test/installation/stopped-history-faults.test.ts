import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { decodeLiveMetricHistory, encodeLiveMetricHistory } from '@beetle/contracts/api';
import { exitedAttempt, writeCheckpoint } from './stopped-history-fixture.js';
import { fixture } from './fixtures.js';
import { recoverStoppedObservation } from '../../src/installation/stopped-history.js';
import { initialize } from '../../src/journal/schema.js';
import { Store } from '../../src/journal/store.js';
import { owner } from '../../src/journal/sql.js';

// Absence-side stopped history faults (docs/system/contracts/active-history.md, internal stopped
// checkpoint read): the observation commits only with the original absence receipt, exactly once.
const environments = fixture();
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const rows = (path: string) => {
  const db = initialize(path);
  try {
    return db.prepare('SELECT attempt_id, history_digest, charged_bytes FROM stopped_history_observations').all();
  } finally {
    db.close();
  }
};

/** An exited attempt whose absence close never committed, with a valid checkpoint on disk. */
async function beforeReceipt() {
  const f = await exitedAttempt(environments, { withholdAbsence: true });
  await writeCheckpoint(f.path, f.approval);
  expect(await f.journal.readOutputAbsence(f.key)).toBeNull();
  expect(await f.journal.readStoppedHistoryClosure(f.key)).toBeNull();
  const observation = (await recoverStoppedObservation(f.options))!;
  expect(observation).toBeDefined();
  // The interrupted owner reports no clean shutdown; after restart only committed journal state counts.
  await expect(f.manager.close()).rejects.toMatchObject({ reason: 'cleanup' });
  await environments.close(f.journal);
  return { ...f, observation };
}

it('restart before the receipt: recovers identical history from disk and commits it exactly once', async () => {
  const f = await beforeReceipt();
  expect(rows(f.journalPath)).toEqual([]);
  const restarted = await environments.open(f.journalPath);
  expect(await restarted.readOutputAbsence(f.key)).toBeNull();
  expect(await restarted.readStoppedHistoryClosure(f.key)).toBeNull();
  const recovered = (await recoverStoppedObservation({ ...f.options, tasks: restarted.stagingNamespace }))!;
  expect(recovered).toEqual(f.observation);
  const absence = await restarted.closeOutputAbsence(f.key, recovered.json);
  expect(absence?.admission).toEqual({ state: 'released', disposition: 'settled' });
  const closure = { absence, observation: { ...recovered, digest: hash(recovered.json) } };
  expect(await restarted.readStoppedHistoryClosure(f.key)).toEqual(closure);
  expect(await restarted.closeOutputAbsence(f.key, recovered.json)).toEqual(absence);
  expect(await restarted.closeOutputAbsence(f.key)).toEqual(absence);
  await environments.close(restarted);
  expect(rows(f.journalPath)).toEqual([
    { attempt_id: f.key.attemptId, history_digest: recovered.digest, charged_bytes: recovered.bytes + 256 },
  ]);
  const again = await environments.open(f.journalPath);
  expect(await again.readStoppedHistoryClosure(f.key)).toEqual(closure);
});

it('stop during a checkpoint write: a failed history write rolls back the absence and its quota', async () => {
  const f = await beforeReceipt();
  const db = initialize(f.journalPath);
  try {
    db.exec(`CREATE TRIGGER fail_history AFTER INSERT ON stopped_history_observations
      BEGIN SELECT RAISE(ABORT,'synthetic history persistence failure'); END;`);
    const store = new Store(db);
    const before = owner(db, f.key);
    const close = { kind: 'outputAbsenceClose', key: f.key, stoppedHistory: f.observation.json } as const;
    expect(() => store.execute({ ...close, id: 1 })).toThrow();
    expect(store.execute({ kind: 'outputAbsenceRead', id: 2, key: f.key })).toBeNull();
    expect(store.execute({ kind: 'outputStoppedHistoryRead', id: 3, key: f.key })).toBeNull();
    expect(owner(db, f.key)).toEqual(before);
    db.exec('DROP TRIGGER fail_history');
    const absence = store.execute({ ...close, id: 4 });
    expect(store.execute({ kind: 'outputStoppedHistoryRead', id: 5, key: f.key })).toEqual({
      absence,
      observation: f.observation,
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

it('mismatched scope: history encoded for another attempt is not retained and cannot be added later', async () => {
  const f = await beforeReceipt();
  const other = { ...f.key, attemptId: '00000000-0000-4000-8000-000000000099' };
  const value = decodeLiveMetricHistory(Buffer.from(f.observation.json), hash);
  const foreign = new TextDecoder().decode(
    encodeLiveMetricHistory({ ...value, scope: other, prefix: { ...value.prefix, scope: other } }, hash, other),
  );
  const restarted = await environments.open(f.journalPath);
  const absence = await restarted.closeOutputAbsence(f.key, foreign);
  expect(absence?.admission).toEqual({ state: 'released', disposition: 'settled' });
  expect(await restarted.readStoppedHistoryClosure(f.key)).toEqual({ absence, observation: null });
  expect(await restarted.closeOutputAbsence(f.key, f.observation.json)).toEqual(absence);
  expect(await restarted.readStoppedHistoryClosure(f.key)).toEqual({ absence, observation: null });
  await expect(restarted.readStoppedHistoryClosure(other)).rejects.toMatchObject({ code: 'not_found' });
  await environments.close(restarted);
  expect(rows(f.journalPath)).toEqual([]);
});
