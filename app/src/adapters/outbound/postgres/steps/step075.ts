import { row } from '../baseline/common.js';

/**
 * PostgreSQL migration step 75: SQLite migration 075, deleting one suite (decision 096). The baseline runs the same
 * script after its suites and inputs. An AFTER row trigger runs once the whole statement is done, so the usage count
 * is read again from the pins that are left, not lowered by one.
 */
const revisionLeaves =
  'EXISTS(SELECT 1 FROM suite_revisions r JOIN suite_deletions d ON d.suite_id=r.suite_id WHERE r.id=OLD.revision_id)';
const pinsLeft = 'beetle_input_pin_count(OLD.organization_id, OLD.workspace_id, OLD.input_id)';

export const suiteDeletionStepSql =
  `
CREATE TABLE suite_deletions (
 suite_id text PRIMARY KEY CHECK(length(suite_id)=36 AND suite_id=lower(suite_id)),
 organization_id text NOT NULL, workspace_id text NOT NULL,
 version bigint NOT NULL CHECK(version>=1));
CREATE FUNCTION revisions_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM suite_deletions WHERE suite_id=OLD.suite_id)
 THEN PERFORM beetle_abort('immutable revision'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION revision_run_count_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.run_count<>0 OR NOT ${revisionLeaves}
 THEN PERFORM beetle_abort('retained revision run count'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION pins_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT ${revisionLeaves}
 THEN PERFORM beetle_abort('retained pin'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION input_usage_counts_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${pinsLeft}<>0
 THEN PERFORM beetle_abort('input usage count'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION input_usage_release() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE pins_left bigint; BEGIN
 pins_left := ${pinsLeft};
 IF pins_left>0 THEN
  UPDATE input_usage_counts SET revisions=pins_left
   WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.input_id;
 ELSE
  DELETE FROM input_usage_counts
   WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.input_id;
 END IF;
 RETURN NULL; END $$;
DROP TRIGGER revisions_no_delete ON suite_revisions;
DROP TRIGGER revision_run_count_delete ON suite_revision_run_counts;
DROP TRIGGER pins_no_delete ON revision_input_pins;
DROP TRIGGER input_usage_counts_no_delete ON input_usage_counts;
` +
  row('revisions_no_delete', 'BEFORE DELETE', 'suite_revisions', 'revisions_no_delete') +
  row('revision_run_count_delete', 'BEFORE DELETE', 'suite_revision_run_counts', 'revision_run_count_delete') +
  row('pins_no_delete', 'BEFORE DELETE', 'revision_input_pins', 'pins_no_delete') +
  row('input_usage_counts_no_delete', 'BEFORE DELETE', 'input_usage_counts', 'input_usage_counts_no_delete') +
  row('input_usage_release', 'AFTER DELETE', 'revision_input_pins', 'input_usage_release');
