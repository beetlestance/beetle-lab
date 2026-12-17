import { describe, expect, it } from 'vitest';
import { scope, seed } from '../storage/fixture.js';
import { append, createSuite, largeConfig, request } from '../storage/suites-fixture.js';
import { runCommand, runOptions } from '../storage/runs-fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

// Plan P7: the backend's PostgreSQL helper runs under a 32 MiB heap. Its metadata holds far
// more than that in its largest rows (1 MiB configurations, their receipts and their Offers),
// so every read on these paths must stay bounded per statement: a helper that ran out of heap
// would break the bridge and fail every later call with `unavailable`.
const WIDE = 24;

requirePostgresInCi();
describe.each(DIALECTS)('wide metadata under the helper heap on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('serves lists, reads, replays and the queue over 24 one-MiB revisions and their runs', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    await metadata.updateRuntime(null);
    const revisions = [];
    const commands = [];
    for (let index = 0; index < WIDE; index++) {
      const suite = await createSuite(metadata, 1000 + index);
      const body = request();
      body.config = largeConfig();
      revisions.push(await append(metadata, suite, 2000 + index, body));
      const command = runCommand(revisions[index]!.id, 3000 + index);
      commands.push(command);
      await metadata.runs.execute(command);
    }
    // Well over the helper's heap in total, as the server stores it.
    expect(revisions.reduce((sum, revision) => sum + Buffer.byteLength(JSON.stringify(revision.config)), 0)).toBeGreaterThan(24_000_000);

    expect((await metadata.suites.listSuites({ scope, limit: 100 })).items).toHaveLength(WIDE);
    for (const revision of revisions) {
      expect((await metadata.suites.getRevision({ scope, id: revision.id })).digest).toBe(revision.digest);
      expect((await metadata.suites.listRevisions({ scope, suiteId: revision.suiteId, limit: 5 })).items).toHaveLength(1);
    }
    const runs = (await metadata.runs.listRuns({ scope, limit: 100 })).items;
    expect(runs).toHaveLength(WIDE);
    for (const command of commands) expect((await metadata.runs.execute(command)).id).toBe(command.id);
    const queued = await metadata.dispatch.scan({ lane: 'queued', limit: 32 });
    expect(queued.items.length).toBeGreaterThan(0);
    for (const run of runs) expect((await metadata.runs.getRun({ scope, id: run.id })).state).toBe('queued');
    // Still answering after all of it: the bridge, on PostgreSQL, never broke.
    expect((await metadata.suites.listSuites({ scope, limit: 1 })).items).toHaveLength(1);
    await fixture.close(metadata);
  }, 240000);
});
