import { encodeJson } from '@beetle/contracts';
import type { Offer } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { Run, RunConfig } from '@beetle/contracts/api';
import type { RunKey } from '../../../ports/runs.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { RunValue } from '../../../domain/environments/index.js';
import { operationReplyLimit } from './input.js';
import type { SqlConnection } from './connection.js';
import { StorageError } from './protocol.js';
import { storedRunValues } from './run-admission.js';
import { configDigest } from './run-environment.js';
import type { RunReads } from './run-reads.js';
import { storedJson } from './stored-values.js';

/**
 * The configuration a run was made with, from its Offer: what every reader of a run uses. For an environment's run
 * it differs from the revision's: values filled in, only what runs there, and that environment's secret references.
 */
export function readRunConfig(db: SqlConnection, reads: RunReads, key: RunKey): RunConfig {
  const run = reads.get(key);
  const row = db
    .prepare(
      `SELECT CASE WHEN length(CAST(offer_json AS BLOB))<=2097152 THEN offer_json END offer_json
      FROM attempts WHERE id=? AND run_id=?`,
    )
    .get(run.activeAttemptId, run.id);
  requireRule(row !== undefined, 'not_found');
  if (typeof row.offer_json !== 'string') throw new StorageError('unavailable');
  const offer = storedJson(row.offer_json) as Offer;
  const parsed = validateApi('RunConfig', runConfigOf(run, offer, storedRunValues(db, run.id)));
  if (!parsed.ok) throw new StorageError('unavailable');
  return parsed.value;
}
function runConfigOf(run: Run, offer: Offer, values: readonly RunValue[]) {
  const environment = run.environment ?? null;
  return {
    runId: run.id,
    scope: run.scope,
    revisionId: run.revisionId,
    revisionDigest: run.revisionDigest,
    config: offer.config,
    inputManifest: offer.inputs,
    digest: configDigest(run.revisionDigest, environment, offer.config, offer.inputs),
    environment,
    values: values.slice(0, 256),
  };
}
/**
 * A run is only accepted when its configuration can be returned again: a copy of the plan, its inputs and every
 * value used is a little larger than what an agent is given, which is bounded on its own.
 */
export function requireReadable(run: Run, offer: Offer, values: readonly RunValue[]): void {
  const limit = operationReplyLimit({ kind: 'getRunConfig', key: { id: run.id, scope: run.scope } });
  try {
    encodeJson(runConfigOf(run, offer, values), limit);
  } catch {
    throw new StorageError('answer_too_large');
  }
}
