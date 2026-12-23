import { runChoiceStepSql } from '../steps/step070.js';
import { byteLength, jsonText, jsonValid } from '../dialect.js';
import { refuse, row } from './common.js';
import { originalFences, outsidePurge } from './originals.js';

/**
 * Domain (b), runs: runs, run_pins and run_notes at metadata schema 50. The triggers that read
 * domain (c) tables are in `after-c.ts`; the run_notes history folds wait for P4c.
 */
const ACTIVE = "('queued','dispatching','active','finalizing')";

const tables = `
CREATE TABLE runs (
 id text PRIMARY KEY CHECK(id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 suite_id text NOT NULL, revision_id text NOT NULL, active_attempt_id text NOT NULL,
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 state text NOT NULL CHECK(state IN ('queued','dispatching','active','finalizing','finished','cancelled','errored')),
 outcome text NOT NULL CHECK(outcome IN ('pending','passed','failed','inconclusive')),
 validation_status text NOT NULL CHECK(validation_status IN ('pending','passed','failed')),
 cancellation_requested bigint NOT NULL CHECK(cancellation_requested IN (0,1)),
 reason text CHECK(reason IS NULL OR reason IN ('invalid_config','unsupported_capability','budget_unavailable','setup_failed',
 'engine_crash','memory_limit','timeout','clock_integrity','output_limit','cancelled','execution_lost','runtime_lost','artifact_incomplete','cursor_expired','conflicting_digest','invalid_protocol')),
 requested_at text NOT NULL CHECK(length(requested_at)<=64),
 snapshot_json text NOT NULL CHECK(${jsonValid('snapshot_json')} AND ${byteLength('snapshot_json')}<=65536),
 history_summary_json text CHECK(history_summary_json IS NULL OR (${byteLength('history_summary_json')}<=2048 AND ${jsonValid('history_summary_json')})),
 history_summary_due_ms bigint NOT NULL DEFAULT 0 CHECK(history_summary_due_ms BETWEEN 0 AND 8640000000000000),
 UNIQUE(id,organization_id,workspace_id),
 CHECK(${jsonText('snapshot_json', '$.id')} IS NOT DISTINCT FROM id),
 CHECK(${jsonText('snapshot_json', '$.scope.organizationId')} IS NOT DISTINCT FROM organization_id),
 CHECK(${jsonText('snapshot_json', '$.scope.workspaceId')} IS NOT DISTINCT FROM workspace_id),
 CHECK(${jsonText('snapshot_json', '$.suiteId')} IS NOT DISTINCT FROM suite_id),
 CHECK(${jsonText('snapshot_json', '$.revisionId')} IS NOT DISTINCT FROM revision_id),
 CHECK(${jsonText('snapshot_json', '$.requestedAt')} IS NOT DISTINCT FROM requested_at),
 CHECK((state IN ${ACTIVE} AND outcome='pending') OR
  (state='finished' AND outcome IN ('passed','failed','inconclusive') AND validation_status='passed' AND reason IS NULL) OR
  (state='cancelled' AND outcome='inconclusive' AND cancellation_requested=1 AND reason IS NOT NULL AND reason='cancelled') OR
  (state='errored' AND outcome='inconclusive' AND reason IS NOT NULL)),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id),
 FOREIGN KEY(revision_id,suite_id,organization_id,workspace_id)
 REFERENCES suite_revisions(id,suite_id,organization_id,workspace_id));
CREATE INDEX run_history_due ON runs(history_summary_due_ms,id)
 WHERE state IN ('finished','cancelled','errored') AND history_summary_json IS NULL;
CREATE INDEX runs_history_outcome ON runs(organization_id,workspace_id,outcome,requested_at DESC,id DESC);
CREATE INDEX runs_history_state_outcome ON runs(organization_id,workspace_id,state,outcome,requested_at DESC,id DESC);
CREATE INDEX runs_history_suite ON runs(organization_id,workspace_id,suite_id,requested_at DESC,id DESC);
CREATE INDEX runs_history_suite_outcome ON runs(organization_id,workspace_id,suite_id,outcome,requested_at DESC,id DESC);
CREATE INDEX runs_history_suite_state ON runs(organization_id,workspace_id,suite_id,state,requested_at DESC,id DESC);
CREATE INDEX runs_history_suite_state_outcome ON runs(organization_id,workspace_id,suite_id,state,outcome,requested_at DESC,id DESC);
CREATE INDEX runs_org_overview_active ON runs(organization_id,state,requested_at DESC,id DESC);
CREATE INDEX runs_org_overview_recent ON runs(organization_id,requested_at DESC,id DESC);
CREATE INDEX runs_overview_active ON runs(organization_id,workspace_id,state,requested_at DESC,id DESC);
CREATE INDEX runs_overview_recent ON runs(organization_id,workspace_id,requested_at DESC,id DESC);
CREATE INDEX runs_page ON runs(organization_id,workspace_id,id);
CREATE INDEX runs_pending ON runs(id) WHERE state IN ${ACTIVE};
CREATE TABLE run_pins (
 run_id text PRIMARY KEY CHECK(length(run_id)=36 AND run_id=lower(run_id)),
 organization_id text NOT NULL CHECK(length(organization_id)=36 AND organization_id=lower(organization_id)),
 workspace_id text NOT NULL CHECK(length(workspace_id)=36 AND workspace_id=lower(workspace_id)),
 pinned_at text NOT NULL CHECK(length(pinned_at)=24),
 request_id text NOT NULL CHECK(length(request_id)=36 AND request_id=lower(request_id)),
 FOREIGN KEY(run_id,organization_id,workspace_id) REFERENCES runs(id,organization_id,workspace_id));
CREATE INDEX run_pins_workspace ON run_pins(organization_id,workspace_id,run_id);
CREATE TABLE run_notes (
 run_id text PRIMARY KEY CHECK(run_id=lower(run_id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 note text CHECK(note IS NULL OR (length(note) BETWEEN 1 AND 1000 AND ${byteLength('note')}<=4000)),
 updated_at text CHECK(updated_at IS NULL OR length(updated_at) BETWEEN 20 AND 64),
 FOREIGN KEY(run_id,organization_id,workspace_id) REFERENCES runs(id,organization_id,workspace_id));
`;

/** The suite's latest group for a run row `r` (SQLite repeats this CASE in three triggers). */
const group = (r: string) =>
  `CASE WHEN ${r}.state IN ${ACTIVE} THEN 'in_progress' WHEN ${r}.state='finished' THEN ${r}.outcome ELSE 'stopped' END`;
const latestOf = (column: string) => `(SELECT ${column} FROM runs r WHERE r.organization_id=OLD.organization_id
 AND r.workspace_id=OLD.workspace_id AND r.suite_id=OLD.suite_id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1)`;

const functions = `
CREATE FUNCTION runs_latest_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE suites SET latest_run_id=${latestOf('r.id')},
 latest_requested_at=coalesce(${latestOf('r.requested_at')},''),
 latest_group=coalesce(${latestOf(group('r'))},CASE WHEN suites.current_revision_id IS NULL THEN 'no_revision' ELSE 'no_runs' END)
 WHERE id=OLD.suite_id AND latest_run_id=OLD.id;
 RETURN NULL; END $$;
CREATE FUNCTION runs_latest_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE suites SET latest_run_id=NEW.id,latest_requested_at=NEW.requested_at,latest_group=${group('NEW')}
 WHERE id=NEW.suite_id AND organization_id=NEW.organization_id AND workspace_id=NEW.workspace_id
 AND (latest_requested_at<NEW.requested_at OR (latest_requested_at=NEW.requested_at AND coalesce(latest_run_id,'')<NEW.id));
 RETURN NULL; END $$;
CREATE FUNCTION runs_latest_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE suites SET latest_group=${group('NEW')} WHERE id=NEW.suite_id AND latest_run_id=NEW.id;
 RETURN NULL; END $$;
CREATE FUNCTION runs_no_replace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM runs WHERE id=NEW.id) THEN PERFORM beetle_abort('retained run identity'); END IF;
 RETURN NEW; END $$;
-- SQLite checks changes()=1 after each counter update: GET DIAGNOSTICS reads the same count.
CREATE FUNCTION runs_revision_count() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE n bigint; BEGIN
 IF TG_OP='INSERT' THEN UPDATE suite_revision_run_counts SET run_count=run_count+1 WHERE revision_id=NEW.revision_id;
 ELSE UPDATE suite_revision_run_counts SET run_count=run_count-1 WHERE revision_id=OLD.revision_id; END IF;
 GET DIAGNOSTICS n = ROW_COUNT;
 IF n<>1 THEN PERFORM beetle_abort('revision run count'); END IF;
 RETURN NULL; END $$;
CREATE FUNCTION run_pin_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF beetle_guard('retention') IS NOT NULL OR EXISTS(SELECT 1 FROM workspaces w WHERE w.id=OLD.workspace_id
  AND w.organization_id=OLD.organization_id AND w.retired<>0)
 THEN PERFORM beetle_abort('retained run pin'); END IF;
 RETURN OLD; END $$;
`;

const runTriggers =
  refuse(
    'history_summary_initial',
    'BEFORE INSERT',
    'runs',
    'new run cannot contain history projection',
    'NEW.history_summary_json IS NOT NULL OR NEW.history_summary_due_ms<>0',
  ) +
  refuse(
    'history_summary_retained',
    'BEFORE UPDATE OF history_summary_json',
    'runs',
    'retained history projection',
    'OLD.history_summary_json IS NOT NULL AND NEW.history_summary_json IS DISTINCT FROM OLD.history_summary_json',
  ) +
  refuse(
    'runs_identity_immutable',
    'BEFORE UPDATE OF id,organization_id,workspace_id,suite_id,revision_id,requested_at,snapshot_json',
    'runs',
    'immutable run intent',
  ) +
  row('runs_latest_delete', 'AFTER DELETE', 'runs', 'runs_latest_delete') +
  row('runs_latest_insert', 'AFTER INSERT', 'runs', 'runs_latest_insert') +
  row(
    'runs_latest_state',
    'AFTER UPDATE OF state,outcome',
    'runs',
    'runs_latest_state',
    'NEW.state IS DISTINCT FROM OLD.state OR NEW.outcome IS DISTINCT FROM OLD.outcome',
  ) +
  row('runs_no_replace', 'BEFORE INSERT', 'runs', 'runs_no_replace') +
  refuse('runs_retain_active', 'BEFORE DELETE', 'runs', 'retained active run', `OLD.state IN ${ACTIVE}`) +
  row('runs_retired_workspace', 'BEFORE INSERT', 'runs', 'beetle_retired_workspace') +
  row('runs_revision_count_delete', 'AFTER DELETE', 'runs', 'runs_revision_count') +
  row('runs_revision_count_insert', 'AFTER INSERT', 'runs', 'runs_revision_count') +
  originalFences('runs', { retention: true, settlementDelete: true });

const pinAndNoteTriggers =
  row('run_pin_delete', 'BEFORE DELETE', 'run_pins', 'run_pin_delete') +
  refuse('run_pin_update', 'BEFORE UPDATE', 'run_pins', 'immutable run pin') +
  refuse('run_notes_first', 'BEFORE INSERT', 'run_notes', 'run note starts at version 1', 'NEW.version<>1') +
  refuse(
    'run_notes_next',
    'BEFORE UPDATE',
    'run_notes',
    'run note version',
    'NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id' +
      ' OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.version<>OLD.version+1',
  ) +
  refuse('run_notes_retained', 'BEFORE DELETE', 'run_notes', 'retained run note', outsidePurge('run_notes')) +
  originalFences('run_notes', { retention: false, settlementDelete: false });

export const runsSql = tables + functions + runTriggers + pinAndNoteTriggers + runChoiceStepSql;
