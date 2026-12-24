/** Decision 094: the protected environments a service account may run, set by an Owner or Admin in the browser. */
import type { Actor } from '../../../../ports/access.js';
import { isProtected } from '../../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import type { SqlConnection } from '../connection.js';
import { audit, str } from './common.js';

/** Registered, enabled and allowed this environment. */
export function accountMayRun(db: SqlConnection, accountId: string, environmentId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS allowed FROM access_service_accounts s
       JOIN access_service_account_environments e ON e.service_account_id=s.id
       WHERE s.id=? AND s.disabled=0 AND e.environment_id=?`,
    )
    .get(accountId, environmentId);
  return row !== undefined;
}

/** An environment that was archived takes no run again, so it is not listed. */
export function accountEnvironments(db: SqlConnection, accountId: string): string[] {
  return db
    .prepare(
      `SELECT a.environment_id FROM access_service_account_environments a
       JOIN environments e ON e.id=a.environment_id AND e.archived_at IS NULL
       WHERE a.service_account_id=? ORDER BY a.environment_id`,
    )
    .all(accountId)
    .map((row) => str(row, 'environment_id'));
}

/** The name of a current protected environment, else null. */
function protectedName(db: SqlConnection, id: string): string | null {
  const row = db
    .prepare(
      `SELECT v.document_json FROM environments e
       JOIN environment_versions v ON v.environment_id=e.id AND v.version=e.version
       WHERE e.id=? AND e.archived_at IS NULL`,
    )
    .get(id);
  if (!row) return null;
  const settings = JSON.parse(str(row, 'document_json')) as EnvironmentSettings;
  return isProtected(settings) ? settings.name : null;
}
/** Every environment added must be a current protected one; one already listed may stay. */
export function mayList(db: SqlConnection, accountId: string, ids: readonly string[]): boolean {
  const listed = new Set(accountEnvironments(db, accountId));
  return ids.every((id) => listed.has(id) || protectedName(db, id) !== null);
}

interface Change {
  readonly actor: Actor;
  readonly account: string;
  readonly now: string;
}
function record(db: SqlConnection, { actor, account, now }: Change, change: 'add' | 'remove', id: string) {
  const name = db
    .prepare(
      `SELECT v.document_json FROM environments e
       JOIN environment_versions v ON v.environment_id=e.id AND v.version=e.version WHERE e.id=?`,
    )
    .get(id)?.document_json;
  const called = typeof name === 'string' ? (JSON.parse(name) as EnvironmentSettings).name : '';
  audit(
    db,
    actor,
    {
      action: `service_account.environment_${change}`,
      targetKind: 'service_account',
      targetId: account,
      workspaceId: null,
      detail: `environment ${id} (${called})`,
    },
    now,
  );
}

/** Replaces the list and audits each difference; the caller's transaction cancels what lost its permission. */
export function setAccountEnvironments(
  db: SqlConnection,
  actor: Actor,
  accountId: string,
  ids: readonly string[],
  now: string,
): void {
  // Archived ones too: the list does not show them, and a run queued before the archive still asks for its row.
  const listed = db
    .prepare('SELECT environment_id FROM access_service_account_environments WHERE service_account_id=?')
    .all(accountId)
    .map((row) => str(row, 'environment_id'));
  const change = { actor, account: accountId, now };
  for (const id of listed.filter((candidate) => !ids.includes(candidate))) {
    db.prepare('DELETE FROM access_service_account_environments WHERE service_account_id=? AND environment_id=?').run(
      accountId,
      id,
    );
    record(db, change, 'remove', id);
  }
  for (const id of ids.filter((candidate) => !listed.includes(candidate))) {
    db.prepare(
      'INSERT INTO access_service_account_environments(service_account_id,environment_id,granted_at) VALUES(?,?,?)',
    ).run(accountId, id, now);
    record(db, change, 'add', id);
  }
}
