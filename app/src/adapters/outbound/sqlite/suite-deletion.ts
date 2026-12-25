/** Decision 096: one suite, its revisions and what only they hold. Its runs and exports are never removed for it. */
import type { DeletionReceipt, Suite } from '@beetle/contracts/api';
import type { SuiteCommand } from '../../../ports/suites.js';
import { nextVersion, requireRule } from '../../../domain/namespaces/index.js';
import type { SqlConnection } from './connection.js';
import { StorageError } from './protocol.js';

type DeleteSuite = Extract<SuiteCommand, { kind: 'deleteSuite' }>;

/** A run or a script export, finished or not, keeps the suite: both show what they were made from. */
function requireUnused(db: SqlConnection, suite: Suite): void {
  const { organizationId, workspaceId } = suite.scope;
  const used = ['runs', 'export_jobs'].some((table) =>
    db
      .prepare(`SELECT 1 AS used FROM ${table} WHERE organization_id=? AND workspace_id=? AND suite_id=? LIMIT 1`)
      .get(organizationId, workspaceId, suite.id),
  );
  if (used) throw new StorageError('suite_not_empty');
}

/** Inside the caller's receipt transaction. The marker comes first: the triggers let only a marked suite's rows go. */
export function removeSuite(db: SqlConnection, suite: Suite, command: DeleteSuite): DeletionReceipt {
  requireRule(suite.version === command.request.expectedVersion, 'conflict');
  requireUnused(db, suite);
  const version = nextVersion(suite.version);
  const { organizationId, workspaceId } = suite.scope;
  db.prepare('INSERT INTO suite_deletions(suite_id,organization_id,workspace_id,version) VALUES(?,?,?,?)').run(
    suite.id,
    organizationId,
    workspaceId,
    version,
  );
  const revisions = '(SELECT id FROM suite_revisions WHERE suite_id=?)';
  for (const sql of [
    `DELETE FROM revision_input_pins WHERE revision_id IN ${revisions}`,
    `DELETE FROM suite_revision_run_counts WHERE revision_id IN ${revisions}`,
    `DELETE FROM access_attribution WHERE resource_kind='revision' AND resource_id IN ${revisions}`,
    'DELETE FROM suite_revisions WHERE suite_id=?',
    "DELETE FROM access_attribution WHERE resource_kind='suite' AND resource_id=?",
    "DELETE FROM agent_requirements WHERE scope_kind='suite' AND scope_id=?",
    'DELETE FROM suites WHERE id=?',
  ])
    db.prepare(sql).run(suite.id);
  return {
    id: suite.id,
    version,
    scope: suite.scope,
    requestId: command.request.requestId,
    state: 'tombstoned',
    cleanup: 'complete',
  };
}
