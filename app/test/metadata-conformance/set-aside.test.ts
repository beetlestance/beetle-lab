import { describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { ready, scope } from '../output-deletion/fixture.js';
import { settingsFixture } from '../storage/fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';
import { WorkspaceRetentionSnapshots } from '../../src/adapters/outbound/sqlite/retention-selection/index.js';
import { command, uuid } from '../retention/selection-fixture.js';

/** A retention preview selecting the finished Run, and the Apply input for its whole page. */
function retentionApply(f: Fixture) {
  f.policy((values) => {
    values.retention = { mode: 'enabled', ageDays: 1 };
    values.pool.storageBytes = 2_000_000;
  });
  const page = new WorkspaceRetentionSnapshots(f.db, f.reads).preview(command(f));
  const { id: settingsId, version: expectedVersion } = page.settings.workspace;
  const request = { scope, requestId: uuid(51000), settingsId, expectedVersion, snapshotId: page.id, snapshotVersion: 1 };
  return { page, input: { id: uuid(51001), appliedAt: '2026-11-14T12:01:00.000Z', request: { ...request, page: { limit: page.candidates.length } } } };
}
/**
 * Decision 064 on each metadata dialect: one attempt whose stored records fail an integrity check
 * is set aside (marker, refusal `attempt_set_aside`, Run view) while the store keeps serving, a
 * restart does not offer it again, and any other stored-state failure still stops the store.
 */
type Fixture = ReturnType<typeof ready>;
/** Task-owned synthetic corruption with the guard triggers of `table` lifted around `change`. */
function corrupt(db: DatabaseSync, table: string, change: string): void {
  const triggers = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table);
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${String(trigger.name)}`);
  db.exec(change);
  for (const trigger of triggers) db.exec(String(trigger.sql));
}
const missingEvent = (f: Fixture) => corrupt(f.db, 'run_events', 'DELETE FROM run_events WHERE seq=1');
const chargeDrift = (f: Fixture) => corrupt(f.db, 'event_cursors', 'UPDATE event_cursors SET retained_bytes=retained_bytes+1');
const brokenRun = (f: Fixture) => corrupt(f.db, 'runs', `UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.engine.id','k7')`);

requirePostgresInCi();
describe.each(DIALECTS)('set-aside attempts on %s', (dialect) => {
  const storage = dialectFixture(dialect);
  async function store(change: (f: Fixture) => void, failures: unknown[] = [], before?: (f: Fixture) => void) {
    const f = ready(1);
    before?.(f);
    change(f);
    const path = storage.path();
    f.db.prepare('VACUUM INTO ?').run(path);
    await storage.adopt(path, settingsFixture().chain.installation.id);
    const open = () => storage.open(path, { runs: f.config, onFailure: (error) => failures.push(error) });
    const key = { scope, runId: f.key.runId, attemptId: f.key.attempt.attemptId };
    return { open, key, runKey: { scope, id: f.key.runId } };
  }

  it('sets an inconsistent attempt aside, keeps serving, and does not offer it again after a restart', async () => {
    const failures: unknown[] = [];
    const s = await store(missingEvent, failures);
    let metadata = await s.open();
    try {
      expect((await metadata.outputDeletions.scanCopyReleases({ limit: 32 })).items).toEqual([s.key]);
      await expect(metadata.outputDeletions.copyReleaseRequest(s.key)).rejects.toMatchObject({ code: 'attempt_set_aside' });
      const setAside = { reason: 'event_history_mismatch', lane: 'copy_release' };
      expect((await metadata.runs.getRun(s.runKey)).setAside).toMatchObject(setAside);
      expect(await metadata.outputDeletions.scanCopyReleases({ limit: 32 })).toEqual({ items: [], after: null });
      await expect(metadata.outputDeletions.copyReleaseRequest(s.key)).rejects.toMatchObject({ code: 'attempt_set_aside' });
      await storage.close(metadata);
      metadata = await s.open();
      expect(await metadata.outputDeletions.scanCopyReleases({ limit: 32 })).toEqual({ items: [], after: null });
      const run = await metadata.runs.getRun(s.runKey);
      expect(run.setAside).toMatchObject(setAside);
      expect(run.setAside?.setAsideAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(failures).toEqual([]);
    } finally {
      await storage.close(metadata);
    }
  }, 60000);

  it('sets an attempt aside from a retention Apply instead of stopping, and fences it from the next Apply', async () => {
    const failures: unknown[] = [];
    let apply: ReturnType<typeof retentionApply> | undefined;
    const s = await store(chargeDrift, failures, (f) => (apply = retentionApply(f)));
    const input = apply!.input;
    expect(apply!.page.candidates.map((candidate) => candidate.id)).toEqual([s.runKey.id]);
    const metadata = await s.open();
    try {
      await expect(metadata.retention.apply(input)).rejects.toMatchObject({ code: 'attempt_set_aside' });
      const run = await metadata.runs.getRun(s.runKey);
      expect(run.setAside).toMatchObject({ reason: 'charge_mismatch', lane: 'deletion' });
      await expect(metadata.retention.apply({ ...input, id: uuid(51002) })).rejects.toMatchObject({ code: 'attempt_set_aside' });
      expect((await metadata.runs.getRun(s.runKey)).setAside).toEqual(run.setAside);
      await expect(metadata.outputDeletions.copyReleaseRequest(s.key)).rejects.toMatchObject({ code: 'attempt_set_aside' });
      expect(failures).toEqual([]);
    } finally {
      await storage.close(metadata);
    }
  }, 60000);

  it('still stops the store on a stored-state failure that is not a set-aside refusal', async () => {
    const failures: unknown[] = [];
    const s = await store(brokenRun, failures);
    const metadata = await s.open();
    try {
      await expect(metadata.outputDeletions.copyReleaseRequest(s.key)).rejects.toMatchObject({ code: 'unavailable' });
      expect(failures).toMatchObject([{ code: 'unavailable' }]);
      await expect(metadata.outputDeletions.scanCopyReleases({ limit: 32 })).rejects.toMatchObject({ code: 'unavailable' });
    } finally {
      await metadata.abort();
    }
  }, 60000);
});
