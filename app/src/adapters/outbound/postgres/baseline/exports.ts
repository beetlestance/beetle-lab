import { byteLength, globMatch, jsonNumber, jsonText, jsonType, jsonValid } from '../dialect.js';
import { isCanonicalTimestamp, jsonComparable, jsonString } from '../dialect-values.js';
import { frameFences, refuse, row } from './common.js';

/**
 * Domain (b), standalone exports: export_jobs, an execution purpose ordered by execution_orders.
 * Its custody tables are in `export-custody.ts`. export_attempt_retired_insert reads
 * backend_retired_runs (domain (c)) and is in `after-c.ts`.
 */
const hex = (column: string) => `length(${column})=64 AND ${globMatch(column, '*[^0-9a-f]*', true)}`;
const positive = (column: string) => `${column} bigint NOT NULL CHECK(${column} BETWEEN 1 AND 9007199254740991)`;
const textIs = (path: string, column: string) => `${jsonText('intent_json', path)} IS NOT DISTINCT FROM ${column}`;
const numberIs = (path: string, column: string) => `${jsonNumber('intent_json', path)} IS NOT DISTINCT FROM ${column}`;

const table = `
CREATE TABLE export_jobs (
 id text PRIMARY KEY CHECK(id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 suite_id text NOT NULL, revision_id text NOT NULL, attempt_id text NOT NULL UNIQUE, queue_order bigint NOT NULL UNIQUE,
 original_id text NOT NULL CHECK(original_id=id),
 intent_digest text NOT NULL CHECK(${hex('intent_digest')}),
 input_count bigint NOT NULL CHECK(input_count BETWEEN 0 AND 64),
 source_profile text NOT NULL, registry_digest text NOT NULL CHECK(${hex('registry_digest')}),
 assignment_digest text NOT NULL CHECK(${hex('assignment_digest')}),
 intent_json text NOT NULL CHECK(${jsonValid('intent_json')} AND ${byteLength('intent_json')} BETWEEN 1 AND 32768),
 ${positive('cpu_millis')}, ${positive('memory_bytes')}, ${positive('pids')}, ${positive('timeout_ms')},
 ${positive('output_bytes')}, ${positive('staging_bytes')},
 mode text NOT NULL CHECK(mode IN ('parallel','isolated')),
 maximum_build_bytes bigint NOT NULL CHECK(maximum_build_bytes BETWEEN 1 AND 67108864),
 ${positive('version')},
 state text NOT NULL CHECK(state IN ('queued','dispatching','generating','publishing','ready','failed','cancelled','unknown')),
 cancellation_requested bigint NOT NULL DEFAULT 0 CHECK(cancellation_requested IN (0,1)), reason text,
 possible_delivery bigint NOT NULL DEFAULT 0 CHECK(possible_delivery IN (0,1)),
 execution_charged bigint NOT NULL DEFAULT 0 CHECK(execution_charged IN (0,1)),
 journal_authority text CHECK(journal_authority IS NULL OR (length(journal_authority)=36 AND journal_authority=lower(journal_authority))),
 snapshot_json text CHECK(snapshot_json IS NULL OR (${jsonValid('snapshot_json')} AND ${byteLength('snapshot_json')}<=32768)),
 metadata_charged bigint NOT NULL DEFAULT 3145728 CHECK(metadata_charged=3145728),
 output_charged bigint NOT NULL CHECK(output_charged BETWEEN 0 AND 9007199254740991),
 last_agent_report_at text CHECK(last_agent_report_at IS NULL OR (length(last_agent_report_at)=24 AND ${isCanonicalTimestamp('last_agent_report_at')})),
 cancelled_by text CHECK(cancelled_by IS NULL OR (cancelled_by IN ('user','system') AND cancellation_requested=1)),
 CHECK(output_charged<=maximum_build_bytes), CHECK(execution_charged=0 OR possible_delivery=1),
 CHECK(possible_delivery=0 OR journal_authority IS NOT NULL),
 CHECK(output_bytes>=maximum_build_bytes+73728),
 CHECK(${textIs('$.id', 'id')} AND ${textIs('$.activeAttemptId', 'attempt_id')}),
 CHECK(${textIs('$.scope.organizationId', 'organization_id')} AND ${textIs('$.scope.workspaceId', 'workspace_id')}),
 CHECK(${textIs('$.revisionId', 'revision_id')} AND ${textIs('$.suiteId', 'suite_id')}),
 CHECK(${textIs('$.sourceProfileId', 'source_profile')}),
 CHECK(${numberIs('$.budget.cpuMillis', 'cpu_millis')} AND ${numberIs('$.budget.memoryBytes', 'memory_bytes')}),
 CHECK(${numberIs('$.budget.pids', 'pids')} AND ${numberIs('$.budget.timeoutMs', 'timeout_ms')}),
 CHECK(${numberIs('$.budget.outputBytes', 'output_bytes')}),
 CHECK(${textIs('$.executionPolicy.mode', 'mode')}),
 CHECK(${numberIs('$.options.maximumBuildBytes', 'maximum_build_bytes')}),
 UNIQUE(id,organization_id,workspace_id), UNIQUE(id,assignment_digest),
 FOREIGN KEY(revision_id,suite_id,organization_id,workspace_id) REFERENCES suite_revisions(id,suite_id,organization_id,workspace_id),
 FOREIGN KEY(queue_order) REFERENCES execution_orders(queue_order));
CREATE INDEX exports_charged ON export_jobs(queue_order) WHERE execution_charged=1;
CREATE INDEX exports_page ON export_jobs(organization_id,workspace_id,id);
CREATE INDEX exports_pending ON export_jobs(queue_order) WHERE state IN ('queued','dispatching','generating','publishing','unknown');
CREATE INDEX exports_revision_latest ON export_jobs(organization_id,workspace_id,revision_id,queue_order DESC);
CREATE INDEX exports_revision_ready ON export_jobs(organization_id,workspace_id,revision_id,queue_order DESC) WHERE state='ready';
CREATE INDEX exports_workspace_busy ON export_jobs(organization_id,workspace_id) WHERE state NOT IN ('ready','failed','cancelled') OR execution_charged=1;
`;

/** The settled, exited snapshot whose export result matches source row `s` (exports_progress, twice). */
const N = 'NEW.snapshot_json';
const settledSource = `${jsonString(N, '$.state')}='exited'
  AND ${jsonString(N, '$.admission.state')}='released' AND ${jsonString(N, '$.admission.disposition')}='settled'
  AND ${jsonNumber(N, '$.lastSeq')}>=s.final_agent_seq AND ${jsonType(N, '$.result')} IS NULL
  AND ${jsonType(N, '$.exportResult')}='object'
  AND ${jsonComparable(N, '$.exportResult')} IS NOT DISTINCT FROM ${jsonComparable('s.source_json', '$.manifest.result')}`;
const usage = '(SELECT charged_bytes FROM installation_storage_usage WHERE id=1)';

const functions = `
CREATE FUNCTION exports_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes+NEW.metadata_charged WHERE id=1;
 RETURN NULL; END $$;
CREATE FUNCTION exports_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.execution_charged<>1 OR NEW.output_charged<>NEW.maximum_build_bytes OR NEW.journal_authority IS NULL
  OR NEW.snapshot_json IS NOT NULL OR OLD.cancellation_requested<>0 OR OLD.state<>'queued' OR NEW.state<>'dispatching'
  OR (SELECT count(*) FROM export_input_pins WHERE export_id=OLD.id)<>OLD.input_count
 THEN PERFORM beetle_abort('invalid export delivery claim'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION exports_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM export_jobs WHERE id=NEW.id OR attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained export identity'); END IF;
 IF NEW.state<>'queued' OR NEW.version<>1 OR NEW.possible_delivery<>0 OR NEW.execution_charged<>0
  OR NEW.output_charged<>0 OR NEW.snapshot_json IS NOT NULL OR NEW.journal_authority IS NOT NULL OR NEW.cancellation_requested<>0
 THEN PERFORM beetle_abort('invalid fresh export'); END IF;
 IF NOT EXISTS(SELECT 1 FROM execution_orders o WHERE o.queue_order=NEW.queue_order
  AND o.attempt_id=NEW.attempt_id AND o.purpose='standalone_export') THEN PERFORM beetle_abort('export order mismatch'); END IF;
 IF NOT EXISTS(SELECT 1 FROM suite_revisions r WHERE r.id=NEW.revision_id AND r.suite_id=NEW.suite_id
  AND r.organization_id=NEW.organization_id AND r.workspace_id=NEW.workspace_id
  AND r.digest=${jsonText('NEW.intent_json', '$.revisionDigest')}) THEN PERFORM beetle_abort('export revision mismatch'); END IF;
 IF ${usage}>9007199254740991-NEW.metadata_charged THEN PERFORM beetle_abort('unsafe export charge'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION exports_progress() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.version<>OLD.version+1 OR (OLD.cancellation_requested=1 AND NEW.cancellation_requested<>1)
  OR (OLD.possible_delivery=1 AND NEW.possible_delivery<>1)
  OR (OLD.journal_authority IS NOT NULL AND NEW.journal_authority IS DISTINCT FROM OLD.journal_authority)
  OR (OLD.state IN ('ready','failed','cancelled') AND (NEW.state<>OLD.state OR NEW.execution_charged<>0 OR NEW.output_charged<>OLD.output_charged))
 THEN PERFORM beetle_abort('invalid export progression'); END IF;
 IF ${usage}<OLD.output_charged OR ${usage}-OLD.output_charged>9007199254740991-NEW.output_charged
 THEN PERFORM beetle_abort('unsafe export charge'); END IF;
 IF NEW.possible_delivery=0 AND (NEW.execution_charged<>0 OR NEW.output_charged<>0)
 THEN PERFORM beetle_abort('export charge without delivery'); END IF;
 IF NEW.state='ready' AND (NEW.execution_charged<>0 OR NOT EXISTS(
  SELECT 1 FROM export_sources s JOIN export_artifacts a ON a.export_id=s.export_id WHERE s.export_id=NEW.id
  AND ${jsonString('s.source_json', '$.manifest.result.status')}='succeeded' AND a.phase='published'
  AND a."offset"=a.bytes AND a.writer IS NULL AND a.identity IS NOT NULL AND NEW.output_charged=a.bytes
  AND NEW.reason IS NULL AND ${settledSource}))
 THEN PERFORM beetle_abort('export publication missing'); END IF;
 IF NEW.state IN ('failed','cancelled') AND NEW.possible_delivery=1 AND (NEW.execution_charged<>0 OR NEW.output_charged<>0
  OR NOT EXISTS(SELECT 1 FROM export_sources s WHERE s.export_id=NEW.id
  AND ${jsonString('s.source_json', '$.manifest.result.status')} IN ('failed','cancelled'))
  AND NOT EXISTS(SELECT 1 FROM export_absences WHERE export_id=NEW.id))
 THEN PERFORM beetle_abort('export terminal custody missing'); END IF;
 IF NEW.execution_charged=0 AND OLD.execution_charged=1
  AND NOT EXISTS(SELECT 1 FROM export_sources s WHERE s.export_id=NEW.id AND ${settledSource})
  AND NOT EXISTS(SELECT 1 FROM export_absences WHERE export_id=NEW.id)
 THEN PERFORM beetle_abort('export release custody missing'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION exports_recharge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes-OLD.output_charged+NEW.output_charged WHERE id=1;
 RETURN NULL; END $$;
`;

const snapshotMismatch =
  `${jsonText(N, '$.attemptId')} IS DISTINCT FROM OLD.attempt_id` +
  ` OR ${jsonText(N, '$.organizationId')} IS DISTINCT FROM OLD.organization_id` +
  ` OR ${jsonText(N, '$.workspaceId')} IS DISTINCT FROM OLD.workspace_id` +
  ` OR ${jsonNumber(N, '$.generation')} IS DISTINCT FROM 1` +
  ` OR ${jsonText(N, '$.intentDigest')} IS DISTINCT FROM OLD.intent_digest` +
  ` OR ${jsonType(N, '$.result')} IS NOT NULL` +
  ` OR (${jsonType(N, '$.exportResult')} IS NOT NULL AND ${jsonText(N, '$.exportResult.assignmentDigest')} IS DISTINCT FROM OLD.assignment_digest)`;

const IMMUTABLE_COLUMNS =
  'id,organization_id,workspace_id,suite_id,revision_id,attempt_id,queue_order,source_profile,registry_digest,' +
  'assignment_digest,original_id,intent_digest,input_count,intent_json,cpu_millis,memory_bytes,pids,timeout_ms,' +
  'output_bytes,staging_bytes,mode,maximum_build_bytes,metadata_charged';

const triggers =
  row('export_jobs_retired_workspace', 'BEFORE INSERT', 'export_jobs', 'beetle_retired_workspace') +
  refuse(
    'exports_cancelled_by',
    'BEFORE UPDATE',
    'export_jobs',
    'invalid export cancellation source',
    '(OLD.cancelled_by IS NOT NULL AND NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by)' +
      ' OR (OLD.cancellation_requested=1 AND OLD.cancelled_by IS NULL AND NEW.cancelled_by IS NOT NULL)' +
      ' OR (OLD.cancellation_requested=0 AND NEW.cancellation_requested=1 AND NEW.cancelled_by IS NULL)',
  ) +
  row('exports_charge', 'AFTER INSERT', 'export_jobs', 'exports_charge') +
  row(
    'exports_delivery',
    'BEFORE UPDATE OF possible_delivery',
    'export_jobs',
    'exports_delivery',
    'OLD.possible_delivery=0 AND NEW.possible_delivery=1',
  ) +
  refuse('exports_immutable', `BEFORE UPDATE OF ${IMMUTABLE_COLUMNS}`, 'export_jobs', 'immutable export intent') +
  row('exports_insert', 'BEFORE INSERT', 'export_jobs', 'exports_insert') +
  row('exports_progress', 'BEFORE UPDATE', 'export_jobs', 'exports_progress') +
  row('exports_recharge', 'AFTER UPDATE OF output_charged', 'export_jobs', 'exports_recharge') +
  refuse('exports_retained', 'BEFORE DELETE', 'export_jobs', 'retained export custody') +
  refuse(
    'exports_snapshot',
    'BEFORE UPDATE OF snapshot_json',
    'export_jobs',
    'export snapshot mismatch',
    `NEW.snapshot_json IS NOT NULL AND (${snapshotMismatch})`,
  ) +
  frameFences('export_jobs');

export const exportsSql = table + functions + triggers;
