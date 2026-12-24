import type { Offer } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { RunConfig } from '@beetle/contracts/api';
import type { RunKey } from '../../../ports/runs.js';
import { requireRule } from '../../../domain/namespaces/index.js';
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
  const environment = run.environment ?? null;
  const value = {
    runId: run.id,
    scope: run.scope,
    revisionId: run.revisionId,
    revisionDigest: run.revisionDigest,
    config: offer.config,
    inputManifest: offer.inputs,
    digest: configDigest(run.revisionDigest, environment, offer.config, offer.inputs),
    environment,
    values: storedRunValues(db, run.id).slice(0, 256),
  };
  const parsed = validateApi('RunConfig', value);
  if (!parsed.ok) throw new StorageError('unavailable');
  return parsed.value;
}
