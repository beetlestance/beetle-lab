import { ids } from './fixture.js';
import {
  DIGEST,
  acknowledged,
  allocationInsert,
  eventInsert,
  eventJson,
  firstEventBytes,
  idsB,
  intentInsert,
  outboxInsert,
  recordInsert,
  snapshot,
} from './fixture-b.js';
import type { TriggerCase } from './trigger-cases.js';
import { ORDER, abort, permit, rowKeyed, settlementOrder } from './outcomes.js';

/**
 * Domain (b) trigger cases for execution_records, attempt_output_allocations, event_cursors,
 * run_events and event_closures.
 */
const { org, ws } = ids;
const { run1, att1, run2, att2, journal2 } = idsB;
const q = (text: string) => `'${text.replaceAll("'", "''")}'`;
const owned2 = [intentInsert(att2, run2), outboxInsert(att2)];
const recorded2 = [...owned2, recordInsert(att2, run2), allocationInsert(att2, run2)];
const acked2 = acknowledged(run2, att2, journal2).slice(1, -1);
const setSnapshot = (json: string) => `UPDATE execution_records SET snapshot_json=${q(json)} WHERE attempt_id='${att1}'`;
const settled = snapshot(att1, { admission: { state: 'released', disposition: 'settled' } });
const record2 = recordInsert(att2, run2);
const withColumn = (insert: string, column: string, value: string) =>
  insert.replace('journal_authority) VALUES(', `journal_authority,${column}) VALUES(`).replace(/\)$/, `,${value})`);
const usageBefore = 'CREATE TEMP TABLE usage_before AS SELECT charged_bytes AS c FROM installation_storage_usage';
const usageDelta = 'SELECT u.charged_bytes-b.c FROM installation_storage_usage u, usage_before b';
const cursor2 = (extra = { columns: '', values: '' }) =>
  `INSERT INTO event_cursors(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation${extra.columns}) VALUES('${att2}','${run2}','${org}','${ws}','${DIGEST}','${journal2}',1${extra.values})`;
const updateCursor = (set: string) => `UPDATE event_cursors SET ${set} WHERE attempt_id='${att1}'`;
const updateRecord = setSnapshot(snapshot(att1, { lastSeq: 1 }));

export const recordCases: TriggerCase[] = [
  { id: 'execution_record_insert_permit', setup: owned2, probe: record2, expect: permit() },
  { id: 'execution_authority_insert', setup: owned2, probe: recordInsert(att2, run2, null), expect: abort('new delivery requires journal authority') },
  { id: 'execution_event_pending_insert', setup: owned2, probe: withColumn(record2, 'event_pending', '0'), expect: abort('new event obligation required') },
  { id: 'output_header_insert', setup: owned2, probe: withColumn(record2, 'result_observed', '1'), expect: abort('new execution has no result observation') },
  { id: 'execution_record_insert_retained', probe: recordInsert(att1, run1), expect: abort('retained execution record') },
  { id: 'execution_record_insert_initial', setup: owned2.slice(0, 1), probe: record2, expect: abort('invalid initial execution record') },
  { id: 'execution_authority_immutable', probe: `UPDATE execution_records SET journal_authority=NULL WHERE attempt_id='${att1}'`, expect: abort('immutable delivery authority') },
  { id: 'execution_record_identity', probe: `UPDATE execution_records SET output_attempt_id='${att2}' WHERE attempt_id='${att1}'`, expect: abort('immutable execution ownership') },
  {
    id: 'execution_first_ack',
    setup: recorded2,
    probe: `UPDATE execution_records SET acknowledged_generation=1,snapshot_json=${q(snapshot(att2))},delivery_attempt_id=NULL WHERE attempt_id='${att2}'`,
    expect: abort('ack requires prior possible delivery'),
  },
  {
    id: 'execution_snapshot_real_version',
    probe: setSnapshot(snapshot(att1).replace('"protocolVersion":"1.0"', '"protocolVersion":1.0')),
    expect: abort('snapshot identity or bounds'),
  },
  { id: 'execution_snapshot_state', probe: setSnapshot(snapshot(att1, { state: 'sleeping' })), expect: abort('snapshot identity or bounds') },
  { id: 'execution_snapshot_seq', probe: setSnapshot(snapshot(att1, { lastSeq: 1.5 })), expect: abort('snapshot identity or bounds') },
  {
    id: 'execution_snapshot_result',
    probe: setSnapshot(snapshot(att1, { result: { attemptId: att2, organizationId: org, workspaceId: ws, generation: 1 } })),
    expect: abort('bounded result-free header'),
    postgres: { expect: abort('result identity'), why: ORDER },
  },
  { id: 'execution_snapshot_permit', probe: updateRecord, expect: permit() },
  {
    id: 'execution_final_admission_immutable',
    setup: [setSnapshot(settled)],
    probe: setSnapshot(snapshot(att1, { admission: { state: 'released', disposition: 'never_started' } })),
    expect: abort('immutable final admission'),
  },
  { id: 'execution_release', probe: `UPDATE execution_records SET execution_charged=0 WHERE attempt_id='${att1}'`, expect: abort('execution release requires final admission') },
  { id: 'execution_release_permit', setup: [setSnapshot(settled)], probe: `UPDATE execution_records SET execution_charged=0 WHERE attempt_id='${att1}'`, expect: permit() },
  { id: 'execution_record_retained', probe: `DELETE FROM execution_records WHERE attempt_id='${att1}'`, expect: abort('retained settlement original') },
  ...rowKeyed({
    id: 'execution_record_retained_purge',
    guards: { settlement: 'purge:execution_records' },
    rows: { settlement: [att1] },
    probe: `DELETE FROM execution_records WHERE attempt_id='${att1}'`,
    expect: { outcome: 'foreign_key' },
  }, 'different settlement original', 'retained settlement original'),
  settlementOrder('settlement_execution_records_delete', `DELETE FROM execution_records WHERE attempt_id='${att1}'`),
  { id: 'retention_funding_execution_records_insert', setup: owned2, guards: { retention: 'apply:intents' }, probe: record2, expect: abort('outside retention reservation') },
  { id: 'retention_funding_execution_records_update', guards: { retention: 'apply:intents' }, probe: updateRecord, expect: abort('outside retention reservation') },
  { id: 'settlement_execution_records_insert', setup: owned2, guards: { settlement: 'insert' }, probe: record2, expect: abort('settlement original immutable') },
  { id: 'settlement_execution_records_update', guards: { settlement: 'insert' }, probe: updateRecord, expect: abort('settlement original immutable') },
  { id: 'output_insert_permit', setup: [...owned2, record2, usageBefore], probe: allocationInsert(att2, run2), after: usageDelta, expect: permit('1114112') },
  { id: 'output_insert_retained', probe: allocationInsert(att1, run1), expect: abort('retained output allocation') },
  { id: 'output_insert_invalid', setup: [...owned2, record2], probe: allocationInsert(att2, run2, 5), expect: abort('invalid output allocation') },
  {
    id: 'output_insert_unsafe',
    setup: [...owned2, record2, 'UPDATE installation_storage_usage SET charged_bytes=9007199254740000'],
    probe: allocationInsert(att2, run2),
    expect: abort('unsafe output charge'),
  },
  { id: 'output_immutable', probe: 'UPDATE attempt_output_allocations SET version=version', expect: abort('immutable output allocation') },
  { id: 'output_retained', probe: `DELETE FROM attempt_output_allocations WHERE attempt_id='${att1}'`, expect: abort('retained settlement original') },
  ...rowKeyed({ id: 'output_retained_permit', guards: { settlement: 'purge:attempt_output_allocations' }, rows: { settlement: [att1] }, probe: `DELETE FROM attempt_output_allocations WHERE attempt_id='${att1}'`, expect: permit() }, 'different settlement original', 'retained settlement original'),
  { id: 'retention_funding_attempt_output_allocations_insert', setup: [...owned2, record2], guards: { retention: 'apply:intents' }, probe: allocationInsert(att2, run2), expect: abort('outside retention reservation') },
  { id: 'settlement_attempt_output_allocations_insert', setup: [...owned2, record2], guards: { settlement: 'insert' }, probe: allocationInsert(att2, run2), expect: abort('settlement original immutable') },
];

const event2 = eventInsert(att1, 2, firstEventBytes, eventJson(att1, 2, 'runtime.exited'));
export const eventCases: TriggerCase[] = [
  { id: 'event_cursor_insert_permit', setup: acked2, probe: cursor2(), expect: permit() },
  { id: 'event_cursor_insert_retained', probe: cursor2().replaceAll(att2, att1).replace(run2, run1).replace(journal2, idsB.journal), expect: abort('retained event cursor') },
  { id: 'event_cursor_insert_zero', setup: acked2, probe: cursor2({ columns: ',retained_bytes', values: ',5' }), expect: abort('new event cursor requires zero authority') },
  { id: 'event_cursor_insert_original', setup: recorded2, probe: cursor2(), expect: abort('event cursor requires retained original') },
  { id: 'event_cursor_update_binding', probe: updateCursor(`journal_authority='${journal2}'`), expect: abort('immutable event binding') },
  { id: 'event_cursor_update_monotonic', probe: updateCursor('retained_bytes=0'), expect: abort('monotonic event custody') },
  { id: 'event_cursor_update_counters', probe: updateCursor('event_count=2,durable_through=2'), expect: abort('event counters require immutable row') },
  { id: 'event_cursor_update_durable', probe: updateCursor('durable_through=2'), expect: abort('durable event prefix requires complete append') },
  { id: 'event_cursor_update_permit', probe: updateCursor('ack_confirmed_through=1'), expect: permit() },
  { id: 'event_cursor_retained', probe: `DELETE FROM event_cursors WHERE attempt_id='${att1}'`, expect: abort('retained settlement original') },
  ...rowKeyed({ id: 'event_cursor_retained_purge', guards: { settlement: 'purge:event_cursors' }, rows: { settlement: [att1] }, probe: `DELETE FROM event_cursors WHERE attempt_id='${att1}'`, expect: { outcome: 'foreign_key' } }, 'different settlement original', 'retained settlement original'),
  { id: 'retention_funding_event_cursors_update', guards: { retention: 'apply:intents' }, probe: updateCursor('ack_confirmed_through=1'), expect: abort('outside retention reservation') },
  { id: 'settlement_event_cursors_update', guards: { settlement: 'insert' }, probe: updateCursor('ack_confirmed_through=1'), expect: abort('settlement original immutable') },
  { id: 'retention_funding_event_cursors_insert', setup: acked2, guards: { retention: 'apply:intents' }, probe: cursor2(), expect: abort('outside retention reservation') },
  { id: 'settlement_event_cursors_insert', setup: acked2, guards: { settlement: 'insert' }, probe: cursor2(), expect: abort('settlement original immutable') },
  { id: 'run_event_count', probe: event2, after: `SELECT event_count FROM event_cursors WHERE attempt_id='${att1}'`, expect: permit('2') },
  {
    id: 'run_event_gap',
    probe: eventInsert(att1, 5, firstEventBytes),
    expect: abort('event append requires contiguous owned allowance'),
  },
  { id: 'run_event_immutable', probe: 'UPDATE run_events SET seq=seq', expect: abort('immutable event record') },
  { id: 'run_event_retained', probe: 'DELETE FROM run_events', expect: abort('retained settlement original') },
  ...rowKeyed({ id: 'run_event_retained_permit', guards: { settlement: 'purge:run_events' }, rows: { settlement: [att1] }, probe: 'DELETE FROM run_events', after: 'SELECT count(*) FROM run_events', expect: permit('0') }, 'different settlement original', 'retained settlement original'),
  settlementOrder('settlement_run_events_delete', 'DELETE FROM run_events'),
  { id: 'retention_funding_run_events_insert', guards: { retention: 'apply:intents' }, probe: event2, expect: abort('outside retention reservation') },
  { id: 'settlement_run_events_insert', guards: { settlement: 'insert' }, probe: event2, expect: abort('settlement original immutable') },
  {
    id: 'event_closure_insert',
    probe: `INSERT INTO event_closures(attempt_id,generation,reason,durable_through,closed_through) VALUES('${att1}',1,'quota_exhausted',1,1)`,
    expect: abort('event closure requires a blocked log and its final sequence'),
  },
];
