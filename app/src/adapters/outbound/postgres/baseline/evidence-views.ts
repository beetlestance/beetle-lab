import { byteLength, globMatch, jsonArrayLength, jsonNumber, jsonText, jsonType } from '../dialect.js';
import { jsonElements, jsonKey, jsonSame } from '../dialect-json.js';

/**
 * Domain (c), the closure evidence views. Each joins P4b's execution_records, runs, attempts,
 * event_cursors, event_closures and run_events, so they are part of `crossDomainSql`. SQLite's
 * boolean columns are 0/1 integers, which the application reads (`row.history_ready === 1`), so
 * each is cast with `::int`; the closure triggers compare them with `=1`.
 */
const snap = (path: string) => jsonText('e.snapshot_json', path);
const snapType = (path: string) => jsonType('e.snapshot_json', path);
const snapNumber = (path: string) => jsonNumber('e.snapshot_json', path);
const proof = (path: string) => jsonText('s.proof_json', path);
const pay = (path: string) => jsonText('p.canonical_json', path);
const STOP_REASONS = "('timeout','output_limit','artifact_incomplete','clock_integrity')";
const flag = (expression: string) => `(${expression})::int`;
const artifactSum = `coalesce((SELECT sum(${jsonNumber('elements.value', '$.bytes')}) FROM ${jsonElements('p.canonical_json', '$.result.artifacts')}),0)`;

const events = (column: string) => `(SELECT ${column} FROM run_events WHERE attempt_id=e.attempt_id AND generation=1`;
const eventsReady = flag(`(c.durable_through=s.final_agent_seq AND c.event_count=s.final_agent_seq
 AND c.ack_confirmed_through=s.final_agent_seq AND c.coverage='contiguous' AND c.blocked_reason IS NULL
 AND coalesce(${events('max(seq)')}),0)=s.final_agent_seq
 AND coalesce(${events('cumulative_bytes')} AND seq=s.final_agent_seq),0)=c.retained_bytes) OR EXISTS(SELECT 1 FROM event_closures z
 WHERE z.attempt_id=e.attempt_id AND z.generation=1 AND z.closed_through=s.final_agent_seq AND z.reason IS NOT DISTINCT FROM c.blocked_reason
 AND z.durable_through=c.durable_through AND c.event_count=c.durable_through
 AND (z.ack_confirmed_through=s.final_agent_seq OR z.reason='missing_receipt')
 AND coalesce(${events('max(seq)')}),0)=c.durable_through
 AND coalesce(${events('cumulative_bytes')} AND seq=c.durable_through),0)=c.retained_bytes)`);

/** The joins both views share, up to the closure table `closure` aliased `s`. */
const joins = (
  closure: string,
) => `FROM execution_records e JOIN runs r ON r.id=e.run_id AND r.organization_id=e.organization_id AND r.workspace_id=e.workspace_id
 JOIN attempts t ON t.id=e.attempt_id AND t.run_id=e.run_id AND t.organization_id=e.organization_id AND t.workspace_id=e.workspace_id
  AND t.intent_digest=e.intent_digest AND t.generation=1 AND t.foundation_owned=1 AND t.execution_intent_id=e.attempt_id
 JOIN attempt_output_allocations a ON a.attempt_id=e.attempt_id AND a.run_id=e.run_id
  AND a.organization_id=e.organization_id AND a.workspace_id=e.workspace_id
 JOIN ${closure} s ON s.attempt_id=e.attempt_id AND s.run_id=e.run_id
  AND s.organization_id=e.organization_id AND s.workspace_id=e.workspace_id AND s.intent_digest=e.intent_digest
  AND s.journal_authority=e.journal_authority AND s.generation=e.acknowledged_generation`;
const pending = `LEFT JOIN event_cursors c ON c.attempt_id=e.attempt_id AND c.generation=1
 WHERE e.acknowledged_generation=1 AND e.output_pending=1;`;

/** An admitted-then-exited run killed for memory, as the absence proof records it. */
const oom = `s.final_agent_seq>0 AND ${proof('$.admission.state')}='released' AND ${proof('$.admission.disposition')}='settled'
  AND ${snap('$.state')}='exited' AND ${snapType('$.exitEvidence.oomKilled')}='true'`;
const sameAdmission = ['state', 'disposition', 'reason']
  .map((key) => jsonSame('e.snapshot_json', `$.admission.${key}`, 's.proof_json', `$.admission.${key}`))
  .join(' AND ');

const absence = `
CREATE VIEW output_absence_evidence AS SELECT e.attempt_id,e.run_id,e.organization_id,e.workspace_id,
 e.intent_digest,e.journal_authority,e.acknowledged_generation AS generation,s.proof_digest,s.final_agent_seq,
 r.version+1 AS run_version,r.active_attempt_id,r.state AS previous_state,a.maximum_payload_bytes,
 ${snapNumber('$.lastSeq')} AS header_last_seq,
 ${flag(`${snap('$.state')}='exited' AND ${snapType('$.exitEvidence')}='object'`)} AS history_ready,
 coalesce(c.retained_bytes,0)+coalesce(${byteLength('p.canonical_json')},0)+coalesce(h.bytes,0) AS retained_payload_bytes,
 CASE WHEN ${oom} THEN 'errored' WHEN ${proof('$.reason')} IN ${STOP_REASONS} THEN 'errored'
  WHEN r.cancellation_requested=1 THEN 'cancelled' ELSE 'errored' END AS state,
 'inconclusive'::text AS outcome,'pending'::text AS validation_status,
 CASE WHEN ${oom} THEN 'memory_limit' WHEN ${proof('$.reason')} IN ${STOP_REASONS} THEN ${proof('$.reason')}
  WHEN r.cancellation_requested=1 THEN 'cancelled'
  ELSE coalesce(nullif(${proof('$.reason')},'cancelled'),'artifact_incomplete') END AS reason,
 ${flag(`e.execution_charged=0 AND ${byteLength('e.snapshot_json')}<=2048 AND ${snapType('$.result')} IS NULL
  AND ${sameAdmission} AND ${snapNumber('$.lastSeq')}=s.final_agent_seq`)} AS execution_ready,
 ${eventsReady} AS events_ready
 ${joins('execution_output_absences')}
 LEFT JOIN execution_output_payloads p ON p.attempt_id=e.attempt_id AND p.kind='result'
 LEFT JOIN execution_stopped_history h ON h.attempt_id=s.attempt_id AND h.proof_digest=s.proof_digest
 ${pending}
`;

const exit = (path: string) => snap(`$.exitEvidence.${path}`);
const exitNumber = (path: string) => snapNumber(`$.exitEvidence.${path}`);
const status = pay('$.result.execution.status');
const stopReason = `coalesce(${snap('$.systemStopReason')},CASE WHEN ${exit('reason')} IN ${STOP_REASONS} THEN ${exit('reason')} END)`;
const stopReady = `${snapType('$.systemStopReason')} IS NOT NULL AND ${snapNumber('$.lastSeq')} IS NOT DISTINCT FROM s.final_agent_seq`;
const cleanExit = `${exitNumber('exitCode')}=0 AND ${exitNumber('oomKilled')}=0 AND ${exit('reason')} IS NULL AND ${status}='completed'`;

/** A stop the agent gave itself (up to 3.6.0, when it shut down): no user cancelled, so it is not `cancelled`. */
const agentCancel = `${exit('reason')}='cancelled' OR ${status}='cancelled'`;

/** A file whose every copy was damaged: the run keeps the others and closes incomplete (schema 71). */
const damaged = `EXISTS(SELECT 1 FROM execution_output_slots d WHERE d.attempt_id=e.attempt_id
 AND ${jsonText('d.slot_json', '$.p')}='damaged')`;

const finalizationState = `CASE WHEN NOT (${stopReady}) THEN NULL
  WHEN ${exitNumber('oomKilled')}=1 THEN 'errored'
  WHEN ${stopReason} IS NOT NULL THEN CASE
   WHEN ${snapType('$.exitEvidence.exitCode')}='integer' AND ${exitNumber('oomKilled')}=0 THEN 'errored' ELSE NULL END
  WHEN r.cancellation_requested=1 THEN 'cancelled'
  WHEN ${snapType('$.exitEvidence.exitCode')} IS DISTINCT FROM 'integer'
   OR ${snapType('$.exitEvidence.oomKilled')} NOT IN ('true','false') OR ${snapType('$.exitEvidence.oomKilled')} IS NULL THEN NULL
  WHEN ${agentCancel} THEN 'errored'
  WHEN ${exitNumber('exitCode')}<>0 THEN 'errored'
  WHEN ${exit('reason')} IS NOT NULL AND ${exit('reason')}<>'cancelled' THEN 'errored'
  WHEN ${status} IN ('error','lost') AND ${pay('$.result.execution.reason')}<>'cancelled' THEN 'errored'
  WHEN ${cleanExit} THEN CASE WHEN ${damaged} THEN 'errored' ELSE 'finished' END ELSE NULL END`;
const finalizationReason = `CASE WHEN ${exitNumber('oomKilled')}=1 THEN 'memory_limit'
  WHEN ${stopReason} IS NOT NULL THEN ${stopReason}
  WHEN r.cancellation_requested=1 THEN 'cancelled'
  WHEN ${agentCancel} THEN 'artifact_incomplete'
  WHEN ${exitNumber('exitCode')}<>0 THEN CASE WHEN ${exit('reason')}<>'cancelled' THEN ${exit('reason')} ELSE 'engine_crash' END
  WHEN ${exit('reason')} IS NOT NULL AND ${exit('reason')}<>'cancelled' THEN ${exit('reason')}
  WHEN ${status}='lost' THEN 'execution_lost'
  WHEN ${status}='error' AND ${pay('$.result.execution.reason')}<>'cancelled' THEN ${pay('$.result.execution.reason')}
  WHEN ${damaged} THEN 'artifact_incomplete' ELSE NULL END`;

const slotArtifact = "(p.canonical_json)::json #> ARRAY['result','artifacts',x.ordinal::text]";
const slot = (path: string) => jsonText('x.slot_json', path);
const artifactsReady =
  flag(`(SELECT count(*) FROM execution_output_slots WHERE attempt_id=e.attempt_id)=${jsonArrayLength('p.canonical_json', '$.result.artifacts')}
  AND NOT EXISTS(SELECT 1 FROM execution_output_slots x WHERE x.attempt_id=e.attempt_id AND ${slot('$.p')} IS DISTINCT FROM 'damaged' AND (
   ${slot('$.p')} IS DISTINCT FROM 'published' OR ${slot('$.w')} IS NOT NULL
   OR ${jsonType('x.slot_json', '$.i')} IS DISTINCT FROM 'text' OR length(${slot('$.i')})<>64
   OR ${globMatch(slot('$.i'), '*[^0-9a-f]*')}
   OR ${jsonKey('x.slot_json', '$.o')} IS DISTINCT FROM ${jsonKey(slotArtifact, '$.bytes')}))`);

export const finalizationViewSql = `
CREATE VIEW output_finalization_evidence AS SELECT e.attempt_id,e.run_id,e.organization_id,e.workspace_id,
 e.intent_digest,e.journal_authority,e.acknowledged_generation AS generation,s.source_digest,s.manifest_digest,s.final_agent_seq,
 r.version+1 AS run_version,r.active_attempt_id,r.state AS previous_state,r.cancellation_requested,
 a.maximum_payload_bytes,${snapNumber('$.lastSeq')} AS header_last_seq,
 coalesce(c.retained_bytes,0)+${byteLength('p.canonical_json')}+${artifactSum}+coalesce(h.bytes,0) AS retained_payload_bytes,
 ${flag(`s.final_agent_seq>0 AND ${snap('$.state')}='exited' AND ${snapType('$.exitEvidence')}='object'
  AND ${pay('$.result.engineId')}='k6' AND ${pay('$.result.completeness')} IN ('partial','missing')
  AND NOT EXISTS(SELECT 1 FROM ${jsonElements('p.canonical_json', '$.result.artifacts')}
   WHERE ${jsonText('elements.value', '$.kind')} IN ('metric-windows','metric-index'))`)} AS history_ready,
 ${flag(stopReady)} AS stop_ready,
 ${finalizationState} AS state,
 CASE WHEN NOT ${damaged} AND r.cancellation_requested=0 AND ${stopReason} IS NULL AND ${cleanExit}
  THEN ${pay('$.result.outcome')} ELSE 'inconclusive' END AS outcome,
 CASE WHEN ${status}='completed' THEN 'passed'
  WHEN ${status}='error' AND ${pay('$.result.execution.reason')}='invalid_config' THEN 'failed' ELSE 'pending' END AS validation_status,
 ${finalizationReason} AS reason,
 ${flag(`e.execution_charged=0 AND ${byteLength('e.snapshot_json')}<=2048 AND ${snapType('$.result')} IS NULL
  AND ${snap('$.admission.state')}='released' AND ${snap('$.admission.disposition')}='settled'`)} AS execution_ready,
 ${eventsReady} AS events_ready,
 ${artifactsReady} AS artifacts_ready
 ${joins('execution_output_sources')}
 JOIN execution_output_payloads p ON p.attempt_id=e.attempt_id AND p.kind='manifest'
  AND ${pay('$.manifestDigest')}=s.manifest_digest
 LEFT JOIN execution_source_stopped_history h ON h.attempt_id=s.attempt_id AND h.source_digest=s.source_digest
 ${pending}
`;

export const evidenceViewsSql = absence + finalizationViewSql;
