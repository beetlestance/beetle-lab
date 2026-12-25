/**
 * Decision 098: a heap snapshot holds the service's data, so a run in a prod environment never takes one. The type is
 * the stored environment's, which is fixed when it is created; no request can state it.
 */
import type { RunEnvironment } from '@beetle/contracts/api';
import { snapshotRefusal } from '@beetle/contracts/recordings';
import type { RecordingChoice } from '@beetle/contracts/recordings';
import { problem } from '../../../domain/environments/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import type { SqlConnection } from './connection.js';
import { StorageError } from './protocol.js';
import { cancelBySystem } from './service-account-runs.js';
import type { RunAt } from './service-account-runs.js';
import { storedJson } from './stored-values.js';

type Type = RunEnvironment['type'];

/** Asked of every new run and every retry. Nothing is a suite without environments, whose type nobody knows. */
export function requireSnapshotAllowed(
  made: { readonly environment: { readonly type: Type } } | null | undefined,
  config: { target?: unknown },
  choice: RecordingChoice | undefined,
): void {
  const refusal = choice?.heapSnapshot === true ? snapshotRefusal(made?.environment.type ?? null, config.target) : null;
  if (refusal) throw new StorageError(refusal === 'prod' ? 'snapshot_prod' : 'snapshot_target');
}
/** The same refusal in a preview, which always names an environment. */
export function snapshotProblems(type: Type, target: unknown, choice: RecordingChoice | undefined): RunProblem[] {
  if (choice?.heapSnapshot !== true || !snapshotRefusal(type, target)) return [];
  return [problem('config_invalid', '/recordings/heapSnapshot', 'A prod environment never gives a heap snapshot')];
}
/** Asked when a queued run is claimed: one queued by a version that still allowed it is cancelled, never sent. */
export function cancelProdSnapshot(db: SqlConnection, run: RunAt): boolean {
  const row = db
    .prepare(
      "SELECT r.snapshot_json FROM runs r JOIN environments e ON e.id=r.environment_id WHERE r.id=? AND e.type='prod'",
    )
    .get(run.runId);
  if (!row) return false;
  const { recordings } = storedJson(row.snapshot_json as string) as { recordings?: RecordingChoice };
  if (recordings?.heapSnapshot !== true) return false;
  cancelBySystem(db, run, 'a prod environment never gives a heap snapshot');
  return true;
}
