import {
  byteLength,
  globMatch,
  jsonArrayLength,
  jsonIsWholeNumber,
  jsonText,
  jsonType,
  jsonValid,
  quoteText,
} from '../../../src/adapters/outbound/postgres/dialect.js';

/**
 * Each dialect.ts expression beside the SQLite expression it replaces, on synthetic values.
 * SQLite answers live in dialect-equivalence.test.ts; Postgres answers are recorded by
 * trigger-parity.ts. Both are compared as text, with booleans as 1/0.
 */
export interface ExpressionCase { id: string; sqlite: string; postgres: string }

const truth = (expr: string) => `(CASE WHEN ${expr} THEN 1 WHEN NOT (${expr}) THEN 0 END)`;
const documents: Record<string, string> = {
  integer: '{"a":1}',
  real: '{"a":1.5}',
  whole_real: '{"a":2.0}',
  exponent: '{"a":1e3}',
  negative: '{"a":-7}',
  text: '{"a":"x"}',
  true: '{"a":true}',
  false: '{"a":false}',
  null: '{"a":null}',
  array: '{"a":[1,2,3]}',
  object: '{"a":{"b":"deep"}}',
  absent: '{}',
};

const jsonCases = Object.entries(documents).flatMap(([name, document]): ExpressionCase[] => {
  const doc = quoteText(document);
  const extract = `json_extract(${doc},'$.a')`;
  return [
    { id: `json_type_${name}`, sqlite: `json_type(${doc},'$.a')`, postgres: jsonType(doc, '$.a') },
    {
      id: `json_whole_${name}`,
      sqlite: truth(`typeof(${extract}) IN ('integer','real') AND ${extract}=CAST(${extract} AS INTEGER)`),
      postgres: truth(jsonIsWholeNumber(doc, '$.a')),
    },
    { id: `json_array_length_${name}`, sqlite: `json_array_length(${doc},'$.a')`, postgres: jsonArrayLength(doc, '$.a') },
  ];
});

const textCases: ExpressionCase[] = [
  { id: 'json_text_string', sqlite: `json_extract('{"a":"x y"}','$.a')`, postgres: jsonText(`'{"a":"x y"}'`, '$.a') },
  { id: 'json_text_nested', sqlite: `json_extract('{"a":{"b":"deep"}}','$.a.b')`, postgres: jsonText(`'{"a":{"b":"deep"}}'`, '$.a.b') },
  { id: 'json_text_index', sqlite: `json_extract('{"a":["p","q"]}','$.a[1]')`, postgres: jsonText(`'{"a":["p","q"]}'`, '$.a[1]') },
  { id: 'json_valid_good', sqlite: `json_valid('{"a":1}')`, postgres: truth(jsonValid(`'{"a":1}'`)) },
  { id: 'json_valid_bad', sqlite: `json_valid('{bad')`, postgres: truth(jsonValid(`'{bad'`)) },
  { id: 'byte_length_ascii', sqlite: "length(CAST('abc' AS BLOB))", postgres: byteLength("'abc'") },
  { id: 'byte_length_utf8', sqlite: "length(CAST('é€' AS BLOB))", postgres: byteLength("'é€'") },
];

const hexes = { lower_hex: 'a'.repeat(64), upper_hex: 'A'.repeat(64), not_hex: 'g'.repeat(64), empty: '' };
const globCases = Object.entries(hexes).flatMap(([name, value]): ExpressionCase[] => [
  { id: `glob_not_${name}`, sqlite: `('${value}' NOT GLOB '*[^0-9a-f]*')`, postgres: truth(globMatch(`'${value}'`, '*[^0-9a-f]*', true)) },
  { id: `glob_prefix_${name}`, sqlite: `('${value}' GLOB 'a?a*')`, postgres: truth(globMatch(`'${value}'`, 'a?a*')) },
]);

export const expressionCases: readonly ExpressionCase[] = [...jsonCases, ...textCases, ...globCases];
