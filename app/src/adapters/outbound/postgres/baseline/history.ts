import { byteLength, globMatch, jsonText, jsonType, jsonValid } from '../dialect.js';
import { frameFences, guardOpen, refuse, row } from './common.js';
import { guardNotInRow, guardOutsideRow } from './phases.js';

/**
 * Domain (c), history and search: the name and note gram postings, the per-workspace name backfill
 * cursor, and the stopped-history originals of both closures, plus the two (a) triggers that drop a
 * deleted folder's or Suite's postings.
 *
 * SQLite folds new and renamed names into grams with the `history_search_terms()` callback
 * (folders_history_insert/rename, suites_history_insert/rename and run_notes_history_insert/update);
 * Postgres has no such triggers. The application writes the same rows, computed by
 * `postgres/history-grams.ts`; P5 wires that into the worker. The FK from history_note_grams to
 * run_notes is in `crossDomainSql` (`after-b.ts`).
 */
const proof = (column: string) => `length(${column})=64 AND ${globMatch(column, '*[^0-9a-f]*', true)}`;

const tables = `
CREATE TABLE history_name_grams (
 organization_id text NOT NULL, workspace_id text NOT NULL, kind text NOT NULL CHECK(kind IN ('folder','suite')),
 entity_id text NOT NULL, term text NOT NULL CHECK(length(term)=3),
 PRIMARY KEY(organization_id,workspace_id,term,kind,entity_id),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id) ON DELETE CASCADE);
CREATE INDEX history_name_owner ON history_name_grams(organization_id,workspace_id,kind,entity_id,term);
CREATE TABLE history_name_progress (
 organization_id text NOT NULL, workspace_id text NOT NULL, folder_after text NOT NULL DEFAULT '',
 suite_after text NOT NULL DEFAULT '', folders_done bigint NOT NULL DEFAULT 0 CHECK(folders_done IN (0,1)),
 suites_done bigint NOT NULL DEFAULT 0 CHECK(suites_done IN (0,1)),
 PRIMARY KEY(organization_id,workspace_id),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id) ON DELETE CASCADE);
CREATE TABLE history_note_grams (
 organization_id text NOT NULL, workspace_id text NOT NULL, run_id text NOT NULL, term text NOT NULL CHECK(length(term)=3),
 PRIMARY KEY(organization_id,workspace_id,term,run_id));
CREATE INDEX history_note_owner ON history_note_grams(run_id,term);
CREATE TABLE execution_stopped_history (
 attempt_id text PRIMARY KEY REFERENCES execution_output_absences(attempt_id),
 proof_digest text NOT NULL CHECK(${proof('proof_digest')}),
 canonical_json text NOT NULL CHECK(${jsonValid('canonical_json')}), digest text NOT NULL CHECK(${proof('digest')}),
 bytes bigint NOT NULL CHECK(bytes=${byteLength('canonical_json')} AND bytes BETWEEN 1 AND 2097152));
CREATE TABLE execution_source_stopped_history (
 attempt_id text PRIMARY KEY REFERENCES execution_output_sources(attempt_id),
 source_digest text NOT NULL CHECK(${proof('source_digest')}),
 canonical_json text NOT NULL CHECK(${jsonValid('canonical_json')}), digest text NOT NULL CHECK(${proof('digest')}),
 bytes bigint NOT NULL CHECK(bytes=${byteLength('canonical_json')} AND bytes BETWEEN 1 AND 2097152));
`;

const settled =
  "v.previous_state IN ('queued','dispatching','active','finalizing') AND v.execution_ready=1 AND v.events_ready=1";

const functions = `
CREATE FUNCTION folders_history_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 DELETE FROM history_name_grams WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id
  AND kind='folder' AND entity_id=OLD.id;
 RETURN NULL; END $$;
CREATE FUNCTION suites_history_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 DELETE FROM history_name_grams WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id
  AND kind='suite' AND entity_id=OLD.id;
 RETURN NULL; END $$;
CREATE FUNCTION stopped_history_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${guardOpen('settlement')} OR ${guardNotInRow('stopped_history', ['insert'], ['NEW.attempt_id', 'NEW.proof_digest'])}
  OR NOT EXISTS(SELECT 1 FROM output_absence_evidence v JOIN execution_output_absences a USING(attempt_id)
  JOIN execution_records e USING(attempt_id)
  WHERE v.attempt_id=NEW.attempt_id AND a.proof_digest=NEW.proof_digest AND v.active_attempt_id=NEW.attempt_id
  AND ${settled} AND v.final_agent_seq>0
  AND ${jsonText('a.proof_json', '$.admission.state')}='released' AND ${jsonText('a.proof_json', '$.admission.disposition')}='settled'
  AND ${jsonText('e.snapshot_json', '$.state')}='exited' AND ${jsonType('e.snapshot_json', '$.exitEvidence')}='object'
  AND NEW.bytes<=v.maximum_payload_bytes-v.retained_payload_bytes)
 THEN PERFORM beetle_abort('stopped history requires exact finalized custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION source_stopped_history_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${guardOpen('settlement')} OR ${guardNotInRow('source_stopped_history', ['insert'], ['NEW.attempt_id', 'NEW.source_digest'])}
  OR NOT EXISTS(SELECT 1 FROM output_finalization_evidence v
  WHERE v.attempt_id=NEW.attempt_id AND v.source_digest=NEW.source_digest AND v.active_attempt_id=NEW.attempt_id
  AND ${settled} AND v.header_last_seq=v.final_agent_seq AND v.artifacts_ready=1 AND v.stop_ready=1
  AND v.state IN ('errored','cancelled') AND v.history_ready=1 AND NEW.bytes<=v.maximum_payload_bytes-v.retained_payload_bytes)
  OR EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('source stopped history requires exact finalized custody'); END IF;
 RETURN NEW; END $$;
`;

const SETTLED_ORIGINAL = 'settlement original immutable';

/** history_note_grams has only settlement fences; its purge is the `purge:history_note_grams` phase. */
const triggers =
  row('folders_history_delete', 'AFTER DELETE', 'folders', 'folders_history_delete') +
  row('suites_history_delete', 'AFTER DELETE', 'suites', 'suites_history_delete') +
  frameFences('history_name_grams') +
  frameFences('history_name_progress') +
  refuse(
    'settlement_history_note_grams_delete',
    'BEFORE DELETE',
    'history_note_grams',
    'different settlement original',
    guardOutsideRow('settlement', ['purge:history_note_grams'], ['OLD.run_id']),
  ) +
  refuse(
    'settlement_history_note_grams_insert',
    'BEFORE INSERT',
    'history_note_grams',
    SETTLED_ORIGINAL,
    guardOpen('settlement'),
  ) +
  refuse(
    'settlement_history_note_grams_update',
    'BEFORE UPDATE',
    'history_note_grams',
    SETTLED_ORIGINAL,
    guardOpen('settlement'),
  ) +
  refuse(
    'stopped_history_delete',
    'BEFORE DELETE',
    'execution_stopped_history',
    'retained stopped history',
    guardNotInRow('settlement', ['purge:execution_stopped_history'], ['OLD.attempt_id']),
  ) +
  row('stopped_history_insert', 'BEFORE INSERT', 'execution_stopped_history', 'stopped_history_insert') +
  refuse('stopped_history_update', 'BEFORE UPDATE', 'execution_stopped_history', 'immutable stopped history') +
  refuse(
    'source_stopped_history_delete',
    'BEFORE DELETE',
    'execution_source_stopped_history',
    'retained source stopped history',
    guardNotInRow('settlement', ['purge:execution_source_stopped_history'], ['OLD.attempt_id']),
  ) +
  row(
    'source_stopped_history_insert',
    'BEFORE INSERT',
    'execution_source_stopped_history',
    'source_stopped_history_insert',
  ) +
  refuse(
    'source_stopped_history_update',
    'BEFORE UPDATE',
    'execution_source_stopped_history',
    'immutable source stopped history',
  );

export const historySql = tables + functions + triggers;
