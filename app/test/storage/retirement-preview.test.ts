import { expect, it } from 'vitest';
import type { InputRecord } from '../../src/ports/inputs.js';
import type { WorkspaceRetirementPreview } from '@beetle/contracts/api';
import { getRetirementPreview } from '../../src/application/namespace-deletion/index.js';
import { readHistorySummaries } from '../../src/adapters/outbound/sqlite/run-history/index.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import { cancelCommand } from './run-cancellation-fixtures.js';
import { createInput, inputOptions, trustedPublish } from './inputs-fixture.js';
import { createSuite } from './suites-fixture.js';
import { requestId, scope, seed, storageFixture, uuid } from './fixture.js';
import { retireWorkspace } from '../retired-reclaim/fixture.js';

const fixture = storageFixture();
const query = { organizationId: uuid(1), workspaceId: uuid(2) };

it('counts every Run, pin, note, suite, revision and input retirement removes, and the bytes it frees', () => {
  const f = claimsFixture();
  try {
    const runs = [70, 71, 72].map((id) => f.add(id).runId);
    for (const runId of runs.slice(0, 2)) f.store.execute({ kind: 'cancelRun', command: cancelCommand(runId) });
    f.db
      .prepare('INSERT INTO run_pins SELECT id,organization_id,workspace_id,?,? FROM runs WHERE id=?')
      .run('2026-11-12T00:00:00.000Z', requestId(), runs[0]!);
    f.db
      .prepare(
        "INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note) SELECT id,organization_id,workspace_id,1,'Kept' FROM runs WHERE id=?",
      )
      .run(runs[1]!);
    const preview = f.store.execute({ kind: 'getWorkspaceRetirementPreview', query }) as WorkspaceRetirementPreview;
    const suites = Number(f.db.prepare('SELECT count(*) n FROM suites').get()?.n);
    const revisions = Number(f.db.prepare('SELECT count(*) n FROM suite_revisions').get()?.n);
    const records = runs.map((id) => f.reads.get({ scope, id }));
    const retained = readHistorySummaries(f.db, scope, records).reduce(
      (sum, summary) => sum + Math.max(summary.retainedLogicalBytes! - 2560, 0),
      0,
    );
    expect(retained).toBeGreaterThan(0);
    expect(preview).toEqual({
      scope,
      runs: 3,
      pinnedRuns: 1,
      notedRuns: 1,
      suites,
      revisions,
      inputs: 0,
      reclaimableBytes: retained,
    });
    // Run 72 is still queued: the preview is read-only and retirement still refuses.
    expect(() => retireWorkspace(f.store, uuid(1), uuid(2))).toThrow();
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(runs[2]!) });
    retireWorkspace(f.store, uuid(1), uuid(2));
    expect(() => f.store.execute({ kind: 'getWorkspaceRetirementPreview', query })).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
  } finally {
    f.db.close();
  }
});

it('reads through the worker boundary: published input bytes count, a foreign workspace is not found', async () => {
  const metadata = await fixture.open(fixture.path(), inputOptions());
  await seed(metadata);
  await seed(metadata, 20, 21, 22);
  await createSuite(metadata, 50);
  await trustedPublish(metadata, (await metadata.inputs.control(createInput(90, 12))) as InputRecord);
  await trustedPublish(metadata, (await metadata.inputs.control(createInput(91, 30))) as InputRecord);
  await metadata.inputs.control(createInput(92, 5)); // still staging: not counted, and it refuses retirement
  expect(await getRetirementPreview(query, metadata.namespaceDeletions)).toEqual({
    scope,
    runs: 0,
    pinnedRuns: 0,
    notedRuns: 0,
    suites: 1,
    revisions: 0,
    inputs: 2,
    reclaimableBytes: 42,
  });
  await expect(
    metadata.namespaceDeletions.retirementPreview({ organizationId: uuid(20), workspaceId: uuid(2) }),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    metadata.namespaceDeletions.retirementPreview({ organizationId: 'not-a-uuid', workspaceId: uuid(2) }),
  ).rejects.toMatchObject({ code: 'invalid_input' });
  await fixture.close(metadata);
});
