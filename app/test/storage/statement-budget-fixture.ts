import type { DatabaseSync } from 'node:sqlite';
import type { Run, Suite } from '@beetle/contracts/api';
import { prepareRunNoteCommand } from '../../src/application/runs/index.js';
import type { Store } from '../../src/adapters/outbound/sqlite/store.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import { command, digest, requestId, scope, uuid } from './fixture.js';
import { suiteCommand } from './suites-fixture.js';

/**
 * Synthetic worst-case shapes for the statement budget (decision 044 amendment, condition 1).
 * Everything runs in process against the worker's own Store, so each Store.execute call is
 * exactly one worker operation.
 */
export function namespaceCommand(store: Store, operation: Parameters<typeof command>[0]): unknown {
  return store.execute({ kind: 'namespace', command: command(operation) });
}

/** A subtree of `nodes` folders (the top included) at fan-out 10, inserted directly. */
export function folderTree(db: DatabaseSync, top: number, nodes: number): void {
  const insert = db.prepare(`INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name)
    VALUES (?,?,?,?,1,?,?)`);
  db.exec('BEGIN');
  try {
    let level = [uuid(top)];
    let next = top + 1;
    for (let made = 1; made < nodes; ) {
      const below: string[] = [];
      for (const parent of level)
        for (let k = 0; k < 10 && made < nodes; k++, made++, next++) {
          insert.run(uuid(next), scope.organizationId, scope.workspaceId, parent, `F${next}`, `f${next}`);
          below.push(uuid(next));
        }
      level = below;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function setNote(store: Store, runId: string, note: string, sequence: number): void {
  const request = { scope, requestId: uuid(900000 + sequence), expectedNoteVersion: 0, note };
  store.execute({
    kind: 'runNote',
    command: prepareRunNoteCommand({ kind: 'setRunNote', updatedAt: '2026-11-14T12:00:00.000Z', id: runId, request }, digest),
  });
}

/**
 * History search worst case: a matched folder with `children` subfolders (folder expansion
 * at its 256 budget), one suite per subfolder and one run per suite carrying a matching note.
 */
export function searchHistory(children = 255) {
  const f = claimsFixture((children + 2) * 70_000 + 4_000_000);
  namespaceCommand(f.store, { kind: 'createFolder', id: uuid(10), request: { requestId: requestId(), scope, name: 'Needle root', parentFolderId: uuid(3) } });
  const runs: Run[] = [];
  for (let i = 0; i < children; i++) {
    namespaceCommand(f.store, { kind: 'createFolder', id: uuid(400 + i), request: { requestId: requestId(), scope, name: `Child ${i}`, parentFolderId: uuid(10) } });
    const key = f.add(1000 + i);
    const suiteId = uuid(100000 + 1000 + i);
    const suite = f.store.execute({ kind: 'getSuite', key: { scope, id: suiteId } }) as Suite;
    f.store.execute({ kind: 'suite', command: suiteCommand({ kind: 'patchSuite', id: suiteId,
      request: { scope, requestId: requestId(), expectedVersion: suite.version, folderId: uuid(400 + i) } }) });
    setNote(f.store, key.runId, `needle note ${i}`, i);
    runs.push(f.reads.get({ scope, id: key.runId }));
  }
  return { ...f, runs };
}
