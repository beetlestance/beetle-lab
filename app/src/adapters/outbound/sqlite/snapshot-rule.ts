/**
 * Decision 098: a heap snapshot holds the service's data, so a run in a prod environment never takes one. The type is
 * the stored environment's, which is fixed when it is created; no request can state it.
 */
import type { RunEnvironment, RunPreview, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { snapshotRefusal } from '@beetle/contracts/recordings';
import type { RecordingChoice } from '@beetle/contracts/recordings';
import { problem } from '../../../domain/environments/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import { onProdHost } from './run-prod.js';
import type { SuiteSource } from './run-prod.js';
import type { SqlConnection } from './connection.js';
import { StorageError } from './protocol.js';
import { cancelBySystem } from './service-account-runs.js';
import type { RunAt } from './service-account-runs.js';
import { storedJson } from './stored-values.js';

type Type = RunEnvironment['type'];
/** Where prod environments' addresses are read, and for which saved revision. */
interface Place {
  readonly suites: SuiteSource;
  readonly scope: WorkspaceScope;
  readonly revision: SuiteRevision;
}
type Refusal = RunPreview['snapshotRefusal'];
/** The one rule: of a start, a retry and a preview. Only a suite without environments can meet `target`. */
export function snapshotRefusalOf(db: SqlConnection, place: Place, type: Type, target: unknown): Refusal;
export function snapshotRefusalOf(
  db: SqlConnection,
  place: Place,
  type: Type | null,
  target: unknown,
): Refusal | 'target';
export function snapshotRefusalOf(db: SqlConnection, place: Place, type: Type | null, target: unknown) {
  const refusal = snapshotRefusal(type, target);
  if (refusal) return refusal;
  return onProdHost(db, place.suites, place.scope, { revision: place.revision, target }) ? 'prod_host' : null;
}

/** Asked of every new run and every retry. Nothing is a suite without environments, whose type nobody knows. */
export function requireSnapshotAllowed(
  db: SqlConnection,
  place: Place,
  made: { readonly environment: { readonly type: Type } } | null | undefined,
  config: { target?: unknown },
  choice: RecordingChoice | undefined,
): void {
  if (choice?.heapSnapshot !== true) return;
  const refusal = snapshotRefusalOf(db, place, made?.environment.type ?? null, config.target);
  if (refusal) throw new StorageError(refusal === 'target' ? 'snapshot_target' : 'snapshot_prod');
}
/** What the refusal means for a preview that asks for a snapshot. */
export function snapshotProblems(refusal: Refusal, choice: RecordingChoice | undefined): RunProblem[] {
  if (choice?.heapSnapshot !== true || !refusal) return [];
  const message = 'A prod environment, and a host that one names, never gives a heap snapshot';
  return [problem('config_invalid', '/recordings/heapSnapshot', message)];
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
