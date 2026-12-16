import type { SqlConnection } from '../connection.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import { captureOutputAbsence } from '@beetle/contracts/output-source';
import { sha256 } from '../input-values.js';
import { expectAdmitted, expectChecked } from '../guard-state/index.js';
/**
 * Pure value computation: the digest of an exact canonical, bounded absence proof, else null.
 * The digest is portable SQL (sha256 of the text); the canonical-codec check is not, so a
 * PostgreSQL trigger keeps the digest comparison and the application keeps the codec check.
 */
export function outputAbsenceDigest(input: unknown): string | null {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 2048) return null;
  try {
    const proof = captureOutputAbsence(JSON.parse(input) as unknown);
    const canonical = encodeCanonicalJson(proof, 2048);
    return canonical === input ? sha256(canonical) : null;
  } catch {
    return null;
  }
}
/** Pre-insert check for execution_output_absences: refuses as `absence_proof_insert` would. */
export function admitAbsenceProof(json: string, digest: string): void {
  expectAdmitted(outputAbsenceDigest(json) === digest, 'exact canonical absence required');
}
/** Pre-insert check for export_absences: refuses as its CHECK constraint would. */
export function admitExportAbsence(json: string, digest: string): void {
  expectChecked(outputAbsenceDigest(json) === digest, 'output_absence_digest(proof_json) IS proof_digest');
}
/** Native writes fail closed unless the same bounded canonical codec verifies them. */
export function registerAbsenceValidation(db: SqlConnection): void {
  db.function('output_absence_digest', { deterministic: true }, outputAbsenceDigest);
}
