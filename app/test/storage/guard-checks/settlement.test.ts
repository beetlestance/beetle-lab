import { describe, expect, it } from 'vitest';
import { admitSettlement } from '../../../src/adapters/outbound/sqlite/backend-settlement-guard/checks.js';
import type { SettlementPermit } from '../../../src/adapters/outbound/sqlite/backend-settlement-guard/checks.js';
import { expectTriggerRefusal, withoutGuards } from '../corrupt-row-fixture.js';
import { hex, metadata, rawWriteInFrame, uuid } from './fixture.js';

const ids = { run: uuid(11), attempt: uuid(12), deletion: uuid(13) };
const tombstone = { organizationId: uuid(14), workspaceId: uuid(15) };
const json = JSON.stringify(tombstone);
/** A synthetic prepared settlement: the checks read ids, tombstone, json, digest and the counters. */
const permit = {
  prepared: { ids, tombstone, json, digest: hex('e'), retentionEpoch: null },
  usage: [10_000, 7_000],
  replay: [
    [2, 5_120],
    [3, 7_680],
  ],
} as unknown as SettlementPermit;
const row = [ids.run, ids.attempt, ids.deletion, json, hex('e')] as const;
const insert = `INSERT INTO backend_retired_runs(run_id,attempt_id,deletion_id,organization_id,workspace_id,tombstone_json,tombstone_digest,charged_bytes)
  VALUES(?,?,?,?,?,?,?,2560)`;
const insertValues = [
  ids.run,
  ids.attempt,
  ids.deletion,
  tombstone.organizationId,
  tombstone.workspaceId,
  json,
  hex('e'),
];

describe('backend settlement guard split', () => {
  it('each pre-write check admits only the prepared write in its own phase', () => {
    expect(() => admitSettlement.insert(permit, 'insert', row)).not.toThrow();
    expect(() => admitSettlement.purge(permit, 'purge:runs', 'runs', ids.run)).not.toThrow();
    expect(() => admitSettlement.purge(permit, 'purge:attempts', 'attempts', ids.attempt)).not.toThrow();
    expect(() => admitSettlement.usage(permit, 'usage', 10_000, 7_000)).not.toThrow();
    expect(() => admitSettlement.replay(permit, 'replay', [2, 5_120], [3, 7_680])).not.toThrow();
  });

  it('each pre-write check refuses on its own, with its trigger message', () => {
    const message = 'settlement requires validated transaction';
    expectTriggerRefusal(() => admitSettlement.insert(permit, 'purge:runs', row), message);
    for (let i = 0; i < row.length; i++)
      expectTriggerRefusal(
        () =>
          admitSettlement.insert(
            permit,
            'insert',
            row.map((v, at) => (at === i ? `${v}x` : v)),
          ),
        message,
      );
    const purge = 'different settlement original';
    expectTriggerRefusal(() => admitSettlement.purge(permit, 'purge:runs', 'runs', ids.attempt), purge);
    expectTriggerRefusal(() => admitSettlement.purge(permit, 'purge:attempts', 'runs', ids.run), purge);
    expectTriggerRefusal(() => admitSettlement.purge(permit, 'purge:settings', 'settings', ids.run), purge);
    expectTriggerRefusal(() => admitSettlement.usage(permit, 'usage', 10_000, 7_001), 'different settlement credit');
    expectTriggerRefusal(() => admitSettlement.usage(permit, 'replay', 10_000, 7_000), 'different settlement credit');
    const replay = 'replay counter requires settlement';
    expectTriggerRefusal(() => admitSettlement.replay(permit, 'replay', [2, 5_120], [4, 10_240]), replay);
    expectTriggerRefusal(() => admitSettlement.replay(permit, 'usage', [2, 5_120], [3, 7_680]), replay);
  });

  it('the insert check refuses on its own with the trigger absent', () => {
    const db = metadata();
    try {
      withoutGuards(db, 'backend_retired_runs', () => {
        const bad = [...row.slice(0, 4), hex('f')];
        expectTriggerRefusal(
          () => admitSettlement.insert(permit, 'insert', bad),
          'settlement requires validated transaction',
        );
        expect(Number(db.prepare(insert).run(...insertValues.slice(0, 6), hex('f')).changes)).toBe(1);
      });
    } finally {
      db.close();
    }
  });

  it('each trigger still refuses on its own when the application check is skipped', () => {
    const db = metadata();
    try {
      expect(() => rawWriteInFrame(db, ['settlement', 'insert'], insert, ...insertValues)).toThrow(
        'settlement requires validated transaction',
      );
      expect(() =>
        rawWriteInFrame(
          db,
          ['settlement', 'usage'],
          'UPDATE installation_storage_usage SET charged_bytes=charged_bytes+1 WHERE id=1',
        ),
      ).toThrow('different settlement credit');
      expect(() =>
        rawWriteInFrame(
          db,
          ['settlement', 'replay'],
          'UPDATE backend_replay_storage SET original_count=1,charged_bytes=2560 WHERE id=1',
        ),
      ).toThrow('replay counter requires settlement');
      expect(() =>
        rawWriteInFrame(db, ['settlement', 'purge:runs'], "INSERT INTO organizations(id) VALUES('x')"),
      ).toThrow('outside settlement ownership');
      expect(db.prepare('SELECT count(*) n FROM backend_retired_runs').get()?.n).toBe(0);
    } finally {
      db.close();
    }
  });
});
