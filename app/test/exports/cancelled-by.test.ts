import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { prepareExportCancellation } from '../../src/application/exports/index.js';
import { migration043 } from '../../src/adapters/outbound/sqlite/migration043.js';
import { readyRevisionExportSql } from '../../src/adapters/outbound/sqlite/export-jobs/reads.js';
import { transaction } from '../../src/adapters/outbound/sqlite/transaction.js';
import { storageFixture, seed, scope, requestId, digest } from '../storage/fixture.js';
import { createSuite, append, request } from '../storage/suites-fixture.js';
import { options, createCommand } from './fixture.js';

const f = storageFixture();
const cancel = (id: string) =>
  prepareExportCancellation({ kind: 'cancelExport', id, request: { scope, requestId: requestId() } }, digest);

it('records the user for API cancellation and the system for an agent-first cancellation, and keeps both', async () => {
  const path = f.path();
  const metadata = await f.open(path, options());
  await seed(metadata);
  const body = request();
  body.config.secrets = [];
  const revision = await append(metadata, await createSuite(metadata), 60, body);
  const queued = await metadata.exports.create(createCommand(revision.id, 500));
  expect(queued).not.toHaveProperty('cancelledBy');
  const cancelled = await metadata.exports.cancel(cancel(queued.id));
  expect(cancelled).toMatchObject({ state: 'cancelled', cancellationRequested: true, cancelledBy: 'user' });
  const running = await metadata.exports.create(createCommand(revision.id, 600));
  const key = { scope, id: running.id };
  const claim = await metadata.exportExecutions.claim(key);
  if (claim.kind === 'blocked' || !claim.control.binding) throw Error('Synthetic claim');
  const binding = claim.control.binding;
  const snapshot = {
    protocolVersion: '1.0' as const,
    ...binding.key.attempt,
    state: 'stopping' as const,
    phase: 'execute' as const,
    lastSeq: 1,
    retainedStartSeq: 1,
    cancelRequested: true,
    admission: { state: 'charged' as const },
  };
  const stopped = await metadata.exportExecutions.observe({ key, snapshot, journalAuthority: binding.journalAuthority });
  expect(stopped).toMatchObject({ cancellationRequested: true, cancelledBy: 'system' });
  expect(await metadata.exports.cancel(cancel(running.id))).toEqual(stopped);
  await f.close(metadata);
  const db = new DatabaseSync(path);
  try {
    expect(() => db.prepare("UPDATE export_jobs SET cancelled_by='system',version=version+1 WHERE id=?").run(queued.id)).toThrow();
    expect(() => db.prepare('UPDATE export_jobs SET cancelled_by=NULL,version=version+1 WHERE id=?').run(running.id)).toThrow();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${readyRevisionExportSql}`).all(scope.organizationId, scope.workspaceId, revision.id);
    expect(plan.map((row) => row.detail).join(' ')).toContain('exports_revision_ready');
  } finally {
    db.close();
  }
  const archive = await f.open(path, { readOnly: true, runtime: null });
  expect(await archive.exports.get({ scope, id: queued.id })).toEqual(cancelled);
});

it('refuses a script read for a revision that declares secrets, as export submission does', async () => {
  const metadata = await f.open(f.path(), options());
  await seed(metadata);
  const body = request();
  body.config.secrets = [{ name: 'TOKEN', provider: 'vault', locator: 'synthetic-alias' }];
  const revision = await append(metadata, await createSuite(metadata), 60, body);
  await expect(metadata.exports.latestReady({ scope, id: revision.id })).rejects.toMatchObject({ code: 'invalid_value' });
  await expect(metadata.exports.create(createCommand(revision.id))).rejects.toMatchObject({ code: 'invalid_value' });
  await f.close(metadata);
});

it('adds the source column to schema 42 without inventing one for older cancellations', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE export_jobs(id TEXT PRIMARY KEY,organization_id TEXT,workspace_id TEXT,revision_id TEXT,
 queue_order INTEGER,state TEXT,cancellation_requested INTEGER NOT NULL DEFAULT 0);
 INSERT INTO export_jobs VALUES('old','o','w','r',1,'cancelled',1),('fresh','o','w','r',2,'queued',0);PRAGMA user_version=42`);
    transaction(db, () => db.exec(migration043));
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(43);
    expect(db.prepare('SELECT id,cancelled_by FROM export_jobs ORDER BY id').all()).toEqual([
      { id: 'fresh', cancelled_by: null },
      { id: 'old', cancelled_by: null },
    ]);
    expect(() => db.exec("UPDATE export_jobs SET cancelled_by='user' WHERE id='old'")).toThrow();
    expect(() => db.exec("UPDATE export_jobs SET cancelled_by='user' WHERE id='fresh'")).toThrow();
    expect(() => db.exec("UPDATE export_jobs SET cancellation_requested=1 WHERE id='fresh'")).toThrow();
    expect(() => db.exec("UPDATE export_jobs SET cancellation_requested=1,cancelled_by='admin' WHERE id='fresh'")).toThrow();
    db.exec("UPDATE export_jobs SET cancellation_requested=1,cancelled_by='user' WHERE id='fresh'");
    expect(() => db.exec("UPDATE export_jobs SET cancelled_by='system' WHERE id='fresh'")).toThrow();
    db.exec('PRAGMA user_version=42');
    expect(() => transaction(db, () => db.exec(migration043))).toThrow();
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(42);
  } finally {
    db.close();
  }
});
