/**
 * Decision 064: one row per attempt whose stored records failed a per-attempt integrity check.
 * The attempt is set aside: copy release, retirement, reclamation and settlement skip it, and the
 * Run view shows the closed reason. The row names the attempt, its Run and scope, the reason, the
 * lane that found it and when. It is written once and never changed or deleted (no settlement
 * purge reaches a set-aside attempt), and like every row no retention or settlement frame writes
 * it. Frozen: never derive this from the current reason or lane lists. Metadata migration 054,
 * after 053 (decision 059).
 */
const fences = ['INSERT', 'UPDATE', 'DELETE']
  .map(
    (
      event,
    ) => `CREATE TRIGGER retention_funding_attempt_set_asides_${event.toLowerCase()} BEFORE ${event} ON attempt_set_asides
 WHEN retention_metadata_active()=1 BEGIN SELECT RAISE(ABORT,'outside retention reservation');END;
CREATE TRIGGER settlement_attempt_set_asides_${event.toLowerCase()} BEFORE ${event} ON attempt_set_asides
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'outside settlement ownership');END;`,
  )
  .join('\n');
const uuid = (column: string) =>
  `typeof(${column})='text' AND length(${column})=36 AND ${column} NOT GLOB '*[^0-9a-f-]*'`;
export const migration054 = `
CREATE TABLE attempt_set_asides (
 attempt_id TEXT PRIMARY KEY CHECK(${uuid('attempt_id')}),
 run_id TEXT NOT NULL CHECK(${uuid('run_id')}),
 organization_id TEXT NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id TEXT NOT NULL CHECK(${uuid('workspace_id')}),
 reason TEXT NOT NULL CHECK(reason IN ('event_history_mismatch','copy_release_mismatch','output_mismatch',
  'absence_mismatch','charge_mismatch','deletion_mismatch')),
 lane TEXT NOT NULL CHECK(lane IN ('copy_release','retirement','reclaim','deletion','settlement')),
 set_aside_at TEXT NOT NULL CHECK(typeof(set_aside_at)='text' AND length(set_aside_at)=24));
CREATE INDEX attempt_set_aside_run ON attempt_set_asides(organization_id,workspace_id,run_id);
CREATE TRIGGER attempt_set_aside_update BEFORE UPDATE ON attempt_set_asides
 BEGIN SELECT RAISE(ABORT,'immutable set-aside attempt');END;
CREATE TRIGGER attempt_set_aside_retained BEFORE DELETE ON attempt_set_asides
 BEGIN SELECT RAISE(ABORT,'retained set-aside attempt');END;
${fences}
PRAGMA user_version=54;
`;
