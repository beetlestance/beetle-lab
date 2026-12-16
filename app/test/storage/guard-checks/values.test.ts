import { describe, expect, it } from 'vitest';
import { encodeCanonicalJson } from '@beetle/contracts';
import { pendingRunHistorySummary } from '@beetle/contracts/api';
import { captureOutputAbsence } from '@beetle/contracts/output-source';
import {
  admitAbsenceProof,
  admitExportAbsence,
  outputAbsenceDigest,
} from '../../../src/adapters/outbound/sqlite/output-absence/values.js';
import { admitHistorySummary, historySummaryValid } from '../../../src/adapters/outbound/sqlite/run-history/values.js';
import { historySearchTermsJson } from '../../../src/adapters/outbound/sqlite/run-search-fold.js';
import { sha256 } from '../../../src/adapters/outbound/sqlite/input-values.js';
import { absenceFixture } from '../../output-absence/fixture.js';
import { expectTriggerRefusal } from '../corrupt-row-fixture.js';
import { hex, metadata, uuid } from './fixture.js';

describe('output absence digest: pure value, checked before the insert', () => {
  it('admits only an exact canonical proof under its own digest, and SQL agrees', () => {
    // The payload fixture closes its own connection after each test.
    const f = absenceFixture();
    const canonical = encodeCanonicalJson(captureOutputAbsence(f.proof), 2048);
    expect(outputAbsenceDigest(canonical)).toBe(sha256(canonical));
    expect(() => admitAbsenceProof(canonical, sha256(canonical))).not.toThrow();
    const spaced = JSON.stringify(JSON.parse(canonical), null, 1);
    for (const [json, digest] of [
      [canonical, hex('0')],
      [spaced, sha256(spaced)],
      ['{"version":1}', sha256('{"version":1}')],
      ['x'.repeat(2049), sha256('x'.repeat(2049))],
    ] as const) {
      expectTriggerRefusal(() => admitAbsenceProof(json, digest), 'exact canonical absence required');
      // The trigger's own predicate, alone on the connection, gives the same verdict.
      expect(f.db.prepare('SELECT output_absence_digest(?) IS ? ok').get(json, digest)?.ok).toBe(0);
    }
    expect(f.db.prepare('SELECT output_absence_digest(?) d').get(canonical)?.d).toBe(sha256(canonical));
  });

  it('the export check refuses exactly as the CHECK constraint does, each on its own', () => {
    const db = metadata();
    try {
      // Only the CHECK constraint stays: the table's SQL-only custody trigger would refuse first.
      for (const row of db
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='export_absences'")
        .all())
        db.exec(`DROP TRIGGER "${String(row.name)}"`);
      const insert = () => db.prepare('INSERT INTO export_absences VALUES(?,?,?)').run(uuid(41), hex('4'), '{}');
      let native: unknown;
      try {
        insert();
      } catch (error) {
        native = error;
      }
      let app: unknown;
      try {
        admitExportAbsence('{}', hex('4'));
      } catch (error) {
        app = error;
      }
      expect(app).toMatchObject({ ...(native as object), message: (native as Error).message });
      expect((app as Error).message).toBe('CHECK constraint failed: output_absence_digest(proof_json) IS proof_digest');
    } finally {
      db.close();
    }
  });
});

describe('history summary: pure row validation, checked before the update', () => {
  const id = uuid(51);
  const attempt = uuid(52);
  const text = encodeCanonicalJson(pendingRunHistorySummary({ id, activeAttemptId: attempt }), 2048);

  it('admits only a summary naming this Run and attempt, and SQL agrees', () => {
    const db = metadata();
    try {
      expect(historySummaryValid(text, id, attempt)).toBe(true);
      expect(() => admitHistorySummary(text, id, attempt)).not.toThrow();
      for (const [json, run, active] of [
        [text, uuid(53), attempt],
        [text, id, uuid(53)],
        ['{', id, attempt],
        [`${text}${' '.repeat(2049)}`, id, attempt],
      ] as const) {
        expectTriggerRefusal(() => admitHistorySummary(json, run, active), 'invalid history projection');
        expect(db.prepare('SELECT valid_history_summary(?,?,?) ok').get(json, run, active)?.ok).toBe(0);
      }
      expect(db.prepare('SELECT valid_history_summary(?,?,?) ok').get(text, id, attempt)?.ok).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('history search terms: pure fold, no guard to split', () => {
  it('the exported fold is what the trigger function returns', () => {
    const db = metadata();
    try {
      for (const name of ['checkout', 'Ünïcode name', ''])
        expect(db.prepare('SELECT history_search_terms(?) t').get(name)?.t).toBe(historySearchTermsJson(name));
      expect(() => historySearchTermsJson(1)).toThrow('Invalid indexed name');
    } finally {
      db.close();
    }
  });
});
