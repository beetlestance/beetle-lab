import { expect, it } from 'vitest';
import type { RunPage } from '@beetle/contracts/api';
import { matchingSuites } from '../../../src/adapters/outbound/sqlite/run-search/names.js';
import { armsStatement } from '../../../src/adapters/outbound/sqlite/run-search/batch.js';
import { historyCountsStatement } from '../../../src/adapters/outbound/sqlite/run-search/counts.js';
import { runListStatement } from '../../../src/adapters/outbound/sqlite/run-list-query.js';
import { claimsFixture } from '../dispatch-claim-fixtures.js';
import { requestId, scope, uuid } from '../fixture.js';
import { namespaceCommand } from '../statement-budget-fixture.js';

const tooBroad = expect.objectContaining({ code: 'search_too_broad' });
type Fixture = ReturnType<typeof claimsFixture>;
const folder = (f: Fixture, id: number, name: string, parent = uuid(3)) =>
  namespaceCommand(f.store, { kind: 'createFolder', id: uuid(id), request: { requestId: requestId(), scope, name, parentFolderId: parent } });
function ready(f: Fixture): void {
  for (let step = 0; step < 200; step++) {
    try { f.store.execute({ kind: 'listRuns', query: { scope, limit: 1, name: 'zz no match' } }); return; }
    catch (error) { if ((error as { code?: string }).code !== 'search_indexing') throw error; }
  }
  throw new Error('Search backfill did not finish');
}
function withFixture(work: (f: Fixture) => void): void {
  const f = claimsFixture(40_000_000);
  try { work(f); } finally { f.db.close(); }
}

it('expands matched folders to exactly 256, counting a matched descendant once', () => {
  withFixture((f) => {
    folder(f, 10, 'Needle top');
    folder(f, 11, 'Needle inner', uuid(10));
    for (let i = 0; i < 253; i++) folder(f, 500 + i, `Leaf ${i}`, i % 2 === 0 ? uuid(10) : uuid(11));
    ready(f);
    // Top, inner and 253 leaves: 255 folders, no suites.
    expect(matchingSuites(f.db, scope, 'needle')).toEqual([]);
    folder(f, 900, 'Leaf last', uuid(11));
    ready(f);
    expect(matchingSuites(f.db, scope, 'needle')).toEqual([]);
    folder(f, 901, 'Leaf over', uuid(11));
    ready(f);
    expect(() => matchingSuites(f.db, scope, 'needle')).toThrow(tooBroad);
  });
});

it('expands through a folder cycle without looping and counts matched suites inside matched folders once', () => {
  withFixture((f) => {
    folder(f, 10, 'Needle top');
    folder(f, 11, 'Plain', uuid(10));
    const keys = [f.add(1000), f.add(1001)];
    ready(f);
    const suiteIds = keys.map((_, index) => uuid(100000 + 1000 + index));
    f.db.prepare("UPDATE suites SET folder_id=? WHERE id=?").run(uuid(11), suiteIds[0]!);
    f.db.prepare("UPDATE suites SET folder_id=?,name='Needle suite',folded_name='needle suite' WHERE id=?").run(uuid(10), suiteIds[1]!);
    ready(f);
    expect(new Set(matchingSuites(f.db, scope, 'needle'))).toEqual(new Set(suiteIds));
    // Top's parent becomes its own child: the level walk meets Top again and stops.
    f.db.exec('PRAGMA foreign_keys=OFF');
    f.db.prepare('UPDATE folders SET parent_id=? WHERE id=?').run(uuid(11), uuid(10));
    expect(new Set(matchingSuites(f.db, scope, 'needle'))).toEqual(new Set(suiteIds));
  });
});

it('merges per-suite pages with equal request times by id and counts each suite once', () => {
  withFixture((f) => {
    folder(f, 10, 'Needle top');
    const runs = Array.from({ length: 6 }, (_, index) => f.add(1000 + index));
    for (let index = 0; index < runs.length; index++)
      f.db.prepare('UPDATE suites SET folder_id=? WHERE id=?').run(uuid(10), uuid(100000 + 1000 + index));
    ready(f);
    const ids = runs.map((run) => run.runId).sort().reverse();
    const first = f.store.execute({ kind: 'listRuns', query: { scope, limit: 4, name: 'needle', includeCounts: true } }) as RunPage;
    expect(first.items.map((run) => run.id)).toEqual(ids.slice(0, 4));
    expect(first.counts).toMatchObject({ all: 6, matched: 6, before: 0 });
    const next = f.store.execute({ kind: 'listRuns', query: { scope, limit: 4, name: 'needle', cursor: first.nextCursor!, includeCounts: true } }) as RunPage;
    expect(next.items.map((run) => run.id)).toEqual(ids.slice(4));
    expect(next.counts).toMatchObject({ all: 6, matched: 6, before: 4 });
    expect(next.nextCursor).toBeNull();
    const oldest = f.store.execute({ kind: 'listRuns', query: { scope, limit: 100, name: 'needle', order: 'oldest' } }) as RunPage;
    expect(oldest.items.map((run) => run.id)).toEqual([...ids].reverse());
  });
});

it('keeps each compound arm on its own covering index without a sort', () => {
  withFixture((f) => {
    const suites = [uuid(50), uuid(51), uuid(52)];
    const cursor = { scope, limit: 5, name: 'needle' } as const;
    for (const filters of [{}, { state: 'queued' as const }, { outcome: 'pending' as const }]) {
      const keys = armsStatement(suites.map((id) => runListStatement({ ...cursor, ...filters }, id)));
      const counts = armsStatement(suites.map((id) => historyCountsStatement({ ...cursor, ...filters }, id)));
      for (const statement of [keys, counts]) {
        const plan = f.db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.values).map((row) => String(row.detail)).join('\n');
        expect(plan).toContain('COVERING INDEX runs_history_suite');
        expect(plan).not.toContain('TEMP B-TREE');
        expect(plan).not.toMatch(/SCAN runs\b/);
      }
    }
  });
});
