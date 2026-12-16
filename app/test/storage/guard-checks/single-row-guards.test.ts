import type { SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { admitCleanupAck } from '../../../src/adapters/outbound/sqlite/cleanup-ack-guard/index.js';
import { admitStoppedHistory } from '../../../src/adapters/outbound/sqlite/output-absence/stopped-history.js';
import { admitSourceStoppedHistory } from '../../../src/adapters/outbound/sqlite/output-finalization/stopped-history.js';
import { expectTriggerRefusal, withoutGuards } from '../corrupt-row-fixture.js';
import { hex, metadata, rawWriteInFrame, uuid } from './fixture.js';

/** Synthetic single-row permits; every field of the row must equal its permit. */
const body = '{"synthetic":1}';
const ack = { deletionId: uuid(1), body, digest: hex('a'), logicalBytes: Buffer.byteLength(body) + 512 };
const ackRow = [ack.deletionId, ack.body, ack.digest, ack.logicalBytes] as const;
const observation = { json: body, digest: hex('b'), bytes: Buffer.byteLength(body) };
const stopped = { ...observation, attempt: uuid(2), proofDigest: hex('c') } as never;
const stoppedRow = [uuid(2), hex('c'), body, hex('b'), Buffer.byteLength(body)] as const;
const source = { ...observation, attemptId: uuid(3), sourceDigest: hex('d') } as never;
const sourceRow = [uuid(3), hex('d'), body, hex('b'), Buffer.byteLength(body)] as const;
/** Each one-field substitution of a row. */
function substitutions(row: readonly unknown[]): unknown[][] {
  return row.map((value, index) =>
    row.map((item, at) => (at === index ? (typeof value === 'number' ? value + 1 : `${String(value)}x`) : item)),
  );
}

const cases = [
  {
    name: 'cleanup ACK',
    table: 'backend_output_cleanup_acks',
    flag: ['cleanup_ack', 'insert'] as const,
    insert:
      'INSERT INTO backend_output_cleanup_acks(deletion_id,version,body_json,reply_digest,logical_bytes) VALUES(?,1,?,?,?)',
    row: ackRow,
    admit: (row: readonly unknown[]) => admitCleanupAck(ack, row as never),
    message: 'cleanup ACK requires validated transaction',
  },
  {
    name: 'stopped history',
    table: 'execution_stopped_history',
    flag: ['stopped_history', 'insert'] as const,
    insert:
      'INSERT INTO execution_stopped_history(attempt_id,proof_digest,canonical_json,digest,bytes) VALUES(?,?,?,?,?)',
    row: stoppedRow,
    admit: (row: readonly unknown[]) => admitStoppedHistory(stopped, row as never),
    message: 'stopped history requires exact finalized custody',
  },
  {
    name: 'source stopped history',
    table: 'execution_source_stopped_history',
    flag: ['source_stopped_history', 'insert'] as const,
    insert:
      'INSERT INTO execution_source_stopped_history(attempt_id,source_digest,canonical_json,digest,bytes) VALUES(?,?,?,?,?)',
    row: sourceRow,
    admit: (row: readonly unknown[]) => admitSourceStoppedHistory(source, row as never),
    message: 'source stopped history requires exact finalized custody',
  },
];

describe.each(cases)('$name guard split', (c) => {
  it('the pre-insert check admits the exact permitted row only', () => {
    expect(() => c.admit(c.row)).not.toThrow();
    for (const row of substitutions(c.row)) expectTriggerRefusal(() => c.admit(row), c.message);
  });

  it('the pre-insert check refuses on its own with the trigger absent', () => {
    const db = metadata();
    try {
      const [bad] = substitutions(c.row);
      withoutGuards(db, c.table, () => {
        expectTriggerRefusal(() => c.admit(bad!), c.message);
        // Nothing in SQL refuses the substituted row now: the application check was the only guard.
        expect(Number(db.prepare(c.insert).run(...(bad as SQLInputValue[])).changes)).toBe(1);
      });
    } finally {
      db.close();
    }
  });

  it('the trigger still refuses on its own when the application check is skipped', () => {
    const db = metadata();
    try {
      // Outside any frame and inside a raised frame without a permit: the trigger alone refuses.
      expect(() => db.prepare(c.insert).run(...(c.row as unknown as SQLInputValue[]))).toThrow(c.message);
      expect(() => rawWriteInFrame(db, c.flag, c.insert, ...(c.row as unknown as SQLInputValue[]))).toThrow(c.message);
      expect(db.prepare(`SELECT count(*) n FROM ${c.table}`).get()?.n).toBe(0);
    } finally {
      db.close();
    }
  });
});
