import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { admitRetention } from '../../../src/adapters/outbound/sqlite/retention-accounting-guard/checks.js';
import type {
  ApplyFrame,
  CompletionFrame,
  ExpiryFrame,
  ReservationFrame,
} from '../../../src/adapters/outbound/sqlite/retention-accounting-guard/types.js';
import { expectTriggerRefusal, withoutGuards } from '../corrupt-row-fixture.js';
import { hex, metadata, rawWriteInFrame, uuid } from './fixture.js';

const scope = { organizationId: uuid(21), workspaceId: uuid(22) };
const snapshot = { id: uuid(23), scope, epoch: 4 };
const before = { epoch_count: 1, snapshot_count: 0, charged_bytes: 512, clock_ms: 5 };
const after = { epoch_count: 1, snapshot_count: 1, charged_bytes: 131_584, clock_ms: 6 };
const counters = { usage: [1_000, 132_072], before, after };
function reserve(phase: ReservationFrame['phase']): ReservationFrame {
  return { kind: 'reserve', phase, prepared: { snapshot, body: '{"page":1}', newEpoch: true, ...counters } } as never;
}
function expiry(phase: ExpiryFrame['phase']): ExpiryFrame {
  const prepared = { snapshot, body: '{"page":1}', binding: '[]', progress: new Map(), ...counters };
  return { kind: 'expiry', phase, prepared } as never;
}
const completion = {
  kind: 'completion',
  phase: 'complete',
  prepared: { snapshot, body: '{"page":1}', applyBody: '{"applied":1}', completedAt: '2026-12-16T10:00:00.000Z' },
} as unknown as CompletionFrame;
/** One child of a synthetic apply page: an intent row of 14 bound values and one file row. */
const intent = [
  uuid(31),
  uuid(32),
  uuid(33),
  scope.organizationId,
  scope.workspaceId,
  uuid(34),
  2,
  'source',
  't',
  hex('1'),
  10,
  20,
  1,
  1,
];
const file = [uuid(31), uuid(33), 0, 3];
const progress = [snapshot.id, 0, uuid(32), uuid(31), uuid(34), '{"phase":"admitted"}'];
/**
 * What SQLite's own json_array(NEW...) gives for those rows once stored through typed columns (a
 * bound JS number is REAL until INTEGER affinity applies): the bindings the owner triggers compare.
 */
function sqliteBindings() {
  const db = new DatabaseSync(':memory:');
  const binding = (values: readonly (string | number)[], select: (columns: string[]) => string) => {
    const columns = values.map((_, i) => `c${i}`);
    const types = values.map((value, i) => `c${i} ${typeof value === 'number' ? 'INTEGER' : 'TEXT'}`);
    db.exec(`DROP TABLE IF EXISTS t;CREATE TABLE t(${types.join(',')})`);
    db.prepare(`INSERT INTO t VALUES(${columns.map(() => '?').join(',')})`).run(...values);
    return String(db.prepare(`SELECT ${select(columns)} b FROM t`).get()?.b);
  };
  return {
    intent: binding(intent, (c) => `json_array(${c.slice(0, 7).join(',')},1,1,${c.slice(7).join(',')},NULL)`),
    file: binding(file, (c) => `json_array(${c.join(',')},1,NULL,NULL,0)`),
  };
}
function apply(phase: ApplyFrame['phase']): ApplyFrame {
  const b = sqliteBindings();
  const child = {
    intentBinding: b.intent,
    progress: progress[5],
    original: { runId: uuid(32) },
    command: { id: uuid(31) },
    summary: { requestId: uuid(34) },
  };
  const prepared = {
    snapshot,
    children: [child],
    files: [{ binding: b.file }],
    snapshotBody: '{"page":1}',
    applyBody: '{"a":1}',
  };
  return { kind: 'apply', phase, admitted: 0, prepared } as never;
}

describe('retention accounting guard split: pre-write checks', () => {
  it('reservation writes: only the prepared epoch, snapshot and counters, each in its phase', () => {
    const { organizationId: o, workspaceId: w } = scope;
    expect(() => admitRetention.epochInsert(reserve('epoch'), o, w)).not.toThrow();
    expectTriggerRefusal(
      () => admitRetention.epochInsert(reserve('snapshot'), o, w),
      'epoch requires paid reservation',
    );
    expectTriggerRefusal(
      () => admitRetention.epochInsert(reserve('epoch'), o, uuid(99)),
      'epoch requires paid reservation',
    );
    expect(() => admitRetention.snapshotInsert(reserve('snapshot'), o, w, snapshot.id, '{"page":1}')).not.toThrow();
    const message = 'snapshot requires paid reservation';
    expectTriggerRefusal(
      () => admitRetention.snapshotInsert(reserve('snapshot'), o, w, uuid(99), '{"page":1}'),
      message,
    );
    expectTriggerRefusal(
      () => admitRetention.snapshotInsert(reserve('snapshot'), o, w, snapshot.id, '{"page":2}'),
      message,
    );
    expectTriggerRefusal(
      () => admitRetention.snapshotInsert(reserve('epoch'), o, w, snapshot.id, '{"page":1}'),
      message,
    );
    expect(() => admitRetention.usage(reserve('usage'), 1_000, 132_072)).not.toThrow();
    expectTriggerRefusal(() => admitRetention.usage(reserve('usage'), 1_000, 132_073), 'different retention charge');
    expectTriggerRefusal(() => admitRetention.usage(reserve('storage'), 1_000, 132_072), 'different retention charge');
    expect(() => admitRetention.storage(reserve('storage'), before, after)).not.toThrow();
    const accounting = 'invalid retention accounting';
    expectTriggerRefusal(
      () => admitRetention.storage(reserve('storage'), before, { ...after, clock_ms: 7 }),
      accounting,
    );
    expectTriggerRefusal(() => admitRetention.storage(reserve('usage'), before, after), accounting);
  });

  it('expiry and completion: only the prepared snapshot, in its phase', () => {
    expect(() => admitRetention.progressDelete(expiry('progress_delete'), snapshot.id)).not.toThrow();
    expectTriggerRefusal(
      () => admitRetention.progressDelete(expiry('delete'), snapshot.id),
      'retained retention progress',
    );
    expectTriggerRefusal(
      () => admitRetention.progressDelete(expiry('progress_delete'), uuid(99)),
      'retained retention progress',
    );
    expect(() => admitRetention.snapshotDelete(expiry('delete'), snapshot.id)).not.toThrow();
    expectTriggerRefusal(
      () => admitRetention.snapshotDelete(expiry('progress_delete'), snapshot.id),
      'retained retention snapshot',
    );
    expectTriggerRefusal(
      () => admitRetention.snapshotDelete(expiry('delete'), uuid(99)),
      'retained retention snapshot',
    );
    expect(() => admitRetention.completion(completion, snapshot.id, '2026-12-16T10:00:00.000Z')).not.toThrow();
    const message = 'immutable retention snapshot';
    expectTriggerRefusal(() => admitRetention.completion(completion, snapshot.id, '2026-12-16T10:00:00.001Z'), message);
    expectTriggerRefusal(() => admitRetention.completion(completion, uuid(99), '2026-12-16T10:00:00.000Z'), message);
  });

  it('apply: owner rows bind as SQLite json_array does, in page order and phase', () => {
    expect(() => admitRetention.owners(apply('intents'), 'intent', [intent])).not.toThrow();
    const owner = 'outside retention reservation';
    expectTriggerRefusal(() => admitRetention.owners(apply('intents'), 'intent', [[...intent.slice(0, 13), 2]]), owner);
    expectTriggerRefusal(() => admitRetention.owners(apply('intents'), 'intent', [intent, intent]), owner);
    expectTriggerRefusal(() => admitRetention.owners(apply('files'), 'intent', [intent]), owner);
    expect(() => admitRetention.owners(apply('files'), 'file', [file])).not.toThrow();
    expectTriggerRefusal(() => admitRetention.owners(apply('files'), 'file', [[...file.slice(0, 3), 4]]), owner);
    expect(() => admitRetention.progress(apply('progress'), [progress])).not.toThrow();
    const actual = 'retention progress requires actual apply';
    expectTriggerRefusal(() => admitRetention.progress(apply('progress'), [[...progress.slice(0, 5), '{}']]), actual);
    expectTriggerRefusal(
      () => admitRetention.progress(apply('progress'), [[snapshot.id, 1, ...progress.slice(2)]]),
      actual,
    );
    expectTriggerRefusal(() => admitRetention.progress(apply('applied'), [progress]), actual);
    expect(() => admitRetention.snapshotApply(apply('applied'), snapshot.id, '{"a":1}')).not.toThrow();
    expectTriggerRefusal(
      () => admitRetention.snapshotApply(apply('applied'), snapshot.id, '{"a":2}'),
      'immutable retention snapshot',
    );
    expectTriggerRefusal(
      () => admitRetention.snapshotApply(apply('progress'), snapshot.id, '{"a":1}'),
      'immutable retention snapshot',
    );
  });
});

const snapshotInsert = `INSERT INTO retention_snapshots(id,organization_id,workspace_id,request_id,intent_digest,captured_at,expires_at,epoch,body_json,state,charged_bytes)
  VALUES(?,?,?,?,?,'2026-12-16T10:00:00.000Z','2026-12-16T11:00:00.000Z',1,'{"page":1}','preview',131072)`;
const snapshotValues = [uuid(99), scope.organizationId, scope.workspaceId, uuid(98), hex('2')];

describe('retention accounting guard split: each side alone', () => {
  it('the snapshot check refuses on its own with the trigger absent', () => {
    const db = metadata();
    try {
      withoutGuards(db, 'retention_snapshots', () => {
        const { organizationId: o, workspaceId: w } = scope;
        expectTriggerRefusal(
          () => admitRetention.snapshotInsert(reserve('snapshot'), o, w, uuid(99), '{"page":1}'),
          'snapshot requires paid reservation',
        );
        expect(Number(db.prepare(snapshotInsert).run(...snapshotValues).changes)).toBe(1);
      });
    } finally {
      db.close();
    }
  });

  it('each trigger still refuses on its own when the application check is skipped', () => {
    const db = metadata();
    const raw = (phase: string, sql: string, ...params: (string | number)[]) =>
      rawWriteInFrame(db, ['retention', phase], sql, ...params);
    try {
      expect(() =>
        raw(
          'reserve:epoch',
          'INSERT INTO retention_workspace_epochs(workspace_id,organization_id,epoch,charged_bytes) VALUES(?,?,1,512)',
          scope.workspaceId,
          scope.organizationId,
        ),
      ).toThrow('epoch requires paid reservation');
      expect(() => raw('reserve:snapshot', snapshotInsert, ...snapshotValues)).toThrow(
        'snapshot requires paid reservation',
      );
      expect(() =>
        raw('reserve:usage', 'UPDATE installation_storage_usage SET charged_bytes=charged_bytes+1 WHERE id=1'),
      ).toThrow('different retention charge');
      expect(() => raw('reserve:storage', 'UPDATE retention_storage SET clock_ms=clock_ms+1 WHERE id=1')).toThrow(
        'invalid retention accounting',
      );
      expect(() =>
        raw(
          'apply:receipts',
          'INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES(?,?,?,?)',
          'k',
          uuid(97),
          hex('3'),
          '{}',
        ),
      ).toThrow('outside retention reservation');
      expect(() =>
        raw(
          'apply:progress',
          'INSERT INTO retention_progress(snapshot_id,ordinal,run_id,deletion_id,request_id,body_json) VALUES(?,?,?,?,?,?)',
          ...progress,
        ),
      ).toThrow('retention progress requires actual apply');
      expect(db.prepare('SELECT count(*) n FROM retention_snapshots').get()?.n).toBe(0);
    } finally {
      db.close();
    }
  });
});
