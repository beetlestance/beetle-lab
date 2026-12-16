import { describe, expect, it } from 'vitest';
import type { Run, Suite } from '@beetle/contracts/api';
import type { Metadata } from '../../src/adapters/outbound/sqlite/index.js';
import { prepareRunNoteCommand } from '../../src/application/runs/index.js';
import { command, digest, requestId, scope, seed, uuid } from '../storage/fixture.js';
import { append, createSuite, request, suiteCommand } from '../storage/suites-fixture.js';
import { runCommand, runOptions } from '../storage/runs-fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

const noteCommand = (run: Pick<Run, 'id'>, expectedNoteVersion: number, note: string | null) =>
  prepareRunNoteCommand({ kind: 'setRunNote', updatedAt: '2026-11-11T00:00:00.000Z', id: run.id,
    request: { scope, requestId: requestId(), expectedNoteVersion, note } }, digest);
async function searchable(metadata: Metadata): Promise<void> {
  for (let step = 0; step < 40; step++) {
    try { await metadata.runs.listRuns({ scope, limit: 1, name: 'no such name' }); return; }
    catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'search_indexing') throw error; }
  }
  throw new Error('Backfill exceeded fixture document budget');
}
const named = async (metadata: Metadata, name: string) =>
  (await metadata.runs.listRuns({ scope, limit: 10, name })).items.map((run) => run.id);

requirePostgresInCi();
describe.each(DIALECTS)('suites, runs and history search conform on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('versions suites and their descriptions, refusing a stale version', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const created = await metadata.suites.execute(suiteCommand({ kind: 'createSuite', id: uuid(50),
      request: { scope, requestId: requestId(), name: 'Checkout', description: '  Peak checkout path ' } })) as Suite;
    expect(created).toMatchObject({ version: 1, description: 'Peak checkout path' });
    const patch = (expectedVersion: number, description: string | null) => metadata.suites.execute(suiteCommand({ kind: 'patchSuite',
      id: created.id, request: { scope, requestId: requestId(), expectedVersion, description } }));
    expect(await patch(1, 'Login path')).toMatchObject({ version: 2, description: 'Login path' });
    await expect(patch(1, 'Stale')).rejects.toMatchObject({ code: 'conflict' });
    expect(await patch(2, null)).toMatchObject({ version: 3, description: null });
    await expect(metadata.suites.execute(suiteCommand({ kind: 'createSuite', id: uuid(51),
      request: { scope, requestId: requestId(), name: 'ＣＨＥＣＫＯＵＴ' } }))).rejects.toMatchObject({ code: 'conflict' });
  });

  it('appends revisions with their stamp and replays them by receipt', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const suite = await createSuite(metadata);
    const body = { ...request(), message: 'Raise VUs' };
    const first = await append(metadata, suite, 60, body);
    expect(first).toMatchObject({ savedAt: '2026-11-10T00:00:00.000Z', message: 'Raise VUs', savedBy: 'Administrator' });
    expect(await append(metadata, suite, 62, body)).toEqual(first);
    const page = await metadata.suites.listRevisions({ scope, suiteId: suite.id, limit: 5 });
    expect(page.items.map((item) => item.id)).toEqual([first.id]);
    expect(await metadata.suites.getSuite({ scope, id: suite.id })).toMatchObject({ version: 2 });
  });

  it('creates a queued run and reads it back, alone and in the list', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata, 50, scope, 'Checkout'));
    const run = await metadata.runs.execute(runCommand(revision.id, 70));
    expect(run).toMatchObject({ state: 'queued', revisionId: revision.id });
    expect(await metadata.runs.getRun({ scope, id: run.id })).toMatchObject({ id: run.id, note: null, noteVersion: 0 });
    const listed = await metadata.runs.listRuns({ scope, limit: 10 });
    expect(listed.items.map((item) => item.id)).toEqual([run.id]);
  });

  it('sets, replays, conflicts and clears run notes, with postings the search reads', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata, 50, scope, 'Checkout'));
    const run = await metadata.runs.execute(runCommand(revision.id, 70));
    const first = noteCommand(run, 0, ' Warm cache baseline ');
    const noted = await metadata.runs.setNote(first);
    expect(noted).toMatchObject({ note: 'Warm cache baseline', noteVersion: 1, version: run.version });
    expect(await metadata.runs.setNote({ ...first, updatedAt: '2026-11-12T00:00:00.000Z' })).toEqual(noted);
    await expect(metadata.runs.setNote(noteCommand(run, 0, 'Stale'))).rejects.toMatchObject({ code: 'conflict' });
    await expect(metadata.runs.setNote(noteCommand({ id: uuid(999) }, 0, 'Missing'))).rejects.toMatchObject({ code: 'not_found' });
    await searchable(metadata);
    expect(await named(metadata, 'cache base')).toEqual([run.id]);
    expect(await named(metadata, 'checkout')).toEqual([run.id]);
    await metadata.runs.setNote(noteCommand(run, 1, 'Cold start'));
    expect(await named(metadata, 'cache base')).toEqual([]);
    expect(await named(metadata, 'cold start')).toEqual([run.id]);
    expect(await metadata.runs.setNote(noteCommand(run, 2, null))).toMatchObject({ note: null, noteVersion: 3 });
    expect(await named(metadata, 'cold start')).toEqual([]);
  });

  it('finds runs by renamed suite and folder names', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const folder = await metadata.namespaces.execute(command({ kind: 'createFolder', id: uuid(40),
      request: { requestId: requestId(), scope, name: 'Payments', parentFolderId: uuid(3) } }));
    const suite = await metadata.suites.execute(suiteCommand({ kind: 'createSuite', id: uuid(50),
      request: { scope, requestId: requestId(), name: 'Checkout', folderId: folder.id } })) as Suite;
    const revision = await append(metadata, suite);
    const run = await metadata.runs.execute(runCommand(revision.id, 70));
    await searchable(metadata);
    expect(await named(metadata, 'checkout')).toEqual([run.id]);
    expect(await named(metadata, 'payments')).toEqual([run.id]);
    const current = await metadata.suites.getSuite({ scope, id: suite.id });
    await metadata.suites.execute(suiteCommand({ kind: 'patchSuite', id: suite.id,
      request: { scope, requestId: requestId(), expectedVersion: current.version, name: 'Basket' } }));
    await metadata.namespaces.execute(command({ kind: 'patchFolder', id: folder.id,
      request: { requestId: requestId(), scope, expectedVersion: 1, name: 'Billing' } }));
    expect(await named(metadata, 'checkout')).toEqual([]);
    expect(await named(metadata, 'basket')).toEqual([run.id]);
    expect(await named(metadata, 'payments')).toEqual([]);
    expect(await named(metadata, 'billing')).toEqual([run.id]);
  });

  it('reads the workspace overview over runs and suites', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata, 50, scope, 'Checkout'));
    await metadata.runs.execute(runCommand(revision.id, 70));
    const overview = await metadata.overview.read({ scope, now: '2026-11-09T00:05:00.000Z' });
    expect(overview.counts.runs).toBe(1);
    expect(overview.recent.map((run) => run.id)).toEqual([uuid(70)]);
    await expect(metadata.overview.read({ scope: { ...scope, workspaceId: uuid(99) }, now: '2026-11-09T00:05:00.000Z' }))
      .rejects.toMatchObject({ code: 'not_found' });
  });
});
