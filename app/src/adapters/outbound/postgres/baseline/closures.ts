import { globMatch, jsonNumber, jsonText, jsonType } from '../dialect.js';
import { absenceDigest, boundedUniqueJson, jsonMembers } from '../dialect-json.js';
import { refuse, row } from './common.js';
import { originalFences, retainedOriginal } from './phases.js';

/**
 * Domain (c), output closures: the source closure of a finished attempt and its finalization, or
 * the absence proof and its receipt. Finalizations read the `output_finalization_evidence` and
 * `output_absence_evidence` views, which join P4b's tables and so are created by `domainCAfterB`;
 * so are the FKs from sources and absences to execution_records.
 *
 * absence_proof_insert compared `output_absence_digest(proof_json)`, a bounded canonical-codec
 * callback, with the digest. Postgres keeps its portable half, the SHA-256 of the bounded text
 * (`absenceDigest`); the application checks the codec first (`admitAbsenceProof`).
 */
const hex64 = (column: string) => `length(${column})=64 AND ${globMatch(column, '*[^0-9a-f]*', true)}`;
const binding = 'attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation';

const tables = `
CREATE TABLE execution_output_sources (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 intent_digest text NOT NULL, journal_authority text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 version bigint NOT NULL CHECK(version=1), source_digest text NOT NULL CHECK((${hex64('source_digest')})),
 manifest_digest text NOT NULL CHECK((${hex64('manifest_digest')})),
 final_agent_seq bigint NOT NULL CHECK(final_agent_seq BETWEEN 0 AND 9007199254740991), closure_json text NOT NULL);
CREATE UNIQUE INDEX output_source_finalization_binding ON execution_output_sources
 (${binding},source_digest,manifest_digest,final_agent_seq);
ALTER TABLE execution_output_slots ADD FOREIGN KEY(attempt_id) REFERENCES execution_output_sources(attempt_id);
CREATE TABLE execution_output_finalizations (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 intent_digest text NOT NULL, journal_authority text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 source_digest text NOT NULL, manifest_digest text NOT NULL, final_agent_seq bigint NOT NULL CHECK(final_agent_seq BETWEEN 0 AND 9007199254740991),
 retained_payload_bytes bigint NOT NULL CHECK(retained_payload_bytes BETWEEN 0 AND 9007199254740991),
 refunded_bytes bigint NOT NULL CHECK(refunded_bytes BETWEEN 0 AND 9007199254740991),
 run_version bigint NOT NULL CHECK(run_version BETWEEN 2 AND 9007199254740991),
 state text NOT NULL CHECK(state IN ('finished','cancelled','errored')),
 outcome text NOT NULL CHECK(outcome IN ('passed','failed','inconclusive')),
 validation_status text NOT NULL CHECK(validation_status IN ('pending','passed','failed')), reason text,
 FOREIGN KEY(${binding},source_digest,manifest_digest,final_agent_seq)
 REFERENCES execution_output_sources(${binding},source_digest,manifest_digest,final_agent_seq));
CREATE INDEX finalization_run_binding ON execution_output_finalizations(run_id,attempt_id);
CREATE TABLE execution_output_absences (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 intent_digest text NOT NULL, journal_authority text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 proof_digest text NOT NULL CHECK(${hex64('proof_digest')}),
 final_agent_seq bigint NOT NULL CHECK(final_agent_seq BETWEEN 0 AND 9007199254740991),
 proof_json text NOT NULL CHECK(octet_length(proof_json) BETWEEN 1 AND 2048),
 UNIQUE(${binding},proof_digest,final_agent_seq));
CREATE TABLE execution_output_absence_finalizations (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 intent_digest text NOT NULL, journal_authority text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 proof_digest text NOT NULL, final_agent_seq bigint NOT NULL CHECK(final_agent_seq BETWEEN 0 AND 9007199254740991),
 retained_payload_bytes bigint NOT NULL CHECK(retained_payload_bytes BETWEEN 0 AND 9007199254740991),
 refunded_bytes bigint NOT NULL CHECK(refunded_bytes BETWEEN 0 AND 9007199254740991),
 run_version bigint NOT NULL CHECK(run_version BETWEEN 2 AND 9007199254740991),
 state text NOT NULL CHECK(state IN ('cancelled','errored')), outcome text NOT NULL CHECK(outcome='inconclusive'),
 validation_status text NOT NULL CHECK(validation_status='pending'), reason text NOT NULL,
 FOREIGN KEY(${binding},proof_digest,final_agent_seq) REFERENCES execution_output_absences(${binding},proof_digest,final_agent_seq));
CREATE INDEX absence_finalization_run ON execution_output_absence_finalizations(run_id,attempt_id);
`;

const c = (path: string) => jsonText('NEW.closure_json', `$.${path}`);
const cn = (path: string) => jsonNumber('NEW.closure_json', `$.${path}`);
const ct = (path: string) => jsonType('NEW.closure_json', `$.${path}`);
const members = (path?: string) => jsonMembers('NEW.closure_json', path ? `$.${path}` : '$');
const keys = (path: string | undefined, names: string) =>
  `(SELECT count(*) FROM ${members(path)})<>${names.split(',').length} OR EXISTS(SELECT 1 FROM ${members(path)} WHERE key NOT IN (${names
    .split(',')
    .map((k) => `'${k}'`)
    .join(',')}))`;
const eventEnd = (column: string) =>
  `coalesce((SELECT max(seq) FROM run_events WHERE attempt_id=NEW.attempt_id),0)>NEW.${column}`;

const sourceFunctions = `
CREATE FUNCTION output_source_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT ${boundedUniqueJson('NEW.closure_json', '2048')} THEN PERFORM beetle_abort('invalid output closure'); END IF;
 IF EXISTS(SELECT 1 FROM execution_output_sources WHERE attempt_id=NEW.attempt_id) OR ${jsonType('NEW.closure_json', '$')} IS DISTINCT FROM 'object'
  OR ${keys(undefined, 'version,receipt,finalAgentSeq')}
  OR ${ct('version')} IS DISTINCT FROM 'integer' OR ${cn('version')} IS DISTINCT FROM 1
  OR ${ct('finalAgentSeq')} IS DISTINCT FROM 'integer' OR ${cn('finalAgentSeq')} IS DISTINCT FROM NEW.final_agent_seq
  OR ${ct('receipt')} IS DISTINCT FROM 'object' OR ${keys('receipt', 'version,key,journalAuthority,manifestDigest,sourceDigest')}
 THEN PERFORM beetle_abort('closed output closure'); END IF;
 IF ${cn('receipt.version')} IS DISTINCT FROM 1 OR ${ct('receipt.version')} IS DISTINCT FROM 'integer'
  OR ${c('receipt.journalAuthority')} IS DISTINCT FROM NEW.journal_authority OR ${c('receipt.manifestDigest')} IS DISTINCT FROM NEW.manifest_digest
  OR ${c('receipt.sourceDigest')} IS DISTINCT FROM NEW.source_digest OR ${ct('receipt.key')} IS DISTINCT FROM 'object'
  OR (SELECT count(*) FROM ${members('receipt.key')})<>4
  OR ${c('receipt.key.organizationId')} IS DISTINCT FROM NEW.organization_id OR ${c('receipt.key.workspaceId')} IS DISTINCT FROM NEW.workspace_id
  OR ${c('receipt.key.attemptId')} IS DISTINCT FROM NEW.attempt_id
  OR ${ct('receipt.key.generation')} IS DISTINCT FROM 'integer' OR ${cn('receipt.key.generation')} IS DISTINCT FROM 1
 THEN PERFORM beetle_abort('closure binding'); END IF;
 IF NOT EXISTS(SELECT 1 FROM execution_output_payloads p WHERE p.attempt_id=NEW.attempt_id AND p.kind='manifest'
  AND ${jsonText('p.canonical_json', '$.manifestDigest')}=NEW.manifest_digest)
  OR coalesce((SELECT durable_through FROM event_cursors WHERE attempt_id=NEW.attempt_id),0)>NEW.final_agent_seq
  OR ${eventEnd('final_agent_seq')}
 THEN PERFORM beetle_abort('output source requires carrier and event end'); END IF;
 RETURN NEW; END $$;
`;

/** The receipt columns each evidence view must report exactly as the new row writes them. */
const exact = (columns: string) =>
  `v.attempt_id=NEW.attempt_id AND ${columns
    .split(',')
    .map((col) => `v.${col} IS NOT DISTINCT FROM NEW.${col}`)
    .join(' AND ')}`;
const receipt = 'final_agent_seq,retained_payload_bytes,run_version,state,outcome,validation_status,reason';
const live =
  "v.active_attempt_id=NEW.attempt_id AND v.previous_state IN ('queued','dispatching','active','finalizing')";
const refund =
  'v.maximum_payload_bytes-NEW.retained_payload_bytes=NEW.refunded_bytes AND (SELECT charged_bytes FROM installation_storage_usage WHERE id=1)>=NEW.refunded_bytes';
const apply = `
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes-NEW.refunded_bytes WHERE id=1;
 UPDATE runs SET version=NEW.run_version,state=NEW.state,outcome=NEW.outcome,
  validation_status=NEW.validation_status,reason=NEW.reason WHERE id=NEW.run_id;
 UPDATE execution_records SET event_pending=0 WHERE attempt_id=NEW.attempt_id;`;

const proofBinding = [
  ['organizationId', 'organization_id'],
  ['workspaceId', 'workspace_id'],
  ['attemptId', 'attempt_id'],
  ['intentDigest', 'intent_digest'],
  ['journalAuthority', 'journal_authority'],
]
  .map(([path, column]) => `${jsonText('NEW.proof_json', `$.${path}`)} IS NOT DISTINCT FROM NEW.${column}`)
  .join(' AND ');

const closureFunctions = `
CREATE FUNCTION closure_apply() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN${apply}
 RETURN NULL; END $$;
CREATE FUNCTION finalization_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_finalizations WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained output finalization'); END IF;
 IF NOT EXISTS(SELECT 1 FROM output_finalization_evidence v WHERE ${exact(`${binding},source_digest,manifest_digest,${receipt}`)}
  AND ${live} AND v.header_last_seq<=v.final_agent_seq AND v.execution_ready=1 AND v.events_ready=1 AND v.artifacts_ready=1 AND ${refund})
 THEN PERFORM beetle_abort('finalization requires exact settled custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION absence_proof_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_absences WHERE attempt_id=NEW.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_sources WHERE attempt_id=NEW.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_finalizations WHERE attempt_id=NEW.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_slots WHERE attempt_id=NEW.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_payloads WHERE attempt_id=NEW.attempt_id AND kind<>'result')
 THEN PERFORM beetle_abort('absence excludes source custody'); END IF;
 IF ${absenceDigest('NEW.proof_json')} IS DISTINCT FROM NEW.proof_digest
  OR NOT (${proofBinding})
  OR ${jsonNumber('NEW.proof_json', '$.generation')} IS DISTINCT FROM NEW.generation
  OR ${jsonNumber('NEW.proof_json', '$.finalAgentSeq')} IS DISTINCT FROM NEW.final_agent_seq OR ${eventEnd('final_agent_seq')}
 THEN PERFORM beetle_abort('exact canonical absence required'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION absence_receipt_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM execution_output_absence_finalizations WHERE attempt_id=NEW.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_finalizations WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained absence receipt'); END IF;
 IF NOT EXISTS(SELECT 1 FROM output_absence_evidence v WHERE ${exact(`${binding},proof_digest,${receipt}`)}
  AND ${live} AND v.header_last_seq=v.final_agent_seq AND v.execution_ready=1 AND v.events_ready=1
  AND v.retained_payload_bytes<=v.maximum_payload_bytes AND ${refund})
 THEN PERFORM beetle_abort('absence requires exact settled custody'); END IF;
 RETURN NEW; END $$;
`;

const SOURCES = 'execution_output_sources';
const FINALIZATIONS = 'execution_output_finalizations';
const ABSENCES = 'execution_output_absences';
const RECEIPTS = 'execution_output_absence_finalizations';

/** `absence_custody` is created by `outputs.ts`; both apply triggers share one body in SQLite too. */
const triggers =
  row('absence_execution_output_sources_insert', 'BEFORE INSERT', SOURCES, 'absence_custody') +
  refuse('output_source_immutable', 'BEFORE UPDATE', SOURCES, 'immutable output source') +
  row('output_source_insert', 'BEFORE INSERT', SOURCES, 'output_source_insert') +
  retainedOriginal('output_source_retained', SOURCES) +
  originalFences(SOURCES) +
  row('absence_execution_output_finalizations_insert', 'BEFORE INSERT', FINALIZATIONS, 'absence_custody') +
  row('finalization_apply', 'AFTER INSERT', FINALIZATIONS, 'closure_apply') +
  refuse('finalization_immutable', 'BEFORE UPDATE', FINALIZATIONS, 'immutable output finalization') +
  row('finalization_insert', 'BEFORE INSERT', FINALIZATIONS, 'finalization_insert') +
  retainedOriginal('finalization_retained', FINALIZATIONS) +
  originalFences(FINALIZATIONS) +
  retainedOriginal('absence_proof_delete', ABSENCES) +
  row('absence_proof_insert', 'BEFORE INSERT', ABSENCES, 'absence_proof_insert') +
  refuse('absence_proof_update', 'BEFORE UPDATE', ABSENCES, 'immutable absence') +
  originalFences(ABSENCES) +
  row('absence_receipt_apply', 'AFTER INSERT', RECEIPTS, 'closure_apply') +
  retainedOriginal('absence_receipt_delete', RECEIPTS) +
  row('absence_receipt_insert', 'BEFORE INSERT', RECEIPTS, 'absence_receipt_insert') +
  refuse('absence_receipt_update', 'BEFORE UPDATE', RECEIPTS, 'immutable absence receipt') +
  originalFences(RECEIPTS);

export const closuresSql = tables + sourceFunctions + closureFunctions + triggers;
