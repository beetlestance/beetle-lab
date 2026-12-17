import type { RetirementRequest as OutputRetirementRequest } from '@beetle/contracts/output-retirement';
import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { EventBinding } from '../../../../ports/events.js';
import type { RunKey } from '../../../../ports/runs.js';
import type { OutputDeletionCommand } from '../../../../ports/output-deletion-metadata.js';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { RUN_OUTPUT_METADATA_BYTES } from '../../../../ports/dispatch.js';
import { loadOutput } from '../output-custody/index.js';
import { readSourceStoppedHistory, sourceStoppedHistoryCharge } from '../output-finalization/stopped-history.js';
import { requireAbsenceCharge } from '../output-absence/stopped-history.js';
import { OutputAbsences } from '../output-absence/index.js';
import { StorageError } from '../protocol.js';
import { AttemptIntegrityError } from '../attempt-set-aside/index.js';
import { lower } from '../input-values.js';
import { directFactRows } from './fact-rows.js';
import type { DeletionFactRows } from './fact-rows.js';
import type { AttemptQuery, AttemptReads } from '../attempt-reads.js';
type Checks = { verifyHistory: boolean; reads: AttemptReads };
const custodyColumns = `length(CAST(canonical_json AS BLOB)) AS manifest,
    coalesce((SELECT retained_bytes FROM event_cursors WHERE attempt_id=p.attempt_id AND generation=1),0) AS events
    FROM execution_output_payloads p`;
const SOURCE_CUSTODY: AttemptQuery = {
  one: `SELECT ${custodyColumns} WHERE attempt_id=? AND kind='manifest'`,
  many: (marks) => `SELECT p.attempt_id,${custodyColumns} WHERE p.attempt_id IN (${marks}) AND p.kind='manifest'`,
};
export interface DeletionFacts {
  retirement: { binding: EventBinding; closure: OutputRetirementRequest['closure'] } | null;
  run: Run;
  kind: 'source' | 'absence' | 'unsent';
  closureDigest: string | null;
  retainedPayloadBytes: number;
  metadataBytes: number;
  versions: readonly number[];
}
/** The attempt an owned binding names, as a set-aside marker records it (decision 064). */
export function ownedAttempt(owned: EventBinding) {
  const { attemptId, organizationId, workspaceId } = owned.key.attempt;
  return { attemptId, runId: owned.key.runId, organizationId, workspaceId };
}
export function binding(db: SqlConnection, runId: string, attemptId: string): EventBinding {
  return ownedBinding(directFactRows(db).ownedRecord(runId, attemptId), runId, attemptId);
}
function ownedBinding(row: Record<string, unknown> | undefined, runId: string, attemptId: string): EventBinding {
  if (!row) throw new StorageError('not_found');
  return captureEventBinding({
    key: {
      runId,
      attempt: {
        attemptId,
        organizationId: row.organization_id,
        workspaceId: row.workspace_id,
        intentDigest: row.intent_digest,
        generation: row.acknowledged_generation,
      },
    },
    journalAuthority: row.journal_authority,
  });
}
export function captureFacts(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  command: {
    request: Pick<OutputDeletionCommand['request'], 'scope' | 'runId' | 'expectedRunVersion'> & { requestId?: string };
    verifyHistory?: true;
  },
  rows: DeletionFactRows = directFactRows(db),
): DeletionFacts {
  const run = endedRun(runs, command.request, rows);
  const row = rows.record(run.activeAttemptId);
  if (!row) return unsentFacts(run, rows);
  const source = rows.source(run.activeAttemptId);
  const absent = rows.absence(run.activeAttemptId);
  if (row.execution_charged !== 0 || row.event_pending !== 0 || Number(!!source) + Number(!!absent) !== 1)
    throw new StorageError('conflict');
  const owned = ownedBinding(rows.ownedRecord(lower(run.id), run.activeAttemptId), lower(run.id), run.activeAttemptId);
  const verify = command.verifyHistory === true;
  if (source) return sourceFacts(db, run, owned, source, { verifyHistory: verify, reads: rows.attempts });
  return absenceFacts(db, run, owned, absent, { verifyHistory: verify, reads: rows.attempts });
}
/** The ended Run at the expected version; a set-aside attempt (064) is never retired, released, deleted or settled. */
function endedRun(
  runs: { get(key: RunKey): Run },
  request: Pick<OutputDeletionCommand['request'], 'scope' | 'runId' | 'expectedRunVersion'>,
  rows: DeletionFactRows,
): Run {
  const run = runs.get({ scope: request.scope, id: request.runId });
  if (
    run.version !== request.expectedRunVersion ||
    !['finished', 'cancelled', 'errored'].includes(run.state) ||
    run.outcome === 'pending'
  )
    throw new StorageError('conflict');
  if (rows.setAside(run.activeAttemptId)) throw new StorageError('attempt_set_aside');
  return run;
}
function unsentFacts(run: Run, rows: DeletionFactRows): DeletionFacts {
  if (!rows.unsent(run.activeAttemptId)) throw new StorageError('conflict');
  return {
    retirement: null,
    run,
    kind: 'unsent',
    closureDigest: null,
    retainedPayloadBytes: 0,
    metadataBytes: 0,
    versions: [],
  };
}
function absenceFacts(
  db: SqlConnection,
  run: Run,
  owned: EventBinding,
  absent: Record<string, unknown> | undefined,
  { verifyHistory, reads }: Checks,
): DeletionFacts {
  const proof = new OutputAbsences(db).read(owned, reads);
  if (
    !absent ||
    !proof ||
    !('proofDigest' in proof) ||
    proof.proofDigest !== absent.proof_digest ||
    proof.closure.finalAgentSeq !== absent.final_agent_seq
  )
    throw new AttemptIntegrityError(ownedAttempt(owned), 'absence_mismatch');
  requireAbsenceCharge(db, proof, absent.retained_payload_bytes, verifyHistory, reads);
  return {
    retirement: {
      binding: owned,
      closure: { kind: 'absence', proofDigest: proof.proofDigest, finalAgentSeq: proof.closure.finalAgentSeq },
    },
    run,
    kind: 'absence',
    closureDigest: absent.proof_digest as string,
    retainedPayloadBytes: absent.retained_payload_bytes as number,
    metadataBytes: RUN_OUTPUT_METADATA_BYTES,
    versions: [],
  };
}
function sourceFacts(
  db: SqlConnection,
  run: Run,
  owned: EventBinding,
  receipt: Record<string, unknown>,
  { verifyHistory, reads }: Checks,
): DeletionFacts {
  const output = loadOutput(db, owned, reads);
  if (
    output.kind !== 'adopted' ||
    output.sourceDigest !== receipt.source_digest ||
    output.manifestDigest !== receipt.manifest_digest ||
    output.finalAgentSeq !== receipt.final_agent_seq ||
    output.artifacts.length > 128
  )
    throw new AttemptIntegrityError(ownedAttempt(owned), 'output_mismatch');
  if (
    output.artifacts.some(
      (artifact) =>
        artifact.phase !== 'published' ||
        artifact.writer !== null ||
        artifact.identity === null ||
        artifact.offset !== artifact.bytes,
    )
  )
    throw new StorageError('conflict');
  const artifactBytes = output.artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0);
  requireSourceCharge(db, owned, output.sourceDigest, {
    artifacts: artifactBytes,
    charged: receipt.retained_payload_bytes,
    verifyHistory,
    reads,
  });
  return {
    retirement: {
      binding: owned,
      closure: {
        kind: 'source',
        sourceDigest: output.sourceDigest,
        manifestDigest: output.manifestDigest,
        finalAgentSeq: output.finalAgentSeq,
      },
    },
    run,
    kind: 'source',
    closureDigest: output.sourceDigest,
    retainedPayloadBytes: receipt.retained_payload_bytes as number,
    metadataBytes: RUN_OUTPUT_METADATA_BYTES,
    versions: output.artifacts.map((artifact) => artifact.version),
  };
}

function requireSourceCharge(
  db: SqlConnection,
  owned: EventBinding,
  sourceDigest: string,
  charge: { artifacts: number; charged: unknown } & Checks,
): void {
  const history = charge.verifyHistory
    ? (readSourceStoppedHistory(db, owned, sourceDigest)?.bytes ?? 0)
    : sourceStoppedHistoryCharge(db, owned, sourceDigest, charge.reads);
  const custody = charge.reads.get(SOURCE_CUSTODY, owned.key.attempt.attemptId);
  if (
    typeof custody?.manifest !== 'number' ||
    typeof custody.events !== 'number' ||
    charge.charged !== custody.manifest + custody.events + charge.artifacts + history
  )
    throw new AttemptIntegrityError(ownedAttempt(owned), 'charge_mismatch');
}
