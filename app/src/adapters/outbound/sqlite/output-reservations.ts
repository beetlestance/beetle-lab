import { reserveCleanupControl, missingCleanupControlBytes } from './cleanup-control/index.js';
import type { SqlConnection } from './connection.js';
import type { DispatchKey } from '../../../ports/dispatch.js';
import { RUN_OUTPUT_METADATA_BYTES } from '../../../ports/dispatch.js';
import { storageFits } from '../../../domain/settings/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { storedInteger } from './stored-values.js';
import { claimableUsage } from './agents/charge.js';

/** Caller owns the immediate claim transaction and supplies freshly resolved caps. */
export function reserveRunOutput(
  db: SqlConnection,
  key: DispatchKey,
  capacity: { allocationBytes: number; reserveBytes: number },
): void {
  requireRule(db.isTransaction, 'conflict');
  requireRule(key.attempt.generation === 1);
  const row = db
    .prepare(
      `SELECT i.output_bytes,u.charged_bytes FROM execution_intents i
    JOIN execution_records e ON e.attempt_id=i.attempt_id CROSS JOIN installation_storage_usage u
    WHERE i.attempt_id=? AND i.run_id=? AND i.organization_id=? AND i.workspace_id=? AND i.intent_digest=?
    AND e.execution_charged=1 AND e.snapshot_json IS NULL AND u.id=1`,
    )
    .get(
      key.attempt.attemptId,
      key.runId,
      key.attempt.organizationId,
      key.attempt.workspaceId,
      key.attempt.intentDigest,
    );
  requireRule(row !== undefined, 'not_found');
  const maximumPayloadBytes = storedInteger(row.output_bytes);
  const outputBytes = maximumPayloadBytes + RUN_OUTPUT_METADATA_BYTES;
  const chargedBytes = claimableUsage(db, storedInteger(row.charged_bytes));
  const requestedBytes = outputBytes + missingCleanupControlBytes(db, { runId: key.runId, ...key.attempt });
  requireRule(
    storageFits({
      chargedBytes,
      requestedBytes,
      allocationBytes: capacity.allocationBytes,
      reserveBytes: capacity.reserveBytes,
    }),
    'capacity_unavailable',
  );
  db.prepare(
    `INSERT INTO attempt_output_allocations(attempt_id,run_id,organization_id,workspace_id,
    maximum_payload_bytes,metadata_bytes,charged_bytes,version) VALUES(?,?,?,?,?,?,?,1)`,
  ).run(
    key.attempt.attemptId,
    key.runId,
    key.attempt.organizationId,
    key.attempt.workspaceId,
    maximumPayloadBytes,
    RUN_OUTPUT_METADATA_BYTES,
    outputBytes,
  );
  reserveCleanupControl(db, { runId: key.runId, ...key.attempt }, () => capacity);
}
