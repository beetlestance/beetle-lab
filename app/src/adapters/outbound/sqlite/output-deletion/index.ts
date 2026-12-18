import { prepareInitialDeletion } from './initial.js';
import { scanSettlements } from './settlement-scan.js';
import { scanRetirements } from './retirement-scan.js';
import { recordCleanupAck, readCleanupAck } from './acks.js';
import { reserveCleanupControl } from '../cleanup-control/index.js';
import type { CleanupCapacity } from '../cleanup-control/index.js';
import { retirementRequest } from './retirement-request.js';
import { reclaimRetired } from '../retired-reclaim/index.js';
import { copyReleaseRequest, recordCopyRelease, scanCopyReleases } from '../output-copy-release/index.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type {
  OutputDeletionCommand,
  OutputDeletionOperation,
  OutputDeletionSummary,
  OutputDeletionValue,
  OutputDeletionPlanWrite,
  OutputDeletionAbsenceWrite,
  OutputDeletionFile,
  OutputDeletionScan,
  OutputDeletionKey,
} from '../../../../ports/output-deletion-metadata.js';
import type { OutputDeletionRequest } from '../../../../ports/output-deletion.js';
import { StorageError } from '../protocol.js';
import { AttemptIntegrityError, recordSetAside, setAsideLane } from '../attempt-set-aside/index.js';
import { storedUuid } from '../stored-values.js';
import { transaction } from '../transaction.js';
import { captureFacts } from './facts.js';
import { directFactRows } from './fact-rows.js';
import type { DeletionFactRows } from './fact-rows.js';
import { file, parent, summary } from './rows.js';
import { captureDeletionOperation } from './requests.js';
import { captureDeletionReply } from './replies.js';
import { cursor, position } from './cursor.js';
export { deletionOperation, captureDeletionOperation } from './requests.js';
export { captureDeletionReply, deletionReplyLimit } from './replies.js';
const SET_ASIDE = Symbol('set aside');
/** Intent/progress only; existing source, receipt and charge authority is retained. */
export class OutputDeletions {
  constructor(
    private readonly db: SqlConnection,
    private readonly runs: { get(key: RunKey): Run },
    private readonly capacity: () => CleanupCapacity,
  ) {}
  /** Participates in Store's shared receipt-first transaction; never a standalone mutation. */
  begin(input: OutputDeletionCommand): OutputDeletionSummary {
    const prepared = prepareInitialDeletion(this.db, this.runs, input);
    const { command, original } = prepared;
    reserveCleanupControl(this.db, original, this.capacity);
    this.db
      .prepare(
        `INSERT INTO output_deletion_intents(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,
      deletion_version,version,kind,requested_at,closure_digest,retained_payload_bytes,metadata_bytes,file_count,pending_files)
      VALUES(?,?,?,?,?,?,?,1,1,?,?,?,?,?,?,?)`,
      )
      .run(...prepared.parameters);
    const insert = this.db.prepare(
      'INSERT INTO output_deletion_files(deletion_id,attempt_id,ordinal,original_version,version,absent) VALUES(?,?,?,?,1,0)',
    );
    for (const file of prepared.files) insert.run(...file.parameters);
    const value = summary(this.db, { id: command.id, scope: command.request.scope, runId: original.runId });
    return captureDeletionReply({ kind: 'beginOutputDeletion', command }, value) as OutputDeletionSummary;
  }
  execute(input: OutputDeletionOperation): OutputDeletionValue {
    const operation = captureDeletionOperation(input);
    const value = transaction(this.db, () => this.setAside(operation));
    if (value === SET_ASIDE) throw new StorageError('attempt_set_aside');
    return value;
  }
  /**
   * Decision 064: copy release and retirement check an attempt's records before writing anything,
   * so their integrity refusal records the set-aside marker in the same transaction and commits it.
   */
  private setAside(operation: OutputDeletionOperation): OutputDeletionValue | typeof SET_ASIDE {
    try {
      return captureDeletionReply(operation, this.change(operation));
    } catch (error) {
      const lane = setAsideLane(operation);
      if (!(error instanceof AttemptIntegrityError) || (lane !== 'copy_release' && lane !== 'retirement')) throw error;
      recordSetAside(this.db, error, lane);
      return SET_ASIDE;
    }
  }
  private change(operation: OutputDeletionOperation): OutputDeletionValue {
    if (isRead(operation)) return this.read(operation);
    switch (operation.kind) {
      case 'reserveOutputCleanupControl': {
        const row = parent(this.db, operation.key);
        reserveCleanupControl(this.db, cleanupIdentity(row, operation.key), this.capacity);
        return summary(this.db, operation.key);
      }
      case 'recordOutputCleanupAck':
        return recordCleanupAck(this.db, this.runs, operation.request);
      case 'recordOutputDeletionPlan':
        return this.plan(operation.request);
      case 'recordOutputDeletionAbsence':
        return this.absence(operation.request);
      case 'reclaimRetiredOutputs':
        return reclaimRetired(this.db, this.runs, (command) => this.begin(command), operation.query);
      case 'scanOutputCopyReleases':
        return scanCopyReleases(this.db, operation.query);
      case 'getOutputCopyReleaseRequest':
        return copyReleaseRequest(this.db, this.runs, operation.key);
      case 'recordOutputCopyRelease':
        return recordCopyRelease(this.db, this.runs, operation.request);
      default:
        throw new StorageError('invalid_input');
    }
  }
  private read(operation: DeletionRead): OutputDeletionValue {
    switch (operation.kind) {
      case 'getOutputCleanupAck':
        return readCleanupAck(this.db, this.runs, operation.key);
      case 'getOutputRetirementRequest':
        return retirementRequest(this.db, this.runs, operation.key);
      case 'getOutputDeletion':
        return summary(this.db, operation.key);
      case 'getOutputDeletionFile':
        return file(this.db, operation.key);
      case 'scanOutputDeletions':
        return this.scan(operation.query);
      case 'scanOutputSettlements':
        return scanSettlements(this.db, operation.query);
      case 'scanOutputRetirements':
        return scanRetirements(this.db, operation.query);
    }
  }
  private plan(request: OutputDeletionPlanWrite): OutputDeletionFile {
    const current = file(this.db, request.key);
    const expected = this.nativeIntent(current);
    const provided = request.plan;
    const wanted = {
      ...expected,
      namespaceIdentity: provided.namespaceIdentity,
      preparationIdentity: provided.preparationIdentity,
    };
    this.exact(provided, wanted);
    if (current.phase !== 'pending_preparation') {
      this.exact(provided, this.nativePlan(current));
      return current;
    }
    const intent = parent(this.db, request.key);
    if (intent.namespace_identity !== null && intent.namespace_identity !== provided.namespaceIdentity)
      throw new StorageError('conflict');
    this.version(current, request.expectedVersion);
    this.db
      .prepare(
        `UPDATE output_deletion_files SET namespace_identity=?,preparation_identity=?,version=2 WHERE deletion_id=? AND ordinal=?`,
      )
      .run(provided.namespaceIdentity, provided.preparationIdentity, current.deletionId, request.key.ordinal);
    return file(this.db, request.key);
  }
  private absence(request: OutputDeletionAbsenceWrite): OutputDeletionFile {
    const current = file(this.db, request.key);
    const expected = { ...this.nativePlan(current), phase: 'absent' };
    this.exact(request.receipt, expected);
    if (current.phase === 'absent') return current;
    this.version(current, request.expectedVersion);
    this.db
      .prepare('UPDATE output_deletion_files SET version=3,absent=1 WHERE deletion_id=? AND ordinal=?')
      .run(current.deletionId, request.key.ordinal);
    return file(this.db, request.key);
  }
  private nativeIntent(value: OutputDeletionFile) {
    return { record: value.record, deletionId: value.deletionId, deletionVersion: value.deletionVersion };
  }
  private nativePlan(value: OutputDeletionFile): OutputDeletionRequest {
    if (value.namespaceIdentity === null || value.preparationIdentity === null) throw new StorageError('conflict');
    return {
      ...this.nativeIntent(value),
      namespaceIdentity: value.namespaceIdentity,
      preparationIdentity: value.preparationIdentity,
    };
  }
  private exact(actual: unknown, expected: unknown): void {
    if (encodeCanonicalJson(actual, 8192) !== encodeCanonicalJson(expected, 8192)) throw new StorageError('conflict');
  }
  private version(value: OutputDeletionFile, expected: number): void {
    if (value.version !== expected) throw new StorageError('conflict');
  }
  private scan(query: OutputDeletionScan) {
    const rows = this.db
      .prepare(
        `SELECT id,run_id,organization_id,workspace_id,sequence FROM output_deletion_intents
      WHERE pending_files>0 AND sequence>? ORDER BY sequence LIMIT ?`,
      )
      .all(position(query), query.limit + 1);
    const selected = rows.slice(0, query.limit);
    const last = selected.at(-1);
    return {
      items: selected.map((row) =>
        summary(this.db, {
          id: row.id as string,
          runId: row.run_id as string,
          scope: {
            kind: 'workspace',
            organizationId: row.organization_id as string,
            workspaceId: row.workspace_id as string,
          },
        }),
      ),
      nextCursor: rows.length > query.limit && last ? cursor(last.sequence as number, query.limit) : null,
    };
  }
}

type DeletionRead = Extract<
  OutputDeletionOperation,
  {
    kind:
      | 'getOutputCleanupAck'
      | 'getOutputRetirementRequest'
      | 'getOutputDeletion'
      | 'getOutputDeletionFile'
      | 'scanOutputDeletions'
      | 'scanOutputRetirements'
      | 'scanOutputSettlements';
  }
>;
function isRead(operation: OutputDeletionOperation): operation is DeletionRead {
  return (
    [
      'getOutputCleanupAck',
      'getOutputRetirementRequest',
      'getOutputDeletion',
      'getOutputDeletionFile',
      'scanOutputDeletions',
      'scanOutputRetirements',
      'scanOutputSettlements',
    ] as readonly string[]
  ).includes(operation.kind);
}

export { settlementProjection } from './settlement.js';

/** Positive metadata-only eligibility; no Begin, native work or credit. */
export function inspectOutputDeletionCandidate(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  request: OutputDeletionCommand['request'],
  rows: DeletionFactRows = directFactRows(db),
) {
  const facts = captureFacts(db, runs, { request }, rows);
  const run = facts.run;
  const control = {
    runId: run.id,
    attemptId: run.activeAttemptId,
    organizationId: run.scope.organizationId,
    workspaceId: run.scope.workspaceId,
  };
  // As requireCleanupControl: missing historical control is unknown debt, never free cleanup permission.
  if (!rows.cleanupControl(control)) throw new StorageError('capacity_unavailable');
  const logicalBytes = facts.retainedPayloadBytes + facts.metadataBytes + 65536;
  if (!Number.isSafeInteger(logicalBytes) || logicalBytes < 65536) throw new StorageError('unavailable');
  return { kind: facts.kind, logicalBytes };
}

export { prepareInitialDeletion } from './initial.js';
export type { InitialReads } from './initial.js';

/** Caller owns the read transaction; no new IO, intent or cleanup evidence. */
export function observeOutputDeletion(db: SqlConnection, runs: { get(key: RunKey): Run }, key: OutputDeletionKey) {
  if (!db.isTransaction) throw new StorageError('conflict');
  const progress = captureDeletionReply({ kind: 'getOutputDeletion', key }, summary(db, key)) as OutputDeletionSummary;
  return { progress, ack: readCleanupAck(db, runs, key) };
}

/** The intent row was selected by this key; its stored identity must still be that key's. */
function cleanupIdentity(row: Record<string, unknown>, key: OutputDeletionKey) {
  const identity = {
    runId: storedUuid(row.run_id),
    attemptId: storedUuid(row.attempt_id),
    organizationId: storedUuid(row.organization_id),
    workspaceId: storedUuid(row.workspace_id),
  };
  if (
    identity.runId.toLowerCase() !== key.runId.toLowerCase() ||
    identity.organizationId.toLowerCase() !== key.scope.organizationId.toLowerCase() ||
    identity.workspaceId.toLowerCase() !== key.scope.workspaceId.toLowerCase()
  )
    throw new StorageError('unavailable');
  return identity;
}
