import { expect, it } from 'vitest';
import { fixture, artifact } from './output-custody-fixtures.js';
import { corruptRow } from './corrupt-row-fixture.js';
import { payloadResult } from '../../src/adapters/outbound/sqlite/output-payloads/values.js';

const unavailable = expect.objectContaining({ code: 'unavailable' });

function adopted() {
  const f = fixture(10000, [artifact]);
  f.adopt();
  return f;
}

it.each([
  // The token index parses every stored slot, so unparseable text cannot be stored at all.
  ['an array', '[]'],
  ['not a slot', '{"v":1}'],
  [
    'an offset past the artifact',
    '{"i":null,"o":33,"p":"transferring","t":"00000000-0000-4000-8000-000000000001","v":1,"w":null}',
  ],
])('refuses a stored output slot that is %s on load', (_name, slot) => {
  const f = adopted();
  corruptRow(f.db, 'execution_output_slots', 'UPDATE execution_output_slots SET slot_json=?', slot);
  expect(() => f.outputs.execute({ kind: 'outputLoad', binding: f.binding })).toThrow(unavailable);
});

it.each([
  [
    'an unparseable closure',
    'execution_output_sources',
    'UPDATE execution_output_sources SET closure_json=?',
    '{"version":',
  ],
  [
    'a closure that does not verify',
    'execution_output_sources',
    'UPDATE execution_output_sources SET closure_json=?',
    '{"version":1}',
  ],
  [
    'an unparseable manifest',
    'execution_output_payloads',
    "UPDATE execution_output_payloads SET canonical_json=? WHERE kind='manifest'",
    '{"result":',
  ],
  [
    'a manifest that does not verify',
    'execution_output_payloads',
    "UPDATE execution_output_payloads SET canonical_json=? WHERE kind='manifest'",
    '{"version":1}',
  ],
])('refuses a stored source with %s on read', (_name, table, sql, value) => {
  const f = adopted();
  corruptRow(f.db, table, sql, value);
  expect(() => f.outputs.execute({ kind: 'outputReadSource', binding: f.binding })).toThrow(unavailable);
});

it.each([
  ['result', '{"outcome":'],
  ['result', '{}'],
  ['manifest', '{"version":1}'],
  ['manifest', 'null'],
  ['other', '{}'],
])('refuses a stored %s payload %s as unavailable, not a rule error', (kind, json) => {
  expect(() => payloadResult(kind, json)).toThrow(unavailable);
});
