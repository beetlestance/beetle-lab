import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { exitedAttempt, writeCheckpoint } from './stopped-history-fixture.js';
import { fixture } from './fixtures.js';
import { JournalError } from '../../src/journal/index.js';
import { createEntry } from '../../src/installation/entry.js';
import { reconcileAbsence } from '../../src/installation/absence.js';
import { initialize } from '../../src/journal/schema.js';
import { recoverStoppedObservation } from '../../src/installation/stopped-history.js';

const environments = fixture();
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const exited = (publish = false) => exitedAttempt(environments, { publish });

it('binds recoverable observations to the exited launch and prepared output directory', async () => {
  const f = await exited();
  expect(f.options.snapshot.state).toBe('exited');
  await writeCheckpoint(f.path, f.approval);
  const result = await recoverStoppedObservation(f.options);
  expect(result).toBeDefined();
  expect(result?.bytes).toBe(Buffer.byteLength(result!.json));
  expect(result?.digest).toBe(hash(result!.json));
  expect(JSON.parse(result!.json)).toMatchObject({
    scope: f.options.launch.key,
    samples: [{ sequence: 1, startTimeMs: 0, endTimeMs: 1000 }],
  });
});

it('reads no task when physical exit or settled start authority is absent', async () => {
  const f = await exited();
  const { exitEvidence, ...snapshot } = f.options.snapshot;
  void exitEvidence;
  const readTask = vi.fn(f.options.tasks.readTask);
  expect(await recoverStoppedObservation({ ...f.options, snapshot, tasks: { readTask } })).toBeUndefined();
  expect(readTask).not.toHaveBeenCalled();
  expect(
    await recoverStoppedObservation({
      ...f.options,
      reservation: { ...f.options.reservation, startToken: 'another-launch' },
      tasks: { readTask },
    }),
  ).toBeUndefined();
  expect(readTask).not.toHaveBeenCalled();
});

it('refuses a different staging namespace even with a valid checkpoint', async () => {
  const f = await exited();
  await writeCheckpoint(f.path, f.approval);
  expect(await recoverStoppedObservation({ ...f.options, namespaceIdentity: 'f'.repeat(64) })).toBeUndefined();
});

it('commits verified observations with the absence and replays the original bytes', async () => {
  const f = await exited(true);
  const proof = await f.journal.readOutputAbsence(f.key);
  expect(proof?.admission).toEqual({ state: 'released', disposition: 'settled' });
  const record = await f.journal.readStoppedHistoryClosure(f.key);
  expect(record?.absence).toEqual(proof);
  const recovered = record?.observation;
  expect(recovered?.digest).toBe(hash(recovered!.json));
  expect(JSON.parse(recovered!.json)).toMatchObject({ scope: f.key, samples: [{ sequence: 1 }] });
  expect(await f.journal.closeOutputAbsence(f.key)).toEqual(proof);
  expect(await f.journal.readStoppedHistoryClosure(f.key)).toEqual(record);
  await environments.close(f.journal);
  const restarted = await environments.open(f.journalPath);
  expect(await restarted.readStoppedHistoryClosure(f.key)).toEqual(record);
});

it('keeps the no-history decision immutable after the original absence commits', async () => {
  const f = await exited();
  const record = await f.journal.readStoppedHistoryClosure(f.key);
  expect(record).toMatchObject({ absence: { finalAgentSeq: f.options.snapshot.lastSeq }, observation: null });
  await writeCheckpoint(f.path, f.approval);
  const later = (await recoverStoppedObservation(f.options))!;
  expect(later).toBeDefined();
  expect(await f.journal.closeOutputAbsence(f.key, later.json)).toEqual(record!.absence);
  expect(await f.journal.readStoppedHistoryClosure(f.key)).toEqual(record);
  await environments.close(f.journal);
  const db = initialize(f.journalPath);
  try {
    expect(() =>
      db
        .prepare(
          'INSERT INTO stopped_history_observations(attempt_id,history_json,history_digest,charged_bytes) VALUES(?,?,?,?)',
        )
        .run(f.key.attemptId, later.json, later.digest, later.bytes + 256),
    ).toThrow(/requires settled absence/);
  } finally {
    db.close();
  }
});

it('defers transient task lookup pressure instead of dropping eligible history', async () => {
  const f = await exited();
  const readTask = vi.fn(async () => {
    throw new JournalError('queue_full');
  });
  await expect(recoverStoppedObservation({ ...f.options, tasks: { readTask } })).rejects.toMatchObject({
    code: 'queue_full',
  });
});

it('refuses absence retry after native history cleanup failed', async () => {
  const f = await exited();
  const entry = createEntry(f.key);
  entry.cleanupFailed = true;
  const retire = vi.fn(async () => {});
  await expect(reconcileAbsence(f.installation, entry, retire)).rejects.toMatchObject({ reason: 'cleanup' });
  expect(retire).not.toHaveBeenCalled();
});
