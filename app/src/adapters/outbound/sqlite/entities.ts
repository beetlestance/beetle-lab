import {
  captureOrganization,
  captureWorkspace,
  captureFolderRow,
  captureNamespaceId,
  namespaceColumns,
  namespaceIdColumn,
} from './namespace-rows.js';
import type { FolderRow } from './namespace-rows.js';
export type { FolderRow } from './namespace-rows.js';
import type { SqlConnection } from './connection.js';
import type { Folder, Organization, Workspace, SettingsScope, WorkspaceScope } from '@beetle/contracts/api';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { NamespaceEntity } from '../../../ports/namespaces.js';
import { lower } from './input.js';
import { StorageError } from './protocol.js';
import type { EntityKey } from './protocol.js';

/** Folders in one subtree, the top included. */
const SUBTREE_LIMIT = 10000;
/**
 * Children of one whole level of a subtree walk, exported for query-plan verification. One
 * folders_children probe per frontier folder, and LIMIT remaining+1 bounds the rows the level
 * enumerates, so a wide fan-out is never read past the budget. Portable apart from the
 * INDEXED BY hint and the typeof() projection used throughout this adapter.
 */
export function subtreeLevelSql(frontier: number): string {
  const marks = Array.from({ length: frontier }, () => '?').join(',');
  return `SELECT ${namespaceIdColumn} FROM folders INDEXED BY folders_children
  WHERE organization_id=? AND workspace_id=? AND parent_id IN (${marks}) LIMIT ?`;
}
export function folderEntity(row: FolderRow, displayPath: string[]): Folder {
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    parentFolderId: row.parent_id,
    scope: { kind: 'workspace', organizationId: row.organization_id, workspaceId: row.workspace_id },
    displayPath,
  };
}

/** Root-first ancestor rows of one folder (depth descending) as validated entities. */
function chain(input: readonly Record<string, unknown>[], scope: WorkspaceScope): Folder[] {
  const rows = input.slice(0, 9).map((row) => captureFolderRow(row, scope));
  requireRule(rows.length > 0, 'not_found');
  requireRule(rows.length <= 8 && rows[0]!.parent_id === null);
  return rows.map((row, index) =>
    folderEntity(
      row,
      rows.slice(0, index + 1).map((parent) => parent.name),
    ),
  );
}
/**
 * A retired organisation's slug column holds the private key char(1)||id (migration 030);
 * its canonical slug lives in retired_slug. SELECT * keeps older schema fixtures readable.
 */
function retiredSlug(db: SqlConnection, row: Record<string, unknown>): Record<string, unknown> {
  if (typeof row.slug !== 'string' || !row.slug.startsWith('\u0001')) return row;
  const retired = db.prepare('SELECT * FROM organizations WHERE id=?').get(row.id as string);
  return { ...row, slug: retired?.retired_slug };
}
export class Entities {
  constructor(private readonly db: SqlConnection) {}
  organization(id: string): Organization {
    const row = this.db
      .prepare(`SELECT ${namespaceColumns('organization')} FROM organizations WHERE id=?`)
      .get(lower(id));
    requireRule(row !== undefined, 'not_found');
    return captureOrganization(retiredSlug(this.db, row), id);
  }
  workspace(scope: SettingsScope, id: string): Workspace {
    requireRule(scope.kind === 'organization', 'not_found');
    const row = this.db
      .prepare(`SELECT ${namespaceColumns('workspace')} FROM workspaces WHERE organization_id=? AND id=?`)
      .get(lower(scope.organizationId), lower(id));
    requireRule(row !== undefined, 'not_found');
    return captureWorkspace(row, scope.organizationId, id);
  }
  folderRow(scope: WorkspaceScope, id: string): FolderRow {
    const row = this.db
      .prepare(`SELECT ${namespaceColumns('folder')} FROM folders WHERE organization_id=? AND workspace_id=? AND id=?`)
      .get(lower(scope.organizationId), lower(scope.workspaceId), lower(id));
    requireRule(row !== undefined, 'not_found');
    return captureFolderRow(row, scope, id);
  }
  parentChain(scope: WorkspaceScope, id: string): Folder[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE ancestors(id,organization_id,workspace_id,parent_id,name,version,depth) AS (
      SELECT ${namespaceColumns('folder')},1 FROM folders
      WHERE organization_id=? AND workspace_id=? AND id=?
      UNION ALL SELECT ${namespaceColumns('folder', 'f.')},a.depth+1
      FROM ancestors a JOIN folders f ON f.id=a.parent_id AND f.organization_id=a.organization_id
      AND f.workspace_id=a.workspace_id WHERE a.depth<9)
      SELECT * FROM ancestors ORDER BY depth DESC LIMIT 9`,
      )
      .all(lower(scope.organizationId), lower(scope.workspaceId), lower(id));
    return chain(rows, scope);
  }
  /**
   * Folder entities for <=100 listed ids: every ancestor chain in one recursive read (each
   * step one primary-key parent lookup, <=9 rows per id), checked as parentChain checks one.
   */
  folders(scope: WorkspaceScope, ids: readonly string[]): Folder[] {
    if (ids.length === 0) return [];
    if (ids.length > 100) throw new StorageError('invalid_input');
    const marks = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `WITH RECURSIVE ancestors(listed,id,organization_id,workspace_id,parent_id,name,version,depth) AS (
      SELECT id AS listed,${namespaceColumns('folder')},1 FROM folders
      WHERE organization_id=? AND workspace_id=? AND id IN (${marks})
      UNION ALL SELECT a.listed,${namespaceColumns('folder', 'f.')},a.depth+1
      FROM ancestors a JOIN folders f ON f.id=a.parent_id AND f.organization_id=a.organization_id
      AND f.workspace_id=a.workspace_id WHERE a.depth<9)
      SELECT * FROM ancestors`,
      )
      .all(lower(scope.organizationId), lower(scope.workspaceId), ...ids.map(lower));
    return ids.map((id) => {
      const own = rows.filter((row) => row.listed === lower(id)).sort((a, b) => Number(b.depth) - Number(a.depth));
      return chain(own, scope).at(-1)!;
    });
  }
  folder(scope: WorkspaceScope, id: string): Folder {
    return this.parentChain(scope, id).at(-1)!;
  }
  get(key: EntityKey): NamespaceEntity {
    switch (key.kind) {
      case 'organization':
        return this.organization(key.id);
      case 'workspace':
        return this.workspace(key.scope, key.id);
      case 'folder':
        requireRule(key.scope.kind === 'workspace', 'not_found');
        return this.folder(key.scope, key.id);
    }
  }
  /**
   * Breadth-first, one statement per level (<=8 levels plus the empty one): <=10,000 nodes
   * with the top, depth<8 edges, no node twice; <=10,000 child rows enumerated, overflow included.
   */
  subtreeHeight(scope: WorkspaceScope, id: string): number {
    const root = this.folderRow(scope, id);
    const seen = new Set([root.id]);
    let frontier = [root.id];
    let height = 0;
    for (;;) {
      const remaining = SUBTREE_LIMIT - seen.size;
      const rows = this.db
        .prepare(subtreeLevelSql(frontier.length))
        .all(lower(scope.organizationId), lower(scope.workspaceId), ...frontier, remaining + 1)
        .map(captureNamespaceId);
      requireRule(rows.length <= remaining);
      if (rows.length === 0) return height;
      height++;
      for (const child of rows) {
        requireRule(height < 8 && !seen.has(child.id));
        seen.add(child.id);
      }
      frontier = rows.map((row) => row.id);
    }
  }
}
