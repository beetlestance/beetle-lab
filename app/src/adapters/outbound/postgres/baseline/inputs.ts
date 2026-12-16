import { byteLength, globMatch } from '../dialect.js';
import { frameFences, refuse, row } from './common.js';

/**
 * Domain (a), inputs: input_blobs, input_shapes, input_usage_counts and revision_input_pins.
 * `offset` is a reserved word in Postgres, so the column is quoted here and in every query.
 * export_input_retained reads export_input_pins and is created in export-custody.ts (domain (b)).
 */
const tables = `
CREATE TABLE input_blobs (
 id text NOT NULL CHECK(id=lower(id)), organization_id text NOT NULL CHECK(organization_id=lower(organization_id)),
 workspace_id text NOT NULL CHECK(workspace_id=lower(workspace_id)), folder_id text NOT NULL,
 name text NOT NULL CHECK(${byteLength('name')} BETWEEN 1 AND 1024),
 sha256 text NOT NULL CHECK(length(sha256)=64 AND ${globMatch('sha256', '*[^0-9a-f]*', true)}),
 bytes bigint NOT NULL CHECK(bytes BETWEEN 0 AND 8388608),
 "offset" bigint NOT NULL CHECK("offset" BETWEEN 0 AND bytes),
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 state text NOT NULL CHECK(state IN ('staging','publishing','published','deleting','deleted','failed')),
 reason text CHECK(reason IN ('custody_missing','integrity','io','unverified_legacy')),
 create_request_id text CHECK(create_request_id=lower(create_request_id)),
 seal_request_id text CHECK(seal_request_id=lower(seal_request_id)),
 delete_request_id text CHECK(delete_request_id=lower(delete_request_id)),
 created_at text CHECK(created_at IS NULL OR length(created_at) BETWEEN 20 AND 40),
 published_at text CHECK(published_at IS NULL OR length(published_at) BETWEEN 20 AND 40),
 PRIMARY KEY(organization_id,workspace_id,id), UNIQUE(organization_id,workspace_id,id,sha256,bytes),
 CHECK(state NOT IN ('publishing','published') OR "offset"=bytes),
 CHECK((state IN ('failed','deleting') OR reason IS NULL) AND (state<>'failed' OR reason IS NOT NULL)),
 CHECK(state NOT IN ('deleting','deleted') OR delete_request_id IS NOT NULL),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id),
 FOREIGN KEY(folder_id,organization_id,workspace_id) REFERENCES folders(id,organization_id,workspace_id));
CREATE INDEX inputs_folder ON input_blobs(organization_id,workspace_id,folder_id,id);
CREATE INDEX inputs_recovery ON input_blobs(state,organization_id,workspace_id,id);
CREATE INDEX inputs_workspace_busy ON input_blobs(organization_id,workspace_id) WHERE state IN ('staging','publishing','deleting');
CREATE TABLE input_shapes (
 organization_id text NOT NULL, workspace_id text NOT NULL, input_id text NOT NULL,
 sha256 text NOT NULL, bytes bigint NOT NULL,
 row_count bigint CHECK(row_count IS NULL OR row_count BETWEEN 0 AND 1048576),
 column_count bigint CHECK(column_count IS NULL OR column_count BETWEEN 1 AND 1024),
 CHECK(row_count IS NOT NULL OR column_count IS NOT NULL),
 PRIMARY KEY(organization_id,workspace_id,input_id),
 FOREIGN KEY(organization_id,workspace_id,input_id,sha256,bytes)
 REFERENCES input_blobs(organization_id,workspace_id,id,sha256,bytes));
CREATE TABLE input_usage_counts (
 organization_id text NOT NULL, workspace_id text NOT NULL, input_id text NOT NULL,
 revisions bigint NOT NULL CHECK(revisions BETWEEN 1 AND 9007199254740991),
 PRIMARY KEY(organization_id,workspace_id,input_id),
 FOREIGN KEY(organization_id,workspace_id,input_id) REFERENCES input_blobs(organization_id,workspace_id,id));
CREATE TABLE revision_input_pins (
 revision_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 input_id text NOT NULL, sha256 text NOT NULL, bytes bigint NOT NULL,
 PRIMARY KEY(revision_id,input_id),
 FOREIGN KEY(revision_id,organization_id,workspace_id) REFERENCES suite_revisions(id,organization_id,workspace_id),
 FOREIGN KEY(organization_id,workspace_id,input_id,sha256,bytes)
 REFERENCES input_blobs(organization_id,workspace_id,id,sha256,bytes));
CREATE INDEX input_pins_usage ON revision_input_pins(organization_id,workspace_id,input_id,revision_id);
`;

/** The SQLite transition table of inputs_identity, one allowed (OLD.state, NEW.state) move per line. */
const transitions = `
 (OLD.state='staging' AND NEW.state='staging' AND NEW."offset">OLD."offset" AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id) OR
 (OLD.state='staging' AND NEW.state='publishing' AND NEW."offset"=OLD."offset" AND NEW."offset"=NEW.bytes AND OLD.seal_request_id IS NULL AND NEW.seal_request_id IS NOT NULL AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id) OR
 (OLD.state='publishing' AND NEW.state='published' AND NEW."offset"=OLD."offset" AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id) OR
 (OLD.state='published' AND NEW.state='published' AND NEW."offset"=OLD."offset" AND NEW.reason IS NOT DISTINCT FROM OLD.reason AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id) OR
 (OLD.state IN ('staging','publishing','published','failed') AND NEW.state='deleting' AND NEW."offset"=OLD."offset" AND OLD.delete_request_id IS NULL AND NEW.delete_request_id IS NOT NULL AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id) OR
 (OLD.state='deleting' AND NEW.state IN ('deleting','deleted') AND NEW."offset"=OLD."offset" AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id) OR
 (OLD.state IN ('staging','publishing','published') AND NEW.state='failed' AND NEW."offset"=OLD."offset" AND NEW.seal_request_id IS NOT DISTINCT FROM OLD.seal_request_id AND NEW.delete_request_id IS NOT DISTINCT FROM OLD.delete_request_id)`;

const blobFunctions = `
CREATE FUNCTION inputs_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes+NEW.bytes+65536 WHERE id=1;
 RETURN NULL; END $$;
CREATE FUNCTION inputs_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
  OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.folder_id IS DISTINCT FROM OLD.folder_id
  OR (NEW.name IS DISTINCT FROM OLD.name AND NOT (OLD.state='published' AND NEW.state='published'))
  OR NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.bytes IS DISTINCT FROM OLD.bytes
  OR NEW.create_request_id IS DISTINCT FROM OLD.create_request_id
  OR (OLD.seal_request_id IS NOT NULL AND NEW.seal_request_id IS DISTINCT FROM OLD.seal_request_id)
  OR (OLD.delete_request_id IS NOT NULL AND NEW.delete_request_id IS DISTINCT FROM OLD.delete_request_id)
 THEN PERFORM beetle_abort('immutable input'); END IF;
 IF NEW.version<>OLD.version+1 THEN PERFORM beetle_abort('input version'); END IF;
 IF NOT (${transitions}) THEN PERFORM beetle_abort('input transition'); END IF;
 IF NEW.state='deleting' AND NOT EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=OLD.organization_id AND w.id=OLD.workspace_id AND w.retired=1)
  AND EXISTS(SELECT 1 FROM revision_input_pins WHERE organization_id=OLD.organization_id AND workspace_id=OLD.workspace_id AND input_id=OLD.id)
 THEN PERFORM beetle_abort('retained pin'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION inputs_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.state<>'staging' OR NEW."offset"<>0 OR NEW.version<>1 OR NEW.create_request_id IS NULL
  OR NEW.seal_request_id IS NOT NULL OR NEW.delete_request_id IS NOT NULL OR NEW.reason IS NOT NULL
 THEN PERFORM beetle_abort('invalid initial input'); END IF;
 IF (SELECT charged_bytes FROM installation_storage_usage WHERE id=1)>9007199254740991-NEW.bytes-65536
 THEN PERFORM beetle_abort('unsafe charge'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION inputs_no_replace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM input_blobs WHERE organization_id=NEW.organization_id AND workspace_id=NEW.workspace_id AND id=NEW.id)
 THEN PERFORM beetle_abort('immutable input'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION inputs_release() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes-NEW.bytes WHERE id=1;
 RETURN NULL; END $$;
`;

const derivedFunctions = `
CREATE FUNCTION input_shapes_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM input_blobs WHERE organization_id=NEW.organization_id AND workspace_id=NEW.workspace_id
  AND id=NEW.input_id AND sha256=NEW.sha256 AND bytes=NEW.bytes AND state='published')
  OR EXISTS(SELECT 1 FROM input_shapes WHERE organization_id=NEW.organization_id AND workspace_id=NEW.workspace_id AND input_id=NEW.input_id)
 THEN PERFORM beetle_abort('input shape'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION beetle_input_pin_count(org text, ws text, input_key text) RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN
 RETURN (SELECT count(*) FROM revision_input_pins WHERE organization_id=org AND workspace_id=ws AND input_id=input_key); END $$;
CREATE FUNCTION input_usage_counts_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.revisions IS DISTINCT FROM beetle_input_pin_count(NEW.organization_id, NEW.workspace_id, NEW.input_id)
 THEN PERFORM beetle_abort('input usage count'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION input_usage_counts_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
  OR NEW.input_id IS DISTINCT FROM OLD.input_id
  OR NEW.revisions IS DISTINCT FROM beetle_input_pin_count(NEW.organization_id, NEW.workspace_id, NEW.input_id)
 THEN PERFORM beetle_abort('input usage count'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION input_usage_count() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE input_usage_counts SET revisions=revisions+1
  WHERE organization_id=NEW.organization_id AND workspace_id=NEW.workspace_id AND input_id=NEW.input_id;
 INSERT INTO input_usage_counts SELECT NEW.organization_id,NEW.workspace_id,NEW.input_id,1
  WHERE NOT EXISTS(SELECT 1 FROM input_usage_counts WHERE organization_id=NEW.organization_id
  AND workspace_id=NEW.workspace_id AND input_id=NEW.input_id);
 RETURN NULL; END $$;
CREATE FUNCTION pins_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM revision_input_pins WHERE revision_id=NEW.revision_id AND input_id=NEW.input_id)
 THEN PERFORM beetle_abort('immutable pin'); END IF;
 IF NOT EXISTS(SELECT 1 FROM input_blobs WHERE organization_id=NEW.organization_id
  AND workspace_id=NEW.workspace_id AND id=NEW.input_id AND sha256=NEW.sha256 AND bytes=NEW.bytes AND state='published')
 THEN PERFORM beetle_abort('unpublished pin'); END IF;
 RETURN NEW; END $$;
`;

const timesUpdate =
  'NEW.created_at IS DISTINCT FROM OLD.created_at' +
  " OR (NEW.published_at IS DISTINCT FROM OLD.published_at AND NOT (OLD.published_at IS NULL AND OLD.state='publishing' AND NEW.state='published'))" +
  " OR (OLD.state='publishing' AND NEW.state='published' AND NEW.published_at IS NULL)";

const blobTriggers =
  row('input_blobs_retired_workspace', 'BEFORE INSERT', 'input_blobs', 'beetle_retired_workspace') +
  row('inputs_charge', 'AFTER INSERT', 'input_blobs', 'inputs_charge') +
  row('inputs_identity', 'BEFORE UPDATE', 'input_blobs', 'inputs_identity') +
  row('inputs_insert', 'BEFORE INSERT', 'input_blobs', 'inputs_insert') +
  refuse('inputs_no_delete', 'BEFORE DELETE', 'input_blobs', 'retained input') +
  row('inputs_no_replace', 'BEFORE INSERT', 'input_blobs', 'inputs_no_replace') +
  row('inputs_release', 'AFTER UPDATE', 'input_blobs', 'inputs_release', "NEW.state='deleted'") +
  refuse(
    'inputs_times_insert',
    'BEFORE INSERT',
    'input_blobs',
    'input times',
    'NEW.created_at IS NULL OR NEW.published_at IS NOT NULL',
  ) +
  refuse('inputs_times_update', 'BEFORE UPDATE', 'input_blobs', 'input times', timesUpdate) +
  frameFences('input_blobs');

const derivedTriggers =
  row('input_shapes_insert', 'BEFORE INSERT', 'input_shapes', 'input_shapes_insert') +
  refuse('input_shapes_no_delete', 'BEFORE DELETE', 'input_shapes', 'immutable input shape') +
  refuse('input_shapes_no_update', 'BEFORE UPDATE', 'input_shapes', 'immutable input shape') +
  row('input_usage_counts_insert', 'BEFORE INSERT', 'input_usage_counts', 'input_usage_counts_insert') +
  refuse('input_usage_counts_no_delete', 'BEFORE DELETE', 'input_usage_counts', 'input usage count') +
  row('input_usage_counts_update', 'BEFORE UPDATE', 'input_usage_counts', 'input_usage_counts_update') +
  row('input_usage_count', 'AFTER INSERT', 'revision_input_pins', 'input_usage_count') +
  row('pins_insert', 'BEFORE INSERT', 'revision_input_pins', 'pins_insert') +
  refuse('pins_no_delete', 'BEFORE DELETE', 'revision_input_pins', 'retained pin') +
  refuse('pins_no_update', 'BEFORE UPDATE', 'revision_input_pins', 'immutable pin') +
  frameFences('revision_input_pins');

export const inputsSql = tables + blobFunctions + derivedFunctions + blobTriggers + derivedTriggers;
