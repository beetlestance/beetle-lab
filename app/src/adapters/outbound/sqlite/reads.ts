import { namespaceColumns, namespaceIdColumn, captureNamespaceId, captureFolderRow } from './namespace-rows.js';
import { isHistorical } from './historical.js';
import { requireVisibleOrganization } from './workspace-retirement/visibility.js';
import type { SqlConnection } from './connection.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { folderEntity } from './entities.js';
import type { Entities } from './entities.js';
import { boundedCopy, lower, scopeKey, sha256, uuid } from './input.js';
import type { EntityPage, ListQuery } from './protocol.js';
import { StorageError } from './protocol.js';
import { transaction } from './transaction.js';
import { folderSummaries } from './suite-list/index.js';

function queryIdentity(query: ListQuery): string {
  return sha256(
    JSON.stringify([
      query.kind,
      scopeKey(query.scope),
      query.limit,
      query.parentFolderId === undefined ? null : lower(query.parentFolderId),
    ]),
  );
}
function continuation(query: ListQuery): string {
  if (query.cursor === undefined) return '';
  try {
    const text = Buffer.from(query.cursor, 'base64url').toString('utf8');
    const value = boundedCopy(JSON.parse(text) as { identity: string; after: string }, 1024);
    requireRule(value.identity === queryIdentity(query));
    uuid(value.after);
    requireRule(value.after === lower(value.after));
    return value.after;
  } catch {
    throw new StorageError('invalid_input');
  }
}
export class Reads {
  constructor(
    private readonly db: SqlConnection,
    private readonly entities: Entities,
  ) {}
  list(query: ListQuery): EntityPage {
    const after = continuation(query);
    if (query.kind !== 'folder') return this.page(query, after);
    /** Folder items and their suite summaries come from one read transaction. */
    return transaction(this.db, () => {
      const page = this.page(query, after);
      const scope = query.scope;
      requireRule(scope.kind === 'workspace', 'not_found');
      const owner = { ...scope, organizationId: lower(scope.organizationId), workspaceId: lower(scope.workspaceId) };
      return {
        ...page,
        summaries: folderSummaries(
          this.db,
          owner,
          page.items.map((item) => item.id.toLowerCase()),
        ),
      };
    });
  }
  private page(query: ListQuery, after: string): EntityPage {
    const rows = this.rows(query, after);
    const selected = rows.slice(0, query.limit);
    const items = this.items(query, selected);
    const last = selected.at(-1);
    const nextCursor =
      rows.length > query.limit && last
        ? Buffer.from(JSON.stringify({ identity: queryIdentity(query), after: last.id })).toString('base64url')
        : null;
    return { items, nextCursor };
  }
  private rows(query: ListQuery, after: string): { id: string }[] {
    const scope = query.scope;
    if (query.kind === 'organization')
      return this.db
        .prepare(
          isHistorical(this.db)
            ? `SELECT ${namespaceIdColumn} FROM organizations WHERE id>? ORDER BY organizations.id LIMIT ?`
            : `SELECT ${namespaceIdColumn} FROM organizations INDEXED BY organizations_visible WHERE retired=0 AND id>? ORDER BY organizations.id LIMIT ?`,
        )
        .all(after, query.limit + 1)
        .map(captureNamespaceId);
    requireRule(scope.kind !== 'installation', 'not_found');
    this.entities.organization(scope.organizationId);
    requireVisibleOrganization(this.db, scope.organizationId);
    if (query.kind === 'workspace')
      return this.db
        .prepare(
          isHistorical(this.db)
            ? `SELECT ${namespaceIdColumn} FROM workspaces WHERE organization_id=? AND id>? ORDER BY workspaces.id LIMIT ?`
            : `SELECT ${namespaceIdColumn} FROM workspaces INDEXED BY workspaces_visible WHERE retired=0 AND organization_id=? AND id>? ORDER BY workspaces.id LIMIT ?`,
        )
        .all(lower(scope.organizationId), after, query.limit + 1)
        .map(captureNamespaceId);
    requireRule(scope.kind === 'workspace', 'not_found');
    this.entities.workspace({ kind: 'organization', organizationId: scope.organizationId }, scope.workspaceId);
    if (query.parentFolderId === undefined)
      return this.db
        .prepare(
          `SELECT ${namespaceColumns('folder')}
      FROM folders WHERE organization_id=? AND workspace_id=? AND id>? ORDER BY folders.id LIMIT ?`,
        )
        .all(lower(scope.organizationId), lower(scope.workspaceId), after, query.limit + 1)
        .map((row) => captureFolderRow(row, scope));
    this.entities.folderRow(scope, query.parentFolderId);
    return this.db
      .prepare(
        `SELECT ${namespaceColumns('folder')} FROM folders
      WHERE organization_id=? AND workspace_id=? AND parent_id=? AND id>? ORDER BY folders.id LIMIT ?`,
      )
      .all(lower(scope.organizationId), lower(scope.workspaceId), lower(query.parentFolderId), after, query.limit + 1)
      .map((row) => captureFolderRow(row, scope));
  }
  private items(query: ListQuery, rows: { id: string }[]) {
    if (query.kind !== 'folder') return rows.map((row) => this.entities.get({ ...query, id: row.id }));
    const scope = query.scope;
    requireRule(scope.kind === 'workspace', 'not_found');
    if (query.parentFolderId === undefined)
      return this.entities.folders(
        scope,
        rows.map((row) => row.id),
      );
    const path = this.entities.parentChain(scope, query.parentFolderId).map((parent) => parent.name);
    return rows.map((row) => {
      const folder = captureFolderRow(row, scope);
      return folderEntity(folder, [...path, folder.name]);
    });
  }
}
