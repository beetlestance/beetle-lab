import { byteLength } from '../dialect.js';
import { frameFences, guardOpen, refuse, row } from './common.js';
import { guardOutsideRow } from './phases.js';

/**
 * Domain (a), suites: suites, suite_revisions and suite_revision_run_counts. The run-count rows
 * are kept by run triggers (P4b); the history-gram triggers of suites move to P4c.
 */
const tables = `
CREATE TABLE suites (
 id text PRIMARY KEY CHECK(id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 folder_id text NOT NULL, name text NOT NULL, folded_name text NOT NULL,
 version bigint NOT NULL CHECK(version>=1), current_revision_id text,
 description text CHECK(description IS NULL OR (length(description) BETWEEN 1 AND 280 AND ${byteLength('description')}<=1120)),
 latest_run_id text CHECK(latest_run_id IS NULL OR (length(latest_run_id)=36 AND latest_run_id=lower(latest_run_id))),
 latest_requested_at text NOT NULL DEFAULT '' CHECK(length(latest_requested_at)<=64),
 latest_group text NOT NULL DEFAULT 'no_revision' CHECK(
  latest_group IN ('in_progress','passed','failed','inconclusive','stopped','no_runs','no_revision')
  AND (latest_run_id IS NULL)=(latest_group IN ('no_runs','no_revision'))
  AND (latest_run_id IS NULL)=(latest_requested_at='')),
 UNIQUE(id,organization_id,workspace_id), UNIQUE(organization_id,workspace_id,folder_id,folded_name),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id),
 FOREIGN KEY(folder_id,organization_id,workspace_id) REFERENCES folders(id,organization_id,workspace_id));
CREATE INDEX suites_history_folder ON suites(organization_id,workspace_id,folder_id,id);
CREATE INDEX suites_latest_folder_name ON suites(organization_id,workspace_id,folder_id,latest_group,folded_name,id);
CREATE INDEX suites_latest_folder_recent ON suites(organization_id,workspace_id,folder_id,latest_group,latest_requested_at DESC,id DESC);
CREATE INDEX suites_latest_name ON suites(organization_id,workspace_id,latest_group,folded_name,id);
CREATE INDEX suites_latest_recent ON suites(organization_id,workspace_id,latest_group,latest_requested_at DESC,id DESC);
CREATE INDEX suites_page ON suites(organization_id,workspace_id,id);
CREATE TABLE suite_revisions (
 id text PRIMARY KEY CHECK(id=lower(id)), suite_id text NOT NULL,
 organization_id text NOT NULL, workspace_id text NOT NULL,
 ordinal bigint NOT NULL CHECK(ordinal>=1), digest text NOT NULL,
 config_json text NOT NULL CHECK(${byteLength('config_json')}<=1048576),
 input_manifest_json text NOT NULL CHECK(${byteLength('input_manifest_json')}<=65536),
 saved_at text CHECK(saved_at IS NULL OR length(saved_at) BETWEEN 20 AND 40),
 message text CHECK(message IS NULL OR (length(message) BETWEEN 1 AND 280 AND ${byteLength('message')}<=1120)),
 saved_by text CHECK(saved_by IS NULL OR (length(saved_by) BETWEEN 1 AND 128 AND ${byteLength('saved_by')}<=512)),
 UNIQUE(suite_id,ordinal), UNIQUE(id,suite_id,organization_id,workspace_id),
 FOREIGN KEY(suite_id,organization_id,workspace_id) REFERENCES suites(id,organization_id,workspace_id));
CREATE UNIQUE INDEX revision_scoped_identity ON suite_revisions(id,organization_id,workspace_id);
CREATE INDEX revisions_page ON suite_revisions(organization_id,workspace_id,suite_id,id);
ALTER TABLE suites ADD FOREIGN KEY(current_revision_id,id,organization_id,workspace_id)
 REFERENCES suite_revisions(id,suite_id,organization_id,workspace_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE suite_revision_run_counts (
 revision_id text PRIMARY KEY CHECK(revision_id=lower(revision_id)),
 run_count bigint NOT NULL CHECK(run_count BETWEEN 0 AND 9007199254740991),
 FOREIGN KEY(revision_id) REFERENCES suite_revisions(id));
`;

const functions = `
CREATE FUNCTION suites_latest_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE suites SET latest_group=CASE WHEN NEW.current_revision_id IS NULL THEN 'no_revision' ELSE 'no_runs' END WHERE id=NEW.id;
 RETURN NULL; END $$;
CREATE FUNCTION revisions_no_replace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM suite_revisions WHERE id=NEW.id OR (suite_id=NEW.suite_id AND ordinal=NEW.ordinal))
 THEN PERFORM beetle_abort('immutable revision'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION revisions_run_count_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO suite_revision_run_counts(revision_id,run_count) VALUES(NEW.id,0);
 RETURN NULL; END $$;
`;

const latest = "CASE WHEN NEW.current_revision_id IS NULL THEN 'no_revision' ELSE 'no_runs' END";
const SETTLEMENT = 'outside settlement ownership';

/**
 * settlement_suites_latest: SQLite asked backend_settlement_delete('runs', OLD.latest_run_id),
 * that is, the Run purge of the prepared original. Postgres admits the purge:runs phase of the
 * frame whose row key is that Run (`guardOutsideRow`).
 */
const suiteTriggers =
  refuse(
    'settlement_suites_latest',
    'BEFORE UPDATE OF latest_run_id,latest_requested_at,latest_group',
    'suites',
    SETTLEMENT,
    guardOutsideRow('settlement', ['purge:runs'], ['OLD.latest_run_id']),
  ) +
  refuse(
    'settlement_suites_update',
    'BEFORE UPDATE OF id,organization_id,workspace_id,folder_id,name,folded_name,version,current_revision_id,description',
    'suites',
    SETTLEMENT,
    guardOpen('settlement'),
  ) +
  frameFences('suites', ['settlement_suites_update']) +
  row(
    'suites_latest_revision',
    'AFTER UPDATE OF current_revision_id',
    'suites',
    'suites_latest_revision',
    `NEW.latest_run_id IS NULL AND NEW.latest_group IS DISTINCT FROM ${latest}`,
  ) +
  row('suites_retired_workspace', 'BEFORE INSERT', 'suites', 'beetle_retired_workspace');

const revisionTriggers =
  frameFences('suite_revisions') +
  refuse(
    'revisions_metadata_insert',
    'BEFORE INSERT',
    'suite_revisions',
    'revision metadata is recorded together',
    '(NEW.saved_at IS NULL)<>(NEW.saved_by IS NULL) OR (NEW.message IS NOT NULL AND NEW.saved_at IS NULL)',
  ) +
  refuse('revisions_no_delete', 'BEFORE DELETE', 'suite_revisions', 'immutable revision') +
  row('revisions_no_replace', 'BEFORE INSERT', 'suite_revisions', 'revisions_no_replace') +
  refuse('revisions_no_update', 'BEFORE UPDATE', 'suite_revisions', 'immutable revision') +
  row('revisions_run_count_insert', 'AFTER INSERT', 'suite_revisions', 'revisions_run_count_insert') +
  row('suite_revisions_retired_workspace', 'BEFORE INSERT', 'suite_revisions', 'beetle_retired_workspace');

/** SQLite has no settlement delete fence here: revision_run_count_delete refuses every delete. */
const countTriggers =
  frameFences('suite_revision_run_counts', [
    'settlement_suite_revision_run_counts_update',
    'settlement_suite_revision_run_counts_delete',
  ]) +
  refuse('revision_run_count_delete', 'BEFORE DELETE', 'suite_revision_run_counts', 'retained revision run count') +
  refuse(
    'settlement_suite_revision_run_counts_update',
    'BEFORE UPDATE',
    'suite_revision_run_counts',
    SETTLEMENT,
    `${guardOpen('settlement')} AND (NEW.revision_id IS DISTINCT FROM OLD.revision_id OR NEW.run_count IS DISTINCT FROM OLD.run_count-1)`,
  );

export const suitesSql = tables + functions + suiteTriggers + revisionTriggers + countTriggers;
