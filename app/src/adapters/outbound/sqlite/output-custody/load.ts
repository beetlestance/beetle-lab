import { executionArtifacts } from '@beetle/contracts';
import type { SqlConnection } from '../connection.js';
import type { EventBinding } from '../../../../ports/events.js';
import type { OutputCustodyState } from '../../../../ports/output-custody.js';
import { StorageError } from '../protocol.js';
import { readEnvelope } from './source.js';
import { decodeSlot, deriveArtifact } from './slot.js';
import type { Slot } from './slot.js';
import { storedJson } from '../stored-values.js';
import { directAttemptReads } from '../attempt-reads.js';
import type { AttemptQuery, AttemptReads } from '../attempt-reads.js';
const slotColumns = 'ordinal,CASE WHEN length(CAST(slot_json AS BLOB))<=256 THEN slot_json ELSE NULL END slot_json';
/** Each attempt's first 129 slots in ordinal order; one more than a source may hold. */
const SLOTS: AttemptQuery = {
  one: `SELECT ${slotColumns} FROM execution_output_slots WHERE attempt_id=? ORDER BY ordinal LIMIT 129`,
  many: (marks) => `SELECT attempt_id,ordinal,slot_json FROM (SELECT attempt_id,${slotColumns},
    ROW_NUMBER() OVER (PARTITION BY attempt_id ORDER BY ordinal) AS position
    FROM execution_output_slots WHERE attempt_id IN (${marks})) AS ranked WHERE position<=129
    ORDER BY attempt_id,position`,
};
export function loadOutput(
  db: SqlConnection,
  binding: EventBinding,
  reads: AttemptReads = directAttemptReads(db),
): OutputCustodyState {
  const source = readEnvelope(db, binding, false, reads);
  if (!source) return { kind: 'pending', binding };
  const rows = reads.all(SLOTS, binding.key.attempt.attemptId);
  if (rows.length !== executionArtifacts(source.manifest.result).length) throw new StorageError('unavailable');
  const artifacts = rows.map((row, ordinal) => {
    if (row.ordinal !== ordinal || typeof row.slot_json !== 'string') throw new StorageError('unavailable');
    const artifact = executionArtifacts(source.manifest.result)[ordinal]!;
    return deriveArtifact(ordinal, artifact, storedSlot(row.slot_json, artifact.bytes));
  });
  return {
    kind: 'adopted',
    binding,
    manifestDigest: source.manifest.manifestDigest,
    sourceDigest: source.sourceDigest,
    finalAgentSeq: source.closure.finalAgentSeq,
    version: 1,
    artifacts,
  };
}
/** A stored slot that no longer decodes is storage corruption, not a caller's rule error. */
function storedSlot(json: string, bytes: number): Slot {
  const value = storedJson(json);
  try {
    return decodeSlot(value, bytes);
  } catch {
    throw new StorageError('unavailable');
  }
}
