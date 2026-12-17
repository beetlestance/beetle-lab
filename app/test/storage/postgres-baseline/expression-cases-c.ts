import { globMatch, jsonNumber, quoteText } from '../../../src/adapters/outbound/postgres/dialect.js';
import {
  asciiLower,
  boundedUniqueJson,
  jsonArrayBytes,
  jsonElements,
  jsonMembers,
  jsonSame,
  validJsonOrNull,
} from '../../../src/adapters/outbound/postgres/dialect-json.js';
import type { ExpressionCase } from './expression-cases.js';

/**
 * Each dialect-json.ts helper beside the SQLite expression it replaces, on synthetic values
 * (compared as text, booleans as 1/0), as `expression-cases.ts` does for dialect.ts.
 */
const truth = (expr: string) => `(CASE WHEN ${expr} THEN 1 WHEN NOT (${expr}) THEN 0 END)`;
const q = quoteText;

/** `json_extract(a,'$.x') IS json_extract(b,'$.x')` for two documents. */
const samePairs: Record<string, [string, string]> = {
  integer_real: ['{"x":1}', '{"x":1.0}'],
  integer_text: ['{"x":1}', '{"x":"1"}'],
  true_one: ['{"x":true}', '{"x":1}'],
  false_zero: ['{"x":false}', '{"x":0}'],
  text_text: ['{"x":"a"}', '{"x":"a"}'],
  text_other: ['{"x":"a"}', '{"x":"b"}'],
  null_absent: ['{"x":null}', '{}'],
  absent_absent: ['{}', '{}'],
  null_text: ['{"x":null}', '{"x":"null"}'],
  object_object: ['{"x":{"a":1}}', '{"x":{"a":1}}'],
  array_other: ['{"x":[1,2]}', '{"x":[2,1]}'],
  exponent: ['{"x":1e2}', '{"x":100}'],
  object_other: ['{"x":{"a":1}}', '{"x":{"a":2}}'],
  object_key_order: ['{"x":{"a":1,"b":2}}', '{"x":{"b":2,"a":1}}'],
  array_array: ['{"x":[]}', '{"x":[]}'],
};
const sameCases = Object.entries(samePairs).map(
  ([name, [a, b]]): ExpressionCase => ({
    id: `json_same_${name}`,
    sqlite: truth(`json_extract(${q(a)},'$.x') IS json_extract(${q(b)},'$.x')`),
    postgres: truth(jsonSame(q(a), '$.x', q(b), '$.x')),
  }),
);

const uniqueDocs: Record<string, string> = {
  flat: '{"a":1,"b":2}',
  duplicate: '{"a":1,"a":2}',
  nested_duplicate: '{"a":{"b":1,"b":1}}',
  array_duplicate: '[{"k":1},{"k":2,"k":3}]',
  siblings: '{"a":{"k":1},"b":{"k":2}}',
  scalar: '7',
  invalid: '{bad',
  empty: '',
};
const UNIQUE_SQLITE = (doc: string) =>
  `(CASE WHEN length(CAST(${doc} AS BLOB)) NOT BETWEEN 1 AND 64 THEN 0 WHEN json_valid(${doc})!=1 THEN 0 ` +
  `ELSE NOT EXISTS(SELECT 1 FROM json_tree(${doc}) WHERE key IS NOT NULL GROUP BY parent,key HAVING count(*)>1) END)`;
const uniqueCases = Object.entries(uniqueDocs).map(
  ([name, doc]): ExpressionCase => ({
    id: `bounded_unique_${name}`,
    sqlite: UNIQUE_SQLITE(q(doc)),
    postgres: truth(boundedUniqueJson(q(doc), '64')),
  }),
);

const eachDocs: Record<string, string> = { object: '{"a":1,"b":[2],"c":null}', empty: '{}', nested: '{"x":{"y":1,"z":2}}' };
const eachCases = Object.entries(eachDocs).flatMap(([name, doc]): ExpressionCase[] => [
  {
    id: `json_members_count_${name}`,
    sqlite: `(SELECT count(*) FROM json_each(${q(doc)}))`,
    postgres: `(SELECT count(*) FROM ${jsonMembers(q(doc))})`,
  },
  {
    id: `json_members_keys_${name}`,
    sqlite: `(SELECT group_concat(key,',') FROM (SELECT key FROM json_each(${q(doc)}) ORDER BY key))`,
    postgres: `(SELECT string_agg(key,',' ORDER BY key) FROM ${jsonMembers(q(doc))})`,
  },
]);

const arrays: Record<string, string> = { numbers: '{"a":[3,4,5]}', mixed: '{"a":[1,"2",true,null]}', empty: '{"a":[]}' };
const elementCases = Object.entries(arrays).map(
  ([name, doc]): ExpressionCase => ({
    id: `json_elements_sum_${name}`,
    sqlite: `(SELECT count(*)||':'||coalesce(sum(CASE WHEN typeof(value) IN ('integer','real') THEN value END),0) FROM json_each(${q(doc)},'$.a'))`,
    postgres: `(SELECT count(*)||':'||coalesce(sum(${jsonNumber('elements.value', '$')}),0) FROM ${jsonElements(q(doc), '$.a')})`,
  }),
);

const valueCases: ExpressionCase[] = [
  { id: 'valid_json_or_null_good', sqlite: `json_extract(CASE WHEN json_valid('{"a":"x"}') THEN '{"a":"x"}' END,'$.a')`, postgres: `(${validJsonOrNull(`'{"a":"x"}'`)})::json->>'a'` },
  { id: 'valid_json_or_null_bad', sqlite: `CASE WHEN json_valid('{bad') THEN '{bad' END`, postgres: validJsonOrNull(`'{bad'`) },
  {
    id: 'json_array_bytes_mixed',
    sqlite: `length(CAST(json_array('a"b',12,NULL,'é') AS BLOB))`,
    postgres: jsonArrayBytes([`'a"b'::text`, '12', 'NULL::text', `'é'::text`]),
  },
  { id: 'json_array_bytes_control', sqlite: `length(CAST(json_array(char(9)||'x') AS BLOB))`, postgres: jsonArrayBytes([`chr(9)||'x'`]) },
  { id: 'nocase_ascii', sqlite: truth(`'ABC-def'='abc-DEF' COLLATE NOCASE`), postgres: truth(`${asciiLower(`'ABC-def'`)}=${asciiLower(`'abc-DEF'`)}`) },
  { id: 'nocase_differ', sqlite: truth(`'abc'='abd' COLLATE NOCASE`), postgres: truth(`${asciiLower(`'abc'`)}=${asciiLower(`'abd'`)}`) },
  { id: 'nocase_unicode', sqlite: truth(`'ÀB'='àb' COLLATE NOCASE`), postgres: truth(`${asciiLower(`'ÀB'`)}=${asciiLower(`'àb'`)}`) },
];

/** The release-id class of output_copy_releases (migration 051): lower hex digits and hyphens. */
const releaseIds: Record<string, string> = {
  uuid: '00000000-0000-4000-8000-000000000206',
  upper: 'ABCDEF00-0000-4000-8000-000000000206',
  underscore: '00000000_0000-4000-8000-000000000206',
  hyphens: '------------------------------------',
  empty: '',
};
const releaseCases = Object.entries(releaseIds).map(
  ([name, value]): ExpressionCase => ({
    id: `glob_release_id_${name}`,
    sqlite: `('${value}' NOT GLOB '*[^0-9a-f-]*')`,
    postgres: truth(globMatch(`'${value}'`, '*[^0-9a-f-]*', true)),
  }),
);

export const expressionCasesC: readonly ExpressionCase[] = [
  ...sameCases,
  ...uniqueCases,
  ...eachCases,
  ...elementCases,
  ...valueCases,
  ...releaseCases,
];
