import { jsonNumber, quoteText } from '../../../src/adapters/outbound/postgres/dialect.js';
import { jsonElements } from '../../../src/adapters/outbound/postgres/dialect-json.js';
import { isCanonicalTimestamp, jsonString } from '../../../src/adapters/outbound/postgres/dialect-values.js';
import type { ExpressionCase } from './expression-cases.js';

/**
 * The `dialect-values.ts` helpers beside the SQLite expressions they replace, on synthetic values
 * (domain (b)); JSON comparison and NOCASE are in `expression-cases-c.ts`. Compared as text,
 * with booleans as 1/0, like `expression-cases.ts`.
 */
const truth = (expr: string) => `(CASE WHEN ${expr} THEN 1 WHEN NOT (${expr}) THEN 0 END)`;

const values: Record<string, string> = {
  string: '{"a":"1.0"}',
  number: '{"a":1.0}',
  true: '{"a":true}',
  null: '{"a":null}',
  absent: '{}',
};
const stringCases = Object.entries(values).flatMap(([name, document]): ExpressionCase[] => [
  {
    id: `json_string_${name}`,
    sqlite: truth(`json_extract(${quoteText(document)},'$.a')='1.0'`),
    postgres: truth(`${jsonString(quoteText(document), '$.a')}='1.0'`),
  },
  {
    id: `json_string_not_in_${name}`,
    sqlite: truth(`json_extract(${quoteText(document)},'$.a') NOT IN ('x','y')`),
    postgres: truth(`${jsonString(quoteText(document), '$.a')} NOT IN ('x','y')`),
  },
]);

const lists: Record<string, string> = {
  array: '{"i":[{"bytes":5},{"bytes":7}]}',
  empty: '{"i":[]}',
  absent: '{}',
};
const elementCases = Object.entries(lists).map(
  ([name, document]): ExpressionCase => ({
    id: `json_elements_sum_${name}`,
    sqlite: `(SELECT coalesce(sum(json_extract(value,'$.bytes')),0) FROM json_each(${quoteText(document)},'$.i'))`,
    postgres: `(SELECT coalesce(sum(${jsonNumber('e.value', '$.bytes')}),0) FROM ${jsonElements(quoteText(document), '$.i', 'e')})`,
  }),
);

const times: Record<string, string> = {
  canonical: '2026-12-17T00:00:00.000Z',
  no_millis: '2026-12-17T00:00:00Z',
  not_a_day: '2026-02-30T00:00:00.000Z',
  space: '2026-12-17 00:00:00.000Z',
  garbage: 'not-a-time-at-all-xxxxx',
};
const timeCases = Object.entries(times).map(
  ([name, value]): ExpressionCase => ({
    id: `canonical_timestamp_${name}`,
    sqlite: truth(`${quoteText(value)} IS strftime('%Y-%m-%dT%H:%M:%fZ',${quoteText(value)})`),
    postgres: truth(isCanonicalTimestamp(quoteText(value))),
  }),
);

export const expressionCasesB: readonly ExpressionCase[] = [
  ...stringCases,
  ...elementCases,
  ...timeCases,
];
