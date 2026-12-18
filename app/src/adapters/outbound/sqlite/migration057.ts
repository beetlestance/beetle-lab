/**
 * Decision 064, amended: the owner may clear a set-aside marker once the checks that set it aside
 * pass again. Each clearance is one permanent `attempt_set_aside_clearances` row naming the
 * marker it removed (attempt, Run, scope, reason, lane, time), when it was cleared and by whom
 * (`owner_session`, the only caller). A clearance needs its exact marker to exist, and the marker
 * may be deleted only once its clearance row is written in the same transaction: that pair is
 * the narrow repair frame. Neither table may be written inside a retention or settlement frame.
 * Frozen: never derive this from the current reason or lane lists. Metadata migration 057.
 */
const TABLE = 'attempt_set_aside_clearances';
const fences = ['INSERT', 'UPDATE', 'DELETE']
  .map(
    (event) => `CREATE TRIGGER retention_funding_${TABLE}_${event.toLowerCase()} BEFORE ${event} ON ${TABLE}
 WHEN retention_metadata_active()=1 BEGIN SELECT RAISE(ABORT,'outside retention reservation');END;
CREATE TRIGGER settlement_${TABLE}_${event.toLowerCase()} BEFORE ${event} ON ${TABLE}
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'outside settlement ownership');END;`,
  )
  .join('\n');
const uuid = (column: string) =>
  `typeof(${column})='text' AND length(${column})=36 AND ${column} NOT GLOB '*[^0-9a-f-]*'`;
const time = (column: string) => `typeof(${column})='text' AND length(${column})=24`;
const same = (row: string, other: string) =>
  ['attempt_id', 'run_id', 'organization_id', 'workspace_id', 'reason', 'lane', 'set_aside_at']
    .map((column) => `${other}.${column}=${row}.${column}`)
    .join(' AND ');
export const migration057 = `
CREATE TABLE ${TABLE} (
 request_id TEXT PRIMARY KEY CHECK(${uuid('request_id')}),
 attempt_id TEXT NOT NULL CHECK(${uuid('attempt_id')}),
 run_id TEXT NOT NULL CHECK(${uuid('run_id')}),
 organization_id TEXT NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id TEXT NOT NULL CHECK(${uuid('workspace_id')}),
 reason TEXT NOT NULL CHECK(reason IN ('event_history_mismatch','copy_release_mismatch','output_mismatch',
  'absence_mismatch','charge_mismatch','deletion_mismatch')),
 lane TEXT NOT NULL CHECK(lane IN ('copy_release','retirement','reclaim','deletion','settlement')),
 set_aside_at TEXT NOT NULL CHECK(${time('set_aside_at')}),
 cleared_at TEXT NOT NULL CHECK(${time('cleared_at')}),
 actor TEXT NOT NULL CHECK(actor IN ('owner_session')));
CREATE UNIQUE INDEX attempt_set_aside_clearance_marker ON ${TABLE}(attempt_id,set_aside_at);
CREATE TRIGGER attempt_set_aside_clearance_insert BEFORE INSERT ON ${TABLE}
 WHEN NOT EXISTS(SELECT 1 FROM attempt_set_asides s WHERE ${same('NEW', 's')})
 BEGIN SELECT RAISE(ABORT,'clearance needs its set-aside marker');END;
CREATE TRIGGER attempt_set_aside_clearance_update BEFORE UPDATE ON ${TABLE}
 BEGIN SELECT RAISE(ABORT,'immutable set-aside clearance');END;
CREATE TRIGGER attempt_set_aside_clearance_retained BEFORE DELETE ON ${TABLE}
 BEGIN SELECT RAISE(ABORT,'retained set-aside clearance');END;
${fences}
DROP TRIGGER attempt_set_aside_retained;
CREATE TRIGGER attempt_set_aside_retained BEFORE DELETE ON attempt_set_asides
 WHEN NOT EXISTS(SELECT 1 FROM ${TABLE} c WHERE ${same('OLD', 'c')})
 BEGIN SELECT RAISE(ABORT,'retained set-aside attempt');END;
PRAGMA user_version=57;
`;
