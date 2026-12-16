import { expect, it } from 'vitest';
import { ready, scope } from '../output-deletion/fixture.js';

function released() {
  const f = ready(0);
  const key = { scope, runId: f.key.runId, attemptId: f.key.attempt.attemptId };
  f.store.execute({ kind: 'getOutputCopyReleaseRequest', key });
  const row = f.db.prepare('SELECT * FROM output_copy_releases').get()!;
  return { f, row };
}

it('refuses a release row for an original without a finalisation receipt or not starting pending', () => {
  const { f, row } = released();
  f.db.exec('DELETE FROM output_copy_releases WHERE 0');
  const insert = f.db.prepare(
    'INSERT INTO output_copy_releases(attempt_id,run_id,organization_id,workspace_id,release_id,state) VALUES(?,?,?,?,?,?)',
  );
  const other = '00000000-0000-4000-8000-000000000999';
  expect(() => insert.run(row.attempt_id!, other, row.organization_id!, row.workspace_id!, other, 'pending')).toThrow();
  expect(() =>
    insert.run(row.attempt_id!, row.run_id!, row.organization_id!, row.workspace_id!, other, 'pending'),
  ).toThrow();
});

it('only moves a release from pending to cleaned and never changes its identity', () => {
  const { f } = released();
  expect(() => f.db.exec("UPDATE output_copy_releases SET release_id='00000000-0000-4000-8000-000000000999'")).toThrow(
    'immutable copy release',
  );
  f.db.exec("UPDATE output_copy_releases SET state='cleaned'");
  expect(() => f.db.exec("UPDATE output_copy_releases SET state='pending'")).toThrow('immutable copy release');
  expect(() => f.db.exec("UPDATE output_copy_releases SET state='cleaned'")).toThrow('immutable copy release');
});

it('keeps a release row outside the settlement purge of its exact attempt', () => {
  const { f } = released();
  expect(() => f.db.exec('DELETE FROM output_copy_releases')).toThrow('retained copy release');
  expect(f.db.prepare('SELECT count(*) n FROM output_copy_releases').get()?.n).toBe(1);
});
