import { WorkspaceRetentionApplies } from '../../src/adapters/outbound/sqlite/retention-apply/index.js';
import { WorkspaceRetentionSnapshots } from '../../src/adapters/outbound/sqlite/retention-selection/index.js';
import { cancelCommand } from '../storage/run-cancellation-fixtures.js';
import { ready } from '../output-deletion/fixture.js';
import { absenceFixture } from '../output-absence/fixture.js';
import { fixture } from './fixture.js';
import { command, scope, uuid } from './selection-fixture.js';

export interface Mix {
  readonly unsent: number;
  readonly source: number;
  readonly absence: number;
  /** Published files per source Run (at most 128). */
  readonly files: number;
}
/**
 * One workspace holding unsent cancelled Runs, finished source Runs with published files and
 * settled absence Runs, every one a retention candidate, previewed as one page. The shared
 * store is closed by the payload fixtures after each test.
 */
export function mixedApply(mix: Mix) {
  const total = mix.unsent + mix.source + mix.absence;
  const storageBytes = 8_000_000 + total * 400_000;
  const f = fixture(storageBytes);
  const runs: { kind: 'unsent' | 'source' | 'absence'; runId: string }[] = [];
  for (let i = 0; i < mix.source; i++) {
    const run = ready(mix.files, { claims: f, id: 300 + i }, false, storageBytes);
    runs.push({ kind: 'source', runId: run.key.runId });
  }
  for (let i = 0; i < mix.absence; i++) {
    const run = absenceFixture({ owner: { claims: f, id: 600 + i }, storageBytes });
    run.ready();
    run.finalize();
    runs.push({ kind: 'absence', runId: run.key.runId });
  }
  for (let i = 0; i < mix.unsent; i++) {
    const key = f.add(900 + i);
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(key.runId, { scope, requestId: uuid(3000 + i) }) });
    runs.push({ kind: 'unsent', runId: key.runId });
  }
  f.policy((values) => {
    values.retention = { mode: 'enabled', ageDays: 1 };
    values.pool.storageBytes = storageBytes;
  });
  const reads = f.reads;
  const page = new WorkspaceRetentionSnapshots(f.db, reads).preview(command(f, 0, 100));
  const request = {
    scope,
    requestId: uuid(50000),
    settingsId: page.settings.workspace.id,
    expectedVersion: page.settings.workspace.version,
    snapshotId: page.id,
    snapshotVersion: 1,
    page: { limit: page.candidates.length },
  };
  const input = { id: uuid(50001), appliedAt: '2026-11-14T12:01:00.000Z', request };
  return { ...f, runs, page, input, apply: new WorkspaceRetentionApplies(f.db, reads) };
}
