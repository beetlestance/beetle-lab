import type { InstallationValues } from '@beetle/contracts/api';
import { auditRetentionDays } from '../../../../domain/settings/index.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import type { AuditFilter, AuditPrune, AuditRow } from '../../../../ports/access.js';
import { num, str, strOrNull } from './common.js';

const RUN_SUITE = 'SELECT s.name FROM runs r JOIN suites s ON s.id=r.suite_id WHERE r.id=a.target_id';
const EXPORT_SUITE = 'SELECT s.name FROM export_jobs e JOIN suites s ON s.id=e.suite_id WHERE e.id=a.target_id';
const REVISION_SUITE = 'SELECT s.name FROM suite_revisions v JOIN suites s ON s.id=v.suite_id WHERE v.id=a.target_id';

/** What a row's target id names today; a deleted entity matches nothing and the id is shown instead. */
const TARGET_NAME = `coalesce(
 (SELECT name FROM suites WHERE id=a.target_id),
 (SELECT coalesce(name,email) FROM access_users WHERE id=a.target_id),
 (SELECT name FROM access_service_accounts WHERE id=a.target_id),
 (SELECT name FROM access_tokens WHERE id=a.target_id),
 (SELECT name FROM workspaces WHERE id=a.target_id AND retired=0),
 (SELECT name FROM organizations WHERE id=a.target_id AND retired=0),
 (SELECT name FROM folders WHERE id=a.target_id),
 (SELECT name FROM input_blobs WHERE id=a.target_id),
 'Run of '||(${RUN_SUITE}),
 'Export of '||(${EXPORT_SUITE}),
 'Revision of '||(${REVISION_SUITE}))`;

const SELECT = `SELECT a.seq AS seq,a.at AS at,a.actor_kind AS actor_kind,a.actor_id AS actor_id,
 coalesce((SELECT coalesce(name,email) FROM access_users WHERE id=a.actor_id),
  (SELECT name FROM access_service_accounts WHERE id=a.actor_id),a.actor_name) AS actor_name,
 a.via AS via,a.action AS action,a.target_kind AS target_kind,a.target_id AS target_id,a.workspace_id AS workspace_id,
 a.detail AS detail,a.token_id AS token_id,(SELECT name FROM access_tokens WHERE id=a.token_id) AS token_name,
 (SELECT name FROM workspaces WHERE id=a.workspace_id AND retired=0) AS workspace_name,
 ${TARGET_NAME} AS target_name FROM access_audit a`;

const clip = (value: string | null): string | null => (value === null ? null : value.slice(0, 256));

function auditRow(row: SqlRow): AuditRow {
  return {
    seq: num(row, 'seq'),
    at: str(row, 'at'),
    actorKind: str(row, 'actor_kind') as AuditRow['actorKind'],
    actorId: strOrNull(row, 'actor_id'),
    actorName: clip(strOrNull(row, 'actor_name')),
    via: str(row, 'via') as AuditRow['via'],
    action: str(row, 'action'),
    targetKind: strOrNull(row, 'target_kind'),
    targetId: strOrNull(row, 'target_id'),
    targetName: clip(strOrNull(row, 'target_name')),
    workspaceId: strOrNull(row, 'workspace_id'),
    workspaceName: clip(strOrNull(row, 'workspace_name')),
    detail: strOrNull(row, 'detail'),
    tokenId: strOrNull(row, 'token_id'),
    tokenName: clip(strOrNull(row, 'token_name')),
  };
}

export function listAudit(db: SqlConnection, before: number | null, limit: number, filter: AuditFilter): AuditRow[] {
  const conditions: [string, number | string | null][] = [
    ['a.seq<?', before],
    ['a.actor_id=?', filter.actorId],
    ['a.action=?', filter.action],
    ['a.workspace_id=?', filter.workspaceId],
  ];
  const used = conditions.filter((condition): condition is [string, number | string] => condition[1] !== null);
  const where = used.length ? ` WHERE ${used.map(([clause]) => clause).join(' AND ')}` : '';
  return db
    .prepare(`${SELECT}${where} ORDER BY a.seq DESC LIMIT ?`)
    .all(...used.map(([, value]) => value), limit)
    .map(auditRow);
}

const PRUNE_ROWS = 500;
const DAY_MS = 86_400_000;
/**
 * Decision 101: removes at most one batch of the entries older than the installation's setting, oldest first. Age counts
 * from the last entry written when the clock is past it, so a clock that jumps ahead does not make every entry old.
 */
export function pruneAudit(db: SqlConnection, now: string): AuditPrune {
  const row = db.prepare("SELECT value_json FROM settings WHERE scope_key='installation'").get();
  const keptDays = auditRetentionDays(row ? (JSON.parse(str(row, 'value_json')) as InstallationValues) : {});
  const last = db.prepare('SELECT at FROM access_audit ORDER BY seq DESC LIMIT 1').get();
  const from = last ? Math.min(Date.parse(now), Date.parse(str(last, 'at'))) : Date.parse(now);
  const before = new Date(from - keptDays * DAY_MS).toISOString();
  const deleted = db
    .prepare('DELETE FROM access_audit WHERE seq IN (SELECT seq FROM access_audit WHERE at<? ORDER BY at LIMIT ?)')
    .run(before, PRUNE_ROWS);
  const removed = Number(deleted.changes);
  return { removed, more: removed === PRUNE_ROWS, keptDays };
}
