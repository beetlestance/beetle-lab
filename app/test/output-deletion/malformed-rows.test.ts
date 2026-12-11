import { expect, it } from 'vitest';
import { begin, ready } from './fixture.js';
import { fixture as ackFixture } from './cleanup-ack/fixture.js';
import { fixture as settlementFixture } from '../backend-settlement/fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';

const unavailable = expect.objectContaining({ code: 'unavailable' });

it.each([
  ['run version', 'run_version', 'one'],
  ['request', 'request_id', 'not-a-uuid'],
  ['kind', 'kind', 'performance'],
  ['payload bytes', 'retained_payload_bytes', -1],
  ['metadata bytes', 'metadata_bytes', 1.5],
  ['request time', 'requested_at', 'yesterday'],
])('refuses a stored deletion intent with a corrupt %s on read', (_name, column, value) => {
  const f = ready(1);
  const { key } = begin(f);
  corruptRow(f.db, 'output_deletion_intents', `UPDATE output_deletion_intents SET ${column}=?`, value);
  expect(() => f.store.execute({ kind: 'getOutputDeletion', key })).toThrow(unavailable);
});

it.each([
  ['version', 'UPDATE output_deletion_files SET version=4'],
  ['absent flag', 'UPDATE output_deletion_files SET absent=2'],
  ['identity before preparation', "UPDATE output_deletion_files SET namespace_identity='x'"],
  ['prepared version without identities', 'UPDATE output_deletion_files SET version=2'],
  ['intent attempt', "UPDATE output_deletion_intents SET attempt_id='not-a-uuid'"],
])('refuses a stored deletion file with a corrupt %s on read', (_name, sql) => {
  const f = ready(1);
  const { key } = begin(f);
  corruptRow(f.db, sql.includes('intents') ? 'output_deletion_intents' : 'output_deletion_files', sql);
  expect(() => f.store.execute({ kind: 'getOutputDeletionFile', key: { ...key, ordinal: 0 } })).toThrow(unavailable);
});

it.each([
  ['unparseable body', 'body_json', '{"state":'],
  ['foreign body', 'body_json', '{"state":"cleaned"}'],
  ['reply digest', 'reply_digest', 'f'.repeat(64)],
  ['logical bytes', 'logical_bytes', -1],
  ['version', 'version', 0],
])('refuses a stored cleanup acknowledgement with a corrupt %s on read', (_name, column, value) => {
  const f = ackFixture();
  f.record();
  corruptRow(f.db, 'backend_output_cleanup_acks', `UPDATE backend_output_cleanup_acks SET ${column}=?`, value);
  expect(() => f.read()).toThrow(unavailable);
});

it.each([
  ['a negative count', 'UPDATE backend_replay_storage SET original_count=-1,charged_bytes=-2560'],
  ['a fractional charge', 'UPDATE backend_replay_storage SET original_count=0.5,charged_bytes=1280'],
  ['a text count', "UPDATE backend_replay_storage SET original_count='none'"],
])('refuses backend replay storage holding %s before settlement', (_name, sql) => {
  const f = settlementFixture();
  corruptRow(f.db, 'backend_replay_storage', sql);
  expect(() => f.settle()).toThrow(unavailable);
});
