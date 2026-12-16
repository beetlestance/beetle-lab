import { expect, it } from 'vitest';
import type { Run, WorkspaceScope } from '@beetle/contracts/api';
import { prepareRetryRunCommand } from '../../src/application/runs/index.js';
import { claimsFixture } from '../storage/dispatch-claim-fixtures.js';
import { cancelCommand } from '../storage/run-cancellation-fixtures.js';
import { digest, requestId, scope, uuid } from '../storage/fixture.js';
import { count, pass, retireWorkspace } from './fixture.js';

/**
 * Evidence for the namespaces plan (docs/plans/namespaces.md): two of the classes decision 034
 * skips cannot occur in valid data. A retry is a new one-attempt Run (decision 050), and an
 * export job can never be bound to a performance Run's attempt or queue order (migration 015).
 */
function retry(f: ReturnType<typeof claimsFixture>, retryOf: string, id: number): Run {
  const command = prepareRetryRunCommand(
    {
      kind: 'retryRun',
      id: uuid(id),
      attemptId: uuid(id + 100),
      requestedAt: '2026-11-12T00:00:00.000Z',
      retryOf,
      request: { scope: scope as WorkspaceScope, requestId: requestId() },
    },
    digest,
  );
  return f.store.execute({ kind: 'run', command }) as Run;
}

it('reclaims a retried Run and its retry alike: each is a one-attempt Run of its own (decision 050)', () => {
  const f = claimsFixture();
  try {
    const source = f.add(70).runId;
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(source) });
    const copy = retry(f, source, 80);
    expect(copy.retryOf).toBe(source);
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(copy.id) });
    for (const runId of [source, copy.id])
      expect(count(f.db, 'SELECT count(*) n FROM attempts WHERE run_id=?', runId)).toBe(1);
    retireWorkspace(f.store, uuid(1), uuid(2));
    expect(pass(f.store).begun.sort()).toEqual([source, copy.id].sort());
    expect(count(f.db, 'SELECT count(*) n FROM output_deletion_intents WHERE run_id IN (?,?)', source, copy.id)).toBe(
      2,
    );
  } finally {
    f.db.close();
  }
});

it('refuses an export job bound to a performance Run attempt or queue order, so no Run is export-linked', () => {
  const f = claimsFixture();
  try {
    const attemptId = f.add(70).attempt.attemptId;
    const order = Number(
      f.db.prepare('SELECT queue_order q FROM execution_orders WHERE attempt_id=?').get(attemptId)?.q,
    );
    expect(Number.isSafeInteger(order)).toBe(true);
    const insert = (attempt: string, queueOrder: number) =>
      f.db
        .prepare(
          `INSERT INTO export_jobs(id,organization_id,workspace_id,suite_id,revision_id,attempt_id,queue_order,original_id,state,version)
           VALUES(?,?,?,?,?,?,?,?, 'queued',1)`,
        )
        .run(uuid(9001), uuid(1), uuid(2), uuid(50), uuid(60), attempt, queueOrder, uuid(9001));
    expect(() => insert(attemptId, order)).toThrow(/export order mismatch/);
    expect(() => insert(uuid(9002), order)).toThrow(/export order mismatch/);
    expect(() =>
      f.db.prepare("INSERT INTO execution_orders(purpose,attempt_id) VALUES('standalone_export',?)").run(attemptId),
    ).toThrow(/retained execution order/);
    expect(count(f.db, 'SELECT count(*) n FROM export_jobs')).toBe(0);
  } finally {
    f.db.close();
  }
});
