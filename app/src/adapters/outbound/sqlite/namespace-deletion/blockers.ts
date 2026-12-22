import type { SqlConnection, SqlInputValue } from '../connection.js';
import { validatePrimitive } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { NamespaceBlockers } from '@beetle/contracts/api';
import { NAMESPACE_BLOCKER_SAMPLE } from '../../../../ports/namespace-deletion.js';
import type { NamespaceBlockersOperation, NamespaceBlockersQuery } from '../../../../ports/namespace-deletion.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { requireVisibleOrganization, requireVisibleWorkspace } from '../workspace-retirement/visibility.js';
import { StorageError } from '../protocol.js';
import { heldCharge } from '../agents/charge.js';
import { lower } from '../input-values.js';
import { transaction } from '../transaction.js';

const limit = NAMESPACE_BLOCKER_SAMPLE;
const owner = 'organization_id=? AND workspace_id=?';
const activeRuns = "('queued','dispatching','active','finalizing')";
/** The same indexed predicates as workspaceBusySql: a charged execution keeps its run listed. */
const busyRuns = `WITH busy(id) AS (SELECT id FROM runs WHERE ${owner} AND state IN ${activeRuns}
 UNION SELECT run_id FROM execution_records INDEXED BY execution_workspace_busy WHERE ${owner} AND ${heldCharge('execution_records')})`;
const busyExports = `FROM export_jobs e INDEXED BY exports_workspace_busy WHERE e.organization_id=? AND e.workspace_id=?
 AND (e.state NOT IN ('ready','failed','cancelled') OR e.execution_charged=1)`;
const busyUploads = `FROM input_blobs INDEXED BY inputs_workspace_busy WHERE ${owner} AND state IN ('staging','publishing','deleting')`;
const suiteName = `(SELECT s.name FROM suites s WHERE s.id=x.suite_id AND s.organization_id=x.organization_id
 AND s.workspace_id=x.workspace_id) suiteName`;

function count(db: SqlConnection, sql: string, ...args: SqlInputValue[]): number {
  const value = db.prepare(sql).get(...args)?.n;
  requireRule(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}
function rows(db: SqlConnection, sql: string, ...args: SqlInputValue[]): Record<string, unknown>[] {
  return db
    .prepare(sql)
    .all(...args)
    .map((row) => ({ ...row }));
}

/** Active workspaces first by name, each with its suite and run totals; at most `limit` rows. */
function organizationBlockers(db: SqlConnection, organizationId: string): NamespaceBlockers {
  requireVisibleOrganization(db, organizationId);
  const visible = 'FROM workspaces w INDEXED BY workspaces_visible WHERE w.retired=0 AND w.organization_id=?';
  return {
    workspaces: {
      total: count(db, `SELECT COUNT(*) n ${visible}`, organizationId),
      items: rows(
        db,
        `SELECT w.id,w.name,
         (SELECT COUNT(*) FROM suites s WHERE s.organization_id=w.organization_id AND s.workspace_id=w.id) suites,
         (SELECT COUNT(*) FROM runs r WHERE r.organization_id=w.organization_id AND r.workspace_id=w.id) runs
         ${visible} ORDER BY w.folded_name,w.id LIMIT ${limit}`,
        organizationId,
      ),
    },
  } as NamespaceBlockers;
}

/** Unfinished work that refuses workspace retirement, mirroring the busy predicates exactly. */
function workspaceBlockers(db: SqlConnection, organizationId: string, workspaceId: string): NamespaceBlockers {
  requireVisibleWorkspace(db, { kind: 'workspace', organizationId, workspaceId });
  const scope = [organizationId, workspaceId];
  return {
    runs: {
      total: count(db, `${busyRuns} SELECT COUNT(*) n FROM busy`, ...scope, ...scope),
      items: rows(
        db,
        `${busyRuns} SELECT x.id,x.suite_id suiteId,${suiteName},x.state FROM busy JOIN runs x ON x.id=busy.id
         ORDER BY x.requested_at DESC,x.id DESC LIMIT ${limit}`,
        ...scope,
        ...scope,
      ),
    },
    exports: {
      total: count(db, `SELECT COUNT(*) n ${busyExports}`, ...scope),
      items: rows(
        db,
        `SELECT x.id,x.suite_id suiteId,${suiteName},x.state FROM (SELECT e.* ${busyExports}) x ORDER BY x.id LIMIT ${limit}`,
        ...scope,
      ),
    },
    uploads: {
      total: count(db, `SELECT COUNT(*) n ${busyUploads}`, ...scope),
      items: rows(db, `SELECT id,name,state ${busyUploads} ORDER BY id LIMIT ${limit}`, ...scope),
    },
  } as NamespaceBlockers;
}

/** Direct contents only, as the empty-folder rule counts them; deleted input tombstones stay in their folder. */
function folderBlockers(db: SqlConnection, organizationId: string, workspaceId: string, id: string): NamespaceBlockers {
  requireVisibleWorkspace(db, { kind: 'workspace', organizationId, workspaceId });
  const scope = [organizationId, workspaceId];
  requireRule(!!db.prepare(`SELECT 1 FROM folders WHERE ${owner} AND id=?`).get(...scope, id), 'not_found');
  return {
    contents: {
      folders: count(db, `SELECT COUNT(*) n FROM folders WHERE ${owner} AND parent_id=?`, ...scope, id),
      suites: count(db, `SELECT COUNT(*) n FROM suites WHERE ${owner} AND folder_id=?`, ...scope, id),
      inputs: count(db, `SELECT COUNT(*) n FROM input_blobs WHERE ${owner} AND folder_id=?`, ...scope, id),
    },
  };
}

export function readNamespaceBlockers(db: SqlConnection, query: NamespaceBlockersQuery): NamespaceBlockers {
  return transaction(db, () => {
    const { kind, scope } = query;
    const id = lower(query.id);
    let value: NamespaceBlockers;
    if (kind === 'organization' && scope.kind === 'installation') value = organizationBlockers(db, id);
    else if (kind === 'workspace' && scope.kind === 'organization')
      value = workspaceBlockers(db, lower(scope.organizationId), id);
    else if (kind === 'folder' && scope.kind === 'workspace')
      value = folderBlockers(db, lower(scope.organizationId), lower(scope.workspaceId), id);
    else throw new StorageError('invalid_input');
    if (!validateApi('NamespaceBlockers', value).ok) throw new StorageError('unavailable');
    return value;
  });
}

/** Worker request capture: fixed fields, canonical scope and UUIDs only. */
export function captureNamespaceBlockersOperation(input: NamespaceBlockersOperation): NamespaceBlockersOperation {
  const query = input.query;
  const only = (value: object, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));
  if (
    !only(input, ['kind', 'query', 'messageId']) ||
    !only(query, ['kind', 'id', 'scope']) ||
    !['organization', 'workspace', 'folder'].includes(query.kind) ||
    typeof query.id !== 'string' ||
    !validatePrimitive('uuid', query.id).ok ||
    !validateApi('SettingsScope', query.scope).ok
  )
    throw new StorageError('invalid_input');
  return { kind: 'getNamespaceBlockers', query: { kind: query.kind, id: query.id, scope: { ...query.scope } } };
}
