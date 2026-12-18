import { describe, expect, it } from 'vitest';
import { observation, scope, seed, settingsFixture, uuid } from '../storage/fixture.js';
import { append, createSuite } from '../storage/suites-fixture.js';
import { runCommand, runOptions, runRequest } from '../storage/runs-fixture.js';
import { snapshotFor } from '../storage/execution-foundation-fixtures.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

// Plan P7: dispatch admission, the run queue, history by run ID prefix and the local session on
// each dialect (cases from storage/queued-run-capacity.test.ts and local-session/worker.test.ts).
function live() {
  const ceilings = settingsFixture().runtime;
  ceilings.pool.storageBytes = 10_000_000;
  return ceilings;
}
const session = {cookieSha256: 'a'.repeat(43), csrfToken: 'b'.repeat(43), issuedAt: '2026-11-12T00:00:00.000Z', expiresAt: '2026-11-12T08:00:00.000Z'};

requirePostgresInCi();
describe.each(DIALECTS)('dispatch, run queue and session conform on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('durably queues with unknown capacity, preserves receipt replay, then becomes dispatchable after a fresh reading', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata));
    const command = runCommand(revision.id);
    await metadata.updateRuntime(null);
    const queued = await metadata.runs.execute(command);
    expect(queued.state).toBe('queued');
    expect(await metadata.installationStatus.runQueue({ scope, id: queued.id })).toMatchObject({
      waiting: 'backend_queue',
      capacityBlockReason: 'capacity_unknown',
    });
    expect(await metadata.runs.execute(command)).toEqual(queued);
    const blocked = await metadata.dispatch.scan({ lane: 'queued', limit: 1 });
    expect(blocked.items[0]?.eligibility).toEqual({ kind: 'blocked', reason: 'capacity_unknown' });
    expect((await metadata.runs.getRun({ scope, id: queued.id })).state).toBe('queued');
    await metadata.updateRuntime(observation(live()));
    expect((await metadata.dispatch.scan({ lane: 'queued', limit: 1 })).items[0]?.eligibility).toEqual({ kind: 'ready' });
    expect(await metadata.installationStatus.runQueue({ scope, id: queued.id })).toMatchObject({
      capacityBlockReason: null,
    });
  });
  it('keeps a valid installed budget queued when live limits shrink, and refuses budgets outside installed policy', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata));
    const ceilings = live();
    ceilings.perRun.memoryBytes = 50;
    await metadata.updateRuntime(observation(ceilings));
    const queued = await metadata.runs.execute(runCommand(revision.id));
    // Decision 036: memory is sized at intake to min(organisation cap, installed ceiling).
    expect(queued.budget.memoryBytes).toBe(1000);
    expect(await metadata.installationStatus.runQueue({ scope, id: queued.id })).toMatchObject({
      capacityBlockReason: 'per_run_ceiling',
    });
    expect((await metadata.dispatch.scan({ lane: 'queued', limit: 1 })).items[0]?.eligibility).toEqual({
      kind: 'blocked',
      reason: 'per_run_ceiling',
    });
    const request = runRequest(revision.id);
    request.budget.timeoutMs = 1001;
    await expect(metadata.runs.execute(runCommand(revision.id, 72, request))).rejects.toMatchObject({
      code: 'invalid_value',
    });
    expect((await metadata.runs.listRuns({ scope, limit: 100 })).items).toHaveLength(1);
  });

  it('shows the agent\'s wait for CPU in the run queue (decision 066)', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata));
    await metadata.updateRuntime(observation(live()));
    const run = await metadata.runs.execute(runCommand(revision.id));
    const key = (await metadata.dispatch.scan({ lane: 'queued', limit: 1 })).items[0]!.key;
    await metadata.dispatch.claim(key);
    const journalAuthority = '33333333-3333-4333-8333-333333333333';
    const offered = { state: 'offered' as const, lastSeq: 0, admission: { state: 'queued' as const } };
    await metadata.dispatch.observe({ journalAuthority, key, snapshot: snapshotFor(key, { ...offered, admissionWait: 'cpu_unavailable' }) });
    expect(await metadata.installationStatus.runQueue({ scope, id: run.id })).toMatchObject({
      waiting: 'agent_admission',
      capacityBlockReason: 'cpu_unavailable',
    });
  });

  it('finds runs by id prefix in byte order, whatever the database collation', async () => {
    const metadata = await fixture.open(undefined, runOptions());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata));
    for (const id of [500, 501, 502]) await metadata.runs.execute(runCommand(revision.id, id));
    const ids = async (runIdPrefix: string, order: 'oldest' | 'newest' = 'oldest') =>
      (await metadata.runs.listRuns({ scope, limit: 5, runIdPrefix, order })).items.map((run) => run.id);
    expect(await ids(uuid(500).slice(0, 8))).toEqual([uuid(500), uuid(501), uuid(502)]);
    expect(await ids(uuid(501))).toEqual([uuid(501)]);
    expect(await ids(uuid(500).slice(0, 9))).toEqual([uuid(500), uuid(501), uuid(502)]);
    expect(await ids(uuid(502).slice(0, 34))).toEqual([uuid(500), uuid(501), uuid(502)]);
    expect(await ids('00000001')).toEqual([]);
  });

  it('persists one private session across compiled-worker restart, replays a lost write and durably revokes without disturbing other metadata', async () => {
    const path = fixture.path(); let metadata = await fixture.open(path, {runtime: null});
    expect(await metadata.localSessions.load()).toEqual({version: 0, session: null});
    const before = await metadata.inputs.storage(); const saved = await metadata.localSessions.save(0, session);
    await fixture.close(metadata); metadata = await fixture.open(path, {runtime: null});
    expect(await metadata.localSessions.load()).toEqual(saved);
    expect(await metadata.localSessions.save(0, session)).toEqual(saved);
    await expect(metadata.localSessions.save(0, {...session, cookieSha256: 'c'.repeat(43)})).rejects.toMatchObject({code: 'conflict'});
    expect(await metadata.localSessions.save(1, null)).toEqual({version: 2, session: null});
    await fixture.close(metadata); metadata = await fixture.open(path, {runtime: null});
    expect(await metadata.localSessions.load()).toEqual({version: 2, session: null});
    expect(await metadata.localSessions.save(1, null)).toEqual({version: 2, session: null});
    await expect(metadata.localSessions.save(0, session)).rejects.toMatchObject({code: 'conflict'});
    expect(await metadata.inputs.storage()).toEqual(before);
  });

  it('reports the metadata step the upgrade would take, read-only (decision 071)', async () => {
    const metadata = await fixture.open();
    // The conformance user owns its database, so PostgreSQL may copy the schema; SQLite rides in the sealed copy.
    expect(await metadata.installationStatus.metadataUpgradePath!()).toEqual({
      path: dialect === 'sqlite' ? 'sealed_copy' : 'schema_copy',
    });
  });
});
