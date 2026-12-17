import { describe, expect, it } from 'vitest';
import { TableDigester, mismatched } from '../../src/adapters/outbound/metadata-move/digest.js';
import type { MoveTable } from '../../src/adapters/outbound/metadata-move/tables.js';
import { measureRoundTrips, SUPPORTED_ROUND_TRIP_MS } from '../../src/adapters/outbound/postgres/setup/index.js';

// Plan P6 without a database: the per-table digest of a metadata move, and setup's round-trip measurement.
const table: MoveTable = {
  name: 'folders',
  columns: [{ name: 'id', type: 'text' }, { name: 'version', type: 'bigint' }],
  key: ['id'],
  identity: null,
};
const digestOf = (rows: Record<string, string | number | bigint | null>[]) => {
  const digester = new TableDigester(table);
  for (const row of rows) digester.add(row);
  return digester.result();
};

describe('metadata move digests', () => {
  it('does not depend on page order, and counts every row', () => {
    const rows = [{ id: 'a', version: 1 }, { id: 'b', version: 2 }, { id: 'c', version: null }];
    expect(digestOf(rows)).toEqual(digestOf([...rows].reverse()));
    expect(digestOf(rows).rows).toBe(3);
  });

  it('tells text from integers, and reads a bigint as the same integer', () => {
    expect(digestOf([{ id: 'a', version: 5 }])).not.toEqual(digestOf([{ id: 'a', version: '5' }]));
    expect(digestOf([{ id: 'a', version: 5 }])).toEqual(digestOf([{ id: 'a', version: 5n }]));
    expect(digestOf([{ id: 'a', version: null }])).not.toEqual(digestOf([{ id: 'a', version: 0 }]));
  });

  it('names each table whose count or digest differs, including one missing on either side', () => {
    const one = digestOf([{ id: 'a', version: 1 }]);
    const other = digestOf([{ id: 'a', version: 2 }]);
    expect(mismatched([one], [one])).toEqual([]);
    expect(mismatched([one], [other])).toEqual(['folders']);
    expect(mismatched([one], [])).toEqual(['folders']);
    expect(mismatched([], [one])).toEqual(['folders']);
    expect(() => digestOf([{ id: 'a', version: Number.NaN }])).toThrow(expect.objectContaining({ reason: 'value' }));
  });
});

describe('setup round-trip measurement (decision 044: 1 ms or less)', () => {
  function clocked(durations: number[]) {
    let time = 0;
    let index = 0;
    const statements: string[] = [];
    // Each timed statement advances the clock by its duration; the first, warm-up one is not timed.
    const db = { queryNative: (sql: string) => { statements.push(sql); time += statements.length === 1 ? 50 : durations[index++]!; } };
    return { db, now: () => time, statements };
  }

  it('reports the median of the timed samples after one warm-up statement', () => {
    const fast = clocked([0.2, 0.3, 0.25, 9, 0.2]);
    const result = measureRoundTrips(fast.db, 5, fast.now);
    expect(fast.statements).toEqual(Array(6).fill('SELECT 1'));
    expect(result).toEqual({ samples: 5, medianMs: 0.25, maxMs: 9, limitMs: SUPPORTED_ROUND_TRIP_MS, exceeded: false });
  });

  it('exceeds the limit only when the median does', () => {
    const slow = clocked([1.5, 2, 1.2, 0.4]);
    expect(measureRoundTrips(slow.db, 4, slow.now)).toMatchObject({ medianMs: 1.35, exceeded: true });
    const edge = clocked([1, 1, 1]);
    expect(measureRoundTrips(edge.db, 3, edge.now)).toMatchObject({ medianMs: 1, exceeded: false });
    expect(() => measureRoundTrips(edge.db, 0)).toThrow();
  });
});
