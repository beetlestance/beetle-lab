import type { SqlConnection } from '../connection.js';
/**
 * Decision 078: a revoked agent is never heard again, so it can never deliver the final admission
 * that releases what it held. Its custody rows stay as they are, charge included, and every place
 * that counts held work leaves them out instead.
 */
export const revokedJournal = (column: string) =>
  `EXISTS(SELECT 1 FROM agents x WHERE x.journal_authority=${column} AND x.revoked_at IS NOT NULL)`;
/**
 * The one terminal write that has no output receipt: revocation ending a run whose agent can no longer
 * deliver the rest of its output.
 */
export const revocationClosing = `NOT (NEW.state='errored' AND NEW.reason IS 'runtime_lost' AND EXISTS(
 SELECT 1 FROM execution_records e JOIN agents x ON x.journal_authority=e.journal_authority
 WHERE e.attempt_id=NEW.active_attempt_id AND x.revoked_at IS NOT NULL))`;
/** A charge that still holds capacity, a workspace or an upgrade. `record` names the execution_records row. */
export const heldCharge = (record: string) =>
  `${record}.execution_charged=1 AND NOT ${revokedJournal(`${record}.journal_authority`)}`;
/** An attempt whose output was reserved and never finalized; `a` is its allocation, `e` its execution record. */
const UNFINALIZED = `attempt_output_allocations a JOIN execution_records e ON e.attempt_id=a.attempt_id
 WHERE NOT EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=a.attempt_id)
 AND NOT EXISTS(SELECT 1 FROM execution_output_absence_finalizations z WHERE z.attempt_id=a.attempt_id)`;
/** The same for revoked agents only. */
const STRANDED = `${UNFINALIZED} AND ${revokedJournal('e.journal_authority')}`;
/**
 * Reservations an agent has not finalized. A report that a run was released ends its charge but not this, so
 * a remote agent's limit counts these as well: one that never delivers its output gets no further runs.
 */
export function unfinalizedRuns(db: SqlConnection, owns: (authority: string | null) => boolean): number {
  return db
    .prepare(`SELECT e.journal_authority FROM ${UNFINALIZED}`)
    .all()
    .filter((row) => owns(row.journal_authority as string | null)).length;
}
/**
 * The storage a claim is checked against. A revoked agent's unfinished runs keep their reservation rows, but
 * it can never fill them: only what was really stored for them (events, result or manifest, received file
 * bytes) stays counted.
 */
export function claimableUsage(db: SqlConnection, charged: number): number {
  const reserved = db
    .prepare(
      `SELECT a.attempt_id,a.maximum_payload_bytes maximum,
       coalesce((SELECT retained_bytes FROM event_cursors c WHERE c.attempt_id=a.attempt_id),0) events,
       coalesce((SELECT length(CAST(canonical_json AS BLOB)) FROM execution_output_payloads p
         WHERE p.attempt_id=a.attempt_id),0) body FROM ${STRANDED}`,
    )
    .all();
  if (!reserved.length) return charged;
  const files = new Map<unknown, number>();
  const slots = db
    .prepare(
      `SELECT s.attempt_id,s.slot_json FROM execution_output_slots s
       WHERE s.attempt_id IN (SELECT a.attempt_id FROM ${STRANDED})`,
    )
    .all();
  for (const row of slots) {
    const received = (JSON.parse(row.slot_json as string) as { o: number }).o;
    files.set(row.attempt_id, (files.get(row.attempt_id) ?? 0) + received);
  }
  return reserved.reduce((usage, row) => {
    const stored = Number(row.events) + Number(row.body) + (files.get(row.attempt_id) ?? 0);
    return usage - Math.max(0, Number(row.maximum) - stored);
  }, charged);
}
