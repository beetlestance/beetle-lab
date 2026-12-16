import type { SqlConnection, SqlInputValue } from '../connection.js';
import { validatePrimitive } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { WorkspaceRetirementPreview } from '@beetle/contracts/api';
import type { RetirementPreviewOperation } from '../../../../ports/namespace-deletion.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { requireVisibleWorkspace } from '../workspace-retirement/visibility.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { transaction } from '../transaction.js';

const owner = 'organization_id=? AND workspace_id=?';
/** Settlement keeps a 2560-byte tombstone per Run; everything else it holds is credited back. */
const TOMBSTONE_BYTES = 2560;
/**
 * Retained bytes per Run, as the history summary computes them (run-history/reads.ts): output
 * charge less the finalisation refund, plus the funded cleanup control.
 */
const runBytes = `SELECT coalesce(sum(max(coalesce(a.charged_bytes,0)-coalesce(f.refunded_bytes,z.refunded_bytes,0)
 +coalesce(cc.reserved_bytes,0)-${TOMBSTONE_BYTES},0)),0) n
 FROM runs r INDEXED BY runs_page LEFT JOIN attempt_output_allocations a ON a.attempt_id=r.active_attempt_id
 LEFT JOIN backend_cleanup_controls cc ON cc.attempt_id=r.active_attempt_id
 LEFT JOIN execution_output_finalizations f ON f.attempt_id=r.active_attempt_id
 LEFT JOIN execution_output_absence_finalizations z ON z.attempt_id=r.active_attempt_id
 WHERE r.organization_id=? AND r.workspace_id=?`;
/** Inputs that still hold bytes; an input deletion releases its payload, not its metadata charge. */
const heldInputs = `FROM input_blobs INDEXED BY inputs_recovery WHERE state IN ('published','failed') AND ${owner}`;

function count(db: SqlConnection, sql: string, ...args: SqlInputValue[]): number {
  const value = db.prepare(sql).get(...args)?.n;
  requireRule(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

/**
 * What retiring one visible workspace removes (decision 056): exact counts in one read snapshot
 * and the bytes reclamation frees once cleanup settles. A fixed number of aggregate statements,
 * each over the workspace's own index range; no per-row reads.
 */
export function readRetirementPreview(
  db: SqlConnection,
  operation: RetirementPreviewOperation,
): WorkspaceRetirementPreview {
  return transaction(db, () => {
    const organizationId = lower(operation.query.organizationId);
    const workspaceId = lower(operation.query.workspaceId);
    requireVisibleWorkspace(db, { kind: 'workspace', organizationId, workspaceId });
    const scope = [organizationId, workspaceId];
    const value: WorkspaceRetirementPreview = {
      scope: { kind: 'workspace', organizationId, workspaceId },
      runs: count(db, `SELECT count(*) n FROM runs INDEXED BY runs_page WHERE ${owner}`, ...scope),
      pinnedRuns: count(db, `SELECT count(*) n FROM run_pins INDEXED BY run_pins_workspace WHERE ${owner}`, ...scope),
      notedRuns: count(db, `SELECT count(*) n FROM run_notes WHERE ${owner}`, ...scope),
      suites: count(db, `SELECT count(*) n FROM suites WHERE ${owner}`, ...scope),
      revisions: count(db, `SELECT count(*) n FROM suite_revisions WHERE ${owner}`, ...scope),
      inputs: count(db, `SELECT count(*) n ${heldInputs}`, ...scope),
      reclaimableBytes:
        count(db, runBytes, ...scope) + count(db, `SELECT coalesce(sum(bytes),0) n ${heldInputs}`, ...scope),
    };
    if (!validateApi('WorkspaceRetirementPreview', value).ok) throw new StorageError('unavailable');
    return value;
  });
}

/** Worker request capture: fixed fields and canonical UUIDs only. */
export function captureRetirementPreviewOperation(input: RetirementPreviewOperation): RetirementPreviewOperation {
  const query = input.query;
  const only = (value: object, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));
  if (
    !only(input, ['kind', 'query', 'messageId']) ||
    !only(query, ['organizationId', 'workspaceId']) ||
    !validatePrimitive('uuid', query.organizationId).ok ||
    !validatePrimitive('uuid', query.workspaceId).ok
  )
    throw new StorageError('invalid_input');
  return {
    kind: 'getWorkspaceRetirementPreview',
    query: { organizationId: query.organizationId, workspaceId: query.workspaceId },
  };
}
