import { expect, it, vi } from 'vitest';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openOutputRuntime } from '../../src/bootstrap/output-runtime/index.js';
import { createRunnerGateway } from '../../src/adapters/outbound/runner/index.js';
import { prepareOutputDeletion } from '../../src/application/output-deletion/index.js';
import { observed } from '../output-absence/stopped-history-fixture.js';
import { absenceFixture } from '../output-absence/fixture.js';
import { storageFixture, uuid } from '../storage/fixture.js';
import { snapshotFor } from '../storage/execution-foundation-fixtures.js';
import { hash } from '../storage/output-payload-fixtures.js';
import { ack } from '../storage/events/fixtures.js';
import { deferred, loopback, send } from '../runner/fixtures.js';

// Stopped-runs source-only case (tools/qualification/native-application/stopped/cases.ts): run deletion
// while the backend's output runtime waits for the stopped-history fetch. The packaged stack cannot hold
// that window open; the in-process hook is the agent peer withholding its history reply.
const storage = storageFixture();
const admission = { state: 'released', disposition: 'settled' } as const;

function deletion(runId: string, scope: { kind: 'workspace'; organizationId: string; workspaceId: string }, version: number, id: number) {
  return prepareOutputDeletion({ kind: 'beginOutputDeletion', id: uuid(id), requestedAt: '2026-11-12T00:00:00.000Z',
    request: { scope, runId, requestId: uuid(id + 1), expectedRunVersion: version } }, hash);
}

it('deletion while the history fetch is pending waits for the receipt, then withdraws the whole history', async () => {
  const f = absenceFixture({ admission, reason: 'artifact_incomplete', end: 3 }); f.release({ lastSeq: 2 }); f.ingest();
  const path = storage.path(); f.db.prepare('VACUUM INTO ?').run(path);
  const metadata = await storage.open(path, { runs: f.config });
  await metadata.events.confirmAck({ binding: f.binding, throughSeq: 3, receipt: ack(f.binding, 3) });
  const a = f.key.attempt;
  const scope = { kind: 'workspace' as const, organizationId: a.organizationId, workspaceId: a.workspaceId };
  const runKey = { id: f.key.runId, scope };
  const snapshot = snapshotFor(f.key, { state: 'exited', lastSeq: 3, admission, result: f.value,
    exitEvidence: { exitCode: 137, oomKilled: false, reason: 'artifact_incomplete', observedAt: '2026-01-01T00:01:00Z' } });
  const recovered = observed(f);
  const history = deferred<void>(); const requested = deferred<void>(); const unexpected: string[] = [];
  const prefix = `/runner/v1/attempts/${a.attemptId}`;
  const remote = await loopback((request, response) => {
    const url = request.url ?? '';
    if (url === `${prefix}/source`) send(response, { protocolVersion: '1.0', organizationId: a.organizationId,
      workspaceId: a.workspaceId, attemptId: a.attemptId, reason: 'source_absent', retry: 'never', issues: [] }, 409);
    else if (url === `${prefix}/source/absence`) send(response, f.proof);
    else if (url === `${prefix}/source/absence/history`) {
      requested.resolve();
      void history.promise.then(() => send(response, { absence: f.proof,
        observation: { bytes: recovered.bytes, digest: recovered.digest, history: JSON.parse(recovered.json) as unknown } }));
    } else if (url === prefix) send(response, snapshot);
    else { unexpected.push(url); send(response, {}, 500); }
  });
  const gateway = createRunnerGateway(remote.loaded);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-history-deletion-'))); await chmod(root, 0o700);
  const failures: unknown[] = [];
  const runtime = await openOutputRuntime({ dataRoot: root, outputs: metadata.outputs, runs: metadata.runs,
    absences: metadata.absences, observations: metadata.dispatch, finalizations: metadata.finalizations, gateway,
    freeSpaceReserveBytes: 0, intervalMs: 25, onFailure: async (error: unknown) => { failures.push(error); } });
  try {
    await requested.promise;
    // The fetch is held open: nothing is settled, deletion is refused and no history is readable.
    const pending = await metadata.runs.getRun(runKey); expect(pending.state).toBe('finalizing');
    await expect(metadata.outputDeletions.begin(deletion(f.key.runId, scope, pending.version, 400)))
      .rejects.toMatchObject({ code: 'conflict' });
    await expect(metadata.stoppedHistory({ ...runKey, attemptId: a.attemptId })).rejects.toMatchObject({ code: 'not_found' });
    history.resolve();
    await vi.waitFor(async () => expect(await metadata.runs.getRun(runKey)).toMatchObject({ state: 'errored' }),
      { timeout: 5000, interval: 25 });
    expect(await metadata.stoppedHistory({ ...runKey, attemptId: a.attemptId })).toEqual(JSON.parse(recovered.json));
    const ended = await metadata.runs.getRun(runKey);
    await metadata.outputDeletions.begin(deletion(f.key.runId, scope, ended.version, 410));
    await expect(metadata.stoppedHistory({ ...runKey, attemptId: a.attemptId })).rejects.toMatchObject({ code: 'not_found' });
    await runtime.close(); await storage.close(metadata);
    const db = new DatabaseSync(path);
    try {
      expect(db.prepare('SELECT count(*) n FROM execution_output_absence_finalizations').get()?.n).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM output_deletion_intents').get()?.n).toBe(1);
    } finally { db.close(); }
    expect(failures).toEqual([]); expect(unexpected).toEqual([]);
  } finally {
    history.resolve();
    await runtime.close(); await gateway.close(); await remote.close(); await storage.close(metadata);
    await rm(root, { force: true, recursive: true });
  }
});
