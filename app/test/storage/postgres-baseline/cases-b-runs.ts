import { CREATED, ids, retireWs2 } from './fixture.js';
import {
  DIGEST,
  LATER,
  attemptInsert,
  cleanupControl,
  idsB,
  intentInsert,
  offer,
  orderInsert,
  outboxInsert,
  recordInsert,
  allocationInsert,
  runInsert,
} from './fixture-b.js';
import type { TriggerCase } from './trigger-cases.js';
import { abort, permit, rowKeyed, settlementOrder } from './outcomes.js';

/**
 * Domain (b) trigger cases for runs, run_pins, run_notes, attempts, execution_orders,
 * execution_intents and dispatch_outbox. Synthetic rows from `fixture-b.ts`.
 */
const { ws, ws2, revision, suite } = ids;
const { run1, att1, run2, att2, fresh, fresh2, request } = idsB;
const LATEST = '2026-12-17T00:00:02.000Z';
const count = `SELECT run_count FROM suite_revision_run_counts WHERE revision_id='${revision}'`;
const latest = `SELECT latest_run_id FROM suites WHERE id='${suite}'`;
const finishRun2 = `UPDATE runs SET state='finished',outcome='passed',validation_status='passed',version=2 WHERE id='${run2}'`;
const erroredRun = runInsert(fresh, fresh2, LATEST)
  .replace("'queued','pending'", "'errored','inconclusive'")
  .replace('requested_at,', 'requested_at,reason,')
  .replace(`'${LATEST}',`, `'${LATEST}','timeout',`);
const deleteFresh = `DELETE FROM runs WHERE id='${fresh}'`;
const updateRun2 = `UPDATE runs SET cancellation_requested=1,version=2 WHERE id='${run2}'`;
const pin = `INSERT INTO run_pins(run_id,organization_id,workspace_id,pinned_at,request_id) VALUES('${run2}','${ids.org}','${ws}','${CREATED}','${request}')`;
const note = (version: number) =>
  `INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note,updated_at) VALUES('${run1}','${ids.org}','${ws}',${version},NULL,'${CREATED}')`;

export const runCases: TriggerCase[] = [
  { id: 'runs_insert_permit', probe: runInsert(fresh, fresh2, LATEST), after: latest, expect: permit(fresh) },
  { id: 'runs_revision_count_insert', probe: runInsert(fresh, fresh2, LATEST), after: count, expect: permit('3') },
  {
    id: 'history_summary_initial',
    probe: runInsert(fresh, fresh2, LATEST, { columns: ',history_summary_due_ms', values: ',5' }),
    expect: abort('new run cannot contain history projection'),
  },
  { id: 'history_summary_retained_permit', probe: `UPDATE runs SET history_summary_json=NULL WHERE id='${run1}'`, expect: permit() },
  { id: 'runs_identity_immutable', probe: `UPDATE runs SET requested_at=requested_at WHERE id='${run1}'`, expect: abort('immutable run intent') },
  {
    id: 'runs_latest_state',
    probe: finishRun2,
    after: `SELECT latest_group FROM suites WHERE id='${suite}'`,
    expect: permit('passed'),
  },
  { id: 'runs_update_permit', probe: updateRun2, expect: permit() },
  { id: 'runs_no_replace', probe: runInsert(run1, att1), expect: abort('retained run identity') },
  { id: 'runs_retain_active', probe: `DELETE FROM runs WHERE id='${run1}'`, expect: abort('retained active run') },
  { id: 'runs_latest_delete', setup: [erroredRun], probe: deleteFresh, after: latest, expect: permit(run2) },
  { id: 'runs_revision_count_delete', setup: [erroredRun], probe: deleteFresh, after: count, expect: permit('2') },
  {
    id: 'runs_retired_workspace',
    setup: [retireWs2],
    probe: runInsert(fresh, fresh2).replaceAll(`'${ws}'`, `'${ws2}'`),
    expect: abort('retired workspace'),
  },
  { id: 'retention_funding_runs_insert', guards: { retention: 'apply:intents' }, probe: runInsert(fresh, fresh2, LATEST), expect: abort('outside retention reservation') },
  { id: 'retention_funding_runs_update', guards: { retention: 'reserve:snapshot' }, probe: updateRun2, expect: abort('outside retention reservation') },
  { id: 'retention_funding_runs_delete', setup: [erroredRun], guards: { retention: 'expiry:delete' }, probe: deleteFresh, expect: abort('outside retention reservation') },
  { id: 'settlement_runs_insert', guards: { settlement: 'insert' }, probe: runInsert(fresh, fresh2, LATEST), expect: abort('settlement original immutable') },
  { id: 'settlement_runs_update', guards: { settlement: 'purge:runs' }, probe: updateRun2, expect: abort('settlement original immutable') },
  { id: 'settlement_runs_delete', setup: [erroredRun], guards: { settlement: 'purge:attempts' }, probe: deleteFresh, expect: abort('different settlement original') },
  ...rowKeyed({ id: 'settlement_runs_delete_permit', setup: [erroredRun], guards: { settlement: 'purge:runs' }, rows: { settlement: [fresh] }, probe: deleteFresh, after: latest, expect: permit(run2) }, 'different settlement original'),
  { id: 'run_pin_update', setup: [finishRun2, pin], probe: 'UPDATE run_pins SET pinned_at=pinned_at', expect: abort('immutable run pin') },
  { id: 'run_pin_delete_permit', setup: [finishRun2, pin], probe: 'DELETE FROM run_pins', expect: permit() },
  { id: 'run_pin_delete', setup: [finishRun2, pin], guards: { retention: 'apply:intents' }, probe: 'DELETE FROM run_pins', expect: abort('retained run pin') },
  { id: 'run_notes_first', probe: note(2), expect: abort('run note starts at version 1') },
  { id: 'run_notes_insert_permit', probe: note(1), expect: permit() },
  { id: 'run_notes_next', setup: [note(1)], probe: 'UPDATE run_notes SET version=3', expect: abort('run note version') },
  { id: 'run_notes_next_permit', setup: [note(1)], probe: `UPDATE run_notes SET version=2,updated_at='${LATER}'`, expect: permit() },
  { id: 'run_notes_retained', setup: [note(1)], probe: 'DELETE FROM run_notes', expect: abort('retained run note') },
  ...rowKeyed({ id: 'run_notes_retained_permit', setup: [note(1)], guards: { settlement: 'purge:run_notes' }, rows: { settlement: [run1] }, probe: 'DELETE FROM run_notes', expect: permit() }, 'retained run note'),
  { id: 'settlement_run_notes_insert', guards: { settlement: 'insert' }, probe: note(1), expect: abort('settlement original immutable') },
  { id: 'settlement_run_notes_update', setup: [note(1)], guards: { settlement: 'usage' }, probe: 'UPDATE run_notes SET version=2', expect: abort('settlement original immutable') },
];

const freshAttempt = attemptInsert(fresh, run2, 2, offer(fresh));
const deleteAtt2 = `DELETE FROM attempts WHERE id='${att2}'`;
const updateAtt1 = `UPDATE attempts SET state='stopping' WHERE id='${att1}'`;

export const attemptCases: TriggerCase[] = [
  { id: 'attempts_insert_permit', probe: freshAttempt, expect: permit() },
  {
    id: 'attempts_foundation_insert',
    probe: freshAttempt.replace("'offered',1)", "'offered',0)"),
    expect: abort('new attempt requires owned foundation'),
  },
  { id: 'attempts_no_replace', probe: attemptInsert(att2, run2), expect: abort('retained attempt identity') },
  { id: 'attempts_no_replace_ordinal', probe: attemptInsert(fresh, run2, 1, offer(fresh)), expect: abort('retained attempt identity') },
  { id: 'attempts_foundation_immutable', probe: `UPDATE attempts SET foundation_owned=1 WHERE id='${att2}'`, expect: abort('immutable foundation') },
  { id: 'attempts_intent_immutable', probe: `UPDATE attempts SET ordinal=ordinal WHERE id='${att2}'`, expect: abort('immutable attempt intent') },
  { id: 'attempts_generation_monotone', probe: `UPDATE attempts SET generation=NULL WHERE id='${att1}'`, expect: abort('generation cannot rewind') },
  { id: 'attempts_owned_ack', probe: `UPDATE attempts SET generation=1 WHERE id='${att2}'`, expect: abort('ack requires matched snapshot') },
  { id: 'attempts_owned_ack_permit', probe: `UPDATE attempts SET generation=1 WHERE id='${att1}'`, expect: permit() },
  { id: 'attempts_summary_marker', probe: `UPDATE attempts SET execution_intent_id=NULL WHERE id='${att1}'`, expect: abort('owned summary marker') },
  { id: 'attempts_retain_active', probe: deleteAtt2, expect: abort('retained active attempt') },
  { id: 'attempts_delete_permit', setup: [finishRun2], probe: deleteAtt2, expect: permit() },
  { id: 'attempts_update_permit', probe: updateAtt1, expect: permit() },
  { id: 'retention_funding_attempts_insert', guards: { retention: 'apply:intents' }, probe: freshAttempt, expect: abort('outside retention reservation') },
  { id: 'retention_funding_attempts_update', guards: { retention: 'apply:intents' }, probe: updateAtt1, expect: abort('outside retention reservation') },
  { id: 'retention_funding_attempts_delete', setup: [finishRun2], guards: { retention: 'expiry:delete' }, probe: deleteAtt2, expect: abort('outside retention reservation') },
  { id: 'settlement_attempts_insert', guards: { settlement: 'insert' }, probe: freshAttempt, expect: abort('settlement original immutable') },
  { id: 'settlement_attempts_update', guards: { settlement: 'insert' }, probe: updateAtt1, expect: abort('settlement original immutable') },
  { id: 'settlement_attempts_delete', setup: [finishRun2], guards: { settlement: 'purge:runs' }, probe: deleteAtt2, expect: abort('different settlement original') },
  ...rowKeyed({ id: 'settlement_attempts_delete_permit', setup: [finishRun2], guards: { settlement: 'purge:attempts' }, rows: { settlement: [att2] }, probe: deleteAtt2, expect: permit() }, 'different settlement original'),
  { id: 'execution_order_insert_permit', probe: orderInsert(fresh), after: `SELECT purpose FROM execution_orders WHERE attempt_id='${fresh}'`, expect: permit('performance') },
  { id: 'execution_order_no_replace', probe: orderInsert(att2), expect: abort('retained execution order') },
  { id: 'execution_order_immutable', probe: 'UPDATE execution_orders SET purpose=purpose', expect: abort('immutable execution order') },
  { id: 'execution_order_retained', probe: `DELETE FROM execution_orders WHERE attempt_id='${att2}'`, expect: abort('retained settlement original') },
  ...rowKeyed({ id: 'execution_order_retained_permit', guards: { settlement: 'purge:execution_orders' }, rows: { settlement: [att2] }, probe: `DELETE FROM execution_orders WHERE attempt_id='${att2}'`, expect: permit() }, 'different settlement original', 'retained settlement original'),
  settlementOrder('settlement_execution_orders_delete', `DELETE FROM execution_orders WHERE attempt_id='${att2}'`),
  { id: 'retention_funding_execution_orders_insert', guards: { retention: 'apply:intents' }, probe: orderInsert(fresh), expect: abort('outside retention reservation') },
  { id: 'settlement_execution_orders_insert', guards: { settlement: 'insert' }, probe: orderInsert(fresh), expect: abort('settlement original immutable') },
];

const intent2 = intentInsert(att2, run2);
const bytes2 = Buffer.byteLength(offer(att2));
export const intentCases: TriggerCase[] = [
  { id: 'execution_intent_insert_permit', probe: intent2, after: `SELECT execution_intent_id FROM attempts WHERE id='${att2}'`, expect: permit(att2) },
  { id: 'execution_intent_insert_retained', probe: intentInsert(att1, run1), expect: abort('retained execution intent') },
  { id: 'execution_intent_insert_budget', probe: intentInsert(att2, run2, { cpu_millis: '999' }), expect: abort('unowned execution summary') },
  {
    id: 'execution_intent_insert_inputs',
    probe: intentInsert(att2, run2, { input_bytes: '1', staging_bytes: String(bytes2 + 131073) }),
    expect: abort('unowned execution summary'),
  },
  { id: 'execution_intent_insert_profile', probe: intentInsert(att2, run2, { profile_alias: "'k7'" }), expect: abort('unowned execution summary') },
  { id: 'run_execution_order', setup: [freshAttempt], probe: intentInsert(fresh, run2, { queue_order: '99' }), expect: abort('run order mismatch') },
  { id: 'execution_intents_retired_workspace', setup: [retireWs2], probe: intentInsert(att2, run2, { workspace_id: `'${ws2}'` }), expect: abort('retired workspace') },
  { id: 'execution_intent_immutable', probe: 'UPDATE execution_intents SET pids=pids', expect: abort('immutable execution intent') },
  { id: 'execution_intent_retained', probe: `DELETE FROM execution_intents WHERE attempt_id='${att1}'`, expect: abort('retained settlement original') },
  { id: 'retention_funding_execution_intents_insert', guards: { retention: 'apply:intents' }, probe: intent2, expect: abort('outside retention reservation') },
  { id: 'settlement_execution_intents_insert', guards: { settlement: 'insert' }, probe: intent2, expect: abort('settlement original immutable') },
];

const outbox2 = outboxInsert(att2);
const deliver2 = `UPDATE dispatch_outbox SET possible_delivery=1,first_delivery_at='${CREATED}' WHERE attempt_id='${att2}'`;
const updateOutbox1 = `UPDATE dispatch_outbox SET next_offer_at_ms=5 WHERE attempt_id='${att1}'`;
const deleteOutbox1 = `DELETE FROM dispatch_outbox WHERE attempt_id='${att1}'`;
const claimed2 = [intent2, outbox2, recordInsert(att2, run2), allocationInsert(att2, run2), cleanupControl(att2, run2), deliver2];

export const outboxCases: TriggerCase[] = [
  { id: 'outbox_insert_permit', setup: [intent2], probe: outbox2, after: `SELECT execution_intent_id FROM dispatch_outbox WHERE attempt_id='${att2}'`, expect: permit(att2) },
  { id: 'outbox_requires_summary', probe: outbox2, expect: abort('dispatch requires owned summary') },
  {
    id: 'outbox_initial_attempt',
    setup: [intent2, `UPDATE runs SET state='dispatching',version=2 WHERE id='${run2}'`],
    probe: outbox2,
    expect: abort('dispatch already acknowledged or closed'),
  },
  { id: 'outbox_no_replace', setup: [intent2, outbox2], probe: outbox2, expect: abort('retained dispatch identity') },
  { id: 'outbox_intent_immutable', probe: `UPDATE dispatch_outbox SET intent_digest='${DIGEST}' WHERE attempt_id='${att1}'`, expect: abort('immutable dispatch intent') },
  { id: 'outbox_delivery_monotone', probe: `UPDATE dispatch_outbox SET first_delivery_at='${LATER}' WHERE attempt_id='${att1}'`, expect: abort('delivery uncertainty immutable') },
  {
    id: 'outbox_requires_reservation',
    setup: [intent2, outbox2, cleanupControl(att2, run2)],
    probe: deliver2,
    expect: abort('delivery requires owned reservations'),
  },
  { id: 'outbox_requires_reservation_permit', setup: claimed2.slice(0, -1), probe: deliver2, expect: permit() },
  { id: 'outbox_summary_marker', probe: `UPDATE dispatch_outbox SET execution_intent_id=NULL WHERE attempt_id='${att1}'`, expect: abort('owned summary marker') },
  { id: 'outbox_matched_ack_permit', probe: deleteOutbox1, expect: permit() },
  { id: 'outbox_unacknowledged_delete', setup: claimed2, probe: `DELETE FROM dispatch_outbox WHERE attempt_id='${att2}'`, expect: abort('outbox requires matched acknowledgment') },
  { id: 'outbox_update_permit', probe: updateOutbox1, expect: permit() },
  { id: 'retention_funding_dispatch_outbox_insert', setup: [intent2], guards: { retention: 'apply:intents' }, probe: outbox2, expect: abort('outside retention reservation') },
  { id: 'retention_funding_dispatch_outbox_update', guards: { retention: 'apply:intents' }, probe: updateOutbox1, expect: abort('outside retention reservation') },
  { id: 'retention_funding_dispatch_outbox_delete', guards: { retention: 'expiry:delete' }, probe: deleteOutbox1, expect: abort('outside retention reservation') },
  { id: 'settlement_dispatch_outbox_insert', setup: [intent2], guards: { settlement: 'insert' }, probe: outbox2, expect: abort('settlement original immutable') },
  { id: 'settlement_dispatch_outbox_update', guards: { settlement: 'insert' }, probe: updateOutbox1, expect: abort('settlement original immutable') },
  { id: 'settlement_dispatch_outbox_delete', guards: { settlement: 'purge:runs' }, probe: deleteOutbox1, expect: abort('different settlement original') },
  ...rowKeyed({ id: 'settlement_dispatch_outbox_delete_permit', guards: { settlement: 'purge:dispatch_outbox' }, rows: { settlement: [att1] }, probe: deleteOutbox1, expect: permit() }, 'different settlement original'),
];
