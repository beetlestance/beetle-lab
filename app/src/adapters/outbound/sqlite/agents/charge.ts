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
