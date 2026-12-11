import { expect, it } from 'vitest';
import { fixture } from './fixture.js';

type F = ReturnType<typeof fixture>;
function note(f: F, runId: string, text: string) {
  const run = f.db.prepare('SELECT organization_id,workspace_id FROM runs WHERE id=?').get(runId);
  f.db
    .prepare('INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note,updated_at) VALUES(?,?,?,1,?,?)')
    .run(runId, String(run?.organization_id), String(run?.workspace_id), text, '2026-01-01T00:00:00.000Z');
}
const rows = (f: F, table: string, runId: string) =>
  f.db.prepare(`SELECT count(*) n FROM ${table} WHERE run_id=?`).get(runId)?.n;

it('settles a noted Run and removes its note and search postings with it', () => {
  const f = fixture();
  const runId = String(f.db.prepare('SELECT run_id FROM backend_cleanup_controls').get()?.run_id);
  note(f, runId, 'flicker probe');
  expect(rows(f, 'history_note_grams', runId)).toBeGreaterThan(0);
  expect(f.settle()).toMatchObject({ key: f.key });
  expect(f.db.prepare('SELECT 1 FROM runs WHERE id=?').get(runId)).toBeUndefined();
  expect(rows(f, 'run_notes', runId)).toBe(0);
  expect(rows(f, 'history_note_grams', runId)).toBe(0);
  // Replay of the stored settlement stays exact once the note is gone.
  expect(f.settle()).toMatchObject({ key: f.key });
});
it('still refuses deleting a note outside the settlement of its own Run', () => {
  const f = fixture();
  const runId = String(f.db.prepare('SELECT run_id FROM backend_cleanup_controls').get()?.run_id);
  note(f, runId, 'kept note');
  expect(() => f.db.prepare('DELETE FROM run_notes WHERE run_id=?').run(runId)).toThrow(/retained run note/);
  expect(rows(f, 'run_notes', runId)).toBe(1);
});
