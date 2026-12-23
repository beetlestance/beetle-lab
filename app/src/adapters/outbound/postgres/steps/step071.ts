/**
 * PostgreSQL migration step 71: SQLite migration 071, environments. The baseline runs each half with the domain that
 * creates the tables it changes.
 */
export const environmentStepSql = `
CREATE TABLE environments (
 id text PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 folded_name text NOT NULL CHECK(length(folded_name) BETWEEN 1 AND 512),
 version bigint NOT NULL CHECK(version>=1),
 archived_at text CHECK(archived_at IS NULL OR length(archived_at)=24),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE UNIQUE INDEX environments_name ON environments(organization_id,workspace_id,folded_name) WHERE archived_at IS NULL;
CREATE INDEX environments_page ON environments(organization_id,workspace_id,id);
CREATE TABLE environment_versions (
 environment_id text NOT NULL, version bigint NOT NULL CHECK(version>=1),
 organization_id text NOT NULL, workspace_id text NOT NULL,
 document_json text NOT NULL CHECK(octet_length(document_json)<=262144),
 saved_at text NOT NULL CHECK(length(saved_at)=24),
 saved_by text CHECK(saved_by IS NULL OR length(saved_by) BETWEEN 1 AND 128),
 PRIMARY KEY(environment_id,version),
 FOREIGN KEY(environment_id) REFERENCES environments(id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE TRIGGER environment_versions_no_update BEFORE UPDATE ON environment_versions FOR EACH ROW
 EXECUTE FUNCTION beetle_refuse('immutable environment version');
CREATE TRIGGER environments_retired_workspace BEFORE INSERT ON environments FOR EACH ROW
 EXECUTE FUNCTION beetle_retired_workspace();
ALTER TABLE suite_revisions ADD COLUMN environments_json text
 CHECK(environments_json IS NULL OR octet_length(environments_json)<=1048576);
`;
export const environmentRunStepSql = `
ALTER TABLE runs ADD COLUMN environment_id text CHECK(environment_id IS NULL OR length(environment_id)=36);
ALTER TABLE runs ADD COLUMN environment_version bigint CHECK(environment_version IS NULL OR environment_version>=1);
`;
export const environmentExportStepSql = `
ALTER TABLE export_jobs ADD COLUMN environment_json text
 CHECK(environment_json IS NULL OR octet_length(environment_json)<=2048);
`;
