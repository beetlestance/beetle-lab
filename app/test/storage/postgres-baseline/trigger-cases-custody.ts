import { idsB, cleanupControl } from './fixture-b.js';
import { HEX_A, HEX_C, plant, rows, without } from './fixture-custody.js';
import { ids, suite } from './fixture.js';
import { idsC } from './fixture-c.js';
import { abort, permit, rowKeyed } from './outcomes.js';
import type { TriggerCase } from './trigger-cases.js';

/**
 * Domain (c) triggers that read or write domain (b) rows, run once (b) and (c) share one
 * baseline: output custody, closures, deletion, cleanup, stopped history, retention and the
 * cross-domain folds. Rows the triggers would refuse are planted (`fixture-custody.ts`).
 */
const { org, ws } = ids;
const { att1, run1, att2, run2 } = idsB;
const RETAINED = abort('retained settlement original');
const CLOSED = abort('closed absence custody');
const FINALIZED = abort('finalized output custody');
const usageBefore = 'CREATE TEMP TABLE usage_before AS SELECT charged_bytes AS c FROM installation_storage_usage';
const usageDelta = 'SELECT u.charged_bytes-b.c FROM installation_storage_usage u, usage_before b';

const payloadCases: TriggerCase[] = [
  { id: 'output_payload_insert_identity', probe: rows.payload.sql, expect: abort('payload requires original identity') },
  { id: 'output_payload_insert_duplicate_key', probe: rows.payload.sql.replace("'{}'", `'{"a":1,"a":2}'`), expect: abort('invalid bounded unique output JSON') },
  { id: 'output_payload_update_immutable', setup: plant('payload'), probe: `UPDATE execution_output_payloads SET canonical_json='{"a":1}'`, expect: abort('immutable output payload') },
  { id: 'output_payload_update_duplicate_key', setup: plant('payload'), probe: `UPDATE execution_output_payloads SET canonical_json='{"a":1,"a":1}'`, expect: abort('invalid bounded unique output JSON') },
  { id: 'absence_execution_output_payloads_insert', setup: plant('absence'), probe: rows.payload.sql, expect: CLOSED },
  { id: 'absence_execution_output_payloads_update', setup: plant('payload', 'absence'), probe: 'UPDATE execution_output_payloads SET kind=kind', expect: CLOSED },
  { id: 'finalized_payload_update', setup: plant('payload', 'finalization'), probe: 'UPDATE execution_output_payloads SET kind=kind', expect: FINALIZED },
  { id: 'output_payload_retained', setup: plant('payload'), probe: 'DELETE FROM execution_output_payloads', expect: RETAINED },
  ...rowKeyed({ id: 'output_payload_retained_purge', setup: plant('payload'), guards: { settlement: 'purge:execution_output_payloads' }, rows: { settlement: [att1] }, probe: 'DELETE FROM execution_output_payloads', expect: permit() }, 'different settlement original', 'retained settlement original'),
];

const slotCases: TriggerCase[] = [
  { id: 'output_slot_update_invalid', setup: plant('slot'), probe: `UPDATE execution_output_slots SET slot_json='{bad'`, expect: abort('invalid output slot') },
  { id: 'output_slot_update_shape', setup: plant('slot'), probe: `UPDATE execution_output_slots SET slot_json='{"v":1}'`, expect: abort('closed output slot') },
  { id: 'output_slot_retained', setup: plant('slot'), probe: 'DELETE FROM execution_output_slots', expect: RETAINED },
  { id: 'absence_execution_output_slots_insert', setup: plant('absence'), probe: rows.slot.sql, expect: CLOSED },
  { id: 'absence_execution_output_slots_update', setup: plant('slot', 'absence'), probe: 'UPDATE execution_output_slots SET slot_json=slot_json', expect: CLOSED },
  { id: 'finalized_slot_insert', setup: plant('finalization'), probe: rows.slot.sql, expect: FINALIZED },
  { id: 'finalized_slot_update', setup: plant('slot', 'finalization'), probe: 'UPDATE execution_output_slots SET slot_json=slot_json', expect: FINALIZED },
];

const closureCases: TriggerCase[] = [
  { id: 'output_source_insert_closed', probe: rows.source.sql, expect: abort('closed output closure') },
  { id: 'output_source_insert_invalid', probe: rows.source.sql.replace(",'{}')", ",'{bad')"), expect: abort('invalid output closure') },
  { id: 'output_source_immutable', setup: plant('source'), probe: 'UPDATE execution_output_sources SET final_agent_seq=final_agent_seq', expect: abort('immutable output source') },
  { id: 'output_source_retained', setup: plant('source'), probe: 'DELETE FROM execution_output_sources', expect: RETAINED },
  { id: 'absence_execution_output_sources_insert', setup: plant('absence'), probe: rows.source.sql, expect: CLOSED },
  { id: 'finalization_insert_custody', probe: rows.finalization.sql, expect: abort('finalization requires exact settled custody') },
  { id: 'finalization_immutable', setup: plant('finalization'), probe: 'UPDATE execution_output_finalizations SET reason=reason', expect: abort('immutable output finalization') },
  { id: 'finalization_retained', setup: plant('finalization'), probe: 'DELETE FROM execution_output_finalizations', expect: RETAINED },
  { id: 'absence_execution_output_finalizations_insert', setup: plant('absence'), probe: rows.finalization.sql, expect: CLOSED },
  { id: 'absence_proof_insert_canonical', probe: rows.absence.sql, expect: abort('exact canonical absence required') },
  { id: 'absence_proof_insert_source', setup: plant('source'), probe: rows.absence.sql, expect: abort('absence excludes source custody') },
  { id: 'absence_proof_update', setup: plant('absence'), probe: 'UPDATE execution_output_absences SET proof_json=proof_json', expect: abort('immutable absence') },
  { id: 'absence_proof_delete', setup: plant('absence'), probe: 'DELETE FROM execution_output_absences', expect: RETAINED },
  { id: 'absence_receipt_insert_custody', probe: rows.receipt.sql, expect: abort('absence requires exact settled custody') },
  { id: 'absence_receipt_insert_retained', setup: plant('finalization'), probe: rows.receipt.sql, expect: abort('retained absence receipt') },
  { id: 'absence_receipt_update', setup: plant('receipt'), probe: 'UPDATE execution_output_absence_finalizations SET reason=reason', expect: abort('immutable absence receipt') },
  { id: 'absence_receipt_delete', setup: plant('receipt'), probe: 'DELETE FROM execution_output_absence_finalizations', expect: RETAINED },
  { id: 'stopped_history_insert', probe: rows.stopped.sql, expect: abort('stopped history requires exact finalized custody') },
  { id: 'stopped_history_update', setup: plant('stopped'), probe: 'UPDATE execution_stopped_history SET bytes=bytes', expect: abort('immutable stopped history') },
  { id: 'stopped_history_delete', setup: plant('stopped'), probe: 'DELETE FROM execution_stopped_history', expect: abort('retained stopped history') },
  { id: 'source_stopped_history_insert', probe: rows.sourceStopped.sql, expect: abort('source stopped history requires exact finalized custody') },
  { id: 'source_stopped_history_update', setup: plant('sourceStopped'), probe: 'UPDATE execution_source_stopped_history SET bytes=bytes', expect: abort('immutable source stopped history') },
  { id: 'source_stopped_history_delete', setup: plant('sourceStopped'), probe: 'DELETE FROM execution_source_stopped_history', expect: abort('retained source stopped history') },
  ...rowKeyed({ id: 'stopped_history_purge', setup: plant('stopped'), guards: { settlement: 'purge:execution_stopped_history' }, rows: { settlement: [att1] }, probe: 'DELETE FROM execution_stopped_history', expect: permit() }, 'retained stopped history'),
  ...rowKeyed({ id: 'source_stopped_history_purge', setup: plant('sourceStopped'), guards: { settlement: 'purge:execution_source_stopped_history' }, rows: { settlement: [att1] }, probe: 'DELETE FROM execution_source_stopped_history', expect: permit() }, 'retained source stopped history'),
];

const INTENTS = 'output_deletion_intents';
const FILES = 'output_deletion_files';
const begin = without(INTENTS, ['cleanup_control_deletion', 'output_deletion_begin']);
const progressed = `UPDATE output_deletion_files SET version=2,namespace_identity='${HEX_A}',preparation_identity='${HEX_C}'`;

const deletionCases: TriggerCase[] = [
  { id: 'output_deletion_begin', setup: without(INTENTS, ['cleanup_control_deletion']), probe: rows.intent.sql, expect: abort('deletion requires captured terminal original') },
  { id: 'deletion_retired_insert', setup: [...plant('retired'), ...begin], probe: rows.intent.sql.replace(`'${idsC.deletion1}'`, `'${idsC.deletion1.toUpperCase()}'`), expect: abort('retired deletion') },
  { id: 'run_pin_removal_guard', setup: [...plant('pin'), ...begin], probe: rows.intent.sql, expect: abort('pinned run') },
  { id: 'retention_deletion_insert', setup: [...plant('epoch'), ...begin], probe: rows.intent.sql, after: `SELECT epoch FROM retention_workspace_epochs WHERE workspace_id='${ws}'`, expect: permit('2') },
  ...rowKeyed({ id: 'retention_apply_intent_insert', setup: [...plant('epoch'), ...begin], guards: { retention: 'apply:intents' }, rows: { retention: [org, ws] }, probe: rows.intent.sql, after: `SELECT epoch FROM retention_workspace_epochs WHERE workspace_id='${ws}'`, expect: permit('2') }, 'outside retention reservation'),
  { id: 'output_deletion_intent_update', setup: plant('intent'), probe: `UPDATE output_deletion_intents SET request_id='${idsC.snapshot1}'`, expect: abort('immutable deletion intent') },
  { id: 'output_deletion_intent_retained', setup: plant('intent'), probe: 'DELETE FROM output_deletion_intents', expect: RETAINED },
  { id: 'output_deletion_file_insert', setup: [...plant('intent'), ...without(FILES, ['cleanup_control_file_insert'])], probe: rows.file.sql, expect: abort('deletion requires captured published slot') },
  { id: 'output_deletion_file_update', setup: [...plant('intent', 'file'), ...without(FILES, ['cleanup_control_file'])], probe: 'UPDATE output_deletion_files SET original_version=2', expect: abort('monotonic deletion progress') },
  { id: 'cleanup_control_file', setup: [...plant('intent', 'file'), ...without('backend_cleanup_controls', ['cleanup_control_retained']), 'DELETE FROM backend_cleanup_controls'], probe: progressed, expect: abort('file progress requires cleanup control') },
  { id: 'output_deletion_progress', setup: plant('slot', 'intent', 'file'), probe: progressed, after: `SELECT version||':'||pending_files FROM output_deletion_intents`, expect: permit('2:1') },
  { id: 'output_deletion_file_retained', setup: plant('intent', 'file'), probe: 'DELETE FROM output_deletion_files', expect: RETAINED },
];

const cleanupCases: TriggerCase[] = [
  { id: 'cleanup_control_insert', probe: cleanupControl(att1, run1), expect: abort('retained cleanup original') },
  { id: 'cleanup_control_charge', setup: [usageBefore], probe: cleanupControl(att2, run2), after: usageDelta, expect: permit('65536') },
  { id: 'cleanup_control_immutable', probe: 'UPDATE backend_cleanup_controls SET policy_version=policy_version', expect: abort('immutable cleanup control') },
  { id: 'cleanup_control_retained', probe: 'DELETE FROM backend_cleanup_controls', expect: RETAINED },
  { id: 'cleanup_ack_immutable', setup: plant('intent', 'ack'), probe: 'UPDATE backend_output_cleanup_acks SET version=version', expect: abort('immutable cleanup ACK') },
  { id: 'cleanup_ack_retained', setup: plant('intent', 'ack'), probe: 'DELETE FROM backend_output_cleanup_acks', expect: RETAINED },
  { id: 'backend_retired_update', setup: plant('retired'), probe: 'UPDATE backend_retired_runs SET charged_bytes=charged_bytes', expect: abort('immutable retired original') },
  { id: 'backend_retired_delete', setup: plant('retired'), probe: 'DELETE FROM backend_retired_runs', expect: abort('permanent retired original') },
];

const retentionCases: TriggerCase[] = [
  { id: 'retention_epoch_update', setup: plant('epoch'), probe: 'UPDATE retention_workspace_epochs SET epoch=epoch+2', expect: abort('invalid retention epoch change') },
  { id: 'retention_epoch_update_permit', setup: plant('epoch'), probe: 'UPDATE retention_workspace_epochs SET epoch=epoch+1', after: 'SELECT epoch FROM retention_workspace_epochs', expect: permit('2') },
  { id: 'retention_epoch_delete', setup: plant('epoch'), probe: 'DELETE FROM retention_workspace_epochs', expect: abort('permanent retention epoch') },
  { id: 'retention_snapshot_update', setup: plant('snapshot'), probe: "UPDATE retention_snapshots SET expires_at='2026-12-19T00:00:00.000Z'", expect: abort('immutable retention snapshot') },
  { id: 'retention_snapshot_delete', setup: plant('snapshot'), probe: 'DELETE FROM retention_snapshots', expect: abort('retained retention snapshot') },
  { id: 'retention_progress_update', setup: plant('snapshot', 'progress'), probe: 'UPDATE retention_progress SET body_json=body_json', expect: abort('retained retention progress') },
  { id: 'retention_progress_delete', setup: plant('snapshot', 'progress'), probe: 'DELETE FROM retention_progress', expect: abort('retained retention progress') },
];

const suiteGram = `INSERT INTO history_name_grams(organization_id,workspace_id,kind,entity_id,term) VALUES('${org}','${ws}','suite','${ids.fresh}','zzz')`;
const foldCases: TriggerCase[] = [
  {
    id: 'suites_history_delete',
    setup: [suite(ids.fresh, ws, ids.root, 'sx'), `DELETE FROM history_name_grams WHERE entity_id='${ids.fresh}'`, suiteGram],
    probe: `DELETE FROM suites WHERE id='${ids.fresh}'`,
    after: `SELECT count(*) FROM history_name_grams WHERE entity_id='${ids.fresh}'`,
    expect: permit('0'),
  },
  { id: 'history_summary_capture', probe: `UPDATE runs SET history_summary_json='{}' WHERE id='${run1}'`, expect: abort('invalid history projection') },
];

export const triggerCasesCustody: readonly TriggerCase[] = [
  ...payloadCases,
  ...slotCases,
  ...closureCases,
  ...deletionCases,
  ...cleanupCases,
  ...retentionCases,
  ...foldCases,
];
