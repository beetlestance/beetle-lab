import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { readJournalAuthority } from '../../src/journal/authority.js';
import { inspectColdJournal, inspectColdJournalForUpgrade } from '../../src/journal/cold-inspection/index.js';
import { admissionFixture, now, scope } from '../admission/fixtures.js';

const f = admissionFixture();

function cold<T>(path: string, read: (db: DatabaseSync, authority: string) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    return read(db, readJournalAuthority(db));
  } finally {
    db.close();
  }
}

it('treats an absence-closed admitted attempt as terminal, though its frozen row never reaches exited', async () => {
  const path = f.path(); const journal = await f.configured(path); const offer = f.job(); const key = scope(offer);
  await f.enqueue(journal, offer); await f.admit(journal, offer);
  await f.close(journal);
  // Admitted and charged: the upgrade must still refuse.
  expect(cold(path, inspectColdJournalForUpgrade).blockers).toEqual(
    expect.arrayContaining(['journal_reservations', 'journal_attempts']),
  );
  const reopened = await f.configured(path);
  await reopened.admission({ kind: 'abortUnstarted', key });
  expect(await reopened.closeOutputAbsence(key)).toMatchObject({ admission: { disposition: 'never_started' } });
  await reopened.acknowledge({ protocolVersion: '1.0', ...key, throughSeq: 1 });
  await f.close(reopened);
  const facts = cold(path, (db, authority) => {
    expect(db.prepare('SELECT state FROM accepted_attempts').get()?.state).toBe('admitted');
    return inspectColdJournalForUpgrade(db, authority);
  });
  expect(facts.blockers).toEqual([]);
  expect(() => cold(path, inspectColdJournal)).not.toThrow();
});

it('treats a fresh cancelled refusal with an absence closure as terminal', async () => {
  const path = f.path(); const journal = await f.open(path); const offer = f.offer(); const key = scope(offer);
  await journal.cancelOriginal({ offer, now });
  await f.close(journal);
  expect(cold(path, inspectColdJournalForUpgrade).blockers).toContain('journal_attempts');
  const reopened = await f.open(path);
  await reopened.closeOutputAbsence(key);
  await f.close(reopened);
  expect(cold(path, inspectColdJournalForUpgrade).blockers).toEqual([]);
});
