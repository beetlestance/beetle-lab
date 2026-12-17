import { describe, expect, it } from 'vitest';
import {
  byteaLiteral,
  byteaParameter,
  byteaValue,
  columnType,
  globRegex,
  guardFlag,
  insertOrIgnore,
  isNotSame,
  jsonPath,
  jsonText,
  numberPlaceholders,
  setGuardSql,
  upsert,
  withReturning,
} from '../../src/adapters/outbound/postgres/dialect.js';

// Pure string and value checks. What the expressions evaluate to on each engine is checked
// against SQLite in dialect-equivalence.test.ts ("dialect expressions").
describe('numberPlaceholders', () => {
  it('numbers positional parameters in order', () => {
    expect(numberPlaceholders('SELECT * FROM t WHERE a=? AND b IN (?,?)')).toEqual({
      sql: 'SELECT * FROM t WHERE a=$1 AND b IN ($2,$3)',
      count: 3,
    });
  });

  it('leaves literals, identifiers, comments and dollar-quoted bodies alone', () => {
    const sql = `SELECT '?', 'it''s ?', "odd?col", x::json -- what?\n FROM t /* ? */ WHERE y=? AND z=$q$?$q$`;
    expect(numberPlaceholders(sql)).toEqual({ sql: sql.replace('y=?', 'y=$1'), count: 1 });
  });

  it('refuses numbered and named SQLite parameters and unterminated text', () => {
    expect(() => numberPlaceholders('SELECT ?1')).toThrow('Numbered');
    expect(() => numberPlaceholders('SELECT :name')).toThrow('Named');
    expect(() => numberPlaceholders('SELECT @name')).toThrow('Named');
    expect(() => numberPlaceholders("SELECT 'open")).toThrow('Unterminated');
    expect(() => numberPlaceholders('SELECT /* open')).toThrow('Unterminated');
    expect(() => numberPlaceholders('SELECT $a$ open')).toThrow('Unterminated');
  });
});

describe('JSON accessors', () => {
  it('maps SQLite paths to Postgres path literals', () => {
    expect(jsonPath('$')).toBe("'{}'");
    expect(jsonPath('$.pool.storageBytes')).toBe("'{pool,storageBytes}'");
    expect(jsonPath('$.items[2].id')).toBe("'{items,2,id}'");
    for (const bad of ['pool', '$.a-b', '$."x"', "$.a'b", '$[x]']) expect(() => jsonPath(bad)).toThrow('Unsupported');
  });

  it('reads through json, not jsonb, so number text survives', () => {
    expect(jsonText('value_json', '$.a')).toBe("((value_json)::json #>> '{a}')");
  });
});

describe('GLOB and comparisons', () => {
  it('translates GLOB patterns to anchored regular expressions', () => {
    expect(globRegex('*[^0-9a-f]*')).toBe('^.*[^0-9a-f].*$');
    expect(globRegex('a?.c')).toBe('^a.\\.c$');
    expect(globRegex('x(1)$')).toBe('^x\\(1\\)\\$$');
    expect(() => globRegex('[abc')).toThrow('Unterminated');
    expect(() => globRegex('[a\\]')).toThrow('Unsupported');
  });

  it('spells IS NOT as IS DISTINCT FROM', () => {
    expect(isNotSame('NEW.a', 'OLD.a')).toBe('(NEW.a IS DISTINCT FROM OLD.a)');
  });
});

describe('statement rewrites', () => {
  it('turns INSERT OR IGNORE into ON CONFLICT DO NOTHING, keeping RETURNING last', () => {
    expect(insertOrIgnore('INSERT OR IGNORE INTO t(a) VALUES(?);')).toBe('INSERT INTO t(a) VALUES(?) ON CONFLICT DO NOTHING');
    expect(insertOrIgnore('insert or ignore into t SELECT 1 RETURNING a')).toBe(
      'INSERT INTO t SELECT 1 ON CONFLICT DO NOTHING RETURNING a',
    );
    expect(() => insertOrIgnore('INSERT INTO t VALUES(1)')).toThrow('Not an INSERT OR IGNORE');
  });

  it('builds an upsert valid in both dialects', () => {
    expect(upsert('t', ['id', 'n'], ['id'], ['n'])).toBe('INSERT INTO t(id,n) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET n=excluded.n');
    expect(upsert('t', ['id'], ['id'], [])).toBe('INSERT INTO t(id) VALUES(?) ON CONFLICT(id) DO NOTHING');
    expect(() => upsert('t;drop', ['id'], ['id'], [])).toThrow('Invalid SQL identifier');
    expect(() => upsert('t', [], ['id'], [])).toThrow('Invalid SQL identifier');
  });

  it('adds RETURNING once', () => {
    expect(withReturning('INSERT INTO execution_orders(purpose,attempt_id) VALUES(?,?);', ['queue_order'])).toBe(
      'INSERT INTO execution_orders(purpose,attempt_id) VALUES(?,?) RETURNING queue_order',
    );
    expect(() => withReturning('DELETE FROM t RETURNING id', ['id'])).toThrow('already has RETURNING');
  });
});

describe('bytea and types', () => {
  it('converts blob literals and values without sharing or losing bytes', () => {
    expect(byteaLiteral('00FFa0')).toBe("'\\x00ffa0'::bytea");
    expect(() => byteaLiteral('abc')).toThrow('Invalid hex');
    const source = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);
    const parameter = byteaParameter(source);
    expect([...parameter]).toEqual([1, 2, 3]);
    expect(parameter.buffer).toBe(source.buffer);
    const value = byteaValue(Buffer.from([4, 5]));
    expect(value).toBeInstanceOf(Uint8Array);
    expect(Buffer.isBuffer(value)).toBe(false);
    expect([...value]).toEqual([4, 5]);
    expect(() => byteaValue('x')).toThrow('Expected a bytea');
  });

  it('maps SQLite declared types', () => {
    expect(['TEXT', 'integer', 'BLOB', 'REAL'].map(columnType)).toEqual(['text', 'bigint', 'bytea', 'double precision']);
    expect(() => columnType('NUMERIC')).toThrow('Unmapped');
  });
});

describe('guard flags', () => {
  it('reads and sets the P3 flag as a transaction-local setting', () => {
    expect(guardFlag('settlement')).toBe("nullif(current_setting('beetle.settlement', true), '')");
    expect(setGuardSql('retention')).toBe("SELECT set_config('beetle.retention', $1, true)");
  });
});
