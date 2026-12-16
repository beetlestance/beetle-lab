import { expect, it } from 'vitest';
import { Entities, subtreeLevelSql } from '../../src/adapters/outbound/sqlite/entities.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import { requestId, scope, uuid } from './fixture.js';
import { folderTree, namespaceCommand } from './statement-budget-fixture.js';

const invalid = expect.objectContaining({ code: 'invalid_value' });
function withTop(nodes: number, work: (f: ReturnType<typeof claimsFixture>) => void): void {
  const f = claimsFixture();
  try {
    namespaceCommand(f.store, { kind: 'createFolder', id: uuid(10), request: { requestId: requestId(), scope, name: 'Top', parentFolderId: uuid(3) } });
    folderTree(f.db, 10, nodes);
    work(f);
  } finally {
    f.db.close();
  }
}
const rename = (f: ReturnType<typeof claimsFixture>) => () =>
  namespaceCommand(f.store, { kind: 'patchFolder', id: uuid(10), request: { requestId: requestId(), scope, expectedVersion: 1, name: 'Top renamed' } });
const chain = (f: ReturnType<typeof claimsFixture>, from: number, links: number) => {
  const insert = f.db.prepare(`INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES (?,?,?,?,1,?,?)`);
  for (let i = 1; i <= links; i++) insert.run(uuid(from + i), scope.organizationId, scope.workspaceId, uuid(i === 1 ? 10 : from + i - 1), `C${i}`, `c${i}`);
};

it('accepts a subtree of exactly 10,000 folders and reports its height', () => {
  withTop(10_000, (f) => {
    expect(new Entities(f.db).subtreeHeight(scope, uuid(10))).toBe(4);
    expect(rename(f)()).toMatchObject({ name: 'Top renamed', version: 2 });
  });
});

it('refuses a subtree of 10,001 folders before any change', () => {
  withTop(10_001, (f) => {
    expect(() => new Entities(f.db).subtreeHeight(scope, uuid(10))).toThrow(invalid);
    expect(rename(f)).toThrow(invalid);
    expect(f.db.prepare('SELECT version FROM folders WHERE id=?').get(uuid(10))?.version).toBe(1);
  });
});

it('reports zero for a leaf and the deepest branch of an uneven tree', () => {
  withTop(1, (f) => {
    const entities = new Entities(f.db);
    expect(entities.subtreeHeight(scope, uuid(10))).toBe(0);
    chain(f, 20000, 7);
    expect(entities.subtreeHeight(scope, uuid(10))).toBe(7);
  });
});

it('refuses a stored branch eight edges deep, a cycle and a malformed child id', () => {
  withTop(1, (f) => {
    chain(f, 20000, 8);
    expect(() => new Entities(f.db).subtreeHeight(scope, uuid(10))).toThrow(invalid);
  });
  withTop(1, (f) => {
    chain(f, 20000, 2);
    // Top's parent becomes its own grandchild: the walk meets Top again.
    f.db.prepare('UPDATE folders SET parent_id=? WHERE id=?').run(uuid(20002), uuid(10));
    expect(() => new Entities(f.db).subtreeHeight(scope, uuid(10))).toThrow(invalid);
  });
  withTop(1, (f) => {
    f.db.exec('PRAGMA ignore_check_constraints=ON');
    f.db.prepare(`INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES ('not-a-uuid',?,?,?,1,'Bad','bad')`)
      .run(scope.organizationId, scope.workspaceId, uuid(10));
    expect(() => new Entities(f.db).subtreeHeight(scope, uuid(10))).toThrow(expect.objectContaining({ code: 'unavailable' }));
  });
});

it('reads each level with one children-index probe per frontier folder and no sort', () => {
  withTop(1, (f) => {
    const plan = f.db.prepare(`EXPLAIN QUERY PLAN ${subtreeLevelSql(3)}`).all('o', 'w', 'a', 'b', 'c', 10).map((row) => String(row.detail));
    expect(plan.join('\n')).toContain('USING COVERING INDEX folders_children (organization_id=? AND workspace_id=? AND parent_id=?)');
    expect(plan.join('\n')).not.toContain('TEMP B-TREE');
  });
});
