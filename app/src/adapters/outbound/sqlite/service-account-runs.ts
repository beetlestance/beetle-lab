/**
 * Decision 094: protected runs started by a registered service account. Every check reads the store inside the
 * caller's transaction: the run's creation, its claim, or the change that takes the permission away.
 */
import { randomUUID } from 'node:crypto';
import type { Run } from '@beetle/contracts/api';
import { isProtected } from '../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../domain/environments/index.js';
import { actingServiceAccount } from './access/attribution.js';
import { accountMayRun } from './access/environments.js';
import { audit, SYSTEM, workspaceRoleOf } from './access/common.js';
import { allows } from '../../../domain/access/index.js';
import type { SqlConnection } from './connection.js';
import { Entities } from './entities.js';
import { StorageError } from './protocol.js';
import { RunCancellations } from './run-cancellations.js';
import { RunReads } from './run-reads.js';
import { Suites } from './suites.js';

/** The states of `runs_pending`: a run in any other is over. */
const UNFINISHED = "r.state IN ('queued','dispatching','active','finalizing')";
const ACCOUNT_RUN =
  "access_attribution a ON a.resource_kind='run' AND a.resource_id=r.id AND a.principal_kind='service_account'";

/** Protected as the run was made, or as the environment is now; an unreadable one counts as protected. */
function protectedThenOrNow(db: SqlConnection, environmentId: string, version: unknown): boolean {
  const rows = db
    .prepare(
      `SELECT v.document_json FROM environment_versions v JOIN environments e ON e.id=v.environment_id
       WHERE v.environment_id=? AND v.version IN (?,e.version)`,
    )
    .all(environmentId, version as number);
  if (!rows.length) return true;
  return rows.some((row) => isProtected(JSON.parse(row.document_json as string) as EnvironmentSettings));
}

/**
 * What a new start would ask too: the list where the environment is protected now, a role that runs tests in the run's
 * workspace, and no `adminsOnly` as it is now. Ending the protection empties the list and stops no run; protected again,
 * the account must be allowed again.
 * Returns why it would be refused, or null.
 */
function lostPermission(
  db: SqlConnection,
  accountId: string,
  environmentId: string,
  workspaceId: string,
): string | null {
  const account = db.prepare('SELECT disabled FROM access_service_accounts WHERE id=?').get(accountId);
  if (!account) return 'the service account was deleted';
  if (Number(account.disabled) !== 0) return 'the service account is disabled';
  const current = db
    .prepare(
      `SELECT v.document_json FROM environments e
       JOIN environment_versions v ON v.environment_id=e.id AND v.version=e.version WHERE e.id=?`,
    )
    .get(environmentId);
  if (!current) return 'the environment cannot be read';
  const settings = JSON.parse(current.document_json as string) as EnvironmentSettings;
  if (isProtected(settings) && !accountMayRun(db, accountId, environmentId))
    return 'the environment is no longer allowed for the account';
  if (!allows(workspaceRoleOf(db, 'service_account', accountId, workspaceId), 'run'))
    return 'the account no longer has a role that runs tests in the workspace';
  return settings.adminsOnly ? 'the environment is now for admins only' : null;
}

export interface RunAt {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly runId: string;
}
/**
 * The request a signed-in person's cancel makes: a run no agent has ends at once, another is asked to stop.
 * True when it changed the run, so asking again for the same run is not audited twice.
 */
function cancel(db: SqlConnection, run: RunAt): boolean {
  const reads = new RunReads(db, new Suites(db, new Entities(db), () => 'Administrator'));
  const scope = { kind: 'workspace' as const, organizationId: run.organizationId, workspaceId: run.workspaceId };
  const before = reads.get({ scope, id: run.runId }).version;
  const request = { scope, requestId: randomUUID() };
  new RunCancellations(db, reads).cancel({ kind: 'cancelRun', id: run.runId, request, intentDigest: '' });
  return reads.get({ scope, id: run.runId }).version !== before;
}

/** Cancels the run and audits why, once. */
export function cancelBySystem(db: SqlConnection, run: RunAt, detail: string): void {
  if (!cancel(db, run)) return;
  const target = { targetKind: 'run', targetId: run.runId, workspaceId: run.workspaceId };
  audit(db, SYSTEM, { action: 'run.protected_cancel', ...target, detail }, new Date().toISOString());
}

/**
 * Asked when a queued run is claimed and when an account changes: a protected run of an account that may no longer
 * start it is cancelled. Covers an environment that became protected or admins only after the run was made.
 */
export function cancelDisallowedAccountRun(db: SqlConnection, run: RunAt): boolean {
  const row = db
    .prepare(
      `SELECT r.environment_id,r.environment_version,a.principal_id FROM runs r JOIN ${ACCOUNT_RUN} WHERE r.id=?`,
    )
    .get(run.runId);
  const environmentId = row?.environment_id;
  if (typeof environmentId !== 'string') return false;
  const accountId = row!.principal_id as string;
  const reason = lostPermission(db, accountId, environmentId, run.workspaceId);
  if (reason === null) return false;
  if (!protectedThenOrNow(db, environmentId, row!.environment_version)) return false;
  cancelBySystem(db, run, `${reason}; account ${accountId} environment ${environmentId}`);
  return true;
}

/**
 * After an account is disabled, deleted, or loses an environment or a role: asks the same question of each of its unfinished
 * runs, so the ones in a protected environment it may no longer run are cancelled.
 */
export function cancelDisallowedAccountRuns(db: SqlConnection, accountId: string): void {
  const rows = db
    .prepare(
      `SELECT r.id,r.organization_id,r.workspace_id FROM runs r INDEXED BY runs_pending CROSS JOIN ${ACCOUNT_RUN}
       WHERE ${UNFINISHED} AND a.principal_id=?`,
    )
    .all(accountId);
  for (const row of rows)
    cancelDisallowedAccountRun(db, {
      organizationId: row.organization_id as string,
      workspaceId: row.workspace_id as string,
      runId: row.id as string,
    });
}

interface Protected {
  readonly id: string;
  readonly type: EnvironmentSettings['type'];
  readonly confirm: boolean;
}
/** At most one unfinished run started by service accounts in each protected environment. People are not counted. */
export function requireNoAccountRun(db: SqlConnection, environment: Protected | undefined): void {
  if (!environment || !isProtected(environment) || !actingServiceAccount()) return;
  const row = db
    .prepare(
      `SELECT 1 AS busy FROM runs r INDEXED BY runs_pending CROSS JOIN ${ACCOUNT_RUN}
       WHERE ${UNFINISHED} AND r.environment_id=? LIMIT 1`,
    )
    .get(environment.id);
  if (row) throw new StorageError('environment_account_run_active');
}

function agentText(runOn: Run['runOn']): string {
  if (!runOn || runOn.kind === 'any') return 'any';
  return runOn.kind === 'label' ? `label ${runOn.label}` : `id ${runOn.agentId}`;
}
/** Written in the run's own transaction: which account started which protected run, of what. */
export function auditAccountRun(
  db: SqlConnection,
  run: Run,
  bound: { readonly environment: Protected & { readonly name: string }; readonly digest: string } | undefined,
): void {
  const accountId = actingServiceAccount();
  if (!accountId || !bound || !isProtected(bound.environment)) return;
  const name = db.prepare('SELECT name FROM access_service_accounts WHERE id=?').get(accountId)?.name;
  const { id, name: environment } = bound.environment;
  // The name is last: a long one is what a cut would take.
  const detail = `environment ${id} v${run.environment!.version} suite ${run.suiteId} revision ${run.revisionId} digest ${bound.digest} agent ${agentText(run.runOn)} (${environment})`;
  audit(
    db,
    { kind: 'service_account', id: accountId, name: typeof name === 'string' ? name : null, via: 'idp_token' },
    { action: 'run.protected_start', targetKind: 'run', targetId: run.id, workspaceId: run.scope.workspaceId, detail },
    run.requestedAt,
  );
}
