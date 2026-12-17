import { describe, expect, it } from 'vitest';
import { SQLSTATE_CODES, postgresError, sqlstateCode } from '../../../src/adapters/outbound/postgres/sqlstate.js';
import { BridgeError } from '../../../src/adapters/outbound/postgres/bridge.js';
import { TranslationCache, bind, translate } from '../../../src/adapters/outbound/postgres/translate.js';
import { ownerLockKey } from '../../../src/adapters/outbound/postgres/owner-lock.js';
import { safeCode } from '../../../src/adapters/outbound/sqlite/safe-code.js';

const sql = (text: string, values: unknown[] = []) => bind(translate(text), values);

describe('the runtime SQL translator', () => {
  it('numbers placeholders, sends inferred ones untyped and casts the rest', () => {
    expect(sql('SELECT a FROM t WHERE id=? AND n>? LIMIT ?', ['x', 2, 3])).toEqual({
      text: 'SELECT a FROM t WHERE id=$1 AND n>$2 LIMIT $3', values: ['x', 2, 3] });
    expect(sql('INSERT INTO t(a,b) VALUES(?,?)', ['x', 1]).text).toBe('INSERT INTO t(a,b) VALUES($1,$2)');
    expect(sql('SELECT coalesce(?, 1) AS v, ? AS w', [5, 'a']).text).toBe('SELECT coalesce($1::bigint,1) AS v, $2::text AS w');
    expect(sql('SELECT ? AS r, ? AS b', [0.5, new Uint8Array([1])]).text).toBe('SELECT $1::double precision AS r, $2::bytea AS b');
    expect(sql('SELECT a FROM t WHERE id IN (?,?)', ['x', 'y']).text).toBe('SELECT a FROM t WHERE id IN ($1,$2)');
  });

  it('writes a NULL inline and renumbers the rest, so `? IS NULL` keeps its meaning', () => {
    expect(sql('SELECT a FROM t WHERE (? IS NULL OR b=?) AND c=?', [null, null, 'z'])).toEqual({
      text: 'SELECT a FROM t WHERE (NULL IS NULL OR b=NULL) AND c=$1', values: ['z'] });
    expect(() => sql('SELECT ?', [])).toThrow('count');
  });

  it('leaves string literals, quoted identifiers and comments alone', () => {
    expect(sql(`SELECT 'it''s ? here' AS "a?b" -- ? not a parameter\nFROM t WHERE x=?`, [1]).text)
      .toBe(`SELECT 'it''s ? here' AS "a?b" -- ? not a parameter\nFROM t WHERE x=$1`);
    expect(() => translate('SELECT ?1')).toThrow('Numbered');
    expect(() => translate('SELECT :name')).toThrow('Named');
  });

  it('rewrites SQLite statements and operators', () => {
    expect(translate('BEGIN IMMEDIATE')).toMatchObject({ text: 'BEGIN', transaction: 'begin' });
    expect(translate('ROLLBACK')).toMatchObject({ transaction: 'end' });
    expect(translate('SELECT a FROM t INDEXED BY t_page WHERE b=1').text).toBe('SELECT a FROM t  WHERE b=1');
    expect(translate('INSERT OR IGNORE INTO t(a) VALUES(?)').text).toBe('INSERT INTO t(a) VALUES($1) ON CONFLICT DO NOTHING'.replace('$1', '\u00000\u0000'));
    expect(sql('SELECT 1 FROM t WHERE a IS ? AND b IS NOT c AND d IS NOT NULL', ['x']).text)
      .toBe('SELECT 1 FROM t WHERE a IS NOT DISTINCT FROM $1 AND b IS DISTINCT FROM c AND d IS NOT NULL');
    expect(translate('SELECT 1 AS inProgress, x AS camelCase FROM t').text).toBe('SELECT 1 AS "inProgress", x AS "camelCase" FROM t');
    expect(translate('SELECT a.offset FROM a CROSS JOIN b ON b.k=a.k CROSS JOIN c').text)
      .toBe('SELECT a."offset" FROM a  JOIN b ON b.k=a.k CROSS JOIN c');
  });

  it('rewrites the SQLite functions the adapter calls', () => {
    expect(translate("SELECT json_array(id,n,'x') AS b FROM t").text).toBe(
      "SELECT ('[' || concat_ws(',',coalesce(to_json(id)::text,'null'),coalesce(to_json(n)::text,'null'),coalesce(to_json('x')::text,'null')) || ']') AS b FROM t",
    );
    expect(translate("SELECT json_extract(v,'$.a.b') AS x FROM t").text).toBe("SELECT ((v)::json #> '{a,b}') AS x FROM t");
    expect(translate("SELECT 1 FROM t WHERE json_extract(v,'$.k')='x'").text).toBe("SELECT 1 FROM t WHERE ((v)::json #>> '{k}')='x'");
    expect(translate("SELECT sum(json_extract(value,'$.bytes')) AS n FROM t").text).toContain("THEN (((value)::json #>> '{bytes}'))::numeric");
    expect(translate('SELECT max(a,b) AS m, min(c) AS n FROM t').text).toBe('SELECT GREATEST(a,b) AS m, min(c) AS n FROM t');
    expect(translate("SELECT SUM(state='queued') AS q FROM t").text).toBe("SELECT sum((state='queued')::int) AS q FROM t");
    expect(translate('SELECT length(CAST(v AS BLOB)) AS n, CAST(x AS INTEGER) AS i FROM t').text)
      .toBe('SELECT octet_length(v) AS n, CAST(x AS bigint) AS i FROM t');
    expect(translate("SELECT 1 FROM t WHERE d NOT GLOB '*[^0-9a-f]*'").text).toBe("SELECT 1 FROM t WHERE (d !~ '^.*[^0-9a-f].*$')");
    expect(translate('SELECT typeof(v) AS k FROM t').text).toContain("WHEN 'bigint' THEN 'integer'");
    expect(translate("SELECT 1 FROM t WHERE r IS NOT strftime('%Y-%m-%dT%H:%M:%fZ',r)").text).toContain('IS DISTINCT FROM (CASE WHEN pg_input_is_valid(r');
  });

  it('answers the PRAGMAs the adapter reads and refuses others and fold callbacks', () => {
    expect(translate('PRAGMA foreign_keys')).toMatchObject({ constant: { foreign_keys: 1 } });
    expect(translate('PRAGMA defer_foreign_keys=ON')).toMatchObject({ text: 'SET CONSTRAINTS ALL DEFERRED' });
    expect(() => translate('PRAGMA journal_mode=WAL')).toThrow('PRAGMA');
    expect(() => translate('SELECT value FROM json_each(history_search_terms(?))')).toThrow('history_search_terms'.toUpperCase());
    expect(() => translate("SELECT json_extract(v, p) FROM t")).toThrow('literal');
  });

  it('caches translations with a bound', () => {
    const cache = new TranslationCache(2);
    const first = cache.get('SELECT 1');
    expect(cache.get('SELECT 1')).toBe(first);
    cache.get('SELECT 2');
    cache.get('SELECT 3');
    expect(cache.get('SELECT 1')).not.toBe(first);
  });
});

describe('SQLSTATE to storage errors', () => {
  const bridgeSql = (sqlstate: string) => new BridgeError({ reason: 'sql', sqlstate, message: 'm' });
  it.each([
    ['23000', 'conflict'], ['23505', 'conflict'], ['23503', 'conflict'], ['23514', 'conflict'], ['23502', 'conflict'],
    ['22P02', 'conflict'], ['08006', 'unavailable'], ['08001', 'unavailable'], ['57P01', 'unavailable'], ['57P05', 'unavailable'],
  ])('maps %s to %s', (sqlstate, code) => {
    expect(sqlstateCode(sqlstate)).toBe(code);
    expect(safeCode(postgresError(bridgeSql(sqlstate)))).toBe(code);
  });
  it.each(['40001', '40P01', '42883', '57014', '53200', '22003', '57P06'])('gives %s the internal mapping, unavailable', (sqlstate) => {
    expect(sqlstateCode(sqlstate)).toBeUndefined();
    expect(safeCode(postgresError(bridgeSql(sqlstate)))).toBe('unavailable');
  });
  it('maps bridge failures: owned for the lock, unavailable for the rest', () => {
    expect(safeCode(postgresError(new BridgeError({ reason: 'owned' })))).toBe('owned');
    for (const reason of ['connection', 'timeout', 'helper_exit', 'broken', 'protocol', 'reconnect_refused'] as const)
      expect(safeCode(postgresError(new BridgeError({ reason })))).toBe('unavailable');
    expect(safeCode(postgresError(new Error('other')))).toBe('unavailable');
    expect(SQLSTATE_CODES).toHaveLength(4);
  });
});

it('derives a stable signed 64-bit lock key per installation', () => {
  const key = ownerLockKey('11111111-1111-4111-8111-111111111111');
  expect(key).toBe(ownerLockKey('11111111-1111-4111-8111-111111111111'));
  expect(key).not.toBe(ownerLockKey('22222222-2222-4222-8222-222222222222'));
  expect(BigInt(key) >= -(2n ** 63n) && BigInt(key) < 2n ** 63n).toBe(true);
});
