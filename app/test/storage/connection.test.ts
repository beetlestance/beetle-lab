import { DatabaseSync } from 'node:sqlite';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { SqlError, sqlFailure } from '../../src/adapters/outbound/sqlite/connection.js';
import type { SqlConnection } from '../../src/adapters/outbound/sqlite/connection.js';
import { safeCode } from '../../src/adapters/outbound/sqlite/safe-code.js';

function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('SQL connection seam', () => {
  it('is satisfied by node:sqlite DatabaseSync without a wrapper', () => {
    expectTypeOf<DatabaseSync>().toExtend<SqlConnection>();
    const db: SqlConnection = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT NOT NULL UNIQUE)');
      expect(db.prepare('INSERT INTO t(v) VALUES (?)').run('a')).toMatchObject({ changes: 1 });
      expect(db.prepare('SELECT v FROM t WHERE v = :v').get({ v: 'a' })).toEqual({ v: 'a' });
      expect(db.prepare('SELECT v FROM t').all()).toEqual([{ v: 'a' }]);
      expect(db.isTransaction).toBe(false);
      db.exec('BEGIN');
      expect(db.isTransaction).toBe(true);
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  });

  it('classifies SQLite constraint and busy errors and keeps every other failure unavailable', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE t(v TEXT NOT NULL UNIQUE)');
      db.prepare('INSERT INTO t VALUES (?)').run('a');
      const unique = thrown(() => db.prepare('INSERT INTO t VALUES (?)').run('a'));
      expect(sqlFailure(unique)).toBe('constraint');
      expect(safeCode(unique)).toBe('conflict');
      const syntax = thrown(() => db.exec('NOT SQL'));
      expect(sqlFailure(syntax)).toBeUndefined();
      expect(safeCode(syntax)).toBe('unavailable');
    } finally {
      db.close();
    }
    for (const errcode of [5, 6]) expect(safeCode(Object.assign(new Error('busy'), { errcode }))).toBe('owned');
    expect(safeCode(Object.assign(new Error('busy recovery'), { errcode: 261 }))).toBe('unavailable');
  });

  it('maps a dialect-neutral SqlError the same way', () => {
    expect(safeCode(new SqlError('busy'))).toBe('owned');
    expect(safeCode(new SqlError('constraint'))).toBe('conflict');
    expect(sqlFailure(new Error('other'))).toBeUndefined();
  });
});
