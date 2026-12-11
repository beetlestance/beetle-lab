import { expect, it } from 'vitest';
import { absenceFixture } from './fixture.js';
import { observed } from './stopped-history-fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';
import { scope, uuid } from '../storage/fixture.js';

const unavailable = expect.objectContaining({ code: 'unavailable' });

it.each([
  ['unparseable proof', 'UPDATE execution_output_absences SET proof_json=?', '{"version":'],
  ['foreign proof', 'UPDATE execution_output_absences SET proof_json=?', '{"version":1}'],
])('refuses a stored absence with %s on read', (_name, sql, value) => {
  const f = absenceFixture();
  f.adopt();
  corruptRow(f.db, 'execution_output_absences', sql, value);
  expect(() => f.absences.execute({ kind: 'absenceRead', binding: f.binding })).toThrow(unavailable);
});

it.each([
  ['journal authority', 'journal_authority', uuid(9001)],
  ['intent digest', 'intent_digest', 'e'.repeat(64)],
  ['run', 'run_id', uuid(9002)],
  ['refund', 'refunded_bytes', -1],
  ['run version', 'run_version', 1.5],
  ['state', 'state', 'paused'],
])('refuses a replayed absence finalization whose stored %s is corrupt', (_name, column, value) => {
  const f = absenceFixture();
  f.ready();
  const command = f.command();
  expect(f.finalize()).toMatchObject({ kind: 'finalized' });
  corruptRow(
    f.db,
    'execution_output_absence_finalizations',
    `UPDATE execution_output_absence_finalizations SET ${column}=?`,
    value,
  );
  expect(() => f.absences.execute({ kind: 'absenceFinalize', request: command })).toThrow(unavailable);
});

it.each([
  ['unparseable samples', 'canonical_json', '{"scope":'],
  ['mismatched digest', 'digest', 'f'.repeat(64)],
  ['negative size', 'bytes', -1],
])('refuses retained stopped history with %s on read', (_name, column, value) => {
  const f = absenceFixture();
  f.adopt();
  f.release({ exitEvidence: { exitCode: 137, oomKilled: true, observedAt: '2026-01-01T00:01:00Z' } });
  f.ingest();
  f.confirm();
  f.absences.execute({ kind: 'absenceFinalize', request: { ...f.command(), stoppedHistory: observed(f) } });
  corruptRow(f.db, 'execution_stopped_history', `UPDATE execution_stopped_history SET ${column}=?`, value);
  const key = { id: f.key.runId, scope, attemptId: f.key.attempt.attemptId };
  expect(() => f.store.execute({ kind: 'getRunStoppedHistory', key })).toThrow(unavailable);
});
