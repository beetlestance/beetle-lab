import { requireSourceOriginal } from '../source-original.js';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { validate } from '@beetle/contracts';
import type { Offer } from '@beetle/contracts';
import { verifySourceEnvelope } from '@beetle/contracts/output-source';
import type { Owned, SourceEnvelope } from '@beetle/contracts/output-source';
import type { EventBinding } from '../../../../ports/events.js';
import { StorageError } from '../protocol.js';
import { sha256 } from '../input-values.js';
import { storedJson } from '../stored-values.js';
function retained(db: DatabaseSync, binding: EventBinding, body: boolean): Record<string, SQLOutputValue> {
  const { key, journalAuthority } = binding;
  const a = key.attempt;
  const row = db
    .prepare(
      `SELECT CASE WHEN ?=1 AND length(CAST(t.offer_json AS BLOB))<=2097152 THEN t.offer_json ELSE NULL END offer_json
    FROM execution_records e JOIN attempts t ON t.id=e.attempt_id
    JOIN attempt_output_allocations x ON x.attempt_id=e.attempt_id AND x.run_id=e.run_id
      AND x.organization_id=e.organization_id AND x.workspace_id=e.workspace_id
    WHERE e.attempt_id=? AND e.run_id=? AND e.organization_id=? AND e.workspace_id=? AND e.intent_digest=?
      AND e.journal_authority=? AND e.acknowledged_generation=1 AND e.output_pending=1`,
    )
    .get(Number(body), a.attemptId, key.runId, a.organizationId, a.workspaceId, a.intentDigest, journalAuthority);
  if (!row) throw new StorageError('not_found');
  return row;
}
/** Exact retained physical original; no Offer, manifest or source body is materialized. */
export function requireRetainedOriginal(db: DatabaseSync, binding: EventBinding): void {
  retained(db, binding, false);
}
export function original(db: DatabaseSync, binding: EventBinding): Offer {
  const row = retained(db, binding, true);
  if (typeof row.offer_json !== 'string') throw new StorageError('unavailable');
  const value = validate('Offer', storedJson(row.offer_json));
  if (!value.ok) throw new StorageError('unavailable');
  const a = binding.key.attempt;
  if (
    value.value.attemptId !== a.attemptId ||
    value.value.organizationId !== a.organizationId ||
    value.value.workspaceId !== a.workspaceId ||
    value.value.intentDigest !== a.intentDigest
  )
    throw new StorageError('conflict');
  return value.value;
}
export function pins(value: Owned<SourceEnvelope>, binding: EventBinding, offer: Offer): void {
  requirePerformanceSource(value, 'conflict');
  requireSourceOriginal(value, binding, offer);
}
function storedPins(row: Record<string, SQLOutputValue>, envelope: Owned<SourceEnvelope>, binding: EventBinding): void {
  const a = binding.key.attempt;
  if (
    row.run_id !== binding.key.runId ||
    row.organization_id !== a.organizationId ||
    row.workspace_id !== a.workspaceId ||
    row.intent_digest !== a.intentDigest ||
    row.journal_authority !== binding.journalAuthority ||
    row.version !== 1 ||
    row.generation !== 1 ||
    row.manifest_digest !== envelope.manifest.manifestDigest ||
    row.final_agent_seq !== envelope.closure.finalAgentSeq
  )
    throw new StorageError('conflict');
}
export function readEnvelope(
  db: DatabaseSync,
  binding: EventBinding,
  checkOriginal = true,
): Owned<SourceEnvelope> | null {
  const offer = checkOriginal ? original(db, binding) : null;
  if (!checkOriginal) retained(db, binding, false);
  const row = db
    .prepare(
      `SELECT s.source_digest,s.manifest_digest,s.final_agent_seq,s.version,s.generation,
    s.run_id,s.organization_id,s.workspace_id,s.intent_digest,s.journal_authority,
    CASE WHEN length(CAST(s.closure_json AS BLOB))<=2048 THEN s.closure_json ELSE NULL END closure_json,
    CASE WHEN length(CAST(p.canonical_json AS BLOB))<=73728 THEN p.canonical_json ELSE NULL END canonical_json
    FROM execution_output_sources s LEFT JOIN execution_output_payloads p ON p.attempt_id=s.attempt_id AND p.kind='manifest'
    WHERE s.attempt_id=?`,
    )
    .get(binding.key.attempt.attemptId);
  if (!row) return null;
  if (typeof row.closure_json !== 'string' || typeof row.canonical_json !== 'string')
    throw new StorageError('unavailable');
  const envelope = storedEnvelope(row.source_digest, row.canonical_json, row.closure_json);
  requirePerformanceSource(envelope, 'unavailable');
  storedPins(row, envelope, binding);
  if (offer) pins(envelope, binding, offer);
  return envelope;
}

/** Stored source cells that no longer verify are storage corruption, not a caller's rule error. */
function storedEnvelope(sourceDigest: unknown, manifest: string, closure: string): Owned<SourceEnvelope> {
  const value = { version: 1, sourceDigest, manifest: storedJson(manifest), closure: storedJson(closure) };
  try {
    return verifySourceEnvelope(value, sha256);
  } catch {
    throw new StorageError('unavailable');
  }
}
function requirePerformanceSource(value: Owned<SourceEnvelope>, code: 'conflict' | 'unavailable'): void {
  if ('purpose' in value.manifest.result) throw new StorageError(code);
}
