import { expect, it } from 'vitest';
import type { BackendSettlementResult } from '../../src/ports/output-settlement-metadata.js';
import { claimsFixture } from '../storage/dispatch-claim-fixtures.js';
import { cancelCommand } from '../storage/run-cancellation-fixtures.js';
import { requestId, scope, uuid } from '../storage/fixture.js';
import { count, pass, retireWorkspace, usage } from './fixture.js';

it('retirement releases pins; reclaim then removes pinned and noted Runs with their notes (decision 056)', () => {
  const f = claimsFixture();
  try {
    const [pinned, noted] = [70, 71].map((id) => {
      const runId = f.add(id).runId;
      f.store.execute({ kind: 'cancelRun', command: cancelCommand(runId) });
      return runId;
    }) as [string, string];
    f.db
      .prepare('INSERT INTO run_pins SELECT id,organization_id,workspace_id,?,? FROM runs WHERE id=?')
      .run('2026-11-12T00:00:00.000Z', requestId(), pinned);
    f.db
      .prepare(
        "INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note) SELECT id,organization_id,workspace_id,1,'Kept' FROM runs WHERE id=?",
      )
      .run(noted);
    expect(pass(f.store).begun).toEqual([]);
    retireWorkspace(f.store, uuid(1), uuid(2));
    expect(count(f.db, 'SELECT count(*) n FROM run_pins')).toBe(0);
    expect(new Set(pass(f.store).begun)).toEqual(new Set([pinned, noted]));
    for (const runId of [pinned, noted]) {
      const intent = f.db.prepare('SELECT id FROM output_deletion_intents WHERE run_id=?').get(runId)!;
      const charged = usage(f.db);
      const result = f.store.execute({
        kind: 'settleBackendOutput',
        request: { key: { scope, id: String(intent.id), runId }, agentReply: null },
      }) as BackendSettlementResult;
      expect(result.kind).toBe('unsent');
      expect(usage(f.db)).toBe(charged - result.refundedBytes);
      expect(count(f.db, 'SELECT count(*) n FROM runs WHERE id=?', runId)).toBe(0);
      expect(count(f.db, 'SELECT count(*) n FROM backend_retired_runs WHERE run_id=?', runId)).toBe(1);
    }
    expect(count(f.db, 'SELECT count(*) n FROM run_notes')).toBe(0);
    expect(count(f.db, 'SELECT count(*) n FROM history_note_grams')).toBe(0);
    expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    f.db.close();
  }
});

it('keeps a retirement that fails later atomic: its pins come back with the refusal', () => {
  const f = claimsFixture();
  try {
    const runId = f.add(70).runId;
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(runId) });
    f.add(71);
    f.db
      .prepare('INSERT INTO run_pins SELECT id,organization_id,workspace_id,?,? FROM runs WHERE id=?')
      .run('2026-11-12T00:00:00.000Z', requestId(), runId);
    // Run 71 is still queued, so retirement is refused as unfinished and nothing changes.
    expect(() => retireWorkspace(f.store, uuid(1), uuid(2))).toThrow();
    expect(count(f.db, 'SELECT count(*) n FROM run_pins')).toBe(1);
  } finally {
    f.db.close();
  }
});
