import { deleteF2, ids } from './fixture.js';
import { deferForeignKeys, idsC } from './fixture-c.js';
import { CALLBACK, ORDER, abort, permit } from './outcomes.js';
import type { TriggerCase } from './trigger-cases.js';

/**
 * Synthetic writes against the domain (c) triggers that a Postgres baseline without P4b's tables
 * can reach, run on SQLite (dialect-equivalence.test.ts) and on Postgres (trigger-parity.ts c).
 * The ones that need (b) rows or the evidence views are listed in `pendingAfterB`.
 */
const { org, ws, f2 } = ids;
const { att1, run1, deletion1, request1, snapshot1, token1 } = idsC;

const slot = (json: string, ordinal = 0) =>
  `INSERT INTO execution_output_slots(attempt_id,ordinal,slot_json) VALUES('${att1}',${ordinal},'${json}')`;
const slotJson = (fields: Partial<Record<'v' | 't' | 'o' | 'p' | 'i' | 'w', string>> = {}) => {
  const values = { v: '1', t: `"${token1}"`, o: '0', p: '"transferring"', i: 'null', w: 'null', ...fields };
  return `{${Object.entries(values).map(([key, value]) => `"${key}":${value}`).join(',')}}`;
};
const INVALID_SLOT = abort('invalid output slot');
const CLOSED_SLOT = abort('closed initial output slot');

const slotCases: TriggerCase[] = [
  { id: 'output_slot_insert_invalid_json', probe: slot('{bad'), expect: INVALID_SLOT },
  { id: 'output_slot_insert_empty', probe: slot(''), expect: INVALID_SLOT },
  { id: 'output_slot_insert_too_long', probe: slot(`{"t":"${'x'.repeat(260)}"}`), expect: INVALID_SLOT },
  { id: 'output_slot_insert_duplicate_key', probe: slot('{"v":1,"v":1}'), expect: INVALID_SLOT },
  { id: 'output_slot_insert_nested_duplicate', probe: slot('{"a":[{"b":1,"b":2}]}'), expect: INVALID_SLOT },
  { id: 'output_slot_insert_sibling_keys', probe: slot('{"a":{"b":1},"c":{"b":2}}'), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_array', probe: slot('[1,2,3,4,5,6]'), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_short', probe: slot('{"v":1}'), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_stray_key', probe: slot(slotJson().replace('"w"', '"x"')), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_real_version', probe: slot(slotJson({ v: '1.0' })), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_text_offset', probe: slot(slotJson({ o: '"0"' })), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_token_case', probe: slot(slotJson({ t: `"${token1.toUpperCase()}"` })), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_token_layout', probe: slot(slotJson({ t: `"${token1.replaceAll('-', 'a')}"` })), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_published', probe: slot(slotJson({ p: '"published"' })), expect: CLOSED_SLOT },
  { id: 'output_slot_insert_without_manifest', probe: slot(slotJson()), expect: CLOSED_SLOT },
  {
    id: 'retention_funding_execution_output_slots_insert',
    guards: { retention: 'apply:files' },
    probe: slot(slotJson()),
    expect: abort('outside retention reservation'),
    postgres: { expect: CLOSED_SLOT, why: ORDER },
  },
];

const RETENTION_STORAGE = 'UPDATE retention_storage SET clock_ms=1 WHERE id=1';
const epoch = `INSERT INTO retention_workspace_epochs(workspace_id,organization_id,epoch,charged_bytes) VALUES('${ws}','${org}',1,512)`;
const snapshot = `INSERT INTO retention_snapshots(id,organization_id,workspace_id,request_id,intent_digest,captured_at,expires_at,epoch,body_json,state,charged_bytes) VALUES('${snapshot1}','${org}','${ws}','${request1}','${'a'.repeat(64)}','2026-12-17T00:00:00.000Z','2026-12-18T00:00:00.000Z',1,'{}','preview',131072)`;
const progress = `INSERT INTO retention_progress(snapshot_id,ordinal,run_id,deletion_id,request_id,body_json) VALUES('${snapshot1}',0,'${run1}','${deletion1}','${request1}','{}')`;
const replay = 'UPDATE backend_replay_storage SET original_count=1,charged_bytes=2560 WHERE id=1';

const retentionCases: TriggerCase[] = [
  { id: 'retention_storage_insert', probe: 'INSERT INTO retention_storage(id,epoch_count,snapshot_count,charged_bytes,clock_ms) VALUES(1,0,0,0,0)', expect: abort('retained retention counter') },
  { id: 'retention_storage_delete', probe: 'DELETE FROM retention_storage', expect: abort('retained retention counter') },
  { id: 'retention_storage_update', probe: RETENTION_STORAGE, expect: abort('invalid retention accounting') },
  { id: 'retention_storage_update_settlement', guards: { settlement: 'insert' }, probe: RETENTION_STORAGE, expect: abort('invalid retention accounting') },
  { id: 'retention_storage_update_other_phase', guards: { retention: 'reserve:epoch' }, probe: RETENTION_STORAGE, expect: abort('invalid retention accounting') },
  {
    id: 'retention_storage_update_phase',
    guards: { retention: 'clock:storage' },
    probe: RETENTION_STORAGE,
    after: 'SELECT clock_ms FROM retention_storage',
    expect: abort('invalid retention accounting'),
    postgres: { expect: permit('1'), why: CALLBACK },
  },
  { id: 'retention_epoch_insert', probe: epoch, expect: abort('epoch requires paid reservation') },
  { id: 'retention_epoch_insert_settlement', guards: { settlement: 'insert', retention: 'reserve:epoch' }, probe: epoch, expect: abort('epoch requires paid reservation') },
  {
    id: 'retention_epoch_insert_phase',
    guards: { retention: 'reserve:epoch' },
    probe: epoch,
    after: `SELECT epoch FROM retention_workspace_epochs WHERE workspace_id='${ws}'`,
    expect: abort('epoch requires paid reservation'),
    postgres: { expect: permit('1'), why: CALLBACK },
  },
  { id: 'retention_snapshot_insert', probe: snapshot, expect: abort('snapshot requires paid reservation') },
  { id: 'retention_snapshot_insert_settlement', guards: { settlement: 'insert' }, probe: snapshot, expect: abort('snapshot requires paid reservation') },
  { id: 'retention_progress_insert', probe: progress, expect: abort('retention progress requires actual apply') },
  { id: 'retention_progress_insert_issue', guards: { retention: 'apply:progress' }, probe: progress.replace("body_json) VALUES", 'body_json,issue_json) VALUES').replace("'{}')", "'{}','{}')"), expect: abort('retention progress requires actual apply') },
  { id: 'retention_batch_request', probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('workspace:${org}:${ws}','${request1}','d','{}')`, expect: permit() },
  { id: 'backend_replay_insert', probe: 'INSERT INTO backend_replay_storage(id,original_count,charged_bytes) VALUES(1,0,0)', expect: abort('retained replay counter') },
  { id: 'backend_replay_delete', probe: 'DELETE FROM backend_replay_storage', expect: abort('retained replay counter') },
  { id: 'backend_replay_update', probe: replay, expect: abort('replay counter requires settlement') },
  {
    id: 'backend_replay_update_phase',
    guards: { settlement: 'replay' },
    probe: replay,
    after: 'SELECT charged_bytes FROM backend_replay_storage',
    expect: abort('replay counter requires settlement'),
    postgres: { expect: permit('2560'), why: CALLBACK },
  },
  {
    id: 'retention_funding_backend_replay_storage_update',
    guards: { retention: 'reserve:storage', settlement: 'replay' },
    probe: replay,
    expect: abort('outside retention reservation'),
  },
];

const retired = `INSERT INTO backend_retired_runs(run_id,attempt_id,deletion_id,organization_id,workspace_id,tombstone_json,tombstone_digest,charged_bytes) VALUES('${run1}','${att1}','${deletion1}','${org}','${ws}','{"organizationId":"${org}","workspaceId":"${ws}"}','${'a'.repeat(64)}',2560)`;
const ack = `INSERT INTO backend_output_cleanup_acks(deletion_id,version,body_json,reply_digest,logical_bytes) VALUES('${deletion1}',1,'{}','${'a'.repeat(64)}',514)`;
const file = `INSERT INTO output_deletion_files(deletion_id,attempt_id,ordinal,original_version,version,absent) VALUES('${deletion1}','${att1}',0,1,1,0)`;
const intent = `INSERT INTO output_deletion_intents(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,deletion_version,version,kind,requested_at,retained_payload_bytes,metadata_bytes,file_count,pending_files) VALUES('${deletion1}','${run1}','${att1}','${org}','${ws}','${request1}',1,1,1,'unsent','2026-12-17T00:00:00.000Z',0,0,0,0)`;

const settlementCases: TriggerCase[] = [
  { id: 'backend_retired_insert', probe: retired, expect: abort('settlement requires validated transaction') },
  {
    id: 'backend_retired_insert_phase',
    guards: { settlement: 'insert' },
    probe: retired,
    after: 'SELECT count(*) FROM backend_retired_runs',
    expect: abort('settlement requires validated transaction'),
    postgres: { expect: permit('1'), why: CALLBACK },
  },
  {
    id: 'backend_retired_insert_scope',
    guards: { settlement: 'insert' },
    probe: retired.replace(`"workspaceId":"${ws}"`, `"workspaceId":"${ids.ws2}"`),
    expect: abort('settlement requires validated transaction'),
  },
  { id: 'retention_funding_backend_retired_runs_insert', guards: { retention: 'reserve:epoch' }, probe: retired, expect: abort('outside retention reservation'), postgres: { expect: abort('settlement requires validated transaction'), why: ORDER } },
  { id: 'cleanup_ack_insert', probe: ack, expect: abort('cleanup ACK requires validated transaction') },
  {
    id: 'cleanup_ack_insert_phase',
    guards: { cleanup_ack: 'insert' },
    probe: ack,
    expect: abort('cleanup ACK requires validated transaction'),
    postgres: { expect: abort('cleanup ACK requires committed file custody'), why: CALLBACK },
  },
  { id: 'cleanup_control_file_insert', setup: [deferForeignKeys], probe: file, expect: abort('file progress requires cleanup control') },
  { id: 'cleanup_control_deletion', setup: [deferForeignKeys], probe: intent, expect: abort('deletion requires cleanup control') },
];

const gram = (term: string, entity = f2) =>
  `INSERT INTO history_name_grams(organization_id,workspace_id,kind,entity_id,term) VALUES('${org}','${ws}','folder','${entity}','${term}')`;
const noteGram = `INSERT INTO history_note_grams(organization_id,workspace_id,run_id,term) VALUES('${org}','${ws}','${run1}','abc')`;

const historyCases: TriggerCase[] = [
  { id: 'history_name_grams_insert_permit', probe: gram('zzz'), expect: permit() },
  { id: 'history_name_grams_term_check', probe: gram('zz'), expect: { outcome: 'check' } },
  { id: 'retention_funding_history_name_grams_insert', guards: { retention: 'apply:intents' }, probe: gram('zzz'), expect: abort('outside retention reservation') },
  { id: 'settlement_history_name_grams_insert', guards: { settlement: 'insert' }, probe: gram('zzz'), expect: abort('outside settlement ownership') },
  { id: 'history_name_progress_update_permit', probe: "UPDATE history_name_progress SET folder_after='x'", expect: permit() },
  { id: 'retention_funding_history_name_progress_update', guards: { retention: 'apply:intents' }, probe: "UPDATE history_name_progress SET folders_done=1", expect: abort('outside retention reservation') },
  { id: 'settlement_history_name_progress_delete', guards: { settlement: 'purge:runs' }, probe: 'DELETE FROM history_name_progress', expect: abort('outside settlement ownership') },
  {
    id: 'folders_history_delete',
    setup: [`DELETE FROM history_name_grams WHERE entity_id='${f2}'`, gram('zzz')],
    probe: deleteF2,
    after: `SELECT count(*) FROM history_name_grams WHERE entity_id='${f2}'`,
    expect: permit('0'),
  },
  { id: 'history_note_grams_insert_permit', setup: [deferForeignKeys], probe: noteGram, expect: permit() },
  { id: 'settlement_history_note_grams_insert', setup: [deferForeignKeys], guards: { settlement: 'insert' }, probe: noteGram, expect: abort('settlement original immutable') },
  { id: 'settlement_history_note_grams_update', setup: [deferForeignKeys, noteGram], guards: { settlement: 'insert' }, probe: "UPDATE history_note_grams SET term='abd'", expect: abort('settlement original immutable') },
  { id: 'settlement_history_note_grams_delete', setup: [deferForeignKeys, noteGram], guards: { settlement: 'purge:runs' }, probe: 'DELETE FROM history_note_grams', expect: abort('different settlement original') },
  {
    id: 'settlement_history_note_grams_delete_phase',
    setup: [deferForeignKeys, noteGram],
    guards: { settlement: 'purge:history_note_grams' },
    probe: 'DELETE FROM history_note_grams',
    expect: abort('different settlement original'),
    postgres: { expect: permit(), why: CALLBACK },
  },
  { id: 'history_note_grams_delete_permit', setup: [deferForeignKeys, noteGram], probe: 'DELETE FROM history_note_grams', expect: permit() },
];

export const triggerCasesC: readonly TriggerCase[] = [...slotCases, ...retentionCases, ...settlementCases, ...historyCases];

/**
 * Domain (c) triggers with no case yet: each needs a P4b row (runs, attempts, execution records,
 * events, allocations) or the evidence views of `domainCAfterB` before it refuses or admits on
 * Postgres. The coordinator adds them once P4b is merged.
 */
export const pendingAfterB: readonly string[] = [
  'output_payload_insert', 'output_payload_update', 'absence_execution_output_payloads_insert', 'absence_execution_output_payloads_update',
  'finalized_payload_update', 'output_payload_retained', 'output_slot_update', 'output_slot_retained', 'absence_execution_output_slots_insert',
  'absence_execution_output_slots_update', 'finalized_slot_insert', 'finalized_slot_update', 'output_source_insert', 'output_source_immutable',
  'output_source_retained', 'absence_execution_output_sources_insert', 'finalization_insert', 'finalization_apply', 'finalization_immutable',
  'finalization_retained', 'absence_execution_output_finalizations_insert', 'absence_proof_insert', 'absence_proof_update', 'absence_proof_delete',
  'absence_receipt_insert', 'absence_receipt_apply', 'absence_receipt_update', 'absence_receipt_delete', 'output_deletion_begin',
  'deletion_retired_insert', 'run_pin_removal_guard', 'retention_deletion_insert', 'output_deletion_intent_update', 'output_deletion_intent_retained',
  'output_deletion_file_insert', 'output_deletion_file_update', 'cleanup_control_file', 'output_deletion_progress', 'output_deletion_file_retained',
  'cleanup_control_insert', 'cleanup_control_charge', 'cleanup_control_immutable', 'cleanup_control_retained', 'cleanup_ack_immutable',
  'cleanup_ack_retained', 'backend_retired_update', 'backend_retired_delete', 'stopped_history_insert', 'stopped_history_update',
  'stopped_history_delete', 'source_stopped_history_insert', 'source_stopped_history_update', 'source_stopped_history_delete',
  'retention_epoch_update', 'retention_epoch_delete', 'retention_snapshot_update', 'retention_snapshot_delete', 'retention_progress_update',
  'retention_progress_delete', 'suites_history_delete', 'history_summary_capture',
];
