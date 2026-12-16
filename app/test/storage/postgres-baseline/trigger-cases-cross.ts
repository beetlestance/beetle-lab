import { CREATED } from './fixture.js';
import { attemptInsert, eventInsert, eventJson, exportInsert, firstEventBytes, idsB, orderInsert, runInsert } from './fixture-b.js';
import { idsC } from './fixture-c.js';
import { plant, rows, without } from './fixture-custody.js';
import { abort, permit } from './outcomes.js';
import type { TriggerCase } from './trigger-cases.js';

/**
 * The domain (b) triggers that read domain (c) rows (P4b's `domainBAfterCSql`), now in one
 * baseline with (c): run projections, retired originals, event and cursor closure, delivery and
 * execution evidence. Custody rows are planted (`fixture-custody.ts`).
 */
const { att1, run1, run2, run3, att3, exp2 } = idsB;
const epochAfter = 'SELECT epoch FROM retention_workspace_epochs';
const touchRun = (id: string) => `UPDATE runs SET reason=reason WHERE id='${id}'`;
const terminal = `UPDATE runs SET version=3,state='cancelled',outcome='inconclusive',reason='cancelled' WHERE id='${run1}'`;
const event2 = eventInsert(att1, 2, firstEventBytes, eventJson(att1, 2));
const ackCursor = `UPDATE event_cursors SET ack_confirmed_through=1 WHERE attempt_id='${att1}'`;
const cursorAgain = `INSERT INTO event_cursors(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation) SELECT attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation FROM event_cursors WHERE attempt_id='${att1}'`;
const release = `UPDATE execution_records SET execution_charged=0 WHERE attempt_id='${att1}'`;

const runCases: TriggerCase[] = [
  { id: 'absence_run_update', setup: plant('absence', 'receipt'), probe: touchRun(run1), expect: abort('immutable absence projection') },
  { id: 'absence_terminal_run', setup: plant('absence'), probe: terminal, expect: abort('absence terminal requires receipt') },
  { id: 'finalization_run', setup: plant('finalization'), probe: touchRun(run1), expect: abort('immutable terminal projection') },
  { id: 'source_terminal_run', setup: plant('source'), probe: terminal, expect: abort('source terminal projection requires receipt') },
  { id: 'runs_retired_insert', setup: plant('retired'), probe: runInsert(idsC.run1, idsC.att1), expect: abort('retired run') },
  { id: 'attempts_retired_insert', setup: plant('retired'), probe: attemptInsert(idsC.att1, run1, 2), expect: abort('retired attempt') },
  { id: 'order_retired_insert', setup: plant('retired'), probe: orderInsert(idsC.att1), expect: abort('retired execution order') },
  { id: 'export_attempt_retired_insert', setup: plant('retired'), probe: exportInsert(exp2, idsC.att1), expect: abort('retired performance original') },
  { id: 'retention_run_insert', setup: plant('epoch'), probe: runInsert(run3, att3, CREATED), after: epochAfter, expect: permit('2') },
  { id: 'retention_run_update', setup: plant('epoch'), probe: touchRun(run2), after: epochAfter, expect: permit('2') },
  {
    id: 'retention_run_delete',
    setup: [...without('runs', ['runs_retain_active']), runInsert(run3, att3, CREATED), ...plant('epoch')],
    probe: `DELETE FROM runs WHERE id='${run3}'`,
    after: epochAfter,
    expect: permit('2'),
  },
  { id: 'run_pin_insert', probe: rows.pin.sql, expect: abort('run pin requires terminal run') },
  { id: 'run_pin_epoch_insert', setup: [...without('run_pins', ['run_pin_insert']), ...plant('epoch')], probe: rows.pin.sql, after: epochAfter, expect: permit('2') },
  { id: 'run_pin_epoch_delete', setup: plant('epoch', 'pin'), probe: 'DELETE FROM run_pins', after: epochAfter, expect: permit('2') },
];

const eventCases: TriggerCase[] = [
  { id: 'absence_event_end', setup: plant('absence'), probe: event2, expect: abort('absence event end') },
  { id: 'absence_run_events_insert', setup: plant('receipt'), probe: event2, expect: abort('closed absence custody') },
  { id: 'finalized_event_insert', setup: plant('finalization'), probe: event2, expect: abort('finalized event custody') },
  { id: 'output_event_end', setup: plant('source'), probe: event2, expect: abort('immutable output event end') },
  { id: 'absence_event_cursors_update', setup: plant('receipt'), probe: ackCursor, expect: abort('closed absence custody') },
  { id: 'finalized_cursor_update', setup: plant('finalization'), probe: ackCursor, expect: abort('finalized event custody') },
  { id: 'absence_event_cursors_insert', setup: [...without('event_cursors', ['event_cursor_insert']), ...plant('receipt')], probe: cursorAgain, expect: abort('closed absence custody') },
  { id: 'finalized_cursor_insert', setup: [...without('event_cursors', ['event_cursor_insert']), ...plant('finalization')], probe: cursorAgain, expect: abort('finalized event custody') },
  { id: 'event_closure_update', setup: plant('closure'), probe: 'UPDATE event_closures SET closed_through=2', expect: abort('immutable event closure') },
  { id: 'event_closure_update_finalized', setup: plant('closure', 'finalization'), probe: 'UPDATE event_closures SET ack_confirmed_through=1', expect: abort('immutable event closure') },
];

const executionCases: TriggerCase[] = [
  { id: 'cleanup_control_delivery', setup: plant('outbox'), probe: `UPDATE dispatch_outbox SET possible_delivery=1,first_delivery_at='${CREATED}' WHERE attempt_id='${idsB.att2}'`, expect: abort('delivery requires cleanup control') },
  { id: 'absence_execution_update', setup: plant('receipt'), probe: release, expect: abort('finalized absence evidence') },
  { id: 'finalized_execution', setup: [...without('execution_records', ['execution_release']), ...plant('finalization')], probe: release, expect: abort('finalized execution evidence') },
  { id: 'execution_event_pending_retained', probe: `UPDATE execution_records SET event_pending=0 WHERE attempt_id='${att1}'`, expect: abort('event closure requires finalization authority') },
  { id: 'output_header_duplicate_key', setup: without('execution_records', ['execution_snapshot']), probe: `UPDATE execution_records SET snapshot_json='{"a":1,"a":2}' WHERE attempt_id='${att1}'`, expect: abort('invalid bounded unique header JSON') },
];

/** The receipts' AFTER INSERT effects, past their BEFORE checks: the run takes the receipt's projection. */
const applyCases: TriggerCase[] = [
  {
    id: 'finalization_apply',
    setup: [...without('execution_output_finalizations', ['finalization_insert']), ...plant('source')],
    probe: rows.finalization.sql,
    after: `SELECT state||':'||version FROM runs WHERE id='${run1}'`,
    expect: permit('finished:3'),
  },
  {
    id: 'absence_receipt_apply',
    setup: [...without('execution_output_absence_finalizations', ['absence_receipt_insert']), ...plant('absence')],
    probe: rows.receipt.sql.replace("'cancelled','inconclusive','pending','cancelled'", "'errored','inconclusive','pending','engine_crash'"),
    after: `SELECT state||':'||reason FROM runs WHERE id='${run1}'`,
    expect: permit('errored:engine_crash'),
  },
];

export const triggerCasesCross: readonly TriggerCase[] = [...runCases, ...eventCases, ...executionCases, ...applyCases];
