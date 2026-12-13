/** Public manual deletion of a stopped run whose history is retained, then the history read again. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Run } from '@beetle/contracts/api';
import { automaticSession } from '../compose/public.js';
import { pause, value } from '../public-api.js';
import { params } from '../../resources/lifecycle/observations.js';
import { readHistory } from './history.js';

export async function deleteStopped(origin: string, settled: Run, out: Record<string, unknown>) {
  const session = await automaticSession(origin, undefined, 1024);
  const { organizationId, workspaceId } = settled.scope;
  const scope = settled.scope;
  const run = value(await session.api.getRun({ params: params(settled) }));
  const settings = value(await session.api.getWorkspaceSettings({ params: { organizationId, workspaceId } }));
  const preview = value(
    await session.api.previewRunDeletion({
      params: params(run),
      body: {
        scope,
        runId: run.id,
        expectedRunVersion: run.version,
        requestId: randomUUID(),
        settingsId: settings.id,
        expectedVersion: settings.version,
      },
    }),
  );
  assert.equal(preview.candidates.length, 1);
  assert.equal(preview.candidates[0]!.id, run.id);
  const batch = { organizationId, workspaceId, snapshotId: preview.snapshotId };
  out.step = 'apply';
  value(
    await session.api.applyWorkspaceRetention({
      params: { organizationId, workspaceId },
      body: {
        scope,
        requestId: randomUUID(),
        settingsId: preview.settingsId,
        expectedVersion: preview.settingsVersion,
        snapshotId: preview.snapshotId,
        snapshotVersion: preview.version,
        page: { limit: 1 },
      },
    }),
  );
  out.step = 'complete';
  const deadline = performance.now() + 90000;
  for (let n = 0; n < 360 && performance.now() < deadline; n++) {
    const status = value(await session.api.getWorkspaceRetentionStatus({ params: batch }));
    out.state = status.state;
    if (status.state === 'completed') {
      out.refundedLogicalBytes = status.refundedLogicalBytes;
      const after = await readHistory(session, origin, settled, 'stopped-history');
      out.history = { status: after.status, code: after.code };
      assert.equal(after.status, 404, 'Stopped history survived the deletion of its run');
      assert.equal(after.code, 'not_found');
      out.step = 'withdrawn';
      return;
    }
    await pause();
  }
  throw Error('Run deletion did not complete within budget');
}
