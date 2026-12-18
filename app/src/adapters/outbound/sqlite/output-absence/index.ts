import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import { captureOutputAbsence } from '@beetle/contracts/output-source';
import type { EventBinding } from '../../../../ports/events.js';
import type {
  OutputAbsenceState,
  OutputAbsenceFinalizeRequest,
  OutputAbsenceFinalizationReply,
} from '../../../../ports/output-absence.js';
import { requireRetainedOriginal } from '../output-custody/index.js';
import { requireCurrentRun, checkFinalHeader, seedZeroCursor, requireRetention } from '../output-finalization/index.js';
import { transaction } from '../transaction.js';
import { sha256 } from '../input-values.js';
import { eligibleStoppedHistory, retainStoppedHistory } from './stopped-history.js';
import { StorageError } from '../protocol.js';
import { admitAbsenceProof } from './values.js';
import { directAttemptReads } from '../attempt-reads.js';
import type { AttemptQuery, AttemptReads } from '../attempt-reads.js';
import { captureAbsenceOperation, captureAbsenceReply, captureAbsenceState } from './wire.js';
import type { AbsenceOperation, AbsenceValue } from './wire.js';
export { absenceOperation, captureAbsenceOperation, captureAbsenceReply } from './wire.js';
export type { AbsenceOperation } from './wire.js';
type Row = Record<string, SqlOutputValue>;
const ADOPTED_SOURCE: AttemptQuery = {
  one: 'SELECT attempt_id FROM execution_output_sources WHERE attempt_id=?',
  many: (marks) => `SELECT attempt_id FROM execution_output_sources WHERE attempt_id IN (${marks})`,
};
const proofColumns =
  'proof_digest,CASE WHEN length(CAST(proof_json AS BLOB))<=2048 THEN proof_json ELSE NULL END proof_json';
const PROOF: AttemptQuery = {
  one: `SELECT ${proofColumns}
      FROM execution_output_absences WHERE attempt_id=?`,
  many: (marks) => `SELECT attempt_id,${proofColumns} FROM execution_output_absences WHERE attempt_id IN (${marks})`,
};
/** Bounded canonical proof custody and atomic settlement; no remote IO or inferred observations. */
export class OutputAbsences {
  constructor(private readonly db: SqlConnection) {}
  execute(input: AbsenceOperation): AbsenceValue {
    const operation = captureAbsenceOperation(input);
    const result = transaction(this.db, () => {
      switch (operation.kind) {
        case 'absenceRead':
          return this.read(operation.binding);
        case 'absenceAdopt':
          return this.adopt(operation.request.binding, operation.request.closure);
        case 'absenceFinalize':
          return this.finalize(operation.request);
      }
    });
    return captureAbsenceReply(operation, result);
  }
  /** Shared read; caller owns the transaction. No mutations or native IO. */
  read(binding: EventBinding, reads: AttemptReads = directAttemptReads(this.db)): OutputAbsenceState | null {
    // Reuse the retained original's exact physical/scoped identity check.
    requireRetainedOriginal(this.db, binding, reads);
    if (reads.get(ADOPTED_SOURCE, binding.key.attempt.attemptId)) {
      throw new StorageError('conflict');
    }
    const row = reads.get(PROOF, binding.key.attempt.attemptId);
    if (!row) return null;
    if (typeof row.proof_json !== 'string') throw new StorageError('unavailable');
    try {
      return captureAbsenceState(
        { binding, proofDigest: row.proof_digest, closure: JSON.parse(row.proof_json) as unknown },
        binding,
      );
    } catch {
      throw new StorageError('unavailable');
    }
  }
  private adopt(binding: EventBinding, input: unknown): OutputAbsenceState {
    const closure = captureOutputAbsence(input, { ...binding.key.attempt, journalAuthority: binding.journalAuthority });
    const text = encodeCanonicalJson(closure, 2048);
    const previous = this.read(binding);
    if (previous) {
      if (encodeCanonicalJson(previous.closure, 2048) !== text) throw new StorageError('conflict');
      return previous;
    }
    const a = binding.key.attempt;
    admitAbsenceProof(text, sha256(text));
    this.db
      .prepare(
        `INSERT INTO execution_output_absences(attempt_id,run_id,organization_id,workspace_id,intent_digest,
      journal_authority,generation,proof_digest,final_agent_seq,proof_json) VALUES(?,?,?,?,?,?,1,?,?,?)`,
      )
      .run(
        a.attemptId,
        binding.key.runId,
        a.organizationId,
        a.workspaceId,
        a.intentDigest,
        binding.journalAuthority,
        sha256(text),
        closure.finalAgentSeq,
        text,
      );
    return { binding, closure, proofDigest: sha256(text) };
  }
  private finalize(request: OutputAbsenceFinalizeRequest): OutputAbsenceFinalizationReply {
    const proof = this.read(request.binding);
    const attempt = request.binding.key.attempt.attemptId;
    const previous = this.db
      .prepare('SELECT * FROM execution_output_absence_finalizations WHERE attempt_id=?')
      .get(attempt);
    if (proof && proof.proofDigest !== request.proofDigest) throw new StorageError('conflict');
    if (previous) return this.receipt(request, previous);
    requireCurrentRun(this.db, request.binding, request.expectedRunVersion);
    if (!proof) return { kind: 'pending', reason: 'proof' };
    if (!checkFinalHeader(this.db, attempt, proof.closure.finalAgentSeq))
      return { kind: 'pending', reason: 'execution' };
    if (proof.closure.finalAgentSeq === 0) seedZeroCursor(this.db, request.binding);
    const row = this.db.prepare('SELECT * FROM output_absence_evidence WHERE attempt_id=?').get(attempt);
    if (!row) throw new StorageError('unavailable');
    const pending = this.pending(row);
    if (pending) return pending;
    return this.commitFinalization(request, proof, row);
  }
  private commitFinalization(
    request: OutputAbsenceFinalizeRequest,
    proof: OutputAbsenceState,
    row: Row,
  ): OutputAbsenceFinalizationReply {
    const attempt = request.binding.key.attempt.attemptId;
    requireRetention(row.retained_payload_bytes, row.maximum_payload_bytes);
    if (request.stoppedHistory === 'fetch' && eligibleStoppedHistory(proof, row))
      return { kind: 'pending', reason: 'history' };
    if (request.stoppedHistory && request.stoppedHistory !== 'fetch' && eligibleStoppedHistory(proof, row))
      retainStoppedHistory(this.db, proof, request.stoppedHistory);
    this.db
      .prepare(
        `INSERT INTO execution_output_absence_finalizations SELECT attempt_id,run_id,organization_id,workspace_id,
      intent_digest,journal_authority,generation,proof_digest,final_agent_seq,retained_payload_bytes,
      maximum_payload_bytes-retained_payload_bytes,run_version,state,outcome,validation_status,reason
      FROM output_absence_evidence WHERE attempt_id=?`,
      )
      .run(attempt);
    const committed = this.db
      .prepare('SELECT * FROM execution_output_absence_finalizations WHERE attempt_id=?')
      .get(attempt);
    if (!committed) throw new StorageError('unavailable');
    return this.receipt(request, committed);
  }
  private pending(row: Row): OutputAbsenceFinalizationReply | null {
    if (row.execution_ready !== 1) return { kind: 'pending', reason: 'execution' };
    if (row.events_ready !== 1) return { kind: 'pending', reason: 'events' };
    return null;
  }
  private receipt(request: OutputAbsenceFinalizeRequest, row: Row): OutputAbsenceFinalizationReply {
    if (!finalizedBinding(row, request.binding)) throw new StorageError('unavailable');
    try {
      return this.storedReceipt(request, row);
    } catch {
      throw new StorageError('unavailable');
    }
  }
  private storedReceipt(request: OutputAbsenceFinalizeRequest, row: Row): OutputAbsenceFinalizationReply {
    const result = captureAbsenceReply(
      { kind: 'absenceFinalize', request },
      {
        kind: 'finalized',
        receipt: {
          binding: request.binding,
          proofDigest: row.proof_digest,
          finalAgentSeq: row.final_agent_seq,
          retainedPayloadBytes: row.retained_payload_bytes,
          refundedBytes: row.refunded_bytes,
          runVersion: row.run_version,
          state: row.state,
          outcome: row.outcome,
          validationStatus: row.validation_status,
          reason: row.reason,
        },
      },
    );
    return result as OutputAbsenceFinalizationReply;
  }
}
/** A replayed finalization must be the one committed for the requested binding, not only its attempt. */
function finalizedBinding(row: Row, binding: EventBinding): boolean {
  const a = binding.key.attempt;
  return (
    row.attempt_id === a.attemptId &&
    row.run_id === binding.key.runId &&
    row.organization_id === a.organizationId &&
    row.workspace_id === a.workspaceId &&
    row.intent_digest === a.intentDigest &&
    row.journal_authority === binding.journalAuthority &&
    row.generation === a.generation
  );
}
