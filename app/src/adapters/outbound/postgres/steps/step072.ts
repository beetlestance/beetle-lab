/**
 * PostgreSQL migration step 72: SQLite migration 072, environments. The baseline runs each half with the domain that
 * creates the tables it changes.
 */
export const environmentStepSql = `
CREATE TABLE environments (
 id text PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)), organization_id text NOT NULL,
 type text NOT NULL CHECK(type IN ('local','stage','prod')),
 folded_name text NOT NULL CHECK(length(folded_name) BETWEEN 1 AND 512),
 version bigint NOT NULL CHECK(version>=1),
 archived_at text CHECK(archived_at IS NULL OR length(archived_at)=24),
 FOREIGN KEY(organization_id) REFERENCES organizations(id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE UNIQUE INDEX environments_name ON environments(organization_id,folded_name) WHERE archived_at IS NULL;
CREATE INDEX environments_page ON environments(organization_id,id);
CREATE TABLE environment_versions (
 environment_id text NOT NULL, version bigint NOT NULL CHECK(version>=1), organization_id text NOT NULL,
 document_json text NOT NULL CHECK(octet_length(document_json)<=524288),
 saved_at text NOT NULL CHECK(length(saved_at)=24),
 saved_by text CHECK(saved_by IS NULL OR length(saved_by) BETWEEN 1 AND 128),
 PRIMARY KEY(environment_id,version),
 FOREIGN KEY(environment_id) REFERENCES environments(id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE TRIGGER environment_versions_no_update BEFORE UPDATE ON environment_versions FOR EACH ROW
 EXECUTE FUNCTION beetle_refuse('immutable environment version');
CREATE TABLE environment_workspace_values (
 environment_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 version bigint NOT NULL CHECK(version>=1),
 document_json text NOT NULL CHECK(octet_length(document_json)<=524288),
 PRIMARY KEY(environment_id,workspace_id),
 FOREIGN KEY(environment_id) REFERENCES environments(id) DEFERRABLE INITIALLY IMMEDIATE,
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE TRIGGER environment_workspace_values_retired_workspace BEFORE INSERT ON environment_workspace_values
 FOR EACH ROW EXECUTE FUNCTION beetle_retired_workspace();
CREATE TABLE environment_person_values (
 environment_id text NOT NULL, organization_id text NOT NULL,
 person text NOT NULL CHECK(length(person) BETWEEN 1 AND 64),
 version bigint NOT NULL CHECK(version>=1),
 document_json text NOT NULL CHECK(octet_length(document_json)<=524288),
 PRIMARY KEY(environment_id,person),
 FOREIGN KEY(environment_id) REFERENCES environments(id) DEFERRABLE INITIALLY IMMEDIATE);
-- An organisation with no workspace is deleted outright, not retired: its environments go with it.
CREATE FUNCTION environments_organization_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.retired=0 THEN
  DELETE FROM environment_person_values WHERE organization_id=OLD.id;
  DELETE FROM environment_versions WHERE environment_id IN (SELECT id FROM environments WHERE organization_id=OLD.id);
  DELETE FROM environments WHERE organization_id=OLD.id;
 END IF;
 RETURN OLD; END $$;
CREATE TRIGGER environments_organization_delete BEFORE DELETE ON organizations FOR EACH ROW
 EXECUTE FUNCTION environments_organization_delete();
ALTER TABLE suite_revisions ADD COLUMN environments_json text
 CHECK(environments_json IS NULL OR octet_length(environments_json)<=1048576);
`;
export const environmentRunStepSql = `
ALTER TABLE runs ADD COLUMN environment_id text CHECK(environment_id IS NULL OR length(environment_id)=36);
ALTER TABLE runs ADD COLUMN environment_version bigint CHECK(environment_version IS NULL OR environment_version>=1);
ALTER TABLE runs ADD COLUMN environment_values_json text
 CHECK(environment_values_json IS NULL OR octet_length(environment_values_json)<=1048576);
`;
export const environmentExportStepSql = `
ALTER TABLE export_jobs ADD COLUMN environment_json text
 CHECK(environment_json IS NULL OR octet_length(environment_json)<=2048);
`;
