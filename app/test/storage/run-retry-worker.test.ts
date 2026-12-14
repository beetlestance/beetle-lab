import { expect, it } from 'vitest';
import { prepareRetryRunCommand } from '../../src/application/runs/index.js';
import { digest, requestId, scope, seed, storageFixture, uuid } from './fixture.js';
import { append, createSuite } from './suites-fixture.js';
import { runCommand, runOptions } from './runs-fixture.js';
import { rawConnection } from './raw-connection-fixture.js';

const fixture = storageFixture();
function retryCommand(id: number, request = { scope, requestId: requestId() }, retryOf = uuid(70)) {
  return prepareRetryRunCommand({ kind: 'retryRun', id: uuid(id), attemptId: uuid(id + 100),
    requestedAt: '2026-11-12T00:00:00.000Z', retryOf, request }, digest);
}

it('retries through the metadata worker, replays the first reply and leaves the source unchanged', async () => {
  const path = fixture.path(); let metadata = await fixture.open(path, runOptions()); await seed(metadata);
  const revision = await append(metadata, await createSuite(metadata));
  const source = await metadata.runs.execute(runCommand(revision.id));
  await expect(metadata.runs.retry(retryCommand(80))).rejects.toMatchObject({ code: 'run_active' });
  await fixture.close(metadata);
  const db = rawConnection(path);
  db.prepare("UPDATE runs SET state='errored',outcome='inconclusive',reason='engine_crash',version=4 WHERE id=?").run(source.id);
  db.close();
  metadata = await fixture.open(path, runOptions());
  const before = await metadata.runs.getRun({ scope, id: source.id });
  expect(before.retryOf).toBeNull();
  const command = retryCommand(81);
  const run = await metadata.runs.retry(command);
  expect(run).toMatchObject({ id: uuid(81), activeAttemptId: uuid(181), retryOf: source.id, state: 'queued',
    revisionId: source.revisionId, budget: source.budget, executionPolicy: source.executionPolicy,
    settingsVersions: source.settingsVersions, engine: source.engine });
  expect(await metadata.runs.retry(retryCommand(82, command.request))).toEqual(run);
  await expect(metadata.runs.retry(retryCommand(83, command.request, uuid(81)))).rejects.toMatchObject({ code: 'conflict' });
  expect(await metadata.runs.getRun({ scope, id: run.id })).toEqual(run);
  expect(await metadata.runs.getRun({ scope, id: source.id })).toEqual(before);
  const page = await metadata.runs.listRuns({ scope, limit: 10 });
  expect(page.items.map((item) => [item.id, item.retryOf])).toEqual([[run.id, source.id], [source.id, null]]);
  await fixture.close(metadata);
});
