import { heldCharge } from '../../sqlite/agents/charge.js';
import { byteLength, globMatch, jsonNumber, jsonText, jsonType, jsonValid } from '../dialect.js';
import { jsonKey } from '../dialect-json.js';
import { jsonString } from '../dialect-values.js';
import { refuse, row } from './common.js';
import { purgedOriginal } from './originals.js';

/**
 * Domain (b), execution: execution_records and attempt_output_allocations, the reservation a
 * delivery claims (execution_records has a foreign key to it, so it is built here, not with the
 * domain (c) output tables). absence_execution_update, execution_event_pending_retained,
 * finalized_execution and output_header_update read domain (c) tables and are in `after-c.ts`.
 */
const tables = `
CREATE TABLE execution_records (
 attempt_id text PRIMARY KEY, queue_order bigint NOT NULL, run_id text NOT NULL,
 organization_id text NOT NULL, workspace_id text NOT NULL, intent_digest text NOT NULL,
 execution_charged bigint NOT NULL DEFAULT 1 CHECK(execution_charged IN (0,1)),
 acknowledged_generation bigint CHECK(acknowledged_generation IS NULL OR acknowledged_generation=1),
 snapshot_json text CHECK(snapshot_json IS NULL OR (${jsonValid('snapshot_json')} AND ${byteLength('snapshot_json')}<=73728)),
 delivery_attempt_id text, delivery_possible bigint NOT NULL DEFAULT 1 CHECK(delivery_possible=1),
 output_attempt_id text NOT NULL CHECK(output_attempt_id=attempt_id),
 journal_authority text CHECK(journal_authority IS NULL OR (
  ${byteLength('journal_authority')}=36 AND length(journal_authority)=36 AND
  substr(journal_authority,9,1)='-' AND substr(journal_authority,14,1)='-' AND
  substr(journal_authority,19,1)='-' AND substr(journal_authority,24,1)='-' AND
  length(replace(journal_authority,'-',''))=32 AND ${globMatch("replace(journal_authority,'-','')", '*[^0-9a-f]*', true)})),
 event_pending bigint NOT NULL DEFAULT 1 CHECK(event_pending IN (0,1)),
 result_observed bigint NOT NULL DEFAULT 0 CHECK(result_observed IN (0,1)),
 output_pending bigint NOT NULL DEFAULT 1 CHECK(output_pending=1),
 host_json text CHECK(host_json IS NULL OR length(host_json) BETWEEN 2 AND 1024),
 CHECK(delivery_attempt_id IS NULL OR delivery_attempt_id=attempt_id),
 CHECK((acknowledged_generation IS NULL AND snapshot_json IS NULL AND delivery_attempt_id IS NOT NULL) OR
  (acknowledged_generation=1 AND snapshot_json IS NOT NULL)),
 UNIQUE(attempt_id,run_id,organization_id,workspace_id),
 FOREIGN KEY(attempt_id,queue_order) REFERENCES execution_intents(attempt_id,queue_order),
 FOREIGN KEY(attempt_id,run_id,organization_id,workspace_id,intent_digest)
 REFERENCES execution_intents(attempt_id,run_id,organization_id,workspace_id,intent_digest),
 FOREIGN KEY(delivery_attempt_id,delivery_possible) REFERENCES dispatch_outbox(attempt_id,possible_delivery) DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX execution_charged ON execution_records(queue_order) WHERE execution_charged=1;
CREATE UNIQUE INDEX execution_event_binding ON execution_records
 (attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,acknowledged_generation);
CREATE INDEX execution_event_pending ON execution_records(queue_order,attempt_id) WHERE acknowledged_generation=1 AND event_pending=1;
CREATE INDEX execution_output_pending ON execution_records(queue_order,attempt_id) WHERE acknowledged_generation=1 AND output_pending=1;
CREATE INDEX execution_unbound_authority ON execution_records(attempt_id) WHERE journal_authority IS NULL AND execution_charged=1;
CREATE INDEX execution_workspace_busy ON execution_records(organization_id,workspace_id) WHERE execution_charged=1;
CREATE TABLE attempt_output_allocations (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 maximum_payload_bytes bigint NOT NULL CHECK(maximum_payload_bytes BETWEEN 1 AND 9007199254740991),
 metadata_bytes bigint NOT NULL CHECK(metadata_bytes=65536),
 charged_bytes bigint NOT NULL CHECK(charged_bytes BETWEEN 1 AND 9007199254740991),
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 CHECK(maximum_payload_bytes<=9007199254740991-metadata_bytes AND charged_bytes=maximum_payload_bytes+metadata_bytes),
 FOREIGN KEY(attempt_id,run_id,organization_id,workspace_id)
 REFERENCES execution_records(attempt_id,run_id,organization_id,workspace_id) DEFERRABLE INITIALLY DEFERRED);
CREATE UNIQUE INDEX output_allocation_finalization_binding ON attempt_output_allocations(attempt_id,run_id,organization_id,workspace_id);
ALTER TABLE execution_records ADD FOREIGN KEY(output_attempt_id)
 REFERENCES attempt_output_allocations(attempt_id) DEFERRABLE INITIALLY DEFERRED;
`;

const S = 'NEW.snapshot_json';
const sameText = (path: string, column: string) => `${jsonText(S, path)} IS DISTINCT FROM NEW.${column}`;
const seqBounds = (path: string) =>
  `${jsonType(S, path)} IS DISTINCT FROM 'integer' OR ${jsonNumber(S, path)} NOT BETWEEN 0 AND 9007199254740991`;

/** Shared with step 63: the limit leaves a revoked agent's held executions out (decision 078). */
export const executionLimitFunctionSql = `CREATE OR REPLACE FUNCTION execution_record_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_records WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained execution record'); END IF;
 IF NEW.execution_charged<>1 OR NEW.snapshot_json IS NOT NULL OR NEW.acknowledged_generation IS NOT NULL
  OR NEW.delivery_attempt_id IS DISTINCT FROM NEW.attempt_id
  OR NOT EXISTS(SELECT 1 FROM dispatch_outbox WHERE attempt_id=NEW.attempt_id AND possible_delivery=0 AND execution_intent_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('invalid initial execution record'); END IF;
 IF (SELECT count(*) FROM execution_records e WHERE ${heldCharge('e')})>=64
 THEN PERFORM beetle_abort('execution ownership limit'); END IF;
 RETURN NEW; END $$;
`;

const recordFunctions = `
CREATE FUNCTION execution_first_ack() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM dispatch_outbox WHERE attempt_id=OLD.attempt_id AND intent_digest=OLD.intent_digest
  AND execution_intent_id=OLD.attempt_id AND possible_delivery=1 AND first_delivery_at IS NOT NULL)
 THEN PERFORM beetle_abort('ack requires prior possible delivery'); END IF;
 RETURN NEW; END $$;
${executionLimitFunctionSql}CREATE FUNCTION execution_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${jsonString(S, '$.protocolVersion')} IS DISTINCT FROM '1.0'
  OR ${sameText('$.attemptId', 'attempt_id')} OR ${sameText('$.organizationId', 'organization_id')}
  OR ${sameText('$.workspaceId', 'workspace_id')} OR ${sameText('$.intentDigest', 'intent_digest')}
  OR ${jsonNumber(S, '$.generation')} IS DISTINCT FROM 1 OR NEW.acknowledged_generation IS DISTINCT FROM 1
  OR ${seqBounds('$.lastSeq')} OR ${seqBounds('$.retainedStartSeq')}
  OR ${jsonString(S, '$.state')} NOT IN ('offered','admitted','preparing','running','stopping','collecting','exited','lost')
  OR ${jsonType(S, '$.state')} IS DISTINCT FROM 'text'
  OR ${jsonType(S, '$.cancelRequested')} NOT IN ('true','false') OR ${jsonType(S, '$.cancelRequested')} IS NULL
 THEN PERFORM beetle_abort('snapshot identity or bounds'); END IF;
 IF ${jsonType(S, '$.result')} IS NOT NULL AND (
  ${sameText('$.result.attemptId', 'attempt_id')} OR ${sameText('$.result.organizationId', 'organization_id')}
  OR ${sameText('$.result.workspaceId', 'workspace_id')} OR ${jsonNumber(S, '$.result.generation')} IS DISTINCT FROM 1)
 THEN PERFORM beetle_abort('result identity'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION output_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes+NEW.charged_bytes WHERE id=1;
 RETURN NULL; END $$;
CREATE FUNCTION output_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM attempt_output_allocations WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained output allocation'); END IF;
 IF NEW.version<>1 OR NOT EXISTS(SELECT 1 FROM execution_intents i
  WHERE i.attempt_id=NEW.attempt_id AND i.run_id=NEW.run_id AND i.organization_id=NEW.organization_id
  AND i.workspace_id=NEW.workspace_id AND i.output_bytes=NEW.maximum_payload_bytes)
 THEN PERFORM beetle_abort('invalid output allocation'); END IF;
 IF (SELECT charged_bytes FROM installation_storage_usage WHERE id=1)>9007199254740991-NEW.charged_bytes
 THEN PERFORM beetle_abort('unsafe output charge'); END IF;
 RETURN NEW; END $$;
`;

const admission = (doc: string, key: string) => jsonKey(doc, `$.admission.${key}`);
const finalAdmission =
  `${jsonString('OLD.snapshot_json', '$.admission.state')} IN ('released','rejected') AND (` +
  ['state', 'reason', 'disposition']
    .map((key) => `${admission('NEW.snapshot_json', key)} IS DISTINCT FROM ${admission('OLD.snapshot_json', key)}`)
    .join(' OR ') +
  ')';
const released =
  `(${jsonString(S, '$.admission.state')} IS NOT DISTINCT FROM 'released' AND ` +
  `${jsonString(S, '$.admission.disposition')} IN ('never_started','settled')) OR ` +
  `(${jsonString(S, '$.admission.state')} IS NOT DISTINCT FROM 'rejected' AND ` +
  `${jsonString(S, '$.admission.reason')} IN ('cancelled','staging_policy','unsupported_capability','unapproved_profile',` +
  `'below_manifest_minimum','per_run_ceiling','timeout_ceiling','impossible_request','controls_unavailable'))`;
const identity =
  'NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.queue_order IS DISTINCT FROM OLD.queue_order' +
  ' OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id' +
  ' OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.intent_digest IS DISTINCT FROM OLD.intent_digest' +
  ' OR NEW.output_attempt_id IS DISTINCT FROM OLD.output_attempt_id OR NEW.delivery_possible IS DISTINCT FROM OLD.delivery_possible' +
  ' OR (OLD.execution_charged=0 AND NEW.execution_charged<>0)' +
  ' OR (OLD.acknowledged_generation IS NOT NULL AND NEW.acknowledged_generation IS DISTINCT FROM OLD.acknowledged_generation)' +
  ' OR (OLD.delivery_attempt_id IS NULL AND NEW.delivery_attempt_id IS NOT NULL)';
const firstAck =
  '(OLD.snapshot_json IS NULL AND NEW.snapshot_json IS NOT NULL)' +
  ' OR (OLD.acknowledged_generation IS NULL AND NEW.acknowledged_generation IS NOT NULL)' +
  ' OR (OLD.delivery_attempt_id IS NOT NULL AND NEW.delivery_attempt_id IS NULL)';

const triggers =
  refuse(
    'execution_authority_immutable',
    'BEFORE UPDATE',
    'execution_records',
    'immutable delivery authority',
    'NEW.journal_authority IS DISTINCT FROM OLD.journal_authority OR OLD.journal_authority IS NULL',
  ) +
  refuse(
    'execution_authority_insert',
    'BEFORE INSERT',
    'execution_records',
    'new delivery requires journal authority',
    'NEW.journal_authority IS NULL',
  ) +
  refuse(
    'execution_event_pending_insert',
    'BEFORE INSERT',
    'execution_records',
    'new event obligation required',
    'NEW.event_pending IS DISTINCT FROM 1',
  ) +
  refuse(
    'execution_final_admission_immutable',
    'BEFORE UPDATE',
    'execution_records',
    'immutable final admission',
    finalAdmission,
  ) +
  row('execution_first_ack', 'BEFORE UPDATE', 'execution_records', 'execution_first_ack', firstAck) +
  refuse('execution_record_identity', 'BEFORE UPDATE', 'execution_records', 'immutable execution ownership', identity) +
  row('execution_record_insert', 'BEFORE INSERT', 'execution_records', 'execution_record_insert') +
  refuse(
    'execution_release',
    'BEFORE UPDATE',
    'execution_records',
    'execution release requires final admission',
    `NEW.execution_charged=0 AND (${released}) IS NOT TRUE`,
  ) +
  row(
    'execution_snapshot',
    'BEFORE UPDATE',
    'execution_records',
    'execution_snapshot',
    'NEW.snapshot_json IS NOT NULL',
  ) +
  refuse(
    'output_header_insert',
    'BEFORE INSERT',
    'execution_records',
    'new execution has no result observation',
    'NEW.result_observed<>0',
  ) +
  purgedOriginal('execution_records', 'execution_record_retained') +
  row('output_charge', 'AFTER INSERT', 'attempt_output_allocations', 'output_charge') +
  refuse('output_immutable', 'BEFORE UPDATE', 'attempt_output_allocations', 'immutable output allocation') +
  row('output_insert', 'BEFORE INSERT', 'attempt_output_allocations', 'output_insert') +
  purgedOriginal('attempt_output_allocations', 'output_retained');

export const executionSql = tables + recordFunctions + triggers;
