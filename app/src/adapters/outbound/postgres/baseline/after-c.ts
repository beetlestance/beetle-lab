import { byteLength, jsonNumber, jsonText, jsonType } from '../dialect.js';
import { asciiLower, boundedUniqueJson } from '../dialect-json.js';
import { jsonString } from '../dialect-values.js';
import type { TriggerTiming } from './common.js';
import { row } from './common.js';
import { TERMINAL } from './phases.js';

/**
 * Domain (b) triggers that read domain (c) tables (execution output, settlement and retention),
 * part of `crossDomainSql` in `baseline/index.ts`, created after the domain (c) files. runs'
 * history_summary_capture is in `after-b.ts`; the run_notes history folds are not created (the
 * application writes their grams, `postgres/history-grams.ts`).
 */
/** A trigger function that refuses with `message` when `condition` holds. */
function refusal(name: string, condition: string, message: string, result: 'NEW' | 'OLD' = 'NEW'): string {
  return `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${condition} THEN PERFORM beetle_abort('${message}'); END IF;
 RETURN ${result}; END $$;\n`;
}

/** `on` is the trigger's timing and table; `when` is a condition without subqueries. */
function guarded(
  name: string,
  on: readonly [TriggerTiming, string],
  condition: string,
  message: string,
  when?: string,
) {
  const [timing, table] = on;
  const result = timing.includes('DELETE') ? 'OLD' : 'NEW';
  return refusal(name, condition, message, result) + row(name, timing, table, name, when);
}

/** The one terminal write with no output receipt: revocation ending a run whose agent is never heard again. */
const REVOCATION_CLOSING = `NEW.state='errored' AND NEW.reason IS NOT DISTINCT FROM 'runtime_lost' AND EXISTS(
  SELECT 1 FROM execution_records e JOIN agents x ON x.journal_authority=e.journal_authority
  WHERE e.attempt_id=NEW.active_attempt_id AND x.revoked_at IS NOT NULL)`;
/** The run's terminal projection differs from receipt row `f` (finalization_run, absence_run_update). */
const projectionChanged = (receipts: string) => `EXISTS(SELECT 1 FROM ${receipts} f WHERE f.run_id=OLD.id AND (
  NEW.active_attempt_id IS DISTINCT FROM f.attempt_id OR NEW.version IS DISTINCT FROM f.run_version
  OR NEW.state IS DISTINCT FROM f.state OR NEW.outcome IS DISTINCT FROM f.outcome
  OR NEW.validation_status IS DISTINCT FROM f.validation_status OR NEW.reason IS DISTINCT FROM f.reason
  OR NEW.cancellation_requested IS DISTINCT FROM OLD.cancellation_requested))`;

/** A terminal run with custody facts in `facts` needs the matching receipt in `receipts`. */
const terminalWithoutReceipt = (facts: string, receipts: string) => `EXISTS(SELECT 1 FROM ${facts}
  WHERE run_id=NEW.id AND attempt_id=NEW.active_attempt_id)
  AND NOT EXISTS(SELECT 1 FROM ${receipts} WHERE run_id=NEW.id AND attempt_id=NEW.active_attempt_id
  AND run_version=NEW.version AND state=NEW.state AND outcome=NEW.outcome AND validation_status=NEW.validation_status
  AND reason IS NOT DISTINCT FROM NEW.reason)`;

const receipt = (name: string, facts: string, receipts: string, message: string) =>
  refusal(name, `${terminalWithoutReceipt(facts, receipts)} AND NOT (${REVOCATION_CLOSING})`, message).replace(
    'CREATE FUNCTION',
    'CREATE OR REPLACE FUNCTION',
  );
/** Step 63: revocation may end a run that has output facts and no receipt; the triggers stay. */
export const revocationTerminalSql =
  receipt(
    'source_terminal_run',
    'execution_output_sources',
    'execution_output_finalizations',
    'source terminal projection requires receipt',
  ) +
  receipt(
    'absence_terminal_run',
    'execution_output_absences',
    'execution_output_absence_finalizations',
    'absence terminal requires receipt',
  );

const epoch = `
CREATE FUNCTION beetle_retention_epoch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN UPDATE retention_workspace_epochs SET epoch=epoch+1
  WHERE workspace_id=OLD.workspace_id AND organization_id=OLD.organization_id;
 ELSE UPDATE retention_workspace_epochs SET epoch=epoch+1
  WHERE workspace_id=NEW.workspace_id AND organization_id=NEW.organization_id; END IF;
 RETURN NULL; END $$;
`;

const RUN_COLUMNS =
  'id,organization_id,workspace_id,suite_id,revision_id,active_attempt_id,version,state,outcome,' +
  'validation_status,cancellation_requested,reason,requested_at,snapshot_json';

const runs =
  guarded(
    'absence_run_update',
    ['BEFORE UPDATE', 'runs'],
    projectionChanged('execution_output_absence_finalizations'),
    'immutable absence projection',
  ) +
  guarded(
    'absence_terminal_run',
    ['BEFORE UPDATE', 'runs'],
    `${terminalWithoutReceipt('execution_output_absences', 'execution_output_absence_finalizations')} AND NOT (${REVOCATION_CLOSING})`,
    'absence terminal requires receipt',
    `NEW.state IN ${TERMINAL}`,
  ) +
  guarded(
    'finalization_run',
    ['BEFORE UPDATE', 'runs'],
    projectionChanged('execution_output_finalizations'),
    'immutable terminal projection',
  ) +
  guarded(
    'source_terminal_run',
    ['BEFORE UPDATE', 'runs'],
    `${terminalWithoutReceipt('execution_output_sources', 'execution_output_finalizations')} AND NOT (${REVOCATION_CLOSING})`,
    'source terminal projection requires receipt',
    `NEW.state IN ${TERMINAL}`,
  ) +
  guarded(
    'runs_retired_insert',
    ['BEFORE INSERT', 'runs'],
    `EXISTS(SELECT 1 FROM backend_retired_runs WHERE ${asciiLower('run_id')}=${asciiLower('NEW.id')})`,
    'retired run',
  ) +
  row('retention_run_delete', 'AFTER DELETE', 'runs', 'beetle_retention_epoch') +
  row('retention_run_insert', 'AFTER INSERT', 'runs', 'beetle_retention_epoch') +
  row('retention_run_update', `AFTER UPDATE OF ${RUN_COLUMNS}`, 'runs', 'beetle_retention_epoch') +
  row('run_pin_epoch_delete', 'AFTER DELETE', 'run_pins', 'beetle_retention_epoch') +
  row('run_pin_epoch_insert', 'AFTER INSERT', 'run_pins', 'beetle_retention_epoch');

const runPinInsert = `
CREATE FUNCTION run_pin_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF beetle_guard('retention') IS NOT NULL OR EXISTS(SELECT 1 FROM workspaces w WHERE w.id=NEW.workspace_id
  AND w.organization_id=NEW.organization_id AND w.retired<>0)
 THEN PERFORM beetle_abort('run pin outside public mutation'); END IF;
 IF NOT EXISTS(SELECT 1 FROM runs r WHERE r.id=NEW.run_id AND r.organization_id=NEW.organization_id
  AND r.workspace_id=NEW.workspace_id AND r.state IN ${TERMINAL} AND r.outcome<>'pending')
 THEN PERFORM beetle_abort('run pin requires terminal run'); END IF;
 IF EXISTS(SELECT 1 FROM output_deletion_intents WHERE run_id=NEW.run_id)
 THEN PERFORM beetle_abort('run pin after removal admission'); END IF;
 IF (SELECT count(*) FROM (SELECT 1 FROM run_pins WHERE organization_id=NEW.organization_id
  AND workspace_id=NEW.workspace_id LIMIT 256) pins)>=256
 THEN PERFORM beetle_abort('run pin limit'); END IF;
 RETURN NEW; END $$;
${row('run_pin_insert', 'BEFORE INSERT', 'run_pins', 'run_pin_insert')}`;

const C = 'NEW.canonical_json';
const runEventInsert = `
CREATE FUNCTION run_event_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM run_events WHERE attempt_id=NEW.attempt_id AND generation=NEW.generation AND seq=NEW.seq)
 THEN PERFORM beetle_abort('retained event record'); END IF;
 IF NOT EXISTS(SELECT 1 FROM event_cursors c JOIN attempt_output_allocations a ON a.attempt_id=c.attempt_id
  WHERE c.attempt_id=NEW.attempt_id AND c.generation=NEW.generation AND c.blocked_reason IS NULL
  AND c.event_count<65536 AND NEW.seq=c.event_count+1
  AND NEW.cumulative_bytes=c.retained_bytes+NEW.charged_bytes
  AND NEW.cumulative_bytes<=least(a.maximum_payload_bytes
   -coalesce((SELECT body_bytes+artifact_bytes FROM execution_output_charges WHERE attempt_id=NEW.attempt_id),0),67108864)
  AND ${jsonType(C, '$')}='object' AND ${jsonType(C, '$.seq')}='integer'
  AND ${jsonNumber(C, '$.seq')}=NEW.seq AND ${jsonNumber(C, '$.generation')}=NEW.generation
  AND ${jsonText(C, '$.attemptId')}=c.attempt_id AND ${jsonText(C, '$.organizationId')}=c.organization_id
  AND ${jsonText(C, '$.workspaceId')}=c.workspace_id)
 THEN PERFORM beetle_abort('event append requires contiguous owned allowance'); END IF;
 RETURN NEW; END $$;
${row('run_event_insert', 'BEFORE INSERT', 'run_events', 'run_event_insert')}`;

const hasAttempt = (table: string, key = 'NEW.attempt_id') => `EXISTS(SELECT 1 FROM ${table} WHERE attempt_id=${key})`;
const ABSENCE_RECEIPTS = 'execution_output_absence_finalizations';
const FINALIZATIONS = 'execution_output_finalizations';

const events =
  guarded(
    'absence_event_end',
    ['BEFORE INSERT', 'run_events'],
    'EXISTS(SELECT 1 FROM execution_output_absences WHERE attempt_id=NEW.attempt_id AND NEW.seq>final_agent_seq)',
    'absence event end',
  ) +
  guarded(
    'absence_run_events_insert',
    ['BEFORE INSERT', 'run_events'],
    hasAttempt(ABSENCE_RECEIPTS),
    'closed absence custody',
  ) +
  guarded(
    'finalized_event_insert',
    ['BEFORE INSERT', 'run_events'],
    hasAttempt(FINALIZATIONS),
    'finalized event custody',
  ) +
  guarded(
    'output_event_end',
    ['BEFORE INSERT', 'run_events'],
    'EXISTS(SELECT 1 FROM execution_output_sources WHERE attempt_id=NEW.attempt_id AND NEW.seq>final_agent_seq)',
    'immutable output event end',
  ) +
  guarded(
    'absence_event_cursors_insert',
    ['BEFORE INSERT', 'event_cursors'],
    hasAttempt(ABSENCE_RECEIPTS),
    'closed absence custody',
  ) +
  guarded(
    'absence_event_cursors_update',
    ['BEFORE UPDATE', 'event_cursors'],
    hasAttempt(ABSENCE_RECEIPTS),
    'closed absence custody',
  ) +
  guarded(
    'finalized_cursor_insert',
    ['BEFORE INSERT', 'event_cursors'],
    hasAttempt(FINALIZATIONS),
    'finalized event custody',
  ) +
  guarded(
    'finalized_cursor_update',
    ['BEFORE UPDATE', 'event_cursors'],
    hasAttempt(FINALIZATIONS),
    'finalized event custody',
  ) +
  guarded(
    'event_closure_insert',
    ['BEFORE INSERT', 'event_closures'],
    `NEW.ack_confirmed_through<>0 OR NOT EXISTS(SELECT 1 FROM event_cursors c
  JOIN execution_records e ON e.attempt_id=c.attempt_id AND e.acknowledged_generation=c.generation
  WHERE c.attempt_id=NEW.attempt_id AND c.generation=NEW.generation AND c.blocked_reason=NEW.reason
  AND c.durable_through=NEW.durable_through AND c.event_count=NEW.durable_through AND e.event_pending=1
  AND (EXISTS(SELECT 1 FROM execution_output_sources s WHERE s.attempt_id=c.attempt_id AND s.final_agent_seq=NEW.closed_through)
  OR EXISTS(SELECT 1 FROM execution_output_absences s WHERE s.attempt_id=c.attempt_id AND s.final_agent_seq=NEW.closed_through)))`,
    'event closure requires a blocked log and its final sequence',
  ) +
  guarded(
    'event_closure_update',
    ['BEFORE UPDATE', 'event_closures'],
    `NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.generation IS DISTINCT FROM OLD.generation
  OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.durable_through IS DISTINCT FROM OLD.durable_through
  OR NEW.closed_through IS DISTINCT FROM OLD.closed_through OR NEW.ack_confirmed_through<OLD.ack_confirmed_through
  OR ${hasAttempt(FINALIZATIONS, 'OLD.attempt_id')} OR ${hasAttempt(ABSENCE_RECEIPTS, 'OLD.attempt_id')}`,
    'immutable event closure',
  );

const retired = (column: string, key: string) =>
  `EXISTS(SELECT 1 FROM backend_retired_runs WHERE ${asciiLower(column)}=${asciiLower(key)})`;
const evidenceChanged =
  'NEW.snapshot_json IS DISTINCT FROM OLD.snapshot_json OR NEW.result_observed IS DISTINCT FROM OLD.result_observed' +
  ' OR NEW.journal_authority IS DISTINCT FROM OLD.journal_authority OR NEW.execution_charged IS DISTINCT FROM OLD.execution_charged';

const dispatch =
  guarded(
    'cleanup_control_delivery',
    ['BEFORE UPDATE OF possible_delivery', 'dispatch_outbox'],
    'NOT EXISTS(SELECT 1 FROM backend_cleanup_controls WHERE attempt_id=NEW.attempt_id AND policy_version=1)',
    'delivery requires cleanup control',
    'OLD.possible_delivery=0 AND NEW.possible_delivery=1',
  ) +
  guarded(
    'attempts_retired_insert',
    ['BEFORE INSERT', 'attempts'],
    `${retired('attempt_id', 'NEW.id')} OR ${retired('run_id', 'NEW.run_id')}`,
    'retired attempt',
  ) +
  guarded(
    'order_retired_insert',
    ['BEFORE INSERT', 'execution_orders'],
    retired('attempt_id', 'NEW.attempt_id'),
    'retired execution order',
  ) +
  guarded(
    'export_attempt_retired_insert',
    ['BEFORE INSERT', 'export_jobs'],
    retired('attempt_id', 'NEW.attempt_id'),
    'retired performance original',
  ) +
  guarded(
    'absence_execution_update',
    ['BEFORE UPDATE', 'execution_records'],
    hasAttempt(ABSENCE_RECEIPTS),
    'finalized absence evidence',
    evidenceChanged,
  ) +
  guarded(
    'finalized_execution',
    ['BEFORE UPDATE', 'execution_records'],
    hasAttempt(FINALIZATIONS),
    'finalized execution evidence',
    evidenceChanged,
  ) +
  guarded(
    'execution_event_pending_retained',
    ['BEFORE UPDATE OF event_pending', 'execution_records'],
    `NOT (OLD.event_pending=1 AND NEW.event_pending=0 AND (${hasAttempt(FINALIZATIONS)} OR ${hasAttempt(ABSENCE_RECEIPTS)}))`,
    'event closure requires finalization authority',
    'NEW.event_pending IS DISTINCT FROM OLD.event_pending',
  );

const S = 'NEW.snapshot_json';
const O = 'OLD.snapshot_json';
const HEADER_KEYS =
  "('protocolVersion','organizationId','workspaceId','attemptId','generation','intentDigest','state','phase','lastSeq'," +
  "'retainedStartSeq','cancelRequested','admissionWait','systemStopReason','exitEvidence','admission')";
// SQLite migrations 045, 055 (decision 066: `cpu_unavailable`) and 064 (`engine_image_missing`).
const WAITS =
  "('capacity_unknown','clock_rollback','concurrency','isolated','earlier_attempt','retention_capacity'," +
  "'budget_unavailable','output_unavailable','staging_unavailable','disk_unavailable','host_busy','cpu_unavailable'," +
  "'engine_image_missing')";

const outputHeaderFunction = `
CREATE FUNCTION output_header_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${S} IS NOT NULL AND NOT ${boundedUniqueJson(S, '2048')}
 THEN PERFORM beetle_abort('invalid bounded unique header JSON'); END IF;
 IF ${jsonType(S, '$.systemStopReason')} IS NOT NULL AND (${jsonString(S, '$.admission.state')} IS DISTINCT FROM 'released'
  OR ${jsonString(S, '$.admission.disposition')} IS DISTINCT FROM 'settled')
 THEN PERFORM beetle_abort('system stop evidence requires settled delivery'); END IF;
 IF ${jsonType(S, '$.systemStopReason')} NOT IN ('null') AND (${jsonType(S, '$.cancelRequested')} IS DISTINCT FROM 'true'
  OR ${jsonType(S, '$.systemStopReason')} IS DISTINCT FROM 'text'
  OR ${jsonString(S, '$.systemStopReason')} NOT IN ('timeout','output_limit','artifact_incomplete','clock_integrity'))
 THEN PERFORM beetle_abort('invalid system stop evidence'); END IF;
 IF ${jsonType(O, '$.systemStopReason')} IS NOT NULL AND (
  ${jsonType(S, '$.systemStopReason')} IS DISTINCT FROM ${jsonType(O, '$.systemStopReason')}
  OR ${jsonText(S, '$.systemStopReason')} IS DISTINCT FROM ${jsonText(O, '$.systemStopReason')}
  OR ${jsonNumber(S, '$.lastSeq')} IS DISTINCT FROM ${jsonNumber(O, '$.lastSeq')})
 THEN PERFORM beetle_abort('immutable system stop evidence'); END IF;
 IF ${jsonType(S, '$.admissionWait')} IS NOT NULL AND (${jsonType(S, '$.admissionWait')} IS DISTINCT FROM 'text'
  OR ${jsonString(S, '$.admissionWait')} NOT IN ${WAITS} OR ${jsonString(S, '$.state')} IS DISTINCT FROM 'offered')
 THEN PERFORM beetle_abort('invalid advisory admission wait'); END IF;
 IF NEW.result_observed<OLD.result_observed THEN PERFORM beetle_abort('monotonic result observation'); END IF;
 IF ${S} IS NOT NULL AND (${byteLength(S)}>2048 OR ${jsonType(S, '$.result')} IS NOT NULL
  OR (json_typeof(${S}::json)='object' AND EXISTS(SELECT 1 FROM json_each(${S}::json) WHERE key NOT IN ${HEADER_KEYS})))
 THEN PERFORM beetle_abort('bounded result-free header'); END IF;
 IF NEW.result_observed=1 AND (${S} IS NULL OR NOT EXISTS(SELECT 1 FROM execution_output_payloads p WHERE p.attempt_id=NEW.attempt_id))
 THEN PERFORM beetle_abort('observed result requires carrier'); END IF;
 RETURN NEW; END $$;`;
const outputHeader = `${outputHeaderFunction}
${row('output_header_update', 'BEFORE UPDATE', 'execution_records', 'output_header_update')}`;
/** Migration step 64: the header function with today's waits; its trigger already exists. */
export const outputHeaderFunctionReplaceSql = outputHeaderFunction.replace(
  'CREATE FUNCTION',
  'CREATE OR REPLACE FUNCTION',
);

/** Migration step 55, frozen: the same function before `engine_image_missing`. */
export const outputHeaderCpuWaitSql = outputHeaderFunctionReplaceSql.replace(",'engine_image_missing'", '');

/** The domain (b) triggers on domain (c) tables, to run after the domain (c) files. */
export const domainBAfterCSql = epoch + runs + runPinInsert + runEventInsert + events + dispatch + outputHeader;
