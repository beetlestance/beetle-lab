import { expect, it } from 'vitest';
import { Entities } from '../../src/adapters/outbound/sqlite/entities.js';
import { folderSummaries } from '../../src/adapters/outbound/sqlite/suite-list/index.js';
import { cancelCommand } from './run-cancellation-fixtures.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import { requestId, scope, uuid } from './fixture.js';
import { namespaceCommand } from './statement-budget-fixture.js';

type Fixture = ReturnType<typeof claimsFixture>;
const folder = (f: Fixture, id: number, parent = uuid(3)) =>
  namespaceCommand(f.store, { kind: 'createFolder', id: uuid(id), request: { requestId: requestId(), scope, name: `Folder ${id}`, parentFolderId: parent } });
function withFixture(work: (f: Fixture) => void): void {
  const f = claimsFixture(10_000_000);
  try { work(f); } finally { f.db.close(); }
}

it('reads listed folder entities with their paths exactly as single reads, in caller order', () => {
  withFixture((f) => {
    folder(f, 10); folder(f, 11, uuid(10)); folder(f, 12, uuid(11)); folder(f, 13);
    const entities = new Entities(f.db);
    const ids = [uuid(12), uuid(3), uuid(13), uuid(11)];
    const batch = entities.folders(scope, ids);
    expect(batch).toEqual(ids.map((id) => entities.folder(scope, id)));
    expect(batch[0]!.displayPath).toEqual(['Synthetic', 'Folder 10', 'Folder 11', 'Folder 12']);
    expect(entities.folders(scope, [])).toEqual([]);
    expect(() => entities.folders(scope, [uuid(10), uuid(999)])).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => entities.folders({ ...scope, workspaceId: uuid(98) }, [uuid(10)])).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});

it('summarises many folders as it summarises each alone, including equal latest-run times', () => {
  withFixture((f) => {
    folder(f, 10); folder(f, 11, uuid(10)); folder(f, 12);
    const runs = [f.add(1000), f.add(1001), f.add(1002)];
    f.store.execute({ kind: 'cancelRun', command: cancelCommand(runs[1]!.runId, { scope, requestId: uuid(3001) }) });
    const move = f.db.prepare('UPDATE suites SET folder_id=? WHERE id=?');
    move.run(uuid(10), uuid(101000)); move.run(uuid(10), uuid(101001)); move.run(uuid(11), uuid(101002));
    const ids = [uuid(10), uuid(11), uuid(12), uuid(3)];
    const batch = folderSummaries(f.db, scope, ids);
    expect(batch).toEqual(ids.map((id) => folderSummaries(f.db, scope, [id])[0]));
    // Both suites in Folder 10 share a request time: the higher suite id is newest.
    expect(batch[0]).toMatchObject({ suiteCount: 2, subfolderCount: 1, latestRun: { suiteId: uuid(101001) } });
    expect(batch[2]).toMatchObject({ suiteCount: 0, subfolderCount: 0, latestRun: null });
    expect(folderSummaries(f.db, scope, [])).toEqual([]);
  });
});
