/**
 * Environments (plan `docs/plans/active/environments.md`, step 1): a workspace's environments with their immutable
 * versions, a suite revision's environment part, and the environment a run or export was made for. Everything that
 * exists stays as it was: no environment, so every new column is NULL. Metadata migration 071.
 */
export const migration071 = `
CREATE TABLE environments (
 id TEXT PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)), organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 folded_name TEXT NOT NULL CHECK(length(folded_name) BETWEEN 1 AND 512),
 version INTEGER NOT NULL CHECK(version>=1),
 archived_at TEXT CHECK(archived_at IS NULL OR length(archived_at)=24),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE UNIQUE INDEX environments_name ON environments(organization_id,workspace_id,folded_name) WHERE archived_at IS NULL;
CREATE INDEX environments_page ON environments(organization_id,workspace_id,id);
CREATE TABLE environment_versions (
 environment_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1),
 organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 document_json TEXT NOT NULL CHECK(length(CAST(document_json AS BLOB))<=262144),
 saved_at TEXT NOT NULL CHECK(length(saved_at)=24),
 saved_by TEXT CHECK(saved_by IS NULL OR length(saved_by) BETWEEN 1 AND 128),
 PRIMARY KEY(environment_id,version),
 FOREIGN KEY(environment_id) REFERENCES environments(id));
CREATE TRIGGER environment_versions_no_update BEFORE UPDATE ON environment_versions
 BEGIN SELECT RAISE(ABORT,'immutable environment version'); END;
CREATE TRIGGER environments_retired_workspace BEFORE INSERT ON environments
 WHEN EXISTS(SELECT 1 FROM workspaces w WHERE w.id=NEW.workspace_id AND w.organization_id=NEW.organization_id AND w.retired=1)
 BEGIN SELECT RAISE(ABORT,'retired workspace'); END;
ALTER TABLE suite_revisions ADD COLUMN environments_json TEXT
 CHECK(environments_json IS NULL OR length(CAST(environments_json AS BLOB))<=1048576);
ALTER TABLE runs ADD COLUMN environment_id TEXT CHECK(environment_id IS NULL OR length(environment_id)=36);
ALTER TABLE runs ADD COLUMN environment_version INTEGER CHECK(environment_version IS NULL OR environment_version>=1);
ALTER TABLE export_jobs ADD COLUMN environment_json TEXT
 CHECK(environment_json IS NULL OR length(CAST(environment_json AS BLOB))<=2048);
PRAGMA user_version=71;
`;
