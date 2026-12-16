import { byteLength, globMatch, jsonArrayLength, jsonNumber, jsonText, jsonType, jsonValid } from '../dialect.js';
import { jsonComparable, jsonElements, jsonString } from '../dialect-values.js';
import { frameFences, refuse, row } from './common.js';

/**
 * Domain (b), export custody: export_originals, export_input_pins, export_sources,
 * export_artifacts and export_absences, plus export_input_retained, the domain (a) input_blobs
 * trigger that P4a deferred until export_input_pins existed.
 *
 * export_absences: SQLite's CHECK called `output_absence_digest(proof_json)`, which also verifies
 * the canonical codec. Postgres keeps the digest comparison (sha256 of the text, as
 * `sqlite/output-absence/values.ts` describes); the application keeps the codec check.
 */
const hex = (column: string) => `length(${column})=64 AND ${globMatch(column, '*[^0-9a-f]*', true)}`;

const tables = `
CREATE TABLE export_originals (
 export_id text PRIMARY KEY, assignment_digest text NOT NULL,
 assignment_json text NOT NULL CHECK(${jsonValid('assignment_json')} AND ${byteLength('assignment_json')} BETWEEN 1 AND 2105344),
 profile_json text NOT NULL CHECK(${jsonValid('profile_json')} AND ${byteLength('profile_json')} BETWEEN 1 AND 32768),
 FOREIGN KEY(export_id,assignment_digest) REFERENCES export_jobs(id,assignment_digest));
ALTER TABLE export_jobs ADD FOREIGN KEY(original_id) REFERENCES export_originals(export_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE export_input_pins (
 export_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL, input_id text NOT NULL,
 sha256 text NOT NULL, bytes bigint NOT NULL, PRIMARY KEY(export_id,input_id),
 FOREIGN KEY(export_id,organization_id,workspace_id) REFERENCES export_jobs(id,organization_id,workspace_id),
 FOREIGN KEY(organization_id,workspace_id,input_id) REFERENCES input_blobs(organization_id,workspace_id,id));
CREATE TABLE export_sources (
 export_id text PRIMARY KEY, assignment_digest text NOT NULL,
 manifest_digest text NOT NULL CHECK(${hex('manifest_digest')}),
 source_digest text NOT NULL CHECK(${hex('source_digest')}),
 source_json text NOT NULL CHECK(${jsonValid('source_json')} AND ${byteLength('source_json')}<=75776),
 final_agent_seq bigint NOT NULL CHECK(final_agent_seq BETWEEN 0 AND 65536),
 FOREIGN KEY(export_id,assignment_digest) REFERENCES export_jobs(id,assignment_digest));
CREATE TABLE export_artifacts (
 export_id text PRIMARY KEY REFERENCES export_sources(export_id), artifact_id text NOT NULL, token text NOT NULL UNIQUE,
 bytes bigint NOT NULL CHECK(bytes BETWEEN 1 AND 67108864),
 sha256 text NOT NULL CHECK(${hex('sha256')}),
 "offset" bigint NOT NULL CHECK("offset" BETWEEN 0 AND 9007199254740991),
 phase text NOT NULL CHECK(phase IN ('transferring','publishing','published')),
 identity text CHECK(identity IS NULL OR (${hex('identity')})),
 writer text CHECK(writer IS NULL OR length(writer)=36),
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 CHECK("offset"<=bytes), CHECK(phase='transferring' OR ("offset"=bytes AND identity IS NOT NULL)),
 CHECK(phase<>'publishing' OR writer IS NOT NULL), CHECK(phase<>'published' OR writer IS NULL));
CREATE TABLE export_absences (
 export_id text PRIMARY KEY REFERENCES export_jobs(id), proof_digest text NOT NULL,
 proof_json text NOT NULL CHECK(${byteLength('proof_json')}<=2048 AND ${jsonValid('proof_json')}),
 CHECK(encode(sha256(convert_to(proof_json,'UTF8')),'hex') IS NOT DISTINCT FROM proof_digest));
`;

const A = 'NEW.assignment_json';
const offer = (path: string, column: string) => `${jsonText(A, `$.offer.${path}`)}=j.${column}`;
const offerNumber = (path: string, column: string) => `${jsonNumber(A, `$.offer.${path}`)}=j.${column}`;
const same = (a: string, pathA: string, b: string, pathB: string) =>
  `${jsonComparable(a, pathA)}=${jsonComparable(b, pathB)}`;
const profile = (key: string, offerKey = key) => same('NEW.profile_json', `$.${key}`, A, `$.offer.${offerKey}`);

const originalMatch = [
  `${jsonString(A, '$.purpose')}='standalone_export'`,
  `${jsonText(A, '$.assignmentDigest')}=j.assignment_digest`,
  `${jsonText(A, '$.exportId')}=j.id`,
  `${jsonText(A, '$.source.revisionId')}=j.revision_id`,
  same(A, '$.source.revisionDigest', 'j.intent_json', '$.revisionDigest'),
  offer('attemptId', 'attempt_id'),
  offer('organizationId', 'organization_id'),
  offer('workspaceId', 'workspace_id'),
  offer('intentDigest', 'intent_digest'),
  offerNumber('budget.cpuMillis', 'cpu_millis'),
  offerNumber('budget.memoryBytes', 'memory_bytes'),
  offerNumber('budget.pids', 'pids'),
  offerNumber('budget.timeoutMs', 'timeout_ms'),
  offerNumber('budget.outputBytes', 'output_bytes'),
  offer('executionPolicy.mode', 'mode'),
  `${jsonArrayLength(A, '$.offer.inputs')}=j.input_count`,
  `${jsonNumber(A, '$.options.maximumBuildBytes')}=j.maximum_build_bytes`,
  same(A, '$.options.scriptTimeoutMs', 'j.intent_json', '$.options.scriptTimeoutMs'),
  same(A, '$.offer.executionPolicy.preferIdle', 'j.intent_json', '$.executionPolicy.preferIdle'),
  same('NEW.profile_json', '$.engine', 'j.intent_json', '$.engine'),
  profile('engine.id'),
  profile('engine.imageDigest'),
  profile('engine.configVersion'),
  profile('installedIdentity'),
  profile('requiredCapabilities'),
].join('\n  AND ');

const S = 'NEW.source_json';
const J = 'j.snapshot_json';
const sourceMatch = [
  `${jsonString(J, '$.state')}='exited'`,
  `${jsonString(J, '$.admission.state')}='released'`,
  `${jsonString(J, '$.admission.disposition')}='settled'`,
  `${jsonNumber(J, '$.lastSeq')}>=NEW.final_agent_seq`,
  `${jsonType(J, '$.result')} IS NULL`,
  `${jsonType(J, '$.exportResult')}='object'`,
  `${jsonComparable(J, '$.exportResult')} IS NOT DISTINCT FROM ${jsonComparable(S, '$.manifest.result')}`,
  `${jsonText(S, '$.manifest.manifestDigest')}=NEW.manifest_digest`,
  `${jsonText(S, '$.sourceDigest')}=NEW.source_digest`,
  `${jsonNumber(S, '$.closure.finalAgentSeq')}=NEW.final_agent_seq`,
  `${jsonText(S, '$.manifest.binding.organizationId')}=j.organization_id`,
  `${jsonText(S, '$.manifest.binding.workspaceId')}=j.workspace_id`,
  `${jsonText(S, '$.manifest.binding.attemptId')}=j.attempt_id`,
  `${jsonNumber(S, '$.manifest.binding.generation')}=1`,
  `${jsonText(S, '$.manifest.binding.journalAuthority')}=j.journal_authority`,
  `${jsonText(S, '$.manifest.binding.intentDigest')}=j.intent_digest`,
  `${jsonString(S, '$.manifest.result.purpose')}='standalone_export'`,
  `${jsonText(S, '$.manifest.result.exportId')}=j.id`,
  `${jsonText(S, '$.manifest.result.assignmentDigest')}=j.assignment_digest`,
].join('\n  AND ');

const P = 'NEW.proof_json';
const absenceMatch = [
  `${jsonText(P, '$.organizationId')} IS NOT DISTINCT FROM j.organization_id`,
  `${jsonText(P, '$.workspaceId')} IS NOT DISTINCT FROM j.workspace_id`,
  `${jsonText(P, '$.attemptId')} IS NOT DISTINCT FROM j.attempt_id`,
  `${jsonNumber(P, '$.generation')} IS NOT DISTINCT FROM 1`,
  `${jsonText(P, '$.intentDigest')} IS NOT DISTINCT FROM j.intent_digest`,
  `${jsonText(P, '$.journalAuthority')} IS NOT DISTINCT FROM j.journal_authority`,
  `${jsonComparable(P, '$.finalAgentSeq')} IS NOT DISTINCT FROM ${jsonComparable(J, '$.lastSeq')}`,
  `${jsonComparable(P, '$.admission')} IS NOT DISTINCT FROM ${jsonComparable(J, '$.admission')}`,
  `(${jsonString(J, '$.admission.state')}='rejected' OR ${jsonString(J, '$.state')}='exited')`,
  `${jsonType(J, '$.result')} IS NULL AND ${jsonType(J, '$.exportResult')} IS NULL`,
].join('\n  AND ');

const artifact = (key: string) => `$.manifest.result.artifact.${key}`;

const functions = `
CREATE FUNCTION export_original_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_originals WHERE export_id=NEW.export_id)
  OR NOT EXISTS(SELECT 1 FROM export_jobs j WHERE j.id=NEW.export_id AND j.assignment_digest=NEW.assignment_digest
  AND j.possible_delivery=0 AND j.state='queued' AND j.cancellation_requested=0
  AND ${originalMatch})
 THEN PERFORM beetle_abort('export original mismatch'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION export_pin_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_input_pins WHERE export_id=NEW.export_id AND input_id=NEW.input_id)
  OR NOT EXISTS(SELECT 1 FROM export_jobs j JOIN export_originals o ON o.export_id=j.id
  CROSS JOIN ${jsonElements('o.assignment_json', '$.offer.inputs', 'p')}
  JOIN input_blobs b ON b.organization_id=NEW.organization_id AND b.workspace_id=NEW.workspace_id AND b.id=NEW.input_id
  WHERE j.id=NEW.export_id AND j.organization_id=NEW.organization_id AND j.workspace_id=NEW.workspace_id
  AND j.possible_delivery=0 AND b.state='published' AND b.sha256=NEW.sha256 AND b.bytes=NEW.bytes
  AND ${jsonText('p.value', '$.id')}=NEW.input_id AND ${jsonText('p.value', '$.sha256')}=NEW.sha256
  AND ${jsonNumber('p.value', '$.bytes')}=NEW.bytes)
 THEN PERFORM beetle_abort('export input pin mismatch'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION export_source_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_sources WHERE export_id=NEW.export_id)
  OR EXISTS(SELECT 1 FROM export_absences WHERE export_id=NEW.export_id)
  OR NOT EXISTS(SELECT 1 FROM export_jobs j WHERE j.id=NEW.export_id AND j.assignment_digest=NEW.assignment_digest
  AND j.possible_delivery=1 AND j.journal_authority IS NOT NULL
  AND ${sourceMatch})
 THEN PERFORM beetle_abort('export source mismatch'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION export_artifact_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_artifacts WHERE export_id=NEW.export_id OR token=NEW.token)
  OR NEW."offset"<>0 OR NEW.phase<>'transferring' OR NEW.identity IS NOT NULL OR NEW.writer IS NOT NULL OR NEW.version<>1
  OR NOT EXISTS(SELECT 1 FROM export_sources s JOIN export_jobs j ON j.id=s.export_id WHERE s.export_id=NEW.export_id
  AND ${jsonString('s.source_json', '$.manifest.result.status')}='succeeded'
  AND ${jsonText('s.source_json', artifact('artifactId'))}=NEW.artifact_id
  AND ${jsonNumber('s.source_json', artifact('bytes'))}=NEW.bytes
  AND ${jsonText('s.source_json', artifact('sha256'))}=NEW.sha256 AND NEW.bytes<=j.maximum_build_bytes)
 THEN PERFORM beetle_abort('export artifact mismatch'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION export_absence_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_absences WHERE export_id=NEW.export_id)
  OR EXISTS(SELECT 1 FROM export_sources WHERE export_id=NEW.export_id)
  OR NOT EXISTS(SELECT 1 FROM export_jobs j WHERE j.id=NEW.export_id AND j.possible_delivery=1
  AND j.snapshot_json IS NOT NULL AND j.state NOT IN ('ready','failed','cancelled')
  AND ${absenceMatch})
 THEN PERFORM beetle_abort('export absence mismatch'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION export_input_retained() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=OLD.organization_id AND w.id=OLD.workspace_id AND w.retired=1)
  AND EXISTS(SELECT 1 FROM export_input_pins WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.id)
 THEN PERFORM beetle_abort('export input producer retained'); END IF;
 RETURN NEW; END $$;
`;

const artifactProgress =
  'NEW.version<>OLD.version+1 OR NEW."offset"<OLD."offset" OR OLD.phase=\'published\'' +
  " OR (OLD.phase='publishing' AND NEW.phase<>'published')" +
  " OR (OLD.phase='transferring' AND NEW.phase='published')" +
  " OR (OLD.writer IS NOT NULL AND NEW.writer IS DISTINCT FROM OLD.writer AND NOT (NEW.phase='published' AND NEW.writer IS NULL))" +
  " OR (OLD.identity IS NOT NULL AND NEW.identity IS DISTINCT FROM OLD.identity AND NEW.phase<>'published')";

/** The immutable, insert-checked, retained shape every custody table shares. */
function custody(table: string, prefix: string, noun: string): string {
  return (
    refuse(`${prefix}_immutable`, 'BEFORE UPDATE', table, `immutable ${noun}`) +
    row(`${prefix}_insert`, 'BEFORE INSERT', table, `${prefix}_insert`) +
    refuse(`${prefix}_retained`, 'BEFORE DELETE', table, `retained ${noun}`) +
    frameFences(table)
  );
}

const triggers =
  custody('export_originals', 'export_original', 'export original') +
  custody('export_input_pins', 'export_pin', 'export pin') +
  custody('export_sources', 'export_source', 'export source') +
  custody('export_absences', 'export_absence', 'export absence') +
  refuse(
    'export_artifact_identity',
    'BEFORE UPDATE OF export_id,artifact_id,token,bytes,sha256',
    'export_artifacts',
    'immutable export artifact',
  ) +
  row('export_artifact_insert', 'BEFORE INSERT', 'export_artifacts', 'export_artifact_insert') +
  refuse(
    'export_artifact_progress',
    'BEFORE UPDATE',
    'export_artifacts',
    'invalid export artifact progression',
    artifactProgress,
  ) +
  refuse('export_artifact_retained', 'BEFORE DELETE', 'export_artifacts', 'retained export artifact') +
  frameFences('export_artifacts') +
  row(
    'export_input_retained',
    'BEFORE UPDATE OF state',
    'input_blobs',
    'export_input_retained',
    "NEW.state<>'published'",
  );

export const exportCustodySql = tables + functions + triggers;
